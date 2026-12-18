import React from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Icon } from '../common/Icon';

const navItems = [
  { to: '/', label: 'Tableau de bord', icon: 'dashboard' },
  { to: '/devices', label: 'Parc Machines', icon: 'desktop_windows' },
  { to: '/groups', label: 'Groupes', icon: 'workspaces' },
  { to: '/deployments', label: 'Déploiements', icon: 'deployed_code_update' },
  { to: '/packages', label: 'Packages MSI/EXE', icon: 'inventory_2' },
  { to: '/scripts', label: 'Scripts PS/Python', icon: 'terminal' },
  { to: '/audit', label: 'Journal d’Audit', icon: 'receipt_long' },
  { to: '/profiles', label: 'Profils Utilisateurs', icon: 'folder_shared' },
];

export const Sidebar: React.FC = () => {
  const { user } = useAuth();
  const isSuperAdminOrAdmin = user?.role === 'super_admin' || user?.role === 'administrator';
  const isSuperAdmin = user?.role === 'super_admin';
  const isAppStoreClient = user?.role === 'app_store_client';

  const visibleNavItems = navItems.filter((item) => {
    if (isAppStoreClient && (item.to === '/scripts' || item.to === '/profiles')) return false;
    if (item.to === '/audit' && !isSuperAdminOrAdmin) return false;
    if (item.to === '/profiles' && !isSuperAdminOrAdmin) return false;
    return true;
  });

  return (
    <aside className="w-60 bg-surface border-r border-line flex flex-col h-screen sticky top-0 shrink-0">
      {/* Brand Header */}
      <div className="h-14 flex items-center px-4 border-b border-line space-x-3">
        <div className="w-7 h-7 bg-accent text-white flex items-center justify-center font-mono font-bold text-sm tracking-tight">
          M
        </div>
        <div className="leading-tight">
          <div className="font-bold text-sm text-ink tracking-wide font-mono">MAPT</div>
          <div className="text-[10px] text-ink-muted uppercase tracking-widest font-mono">Admin Parc</div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 py-3 overflow-y-auto">
        <div className="text-[10px] font-mono font-semibold text-ink-muted uppercase tracking-widest px-4 mb-1.5">
          Gestion du Parc
        </div>
        <div className="space-y-0.5">
          {visibleNavItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `flex items-center space-x-2.5 px-4 py-2 text-[13px] border-l-2 transition-colors ${
                  isActive
                    ? 'border-accent bg-surface-alt text-ink font-semibold'
                    : 'border-transparent text-ink-secondary hover:text-ink hover:bg-surface-alt/60 font-medium'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon
                    name={item.icon}
                    size={18}
                    filled={isActive}
                    className={isActive ? 'text-accent' : 'text-ink-muted'}
                  />
                  <span className="truncate">{item.label}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>

        {isSuperAdminOrAdmin && (
          <div className="mt-5 pt-4 border-t border-line">
            <div className="text-[10px] font-mono font-semibold text-ink-muted uppercase tracking-widest px-4 mb-1.5">
              Administration
            </div>
            <div className="space-y-0.5">
              <NavLink
                to="/users"
                className={({ isActive }) =>
                  `flex items-center space-x-2.5 px-4 py-2 text-[13px] border-l-2 transition-colors ${
                    isActive
                      ? 'border-accent bg-surface-alt text-ink font-semibold'
                      : 'border-transparent text-ink-secondary hover:text-ink hover:bg-surface-alt/60 font-medium'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      name="group"
                      size={18}
                      filled={isActive}
                      className={isActive ? 'text-accent' : 'text-ink-muted'}
                    />
                    <span>Utilisateurs</span>
                  </>
                )}
              </NavLink>

              {isSuperAdmin && (
                <>
                  <NavLink
                    to="/mcp-server"
                    className={({ isActive }) =>
                      `flex items-center space-x-2.5 px-4 py-2 text-[13px] border-l-2 transition-colors ${
                        isActive
                          ? 'border-accent bg-surface-alt text-ink font-semibold'
                          : 'border-transparent text-ink-secondary hover:text-ink hover:bg-surface-alt/60 font-medium'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon
                          name="hub"
                          size={18}
                          filled={isActive}
                          className={isActive ? 'text-accent' : 'text-ink-muted'}
                        />
                        <span className="flex-1 truncate">Serveur MCP</span>
                        <span className="text-[9px] font-mono font-semibold px-1.5 py-0.5 border border-line-strong text-ink-secondary uppercase">
                          MCP
                        </span>
                      </>
                    )}
                  </NavLink>

                  <NavLink
                    to="/server-network"
                    className={({ isActive }) =>
                      `flex items-center space-x-2.5 px-4 py-2 text-[13px] border-l-2 transition-colors ${
                        isActive
                          ? 'border-accent bg-surface-alt text-ink font-semibold'
                          : 'border-transparent text-ink-secondary hover:text-ink hover:bg-surface-alt/60 font-medium'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon
                          name="settings_ethernet"
                          size={18}
                          filled={isActive}
                          className={isActive ? 'text-accent' : 'text-ink-muted'}
                        />
                        <span className="flex-1 truncate">Réseau Serveur</span>
                        <span className="text-[9px] font-mono font-semibold px-1.5 py-0.5 border border-line-strong text-ink-secondary uppercase">
                          NET
                        </span>
                      </>
                    )}
                  </NavLink>

                  <NavLink
                    to="/server-update"
                    className={({ isActive }) =>
                      `flex items-center space-x-2.5 px-4 py-2 text-[13px] border-l-2 transition-colors ${
                        isActive
                          ? 'border-accent bg-surface-alt text-ink font-semibold'
                          : 'border-transparent text-ink-secondary hover:text-ink hover:bg-surface-alt/60 font-medium'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon
                          name="system_update_alt"
                          size={18}
                          filled={isActive}
                          className={isActive ? 'text-accent' : 'text-ink-muted'}
                        />
                        <span className="flex-1 truncate">Mise à jour</span>
                        <span className="text-[9px] font-mono font-semibold px-1.5 py-0.5 border border-line-strong text-ink-secondary uppercase">
                          UPD
                        </span>
                      </>
                    )}
                  </NavLink>
                </>
              )}
            </div>
          </div>
        )}
      </nav>

      {/* Footer Info */}
      <div className="px-4 py-3 border-t border-line text-[11px] font-mono text-ink-muted">
        <div className="flex items-center space-x-2">
          <Icon name="dns" size={14} className="text-ink-muted" />
          <span>v1.0.0 · PULL</span>
        </div>
      </div>
    </aside>
  );
};
