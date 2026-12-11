import React from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Navbar } from './Navbar';
import { useAuth } from '../../context/AuthContext';
import { Icon } from '../common/Icon';

export const Layout: React.FC = () => {
  const { inactivityWarningSeconds, resetInactivityTimer } = useAuth();

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <Navbar />
        {inactivityWarningSeconds !== null && (
          <div className="bg-amber-500/15 border-b border-amber-500/40 px-5 py-2 flex items-center justify-between gap-3 text-xs font-mono text-amber-600 dark:text-amber-400">
            <div className="flex items-center space-x-2">
              <Icon name="schedule" size={16} />
              <span>
                Inactivité détectée — déconnexion automatique dans{' '}
                <strong className="tabular-nums">{inactivityWarningSeconds}s</strong>.
              </span>
            </div>
            <button
              type="button"
              onClick={resetInactivityTimer}
              className="border border-amber-500/60 bg-surface hover:bg-surface-alt text-ink px-2.5 py-1 text-[11px] font-mono uppercase font-semibold transition-colors"
            >
              Rester connecté
            </button>
          </div>
        )}
        <main className="flex-1 p-5 lg:p-6 overflow-y-auto max-w-[1600px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
