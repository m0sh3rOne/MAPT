#![cfg(windows)]

use std::sync::Mutex;
use windows::core::w;
use windows::Win32::Foundation::{BOOL, GENERIC_ALL, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
};
use windows::Win32::System::StationsAndDesktops::{
    CreateDesktopW, GetThreadDesktop, HDESK, OpenDesktopW, SetThreadDesktop, DESKTOP_CONTROL_FLAGS,
};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow;

const MONITORINFOF_PRIMARY_FLAG: u32 = 1;
const MONITOR_ID_BASE: isize = -1000;

#[derive(Debug, Clone)]
pub struct MonitorEntry {
    pub index: usize,
    pub id: isize,
    pub hmonitor: isize,
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
    pub is_primary: bool,
}

/// Énumère tous les écrans physiques actifs du bureau principal.
/// L'écran principal est toujours placé en premier (index 0) et conserve
/// l'ID `desktop_window(false)` pour compatibilité. Les écrans secondaires
/// reçoivent des IDs synthétiques négatifs (`-1001`, `-1002`, ...).
pub fn enumerate_monitors() -> Vec<MonitorEntry> {
    unsafe extern "system" fn enum_proc(
        hmon: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        let list = &mut *(data.0 as *mut Vec<MonitorEntry>);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(hmon, &mut info).as_bool() {
            let rc = info.rcMonitor;
            let width = (rc.right - rc.left).max(1);
            let height = (rc.bottom - rc.top).max(1);
            let is_primary = (info.dwFlags & MONITORINFOF_PRIMARY_FLAG) != 0;
            list.push(MonitorEntry {
                index: 0,
                id: 0,
                hmonitor: hmon.0 as isize,
                left: rc.left,
                top: rc.top,
                width,
                height,
                is_primary,
            });
        }
        BOOL(1)
    }

    let mut monitors: Vec<MonitorEntry> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            HDC::default(),
            None,
            Some(enum_proc),
            LPARAM(&mut monitors as *mut Vec<MonitorEntry> as isize),
        );
    }

    // Principal en premier, puis tri gauche -> droite, haut -> bas
    monitors.sort_by(|a, b| {
        b.is_primary
            .cmp(&a.is_primary)
            .then_with(|| a.left.cmp(&b.left))
            .then_with(|| a.top.cmp(&b.top))
    });

    let main_hwnd = desktop_window(false).unwrap_or(MONITOR_ID_BASE);
    for (idx, m) in monitors.iter_mut().enumerate() {
        m.index = idx;
        m.id = if idx == 0 {
            main_hwnd
        } else {
            MONITOR_ID_BASE - (idx as isize)
        };
    }

    monitors
}

/// Retourne les informations du moniteur correspondant à un ID de cible bureau.
pub fn monitor_for_window(hwnd: isize) -> Option<MonitorEntry> {
    enumerate_monitors().into_iter().find(|m| m.id == hwnd)
}

static VIRTUAL_DESKTOP: Mutex<Option<isize>> = Mutex::new(None);

pub fn get_or_create_virtual_desktop() -> Option<isize> {
    let mut lock = VIRTUAL_DESKTOP.lock().unwrap();
    if let Some(h) = *lock {
        return Some(h);
    }
    
    unsafe {
        let desktop_name = w!("appMirror_Desktop");
        // Tente d'ouvrir le bureau virtuel s'il existe déjà
        let mut hdesk = OpenDesktopW(
            desktop_name,
            DESKTOP_CONTROL_FLAGS(0),
            false,
            GENERIC_ALL.0,
        ).ok();
        
        if hdesk.is_none() {
            // Sinon on le crée
            hdesk = CreateDesktopW(
                desktop_name,
                None,
                None,
                DESKTOP_CONTROL_FLAGS(0),
                GENERIC_ALL.0,
                None,
            ).ok();
        }
        
        if let Some(h) = hdesk {
            *lock = Some(h.0 as isize);
            Some(h.0 as isize)
        } else {
            None
        }
    }
}

/// HWND de la surface du bureau principal ou du bureau appMirror.
/// Ces handles sont exposés comme cibles synthétiques pour permettre la
/// capture du bureau complet dans l'interface web.
pub fn desktop_window(is_virtual: bool) -> Option<isize> {
    let main_hwnd = unsafe { GetDesktopWindow() }.0 as isize;
    if !is_virtual {
        return Some(main_hwnd);
    }
    let hdesk = get_or_create_virtual_desktop()?;
    let v_hwnd = std::thread::spawn(move || {
        run_on_desktop(hdesk, || unsafe { GetDesktopWindow() }.0 as isize)
    })
    .join()
    .ok()?;
    if v_hwnd == 0 || v_hwnd == main_hwnd {
        None
    } else {
        Some(v_hwnd)
    }
}

/// Retourne le HDESK auquel appartient une cible « bureau complet ».
/// `None` signifie soit une fenêtre normale, soit le bureau principal (aucun
/// rattachement spécial n'est nécessaire pour celui-ci).
pub fn virtual_desktop_for_window(hwnd: isize) -> Option<isize> {
    let virtual_hwnd = desktop_window(true)?;
    (virtual_hwnd == hwnd).then(get_or_create_virtual_desktop).flatten()
}

pub fn is_desktop_window(hwnd: isize) -> bool {
    desktop_window_kind(hwnd).is_some()
}

/// `Some(false)` = bureau principal (écran 1 ou secondaire), `Some(true)` = bureau virtuel appMirror.
pub fn desktop_window_kind(hwnd: isize) -> Option<bool> {
    if desktop_window(false) == Some(hwnd) { return Some(false); }
    if hwnd <= MONITOR_ID_BASE && monitor_for_window(hwnd).is_some() { return Some(false); }
    if desktop_window(true) == Some(hwnd) { return Some(true); }
    None
}

pub fn run_on_desktop<F, R>(hdesk_val: isize, f: F) -> R
where
    F: FnOnce() -> R,
{
    unsafe {
        let cur_tid = GetCurrentThreadId();
        let old_desk = GetThreadDesktop(cur_tid).ok();
        let hdesk = HDESK(hdesk_val as *mut core::ffi::c_void);
        
        let attached = if let Some(old) = old_desk {
            if !hdesk.is_invalid() && hdesk != old {
                SetThreadDesktop(hdesk).is_ok()
            } else {
                false
            }
        } else {
            false
        };
        
        let result = f();
        
        if attached {
            if let Some(old) = old_desk {
                let _ = SetThreadDesktop(old);
            }
        }
        result
    }
}

pub fn spawn_on_desktop(command: &str, arguments: &[String], desktop_name: &str) -> Result<u32, String> {
    use windows::Win32::System::Threading::{
        CreateProcessW, PROCESS_INFORMATION, STARTUPINFOW, STARTF_USESHOWWINDOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOW;
    use windows::core::{HSTRING, PWSTR};
    
    unsafe {
        let cmd_line = if arguments.is_empty() {
            command.to_string()
        } else {
            let escaped_args: Vec<String> = arguments
                .iter()
                .map(|arg| {
                    if arg.contains(' ') || arg.contains('\t') || arg.is_empty() {
                        format!("\"{}\"", arg.replace('\"', "\\\""))
                    } else {
                        arg.clone()
                    }
                })
                .collect();
            format!("{} {}", command, escaped_args.join(" "))
        };
        
        let mut cmd_utf16 = cmd_line.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let desktop_utf16 = HSTRING::from(desktop_name);
        
        let mut si = STARTUPINFOW::default();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        si.lpDesktop = PWSTR(desktop_utf16.as_ptr() as *mut u16);
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_SHOW.0 as u16;
        
        let mut pi = PROCESS_INFORMATION::default();
        
        let success = CreateProcessW(
            None,
            PWSTR(cmd_utf16.as_mut_ptr()),
            None,
            None,
            false,
            windows::Win32::System::Threading::PROCESS_CREATION_FLAGS(0x08000000),
            None,
            None,
            &si,
            &mut pi,
        );
        
        if success.is_ok() {
            let _ = windows::Win32::Foundation::CloseHandle(pi.hProcess);
            let _ = windows::Win32::Foundation::CloseHandle(pi.hThread);
            Ok(pi.dwProcessId)
        } else {
            let err = success.err().unwrap();
            Err(format!("CreateProcessW failed with error {:?}", err))
        }
    }
}

pub fn get_process_image_path(hwnd: isize) -> Option<String> {
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT};
    use windows::Win32::Foundation::{CloseHandle, HWND};

    unsafe {
        let mut pid = 0;
        let hwnd_raw = HWND(hwnd as *mut core::ffi::c_void);
        GetWindowThreadProcessId(hwnd_raw, Some(&mut pid));
        if pid == 0 {
            return None;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut len = 2048u32;
        let mut name = vec![0u16; len as usize];
        let success = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            windows::core::PWSTR(name.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(handle);
        if success.is_ok() && len > 0 {
            Some(String::from_utf16_lossy(&name[..len as usize]))
        } else {
            None
        }
    }
}
