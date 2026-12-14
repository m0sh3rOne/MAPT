package inventory

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"runtime"
	"strings"
	"time"
)

type InventoryData struct {
	WINSName          string                   `json:"wins_name,omitempty"`
	OSCaption         string                   `json:"os_caption,omitempty"`
	OSDisplayVersion  string                   `json:"os_display_version,omitempty"`
	OSBuild           string                   `json:"os_build,omitempty"`
	OSArchitecture    string                   `json:"os_architecture,omitempty"`
	CPUModel          string                   `json:"cpu_model"`
	CPUCores          int                      `json:"cpu_cores"`
	TotalMemoryMB     int                      `json:"total_memory_mb"`
	DiskTotalGB       float64                  `json:"disk_total_gb"`
	DiskFreeGB        float64                  `json:"disk_free_gb"`
	MACAddresses      []string                 `json:"mac_addresses"`
	NetworkInterfaces []map[string]interface{} `json:"network_interfaces"`
	CurrentUser       string                   `json:"current_user"`
	LastBootAt        *time.Time               `json:"last_boot_at,omitempty"`
	InstalledSoftware []map[string]interface{} `json:"installed_software,omitempty"`
	LocalUsers        []map[string]interface{} `json:"local_users,omitempty"`
	Printers          []map[string]interface{} `json:"printers,omitempty"`
	Displays          []map[string]interface{} `json:"displays,omitempty"`
	DisplayMode       string                   `json:"display_mode,omitempty"`
	AudioDevices      []map[string]interface{} `json:"audio_devices,omitempty"`
}

func CollectInventory() *InventoryData {
	data := &InventoryData{
		CPUModel:          runtime.GOARCH + " " + runtime.Compiler,
		CPUCores:          runtime.NumCPU(),
		TotalMemoryMB:     8192,
		DiskTotalGB:       500.0,
		DiskFreeGB:        250.0,
		MACAddresses:      make([]string, 0),
		NetworkInterfaces: make([]map[string]interface{}, 0),
		CurrentUser:       "",
		InstalledSoftware: make([]map[string]interface{}, 0),
		LocalUsers:        make([]map[string]interface{}, 0),
		Printers:          make([]map[string]interface{}, 0),
		Displays:          make([]map[string]interface{}, 0),
		DisplayMode:       "",
		AudioDevices:      make([]map[string]interface{}, 0),
	}

	// Current User
	if u, err := user.Current(); err == nil {
		data.CurrentUser = u.Username
	} else if uEnv := os.Getenv("USERNAME"); uEnv != "" {
		data.CurrentUser = uEnv
	}

	// NetBIOS / WINS computer name
	wins := os.Getenv("COMPUTERNAME")
	if wins == "" {
		wins, _ = os.Hostname()
	}
	data.WINSName = strings.ToUpper(strings.TrimSpace(wins))

	// Default fallback for Network interfaces & MACs using Go net package
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			mac := iface.HardwareAddr.String()
			if mac != "" {
				data.MACAddresses = append(data.MACAddresses, mac)
			}
			addrs, _ := iface.Addrs()
			ipList := make([]string, 0)
			for _, addr := range addrs {
				ipList = append(ipList, addr.String())
			}
			data.NetworkInterfaces = append(data.NetworkInterfaces, map[string]interface{}{
				"name":         iface.Name,
				"mac":          mac,
				"ip_addresses": ipList,
				"primary_ip":   func() string { if len(ipList) > 0 { return ipList[0] }; return "" }(),
				"flags":        iface.Flags.String(),
			})
		}
	}

	// Baseline OS info from fast registry / OS detection
	cap, dispVer, bld, arch := GetOSInfo()
	data.OSCaption = cap
	data.OSDisplayVersion = dispVer
	data.OSBuild = bld
	data.OSArchitecture = arch

	// Windows advanced collection
	if runtime.GOOS == "windows" {
		collectWindowsAdvanced(data)
	}

	return data
}

func collectWindowsAdvanced(data *InventoryData) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	psScript := `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$OutputEncoding = [System.Text.Encoding]::UTF8;
$res = @{}
try {
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
    $proc = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
    $drive = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction SilentlyContinue
    $regNt = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue

    $activeUser = if ($cs.UserName) { $cs.UserName } else { "" }
    if ($activeUser) { $res['current_user'] = $activeUser }
    if ($proc) { $res['cpu_model'] = $proc.Name }
    if ($cs.TotalPhysicalMemory) { $res['total_memory_mb'] = [int]($cs.TotalPhysicalMemory / 1MB) }
    if ($drive) {
        $res['disk_total_gb'] = [math]::Round($drive.Size / 1GB, 1)
        $res['disk_free_gb'] = [math]::Round($drive.FreeSpace / 1GB, 1)
    }
    if ($os.LastBootUpTime) {
        $res['last_boot_at'] = $os.LastBootUpTime.ToString('o')
    }

    # Détails complets du système d'exploitation (winver)
    $dispVer = if ($regNt.DisplayVersion) { $regNt.DisplayVersion } elseif ($regNt.ReleaseId) { $regNt.ReleaseId } else { "" }
    $ubr = if ($regNt.UBR) { $regNt.UBR } else { "" }
    $bNum = if ($os.BuildNumber) { $os.BuildNumber } else { $regNt.CurrentBuild }
    $fullBuild = if ($ubr) { "$bNum.$ubr" } else { "$bNum" }
    $caption = if ($os.Caption) { $os.Caption.Replace("Microsoft ", "").Trim() } else { "Windows" }
    try {
        if ($bNum -and ([int]$bNum -ge 22000) -and ($caption -notmatch "Server")) {
            $caption = $caption -replace "Windows 10", "Windows 11"
        }
    } catch {}
    $arch = if ($os.OSArchitecture) { $os.OSArchitecture } else { "64-bit" }

    if ($caption) { $res['os_caption'] = $caption }
    if ($dispVer) { $res['os_display_version'] = $dispVer }
    if ($fullBuild) { $res['os_build'] = $fullBuild }
    if ($arch) { $res['os_architecture'] = $arch }

    $wins = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).Name }
    if ($wins) { $res['wins_name'] = $wins.Trim().ToUpper() }
} catch {}

try {
    $adminMembers = @()
    $adminGroup = Get-LocalGroupMember -Group "Administrateurs" -ErrorAction SilentlyContinue
    if (-not $adminGroup) {
        $adminGroup = Get-LocalGroupMember -Group "Administrators" -ErrorAction SilentlyContinue
    }
    if ($adminGroup) {
        $adminMembers = $adminGroup | ForEach-Object { $_.Name.Split('\')[-1] }
    }

    $computerName = $env:COMPUTERNAME
    $userDict = @{}

    # 1. Comptes locaux SAM (Get-LocalUser)
    try {
        Get-LocalUser -ErrorAction SilentlyContinue | ForEach-Object {
            $isAdm = $adminMembers -contains $_.Name
            $isLogged = $activeUser -and ($activeUser.Split('\')[-1] -ieq $_.Name)
            $userDict[$_.Name.ToLower()] = [PSCustomObject]@{
                name = $_.Name
                domain = $computerName
                account_type = 'Local'
                full_name = $_.FullName
                description = $_.Description
                enabled = [bool]$_.Enabled
                privilege = if ($isAdm) { 'Administrateur' } else { 'Utilisateur standard' }
                is_admin = $isAdm
                is_logged_in = [bool]$isLogged
                last_logon = if ($_.LastLogon) { $_.LastLogon.ToString('o') } else { $null }
            }
        }
    } catch {}

    # 2. Profils utilisateurs de la machine (inclus comptes de Domaine / Active Directory)
    try {
        Get-CimInstance Win32_UserProfile -ErrorAction SilentlyContinue | Where-Object { -not $_.Special -and $_.LocalPath -notmatch 'defaultuser0|ServiceProfiles' } | ForEach-Object {
            $sid = $_.SID
            $ntAccount = ""
            try {
                $ntAccount = (New-Object System.Security.Principal.SecurityIdentifier($sid)).Translate([System.Security.Principal.NTAccount]).Value
            } catch {
                $ntAccount = Split-Path $_.LocalPath -Leaf
            }

            $dom = ""
            $uname = $ntAccount
            if ($ntAccount -match '\\') {
                $parts = $ntAccount.Split('\')
                $dom = $parts[0]
                $uname = $parts[1]
            }

            $isDomain = $dom -and ($dom -inotmatch "^$computerName$" -and $dom -inotmatch "^BUILTIN$" -and $dom -inotmatch "^NT AUTHORITY$")
            $accountType = if ($isDomain) { 'Domaine' } else { 'Local' }
            $isAdm = $adminMembers -contains $uname -or $adminMembers -contains $ntAccount
            $isLogged = [bool]$_.Loaded -or ($activeUser -and ($activeUser -ieq $ntAccount -or $activeUser.Split('\')[-1] -ieq $uname))

            # Déterminer la VRAIE date de dernière connexion/déconnexion (méthode GPO Windows)
            # Win32_UserProfile.LastUseTime est faussé par Windows Update / Defender qui touchent NTUSER.DAT
            $realLastUse = $null
            try {
                $regProf = Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid" -ErrorAction SilentlyContinue
                if ($regProf) {
                    $candidates = @()
                    if ($null -ne $regProf.LocalProfileUnloadTimeHigh -and $null -ne $regProf.LocalProfileUnloadTimeLow) {
                        $ftUnload = ([uint64]([uint32]$regProf.LocalProfileUnloadTimeHigh) -shl 32) -bor [uint64]([uint32]$regProf.LocalProfileUnloadTimeLow)
                        if ($ftUnload -gt 0) { $candidates += [DateTime]::FromFileTime([int64]$ftUnload) }
                    }
                    if ($null -ne $regProf.LocalProfileLoadTimeHigh -and $null -ne $regProf.LocalProfileLoadTimeLow) {
                        $ftLoad = ([uint64]([uint32]$regProf.LocalProfileLoadTimeHigh) -shl 32) -bor [uint64]([uint32]$regProf.LocalProfileLoadTimeLow)
                        if ($ftLoad -gt 0) { $candidates += [DateTime]::FromFileTime([int64]$ftLoad) }
                    }
                    if ($candidates.Count -gt 0) {
                        $realLastUse = ($candidates | Sort-Object -Descending | Select-Object -First 1)
                    }
                }
            } catch {}
            if (-not $realLastUse -and $_.LocalPath) {
                $usrClass = Join-Path $_.LocalPath "AppData\Local\Microsoft\Windows\UsrClass.dat"
                if (Test-Path $usrClass) {
                    try { $realLastUse = (Get-Item $usrClass -Force -ErrorAction SilentlyContinue).LastWriteTime } catch {}
                }
            }
            if (-not $realLastUse -and $_.LastUseTime) {
                $realLastUse = $_.LastUseTime
            }
            $lastLogonStr = if ($realLastUse) { $realLastUse.ToString('o') } else { $null }
            $key = $uname.ToLower()

            if ($userDict.ContainsKey($key)) {
                if ($isLogged) { $userDict[$key].is_logged_in = $true }
                if ($isDomain) {
                    $userDict[$key].account_type = 'Domaine'
                    $userDict[$key].domain = $dom
                }
                if (-not $userDict[$key].last_logon -and $lastLogonStr) {
                    $userDict[$key].last_logon = $lastLogonStr
                }
            } else {
                $userDict[$key] = [PSCustomObject]@{
                    name = $uname
                    domain = if ($dom) { $dom } else { if ($isDomain) { 'Domaine' } else { $computerName } }
                    account_type = $accountType
                    full_name = if ($dom) { "$dom\$uname" } else { $uname }
                    description = "Profil utilisateur ($($_.LocalPath))"
                    enabled = $true
                    privilege = if ($isAdm) { 'Administrateur' } else { 'Utilisateur standard' }
                    is_admin = $isAdm
                    is_logged_in = [bool]$isLogged
                    last_logon = $lastLogonStr
                }
            }
        }
    } catch {}

    # 3. S'assurer que l'utilisateur ACTUELLEMENT CONNECTÉ est TOUJOURS présent et marqué 'is_logged_in = $true'
    if ($activeUser) {
        $actDom = ""
        $actUname = $activeUser
        if ($activeUser -match '\\') {
            $parts = $activeUser.Split('\')
            $actDom = $parts[0]
            $actUname = $parts[1]
        }
        $actKey = $actUname.ToLower()
        $isDomainUser = $actDom -and ($actDom -inotmatch "^$computerName$" -and $actDom -inotmatch "^BUILTIN$" -and $actDom -inotmatch "^NT AUTHORITY$")
        $actType = if ($isDomainUser) { 'Domaine' } else { 'Local' }
        $isAdm = $adminMembers -contains $actUname -or $adminMembers -contains $activeUser

        if ($userDict.ContainsKey($actKey)) {
            $userDict[$actKey].is_logged_in = $true
            if ($isDomainUser) {
                $userDict[$actKey].account_type = 'Domaine'
                $userDict[$actKey].domain = $actDom
            }
        } else {
            $userDict[$actKey] = [PSCustomObject]@{
                name = $actUname
                domain = if ($actDom) { $actDom } else { if ($isDomainUser) { 'Domaine' } else { $computerName } }
                account_type = $actType
                full_name = if ($actDom) { "$actDom\$actUname" } else { $actUname }
                description = "Utilisateur connecté en session active"
                enabled = $true
                privilege = if ($isAdm) { 'Administrateur' } else { 'Utilisateur standard' }
                is_admin = $isAdm
                is_logged_in = $true
                last_logon = (Get-Date).ToString('o')
            }
        }
    }

    $res['local_users'] = @($userDict.Values)
} catch {}

try {
    $sw = Get-ItemProperty HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*, HKLM:\Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*, HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\* -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 -and $_.ParentKeyName -eq $null } |
        Select-Object @{N='name';E={$_.DisplayName}}, @{N='version';E={$_.DisplayVersion}}, @{N='publisher';E={$_.Publisher}}, @{N='install_date';E={$_.InstallDate}}, @{N='uninstall_string';E={$_.UninstallString}}, @{N='quiet_uninstall_string';E={$_.QuietUninstallString}}, @{N='pschildname';E={$_.PSChildName}}, @{N='windows_installer';E={[bool]$_.WindowsInstaller}}, @{N='install_location';E={$_.InstallLocation}} |
        Sort-Object name -Unique
    $res['installed_software'] = @($sw)
} catch {}

try {
    $adapters = Get-CimInstance Win32_NetworkAdapter -ErrorAction SilentlyContinue | Where-Object { $_.PhysicalAdapter -or $_.MACAddress }
    $configs = Get-CimInstance Win32_NetworkAdapterConfiguration -ErrorAction SilentlyContinue

    $netList = foreach ($cfg in $configs) {
        if (-not $cfg.MACAddress) { continue }
        $adapter = $adapters | Where-Object { $_.Index -eq $cfg.Index } | Select-Object -First 1

        $ipv4List = @()
        $ipv6List = @()
        if ($cfg.IPAddress) {
            foreach ($ip in $cfg.IPAddress) {
                if ($ip -match '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$') {
                    $ipv4List += $ip
                } elseif ($ip -match ':') {
                    $ipv6List += $ip
                }
            }
        }

        $isPhys = if ($adapter.PhysicalAdapter) { $true } else { $false }
        $hasGw = if ($cfg.DefaultIPGateway -and $cfg.DefaultIPGateway.Count -gt 0) { $true } else { $false }
        $hasIpv4 = if ($ipv4List.Count -gt 0 -and -not ($ipv4List[0].StartsWith('169.254.'))) { $true } else { $false }
        $isConn = ($adapter.NetConnectionStatus -eq 2) -or ($hasIpv4 -and $cfg.IPEnabled)
        $statusStr = if ($isConn) { 'Connected' } else { 'Disconnected' }

        [PSCustomObject]@{
            name = if ($adapter.NetConnectionID) { $adapter.NetConnectionID } else { $cfg.Description }
            description = $cfg.Description
            mac = $cfg.MACAddress
            ip_addresses = $ipv4List
            ipv6_addresses = $ipv6List
            primary_ip = if ($ipv4List.Count -gt 0) { $ipv4List[0] } else { $null }
            subnet_masks = if ($cfg.IPSubnet) { @($cfg.IPSubnet) } else { @() }
            default_gateways = if ($cfg.DefaultIPGateway) { @($cfg.DefaultIPGateway) } else { @() }
            dns_servers = if ($cfg.DNSServerSearchOrder) { @($cfg.DNSServerSearchOrder) } else { @() }
            dhcp_enabled = [bool]$cfg.DHCPEnabled
            status = $statusStr
            is_physical = [bool]$isPhys
            has_gateway = [bool]$hasGw
            is_connected = [bool]$isConn
        }
    }

    # Sort network interfaces so Connected interfaces with default gateway come FIRST!
    $sortedNet = $netList | Sort-Object @{Expression={
        if ($_.is_connected -and $_.has_gateway -and $_.is_physical) { 1 }
        elseif ($_.is_connected -and $_.has_gateway) { 2 }
        elseif ($_.is_connected -and $_.is_physical) { 3 }
        elseif ($_.is_connected) { 4 }
        elseif ($_.is_physical) { 5 }
        else { 6 }
    }}
    $res['network_interfaces'] = @($sortedNet)
} catch {}

# 4. Périphériques d'impression (Imprimantes + Version du pilote)
try {
    $printerList = @()
    $driverVerMap = @{}
    try {
        Get-PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object {
            $dName = $_.Name
            $dVerStr = ""
            if ($_.DriverVersion -and [uint64]$_.DriverVersion -gt 0) {
                $v = [uint64]$_.DriverVersion
                $dVerStr = "$(($v -shr 48) -band 0xFFFF).$(($v -shr 32) -band 0xFFFF).$(($v -shr 16) -band 0xFFFF).$($v -band 0xFFFF)"
            }
            if (-not $dVerStr -and $_.InfPath -and (Test-Path $_.InfPath)) {
                try { $dVerStr = (Get-Item $_.InfPath -ErrorAction SilentlyContinue).VersionInfo.FileVersion } catch {}
            }
            if ($dName -and -not $driverVerMap.ContainsKey($dName)) {
                $driverVerMap[$dName] = $dVerStr
            }
        }
    } catch {}

    # Fallback WMI pour les versions de pilotes si Get-PrinterDriver n'a pas suffi
    try {
        Get-CimInstance Win32_PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object {
            $rawName = ($_.Name -split ',')[0].Trim()
            if ($rawName -and (-not $driverVerMap.ContainsKey($rawName) -or -not $driverVerMap[$rawName])) {
                $dPath = $_.DriverPath
                $dVerStr = ""
                if ($dPath -and (Test-Path $dPath)) {
                    try { $dVerStr = (Get-Item $dPath -ErrorAction SilentlyContinue).VersionInfo.FileVersion } catch {}
                }
                if ($dVerStr) { $driverVerMap[$rawName] = $dVerStr }
            }
        }
    } catch {}

    $wmiPrinters = Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue
    if ($wmiPrinters) {
        foreach ($p in $wmiPrinters) {
            $drvName = if ($p.DriverName) { $p.DriverName.Trim() } else { "" }
            $drvVer = if ($drvName -and $driverVerMap.ContainsKey($drvName)) { $driverVerMap[$drvName] } else { "" }
            $pStatus = if ($p.WorkOffline) { "Hors ligne" } elseif ($p.PrinterStatus -eq 3 -or $p.Status -eq "OK") { "Prête" } elseif ($p.PrinterStatus -eq 4) { "Impression" } elseif ($p.PrinterStatus -eq 1) { "Autre" } else { "$($p.Status)" }
            $port = if ($p.PortName) { $p.PortName.Trim() } else { "" }
            $isNet = [bool]($p.Network -or $port -match '^(IP_|WSD|\\\\|\d{1,3}\.\d{1,3}\.)')
            $printerList += [PSCustomObject]@{
                name = $p.Name
                driver_name = $drvName
                driver_version = $drvVer
                port_name = $port
                status = $pStatus
                is_default = [bool]$p.Default
                is_shared = [bool]$p.Shared
                is_network = $isNet
            }
        }
    }
    $res['printers'] = @($printerList | Sort-Object @{Expression={$_.is_default}; Descending=$true}, name)
} catch {}

# 5. Écrans (Résolution, Fréquence) & Mode d'affichage (Unique / Dupliqué / Étendu)
try {
    $displayList = @()
    $displayMode = ""

    # Noms des moniteurs physiques via WMI (WmiMonitorID)
    $monitorNames = @()
    try {
        Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue | ForEach-Object {
            $mName = ""
            if ($_.UserFriendlyName) {
                $mName = ([System.Text.Encoding]::ASCII.GetString(($_.UserFriendlyName | Where-Object { $_ -ne 0 }))).Trim()
            }
            $mMfg = ""
            if ($_.ManufacturerName) {
                $mMfg = ([System.Text.Encoding]::ASCII.GetString(($_.ManufacturerName | Where-Object { $_ -ne 0 }))).Trim()
            }
            $label = if ($mName) { if ($mMfg -and -not $mName.StartsWith($mMfg)) { "$mMfg $mName" } else { $mName } } elseif ($mMfg) { $mMfg } else { "Écran" }
            $monitorNames += $label
        }
    } catch {}

    # Topologie et résolutions via Win32 QueryDisplayConfig (fonctionne avec QDC_DATABASE_CURRENT même en Session 0)
    $qdcOk = $false
    try {
        Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class MaptDisplayHelper {
    [StructLayout(LayoutKind.Sequential)]
    public struct LUID { public uint LowPart; public int HighPart; }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_RATIONAL { public uint Numerator; public uint Denominator; }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_PATH_SOURCE_INFO {
        public LUID adapterId;
        public uint id;
        public uint modeInfoIdx;
        public uint statusFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_PATH_TARGET_INFO {
        public LUID adapterId;
        public uint id;
        public uint modeInfoIdx;
        public uint outputTechnology;
        public uint rotation;
        public uint scaling;
        public DISPLAYCONFIG_RATIONAL refreshRate;
        public uint scanLineOrdering;
        public bool targetAvailable;
        public uint statusFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_PATH_INFO {
        public DISPLAYCONFIG_PATH_SOURCE_INFO sourceInfo;
        public DISPLAYCONFIG_PATH_TARGET_INFO targetInfo;
        public uint flags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_2DREGION { public uint cx; public uint cy; }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINTL { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct DISPLAYCONFIG_SOURCE_MODE {
        public uint width;
        public uint height;
        public uint pixelFormat;
        public POINTL position;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct DISPLAYCONFIG_MODE_INFO {
        [FieldOffset(0)] public uint infoType;
        [FieldOffset(4)] public uint id;
        [FieldOffset(8)] public LUID adapterId;
        [FieldOffset(16)] public DISPLAYCONFIG_SOURCE_MODE sourceMode;
        [FieldOffset(60)] public uint pad;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct DISPLAYCONFIG_TARGET_DEVICE_NAME {
        public uint type;
        public uint size;
        public LUID adapterId;
        public uint id;
        public uint flags;
        public uint outputTechnology;
        public ushort edidManufactureId;
        public ushort edidProductCodeId;
        public uint connectorInstance;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string monitorFriendlyDeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string monitorDevicePath;
    }

    [DllImport("user32.dll")]
    public static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPathArrayElements, out uint numModeInfoArrayElements);

    [DllImport("user32.dll")]
    public static extern int QueryDisplayConfig(uint flags, ref uint numPathArrayElements, [Out] DISPLAYCONFIG_PATH_INFO[] pathArray, ref uint numModeInfoArrayElements, [Out] DISPLAYCONFIG_MODE_INFO[] modeInfoArray, out uint currentTopologyId);

    [DllImport("user32.dll")]
    public static extern int QueryDisplayConfig(uint flags, ref uint numPathArrayElements, [Out] DISPLAYCONFIG_PATH_INFO[] pathArray, ref uint numModeInfoArrayElements, [Out] DISPLAYCONFIG_MODE_INFO[] modeInfoArray, IntPtr currentTopologyId);

    [DllImport("user32.dll")]
    public static extern int DisplayConfigGetDeviceInfo(ref DISPLAYCONFIG_TARGET_DEVICE_NAME deviceName);

    public static object[] GetDisplays(out string topologyMode) {
        topologyMode = "";
        uint numPaths = 0, numModes = 0;
        uint topoId = 0;
        DISPLAYCONFIG_PATH_INFO[] paths = null;
        DISPLAYCONFIG_MODE_INFO[] modes = null;

        // 1. Tenter QDC_DATABASE_CURRENT (retourne directement la topologie Clone/Extend/Internal/External)
        if (GetDisplayConfigBufferSizes(4, out numPaths, out numModes) == 0 && numPaths > 0) {
            paths = new DISPLAYCONFIG_PATH_INFO[numPaths];
            modes = new DISPLAYCONFIG_MODE_INFO[numModes];
            if (QueryDisplayConfig(4, ref numPaths, paths, ref numModes, modes, out topoId) != 0) {
                paths = null;
            }
        }
        // 2. Fallback QDC_ONLY_ACTIVE_PATHS
        if (paths == null) {
            if (GetDisplayConfigBufferSizes(2, out numPaths, out numModes) == 0 && numPaths > 0) {
                paths = new DISPLAYCONFIG_PATH_INFO[numPaths];
                modes = new DISPLAYCONFIG_MODE_INFO[numModes];
                if (QueryDisplayConfig(2, ref numPaths, paths, ref numModes, modes, IntPtr.Zero) != 0) {
                    paths = null;
                }
            }
        }
        if (paths == null || numPaths == 0) return new object[0];

        if (topoId == 1) topologyMode = "Écran principal uniquement";
        else if (topoId == 2) topologyMode = "Dupliqué";
        else if (topoId == 4) topologyMode = "Étendu";
        else if (topoId == 8) topologyMode = "Écran externe uniquement";

        var list = new List<object>();
        var distinctPos = new HashSet<string>();
        for (int i = 0; i < numPaths; i++) {
            var p = paths[i];
            uint w = 0, h = 0;
            int px = 0, py = 0;
            if (p.sourceInfo.modeInfoIdx < numModes && modes[p.sourceInfo.modeInfoIdx].infoType == 1) {
                var sm = modes[p.sourceInfo.modeInfoIdx].sourceMode;
                w = sm.width;
                h = sm.height;
                px = sm.position.x;
                py = sm.position.y;
                distinctPos.Add(px + "," + py);
            }
            int hz = 0;
            if (p.targetInfo.refreshRate.Denominator > 0) {
                hz = (int)Math.Round((double)p.targetInfo.refreshRate.Numerator / p.targetInfo.refreshRate.Denominator);
            }
            string friendly = "";
            var nameReq = new DISPLAYCONFIG_TARGET_DEVICE_NAME();
            nameReq.type = 2; // DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME
            nameReq.size = (uint)Marshal.SizeOf(typeof(DISPLAYCONFIG_TARGET_DEVICE_NAME));
            nameReq.adapterId = p.targetInfo.adapterId;
            nameReq.id = p.targetInfo.id;
            if (DisplayConfigGetDeviceInfo(ref nameReq) == 0 && !string.IsNullOrWhiteSpace(nameReq.monitorFriendlyDeviceName)) {
                friendly = nameReq.monitorFriendlyDeviceName.Trim();
            }
            list.Add(new {
                name = friendly,
                width = (int)w,
                height = (int)h,
                refresh_rate = hz,
                is_primary = (px == 0 && py == 0),
                position_x = px,
                position_y = py
            });
        }
        if (string.IsNullOrEmpty(topologyMode)) {
            if (list.Count <= 1) topologyMode = "Écran unique";
            else if (distinctPos.Count <= 1) topologyMode = "Dupliqué";
            else topologyMode = "Étendu";
        }
        return list.ToArray();
    }
}
"@ -ErrorAction SilentlyContinue

        $topo = ""
        $rawDisplays = [MaptDisplayHelper]::GetDisplays([ref]$topo)
        if ($rawDisplays -and $rawDisplays.Count -gt 0) {
            $qdcOk = $true
            $displayMode = $topo
            $idx = 0
            foreach ($d in $rawDisplays) {
                $dName = if ($d.name) { $d.name } elseif ($idx -lt $monitorNames.Count) { $monitorNames[$idx] } else { "Écran $($idx + 1)" }
                $resStr = if ($d.width -gt 0 -and $d.height -gt 0) { "$($d.width)x$($d.height)" } else { "Inconnue" }
                $displayList += [PSCustomObject]@{
                    name = $dName
                    resolution = $resStr
                    width = $d.width
                    height = $d.height
                    refresh_rate = $d.refresh_rate
                    is_primary = [bool]$d.is_primary
                }
                $idx++
            }
        }
    } catch {}

    # Priorité 2 (Session 0 / SYSTEM) : Registre GraphicsDrivers\Configuration (donne tous les écrans, résolutions, Hz et mode Étendu/Dupliqué)
    if (-not $qdcOk) {
        try {
            $gdBase = "HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers\Configuration"
            if (Test-Path $gdBase) {
                $monCount = $monitorNames.Count
                $allCfgs = Get-ChildItem -Path $gdBase -ErrorAction SilentlyContinue | ForEach-Object {
                    $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
                    $subCount = (Get-ChildItem -Path $_.PSPath -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\d+$' }).Count
                    [PSCustomObject]@{
                        Name = $_.PSChildName
                        Path = $_.PSPath
                        Timestamp = if ($p.Timestamp) { [int64]$p.Timestamp } else { 0 }
                        SubCount = $subCount
                    }
                } | Where-Object { $_.SubCount -gt 0 -and $_.Name -notmatch '^SIMULATED|^NOEDID' }

                # Privilégier la config la plus récente correspondant au nombre de moniteurs actifs WMI
                $bestCfg = $null
                if ($monCount -gt 0) {
                    $bestCfg = $allCfgs | Where-Object { $_.SubCount -eq $monCount } | Sort-Object Timestamp -Descending | Select-Object -First 1
                }
                if (-not $bestCfg) {
                    $bestCfg = $allCfgs | Sort-Object Timestamp -Descending | Select-Object -First 1
                }

                if ($bestCfg) {
                    $srcKeys = Get-ChildItem -Path $bestCfg.Path -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\d+$' } | Sort-Object PSChildName
                    $posSet = @{}
                    $idx = 0
                    foreach ($sk in $srcKeys) {
                        $sp = Get-ItemProperty -Path $sk.PSPath -ErrorAction SilentlyContinue
                        $w = if ($sp.'PrimSurfSize.cx') { [int]$sp.'PrimSurfSize.cx' } else { 0 }
                        $h = if ($sp.'PrimSurfSize.cy') { [int]$sp.'PrimSurfSize.cy' } else { 0 }
                        $px = if ($null -ne $sp.'Position.cx') { [int]$sp.'Position.cx' } else { 0 }
                        $py = if ($null -ne $sp.'Position.cy') { [int]$sp.'Position.cy' } else { 0 }
                        $posSet["$px,$py"] = $true

                        $tgtKeys = Get-ChildItem -Path $sk.PSPath -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\d+$' } | Sort-Object PSChildName
                        if (-not $tgtKeys -or $tgtKeys.Count -eq 0) {
                            $dName = if ($idx -lt $monitorNames.Count) { $monitorNames[$idx] } else { "Écran $($idx + 1)" }
                            $displayList += [PSCustomObject]@{
                                name = $dName
                                resolution = if ($w -gt 0 -and $h -gt 0) { "${w}x${h}" } else { "Inconnue" }
                                width = $w
                                height = $h
                                refresh_rate = 0
                                is_primary = ($px -eq 0 -and $py -eq 0)
                            }
                            $idx++
                        } else {
                            foreach ($tk in $tgtKeys) {
                                $tp = Get-ItemProperty -Path $tk.PSPath -ErrorAction SilentlyContinue
                                $tw = if ($w -gt 0) { $w } elseif ($tp.'ActiveSize.cx') { [int]$tp.'ActiveSize.cx' } else { 0 }
                                $th = if ($h -gt 0) { $h } elseif ($tp.'ActiveSize.cy') { [int]$tp.'ActiveSize.cy' } else { 0 }
                                $hz = 0
                                if ($tp.'VSyncFreq.Numerator' -and $tp.'VSyncFreq.Denominator' -and [double]$tp.'VSyncFreq.Denominator' -gt 0) {
                                    $hz = [int][math]::Round([double]$tp.'VSyncFreq.Numerator' / [double]$tp.'VSyncFreq.Denominator')
                                }
                                $dName = if ($idx -lt $monitorNames.Count) { $monitorNames[$idx] } else { "Écran $($idx + 1)" }
                                $displayList += [PSCustomObject]@{
                                    name = $dName
                                    resolution = if ($tw -gt 0 -and $th -gt 0) { "${tw}x${th}" } else { "Inconnue" }
                                    width = $tw
                                    height = $th
                                    refresh_rate = $hz
                                    is_primary = ($px -eq 0 -and $py -eq 0 -and $idx -eq 0)
                                }
                                $idx++
                            }
                        }
                    }

                    if ($displayList.Count -gt 0) {
                        $qdcOk = $true
                        if ($displayList.Count -eq 1) {
                            $displayMode = "Écran unique"
                        } elseif ($posSet.Count -le 1) {
                            $displayMode = "Dupliqué"
                        } else {
                            $displayMode = "Étendu"
                        }
                    }
                }
            }
        } catch {}
    }

    # Priorité 3 : Fallback WMI (WmiMonitorID + Win32_VideoController) — liste tous les moniteurs physiques
    if (-not $qdcOk) {
        $vcs = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Where-Object { $_.CurrentHorizontalResolution -gt 0 })
        $primaryVc = if ($vcs.Count -gt 0) { $vcs[0] } else { $null }
        if ($monitorNames.Count -gt 0) {
            for ($i = 0; $i -lt $monitorNames.Count; $i++) {
                $vc = if ($i -lt $vcs.Count) { $vcs[$i] } else { $primaryVc }
                $w = if ($vc) { [int]$vc.CurrentHorizontalResolution } else { 0 }
                $h = if ($vc) { [int]$vc.CurrentVerticalResolution } else { 0 }
                $hz = if ($vc) { [int]$vc.CurrentRefreshRate } else { 0 }
                $displayList += [PSCustomObject]@{
                    name = $monitorNames[$i]
                    resolution = if ($w -gt 0 -and $h -gt 0) { "${w}x${h}" } else { "Inconnue" }
                    width = $w
                    height = $h
                    refresh_rate = $hz
                    is_primary = ($i -eq 0)
                }
            }
        } else {
            $idx = 0
            foreach ($vc in $vcs) {
                $displayList += [PSCustomObject]@{
                    name = if ($vc.Name) { $vc.Name } else { "Écran $($idx + 1)" }
                    resolution = "$($vc.CurrentHorizontalResolution)x$($vc.CurrentVerticalResolution)"
                    width = [int]$vc.CurrentHorizontalResolution
                    height = [int]$vc.CurrentVerticalResolution
                    refresh_rate = [int]$vc.CurrentRefreshRate
                    is_primary = ($idx -eq 0)
                }
                $idx++
            }
        }
        if (-not $displayMode) {
            $displayMode = if ($displayList.Count -gt 1) { "Multi-écrans" } elseif ($displayList.Count -eq 1) { "Écran unique" } else { "" }
        }
    }

    $res['displays'] = @($displayList)
    if ($displayMode) { $res['display_mode'] = $displayMode }
} catch {}

# 6. Périphériques Audio (Entrées & Sorties via MMDevices Registry — 100% fiable en Session 0)
try {
    $audioList = @()
    $mmBase = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio"
    $flowMap = @{ "Render" = "output"; "Capture" = "input" }

    foreach ($flowKey in @("Render", "Capture")) {
        $flowPath = Join-Path $mmBase $flowKey
        if (-not (Test-Path $flowPath)) { continue }
        $direction = $flowMap[$flowKey]
        $activeItems = @()

        Get-ChildItem -Path $flowPath -ErrorAction SilentlyContinue | ForEach-Object {
            $epKey = $_
            $state = (Get-ItemProperty -Path $epKey.PSPath -Name "DeviceState" -ErrorAction SilentlyContinue).DeviceState
            # DeviceState 1 = ACTIVE (branché et activé)
            if ($state -ne 1) { return }

            $propsPath = Join-Path $epKey.PSPath "Properties"
            if (-not (Test-Path $propsPath)) { return }
            $props = Get-ItemProperty -Path $propsPath -ErrorAction SilentlyContinue
            $epDesc = $props.'{a45c254e-df1c-4efd-8020-67d146a850e0},2'
            $devName = $props.'{b3f8fa53-0004-438e-9003-51a46e139bfc},6'
            if (-not $epDesc -and -not $devName) { return }

            $fullName = if ($epDesc -and $devName) { "$epDesc ($devName)" } elseif ($epDesc) { "$epDesc" } else { "$devName" }
            $activeItems += [PSCustomObject]@{
                name = $fullName.Trim()
                device = if ($devName) { "$devName".Trim() } else { "" }
                direction = $direction
                status = "Actif"
            }
        }
        $audioList += $activeItems
    }

    # Fallback Win32_SoundDevice si MMDevices n'a renvoyé aucun périphérique
    if ($audioList.Count -eq 0) {
        Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue | ForEach-Object {
            if ($_.Name) {
                $audioList += [PSCustomObject]@{
                    name = $_.Name.Trim()
                    device = if ($_.Manufacturer) { $_.Manufacturer.Trim() } else { "" }
                    direction = "output"
                    status = if ($_.Status -eq "OK") { "Actif" } else { "$($_.Status)" }
                }
            }
        }
    }
    $res['audio_devices'] = @($audioList)
} catch {}

$res | ConvertTo-Json -Depth 4 -Compress
`

	// Écrire le script dans un fichier temporaire UTF-8 avec BOM pour éviter la limite
	// Windows de 32 767 caractères de CreateProcess (-EncodedCommand) et préserver les accents.
	tmpFile, err := os.CreateTemp("", "mapt-inv-*.ps1")
	if err != nil {
		return
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	_, _ = tmpFile.Write([]byte{0xEF, 0xBB, 0xBF})
	_, _ = tmpFile.WriteString(psScript)
	_ = tmpFile.Close()

	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", tmpPath)
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return
	}

	var parsed struct {
		WINSName          string                   `json:"wins_name"`
		OSCaption         string                   `json:"os_caption"`
		OSDisplayVersion  string                   `json:"os_display_version"`
		OSBuild           string                   `json:"os_build"`
		OSArchitecture    string                   `json:"os_architecture"`
		CurrentUser       string                   `json:"current_user"`
		CPUModel          string                   `json:"cpu_model"`
		TotalMemoryMB     int                      `json:"total_memory_mb"`
		DiskTotalGB       float64                  `json:"disk_total_gb"`
		DiskFreeGB        float64                  `json:"disk_free_gb"`
		LastBootAt        string                   `json:"last_boot_at"`
		LocalUsers        []map[string]interface{} `json:"local_users"`
		InstalledSoftware []map[string]interface{} `json:"installed_software"`
		NetworkInterfaces []map[string]interface{} `json:"network_interfaces"`
		Printers          []map[string]interface{} `json:"printers"`
		Displays          []map[string]interface{} `json:"displays"`
		DisplayMode       string                   `json:"display_mode"`
		AudioDevices      []map[string]interface{} `json:"audio_devices"`
	}

	if err := json.Unmarshal(out.Bytes(), &parsed); err == nil {
		if parsed.WINSName != "" {
			data.WINSName = parsed.WINSName
		}
		if parsed.OSCaption != "" {
			data.OSCaption = parsed.OSCaption
		}
		if parsed.OSDisplayVersion != "" {
			data.OSDisplayVersion = parsed.OSDisplayVersion
		}
		if parsed.OSBuild != "" {
			data.OSBuild = parsed.OSBuild
		}
		if parsed.OSArchitecture != "" {
			data.OSArchitecture = parsed.OSArchitecture
		}
		if parsed.CurrentUser != "" {
			data.CurrentUser = parsed.CurrentUser
		}
		if parsed.CPUModel != "" {
			data.CPUModel = parsed.CPUModel
		}
		if parsed.TotalMemoryMB > 0 {
			data.TotalMemoryMB = parsed.TotalMemoryMB
		}
		if parsed.DiskTotalGB > 0 {
			data.DiskTotalGB = parsed.DiskTotalGB
		}
		if parsed.DiskFreeGB >= 0 {
			data.DiskFreeGB = parsed.DiskFreeGB
		}
		if parsed.LastBootAt != "" {
			if t, err := time.Parse(time.RFC3339, parsed.LastBootAt); err == nil {
				data.LastBootAt = &t
			}
		}
		if len(parsed.LocalUsers) > 0 {
			data.LocalUsers = parsed.LocalUsers
		}
		if len(parsed.InstalledSoftware) > 0 {
			data.InstalledSoftware = parsed.InstalledSoftware
		}
		if len(parsed.Printers) > 0 {
			data.Printers = parsed.Printers
		}
		if len(parsed.Displays) > 0 {
			data.Displays = parsed.Displays
		}
		if parsed.DisplayMode != "" {
			data.DisplayMode = parsed.DisplayMode
		}
		if len(parsed.AudioDevices) > 0 {
			data.AudioDevices = parsed.AudioDevices
		}
		if len(parsed.NetworkInterfaces) > 0 {
			data.NetworkInterfaces = parsed.NetworkInterfaces
			// Sync sorted MACAddresses list (connected physical MACs first)
			macList := make([]string, 0)
			for _, netIface := range parsed.NetworkInterfaces {
				if m, ok := netIface["mac"].(string); ok && m != "" {
					macList = append(macList, m)
				}
			}
			if len(macList) > 0 {
				data.MACAddresses = macList
			}
		}
	}
}

// GetPrimaryIPForServer détermine l'adresse IPv4 locale utilisée pour joindre le serveur MAPT.
// Cela évite de remonter l'IP d'un tunnel VPN tiers (ex: OpenVPN) qui porte la route vers 8.8.8.8.
func GetPrimaryIPForServer(serverURL string) string {
	targets := make([]string, 0, 4)
	if serverURL != "" {
		if u, err := url.Parse(serverURL); err == nil && u.Host != "" {
			host := u.Hostname()
			port := u.Port()
			if port == "" {
				if u.Scheme == "https" {
					port = "443"
				} else {
					port = "80"
				}
			}
			if host != "" && host != "localhost" && host != "127.0.0.1" {
				targets = append(targets, net.JoinHostPort(host, port))
			}
		}
	}
	targets = append(targets, "8.8.8.8:80", "1.1.1.1:80", "9.9.9.9:80")

	for _, target := range targets {
		if conn, err := net.DialTimeout("udp", target, 800*time.Millisecond); err == nil {
			localAddr := conn.LocalAddr().(*net.UDPAddr)
			conn.Close()
			ipStr := localAddr.IP.String()
			if ipStr != "" && ipStr != "127.0.0.1" && !strings.HasPrefix(ipStr, "169.254.") {
				return ipStr
			}
		}
	}

	// Fallback: inspect network interfaces for the first non-loopback IPv4 address
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			if addrs, err := iface.Addrs(); err == nil {
				for _, addr := range addrs {
					if ipNet, ok := addr.(*net.IPNet); ok && !ipNet.IP.IsLoopback() {
						if ip4 := ipNet.IP.To4(); ip4 != nil {
							ipStr := ip4.String()
							if !strings.HasPrefix(ipStr, "169.254.") {
								return ipStr
							}
						}
					}
				}
			}
		}
	}

	return "127.0.0.1"
}

func GetPrimaryIP() string {
	return GetPrimaryIPForServer("")
}

func GetPrimaryMAC() string {
	ifaces, err := net.Interfaces()
	if err == nil {
		// 1. Passe : interface active (UP), non loopback, avec adresse MAC valide
		for _, iface := range ifaces {
			if iface.Flags&net.FlagLoopback != 0 || iface.Flags&net.FlagUp == 0 {
				continue
			}
			mac := strings.ToUpper(strings.TrimSpace(iface.HardwareAddr.String()))
			if mac != "" && mac != "00:00:00:00:00:00" {
				return mac
			}
		}
		// 2. Passe : n'importe quelle interface non loopback avec MAC
		for _, iface := range ifaces {
			if iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			mac := strings.ToUpper(strings.TrimSpace(iface.HardwareAddr.String()))
			if mac != "" && mac != "00:00:00:00:00:00" {
				return mac
			}
		}
	}
	return ""
}
