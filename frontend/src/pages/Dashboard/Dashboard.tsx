import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../services/api';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/common/Icon';

export const Dashboard: React.FC = () => {
  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: api.getDevices,
    refetchInterval: 10000,
  });

  const { data: deployments = [] } = useQuery({
    queryKey: ['deployments'],
    queryFn: api.getDeployments,
    refetchInterval: 10000,
  });

  const totalDevices = devices.length;
  const onlineDevices = devices.filter((d) => d.is_online).length;
  const offlineDevices = totalDevices - onlineDevices;
  const onlinePct = totalDevices > 0 ? Math.round((onlineDevices / totalDevices) * 100) : 0;

  const activeDeployments = deployments.filter(
    (d) => d.status === 'RUNNING' || d.status === 'PENDING'
  ).length;
  const totalCompleted = deployments.filter((d) => d.status === 'COMPLETED').length;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-line">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-widest text-ink-muted">
            Supervision · Temps réel
          </div>
          <h1 className="text-xl font-bold text-ink tracking-tight mt-0.5">
            Tableau de bord
          </h1>
        </div>

        <div className="flex items-center space-x-2">
          <Link
            to="/devices"
            className="flex items-center space-x-1.5 border border-line-strong bg-surface hover:bg-surface-alt text-ink text-xs font-medium px-3 py-2 transition-colors"
          >
            <Icon name="desktop_windows" size={16} className="text-ink-secondary" />
            <span>Parc Machines</span>
          </Link>
          <Link
            to="/deployments"
            className="flex items-center space-x-1.5 bg-accent hover:bg-accent-hover text-white text-xs font-semibold px-3.5 py-2 transition-colors"
          >
            <Icon name="add" size={16} />
            <span>Nouveau Déploiement</span>
          </Link>
        </div>
      </div>

      {/* KPI Strip — Grille bordée unifiée */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-line bg-surface divide-y sm:divide-y-0 sm:divide-x divide-line">
        {/* Parc Total */}
        <div className="p-4">
          <div className="flex items-center justify-between text-ink-muted">
            <span className="text-[11px] font-mono uppercase tracking-wider font-semibold">
              Parc Total
            </span>
            <Icon name="desktop_windows" size={18} className="text-ink-muted" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-3xl font-mono font-bold text-ink tabular-nums">
              {totalDevices}
            </span>
            <span className="text-xs font-mono text-ink-muted">postes</span>
          </div>
          <div className="mt-2 text-[11px] text-ink-muted font-mono">
            Enregistrés dans le parc
          </div>
        </div>

        {/* En Ligne */}
        <div className="p-4">
          <div className="flex items-center justify-between text-ink-muted">
            <span className="text-[11px] font-mono uppercase tracking-wider font-semibold">
              En Ligne
            </span>
            <Icon name="check_circle" size={18} className="text-emerald-600 dark:text-emerald-500" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-3xl font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {onlineDevices}
            </span>
            <span className="text-xs font-mono text-ink-muted tabular-nums">
              ({onlinePct}%)
            </span>
          </div>
          <div className="mt-2 text-[11px] text-ink-muted font-mono flex items-center space-x-1.5">
            <span className="w-1.5 h-1.5 bg-emerald-500 inline-block" />
            <span>Heartbeat &lt; 90s</span>
          </div>
        </div>

        {/* Hors Ligne */}
        <div className="p-4">
          <div className="flex items-center justify-between text-ink-muted">
            <span className="text-[11px] font-mono uppercase tracking-wider font-semibold">
              Hors Ligne
            </span>
            <Icon name="cancel" size={18} className="text-rose-600 dark:text-rose-500" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-3xl font-mono font-bold text-rose-700 dark:text-rose-400 tabular-nums">
              {offlineDevices}
            </span>
            <span className="text-xs font-mono text-ink-muted">inactifs</span>
          </div>
          <div className="mt-2 text-[11px] text-ink-muted font-mono">
            En attente de reconnexion
          </div>
        </div>

        {/* Déploiements Actifs */}
        <div className="p-4">
          <div className="flex items-center justify-between text-ink-muted">
            <span className="text-[11px] font-mono uppercase tracking-wider font-semibold">
              Déploiements Actifs
            </span>
            <Icon name="deployed_code_update" size={18} className="text-ink-muted" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-3xl font-mono font-bold text-ink tabular-nums">
              {activeDeployments}
            </span>
            <span className="text-xs font-mono text-ink-muted">en cours</span>
          </div>
          <div className="mt-2 text-[11px] text-ink-muted font-mono tabular-nums">
            {totalCompleted} terminé(s) au total
          </div>
        </div>
      </div>

      {/* Barre de disponibilité brute */}
      <div className="border border-line bg-surface px-4 py-3">
        <div className="flex items-center justify-between text-[11px] font-mono mb-2">
          <span className="uppercase tracking-wider text-ink-secondary font-semibold">
            Disponibilité du parc
          </span>
          <span className="text-ink tabular-nums">
            {onlineDevices} / {totalDevices} en ligne ({onlinePct}%)
          </span>
        </div>
        <div className="w-full h-2 bg-surface-alt overflow-hidden flex border border-line">
          <div
            className="h-full bg-emerald-600 dark:bg-emerald-500 transition-all duration-300"
            style={{ width: `${onlinePct}%` }}
          />
          <div
            className="h-full bg-rose-600/70 dark:bg-rose-500/50 transition-all duration-300"
            style={{ width: `${totalDevices > 0 ? 100 - onlinePct : 0}%` }}
          />
        </div>
      </div>

      {/* Deux panneaux tabulaires : Machines & Déploiements */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Machines du Parc */}
        <div className="border border-line bg-surface flex flex-col">
          <div className="flex items-center justify-between px-4 py-2.5 bg-surface-alt border-b border-line">
            <div className="flex items-center space-x-2">
              <Icon name="desktop_windows" size={16} className="text-accent" />
              <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-ink">
                Machines du Parc
              </h2>
              <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                ({totalDevices})
              </span>
            </div>
            <Link
              to="/devices"
              className="text-[11px] font-mono uppercase tracking-wider text-accent hover:underline flex items-center space-x-1"
            >
              <span>Voir tout</span>
              <Icon name="arrow_forward" size={14} />
            </Link>
          </div>

          <div className="divide-y divide-line">
            {devices.slice(0, 8).map((device) => (
              <Link
                key={device.id}
                to={`/devices/${device.id}`}
                className="flex items-center justify-between px-4 py-2.5 hover:bg-surface-alt/70 transition-colors"
              >
                <div className="flex items-center space-x-3 min-w-0">
                  <span
                    className={`w-2 h-2 shrink-0 ${
                      device.is_online ? 'bg-emerald-500' : 'bg-ink-muted/40'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-semibold text-ink truncate">
                      {device.hostname}
                    </div>
                    <div className="text-[11px] font-mono text-ink-muted truncate">
                      {device.ip_address || '127.0.0.1'} · {device.os_name || 'Windows'}
                    </div>
                  </div>
                </div>
                <span
                  className={`shrink-0 ml-3 text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 border ${
                    device.is_online
                      ? 'border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      : 'border-line-strong bg-surface-alt text-ink-muted'
                  }`}
                >
                  {device.is_online ? 'En ligne' : 'Hors ligne'}
                </span>
              </Link>
            ))}

            {devices.length === 0 && (
              <div className="py-10 px-4 text-center text-xs font-mono text-ink-muted">
                Aucune machine enregistrée. Lancez l'agent Windows pour l'enrôler.
              </div>
            )}
          </div>
        </div>

        {/* Derniers Déploiements */}
        <div className="border border-line bg-surface flex flex-col">
          <div className="flex items-center justify-between px-4 py-2.5 bg-surface-alt border-b border-line">
            <div className="flex items-center space-x-2">
              <Icon name="deployed_code_update" size={16} className="text-accent" />
              <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-ink">
                Derniers Déploiements
              </h2>
              <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                ({deployments.length})
              </span>
            </div>
            <Link
              to="/deployments"
              className="text-[11px] font-mono uppercase tracking-wider text-accent hover:underline flex items-center space-x-1"
            >
              <span>Voir tout</span>
              <Icon name="arrow_forward" size={14} />
            </Link>
          </div>

          <div className="divide-y divide-line">
            {deployments.slice(0, 8).map((dep) => {
              const statusStyle =
                dep.status === 'COMPLETED'
                  ? 'border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : dep.status === 'RUNNING'
                  ? 'border-amber-600/40 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                  : dep.status === 'CANCELLED'
                  ? 'border-rose-600/40 bg-rose-500/10 text-rose-700 dark:text-rose-400'
                  : 'border-line-strong bg-surface-alt text-ink-secondary';

              return (
                <Link
                  key={dep.id}
                  to={`/deployments/${dep.id}`}
                  className="flex items-center justify-between px-4 py-2.5 hover:bg-surface-alt/70 transition-colors"
                >
                  <div className="min-w-0 pr-3">
                    <div className="text-xs font-semibold text-ink truncate">
                      {dep.name}
                    </div>
                    <div className="text-[11px] font-mono text-ink-muted flex items-center space-x-2 mt-0.5">
                      <span className="uppercase px-1.5 py-0 border border-line bg-surface-alt text-ink-secondary text-[10px]">
                        {dep.deployment_type}
                      </span>
                      <span className="tabular-nums">{dep.total_targets} cible(s)</span>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 border ${statusStyle}`}
                  >
                    {dep.status}
                  </span>
                </Link>
              );
            })}

            {deployments.length === 0 && (
              <div className="py-10 px-4 text-center text-xs font-mono text-ink-muted">
                Aucun déploiement n'a encore été créé.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
