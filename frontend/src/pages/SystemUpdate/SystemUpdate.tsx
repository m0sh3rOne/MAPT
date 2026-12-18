import React, { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { Icon } from '../../components/common/Icon';

interface CommitInfo {
  hash?: string;
  short_hash: string;
  subject: string;
  date: string;
  author: string;
}

interface UpdateCheckData {
  ok: boolean;
  is_git_repo: boolean;
  branch?: string;
  remote_url?: string;
  local?: CommitInfo | null;
  remote?: CommitInfo | null;
  local_agent_version?: string | null;
  remote_agent_version?: string | null;
  commits_behind: number;
  update_available: boolean;
  pending_commits: CommitInfo[];
  remote_error?: string | null;
  checked_at?: string;
}

interface UpdateStatusData {
  status: 'idle' | 'running' | 'succeeded' | 'failed';
  started_at?: string | null;
  finished_at?: string | null;
  exit_code?: number | null;
  from_commit?: string | null;
  new_commit?: string | null;
  error?: string | null;
  logs: string;
}

export const SystemUpdate: React.FC = () => {
  const { user } = useAuth();

  if (user?.role !== 'super_admin') {
    return <Navigate to="/" replace />;
  }

  const [checkData, setCheckData] = useState<UpdateCheckData | null>(null);
  const [statusData, setStatusData] = useState<UpdateStatusData | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  const logEndRef = useRef<HTMLPreElement | null>(null);
  const wasRunningRef = useRef(false);

  const runCheck = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      const data = await api.checkSystemUpdate();
      setCheckData(data);
    } catch (err: any) {
      setCheckError(
        err.response?.data?.detail ||
          "Impossible de contacter le service mapt-updater sur le serveur."
      );
    } finally {
      setChecking(false);
    }
  };

  const fetchStatus = async () => {
    try {
      const st = await api.getSystemUpdateStatus();
      setReconnecting(false);
      setStatusData(st);
      if (st.status === 'running') {
        wasRunningRef.current = true;
      } else if (wasRunningRef.current && (st.status === 'succeeded' || st.status === 'failed')) {
        wasRunningRef.current = false;
        runCheck();
      }
    } catch (err: any) {
      // Pendant le redémarrage de mapt-backend / mapt-frontend (502/503/network), on reste en attente
      if (wasRunningRef.current || statusData?.status === 'running') {
        setReconnecting(true);
      }
    }
  };

  useEffect(() => {
    runCheck();
    fetchStatus();
  }, []);

  useEffect(() => {
    const isRunning = statusData?.status === 'running' || reconnecting || wasRunningRef.current;
    if (!isRunning) return;
    const id = window.setInterval(fetchStatus, 3000);
    return () => window.clearInterval(id);
  }, [statusData?.status, reconnecting]);

  useEffect(() => {
    if (logEndRef.current) {
      logEndRef.current.scrollTop = logEndRef.current.scrollHeight;
    }
  }, [statusData?.logs]);

  const handleTriggerUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    if (
      !confirm(
        "Lancer la mise à jour complète du serveur MAPT (git pull + update-server-production.sh) ?\n\n" +
          "Les conteneurs Docker seront reconstruits et redémarrés (coupure web de ~10 secondes)."
      )
    ) {
      return;
    }

    setStartError(null);
    setStarting(true);
    try {
      await api.runSystemUpdate(password);
      setPassword('');
      wasRunningRef.current = true;
      await fetchStatus();
    } catch (err: any) {
      setStartError(err.response?.data?.detail || 'Erreur lors du lancement de la mise à jour.');
    } finally {
      setStarting(false);
    }
  };

  const isRunning = statusData?.status === 'running' || reconnecting;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-line">
        <div className="flex items-start space-x-3">
          <div className="w-10 h-10 bg-accent/15 border border-accent/30 text-accent flex items-center justify-center shrink-0">
            <Icon name="system_update_alt" size={22} />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h1 className="text-xl font-bold text-ink tracking-tight">Mise à jour du Serveur MAPT</h1>
              <span className="text-[10px] font-mono font-semibold uppercase px-2 py-0.5 border border-accent/40 text-accent">
                Super Admin
              </span>
            </div>
            <p className="text-xs text-ink-muted mt-0.5">
              Compare la version installée avec GitHub (<code className="font-mono">origin/main</code>) et exécute{' '}
              <code className="font-mono">update-server-production.sh</code> via le service isolé{' '}
              <code className="font-mono">mapt-updater</code>.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            runCheck();
            fetchStatus();
          }}
          disabled={checking || isRunning}
          className="flex items-center space-x-2 px-4 py-2 bg-surface hover:bg-surface-alt border border-line-strong text-ink text-xs font-mono uppercase font-semibold transition-colors disabled:opacity-50"
        >
          <Icon name="refresh" size={16} className={checking ? 'animate-spin text-accent' : ''} />
          <span>{checking ? 'Vérification...' : 'Vérifier sur GitHub'}</span>
        </button>
      </div>

      {/* Erreur globale */}
      {checkError && (
        <div className="p-4 bg-rose-500/10 border border-rose-500/40 text-rose-500 text-xs flex items-start space-x-2.5">
          <Icon name="error" size={18} className="shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Service de mise à jour indisponible</div>
            <div className="mt-0.5">{checkError}</div>
          </div>
        </div>
      )}

      {/* Comparaison Locale vs GitHub */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Version Locale */}
        <div className="bg-surface border border-line p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-ink-muted">
              Version installée (Serveur local)
            </span>
            {checkData?.local_agent_version && (
              <span className="text-[11px] font-mono px-2 py-0.5 bg-canvas border border-line text-ink">
                Agent v{checkData.local_agent_version}
              </span>
            )}
          </div>

          {checkData?.local ? (
            <div className="space-y-1.5">
              <div className="flex items-center space-x-2">
                <span className="font-mono text-lg font-bold text-ink">{checkData.local.short_hash}</span>
                <span className="text-[11px] font-mono text-ink-muted">({checkData.branch || 'main'})</span>
              </div>
              <p className="text-xs text-ink-secondary">{checkData.local.subject}</p>
              <p className="text-[11px] font-mono text-ink-muted">
                {checkData.local.date} • {checkData.local.author}
              </p>
            </div>
          ) : (
            <p className="text-xs text-ink-muted font-mono">
              {checking ? 'Lecture du dépôt local...' : 'Aucune information Git locale disponible.'}
            </p>
          )}
        </div>

        {/* Version GitHub */}
        <div className="bg-surface border border-line p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-ink-muted">
              Version publiée (GitHub origin/main)
            </span>
            {checkData && !checkData.remote_error && (
              checkData.update_available ? (
                <span className="text-[11px] font-mono font-bold px-2 py-0.5 bg-amber-500/15 border border-amber-500/40 text-amber-500">
                  {checkData.commits_behind} mise(s) à jour disponible(s)
                </span>
              ) : (
                <span className="text-[11px] font-mono font-bold px-2 py-0.5 bg-emerald-500/15 border border-emerald-500/40 text-emerald-500">
                  Serveur à jour
                </span>
              )
            )}
          </div>

          {checkData?.remote_error ? (
            <div className="text-xs text-amber-500 font-mono">{checkData.remote_error}</div>
          ) : checkData?.remote ? (
            <div className="space-y-1.5">
              <div className="flex items-center space-x-2">
                <span className="font-mono text-lg font-bold text-accent">{checkData.remote.short_hash}</span>
                {checkData.remote_agent_version && (
                  <span className="text-[11px] font-mono px-2 py-0.5 bg-canvas border border-line text-ink-secondary">
                    Agent v{checkData.remote_agent_version}
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-secondary">{checkData.remote.subject}</p>
              <p className="text-[11px] font-mono text-ink-muted">
                {checkData.remote.date} • {checkData.remote.author}
              </p>
            </div>
          ) : (
            <p className="text-xs text-ink-muted font-mono">
              {checking ? 'Interrogation de GitHub...' : 'Cliquez sur « Vérifier sur GitHub ».'}
            </p>
          )}
        </div>
      </div>

      {/* Changelog des commits en attente */}
      {checkData?.pending_commits && checkData.pending_commits.length > 0 && (
        <div className="bg-surface border border-amber-500/40 p-5 space-y-3">
          <div className="flex items-center space-x-2 text-xs font-mono font-bold uppercase text-amber-500">
            <Icon name="new_releases" size={16} />
            <span>Nouveautés en attente ({checkData.commits_behind} commit(s))</span>
          </div>
          <div className="divide-y divide-line border border-line bg-canvas max-h-60 overflow-y-auto">
            {checkData.pending_commits.map((c) => (
              <div key={c.short_hash} className="px-3 py-2 flex items-start justify-between gap-3 text-xs">
                <div className="flex items-start space-x-2.5 min-w-0">
                  <span className="font-mono font-bold text-accent shrink-0">{c.short_hash}</span>
                  <span className="text-ink truncate">{c.subject}</span>
                </div>
                <span className="font-mono text-[11px] text-ink-muted shrink-0">
                  {c.date.slice(0, 16)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Déclenchement de la mise à jour */}
      <div className="bg-surface border border-line p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-ink flex items-center space-x-2">
              <Icon name="rocket_launch" size={18} className="text-accent" />
              <span>Exécuter la mise à jour serveur</span>
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Synchronise GitHub, recompile l'agent Windows, vérifie la sécurité hôte et redémarre les conteneurs Docker.
            </p>
          </div>
        </div>

        <form onSubmit={handleTriggerUpdate} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={isRunning || starting}
            placeholder="Confirmez votre mot de passe Super Admin..."
            required
            className="flex-1 bg-canvas border border-line-strong focus:border-accent px-3 py-2 text-xs text-ink outline-none"
          />
          <button
            type="submit"
            disabled={isRunning || starting || !password || !checkData?.is_git_repo}
            className="px-5 py-2 bg-accent hover:bg-accent-hover text-white text-xs font-mono font-bold uppercase tracking-wider transition-colors flex items-center justify-center space-x-2 disabled:opacity-50"
          >
            <Icon name={isRunning || starting ? 'sync' : 'download'} size={16} className={isRunning || starting ? 'animate-spin' : ''} />
            <span>
              {isRunning
                ? 'Mise à jour en cours...'
                : checkData?.update_available
                ? `Mettre à jour (${checkData.commits_behind})`
                : 'Forcer la mise à jour'}
            </span>
          </button>
        </form>

        {startError && (
          <div className="text-xs text-rose-500 flex items-center space-x-1.5">
            <Icon name="error" size={15} />
            <span>{startError}</span>
          </div>
        )}
      </div>

      {/* Bandeaux d'état en direct */}
      {reconnecting && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/40 text-amber-500 text-xs flex items-center space-x-2.5">
          <Icon name="sync" size={18} className="animate-spin shrink-0" />
          <span>
            Redémarrage des conteneurs Docker MAPT en cours... Reconnexion automatique dans quelques secondes.
          </span>
        </div>
      )}

      {statusData?.status === 'succeeded' && !reconnecting && (
        <div className="p-4 bg-emerald-500/10 border border-emerald-500/40 text-emerald-500 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center space-x-2.5">
            <Icon name="check_circle" size={18} className="shrink-0" />
            <span>
              Dernière mise à jour réussie
              {statusData.from_commit && statusData.new_commit
                ? ` (${statusData.from_commit} → ${statusData.new_commit})`
                : ''}
              {statusData.finished_at ? ` le ${new Date(statusData.finished_at).toLocaleString('fr-FR')}` : ''}.
            </span>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-mono text-[11px] uppercase font-bold shrink-0"
          >
            Recharger l'interface
          </button>
        </div>
      )}

      {statusData?.status === 'failed' && !reconnecting && (
        <div className="p-4 bg-rose-500/10 border border-rose-500/40 text-rose-500 text-xs flex items-center space-x-2.5">
          <Icon name="error" size={18} className="shrink-0" />
          <span>{statusData.error || 'La dernière mise à jour a échoué. Consultez les logs ci-dessous.'}</span>
        </div>
      )}

      {/* Console de logs en direct */}
      {statusData?.logs && (
        <div className="bg-surface border border-line">
          <div className="px-4 py-2.5 border-b border-line flex items-center justify-between">
            <div className="flex items-center space-x-2 text-xs font-mono font-semibold text-ink-secondary uppercase">
              <Icon name="terminal" size={15} className="text-accent" />
              <span>Journal d'exécution (/var/log/mapt-update.log)</span>
            </div>
            <span className="text-[11px] font-mono uppercase text-ink-muted">
              Statut : <strong className="text-ink">{statusData.status}</strong>
            </span>
          </div>
          <pre
            ref={logEndRef}
            className="p-4 bg-canvas text-[11px] font-mono text-ink-secondary overflow-x-auto max-h-96 overflow-y-auto whitespace-pre-wrap"
          >
            {statusData.logs}
          </pre>
        </div>
      )}
    </div>
  );
};
