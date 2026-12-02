import React, { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { Icon } from '../../components/common/Icon';

interface NetplanInterfaceForm {
  name: string;
  dhcp4: boolean;
  address: string;
  gateway: string;
  nameserversText: string;
  searchDomainsText: string;
  is_default_route: boolean;
  policy_routing: boolean;
}

function cidrToNetmask(cidr: string): string {
  const parts = cidr.split('/');
  if (parts.length !== 2) return '';
  const prefix = parseInt(parts[1], 10);
  if (isNaN(prefix) || prefix < 0 || prefix > 32) return '';
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return [(mask >>> 24) & 255, (mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255].join('.');
}

export const ServerNetwork: React.FC = () => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const isSuperAdmin = user?.role === 'super_admin';

  const [editorMode, setEditorMode] = useState<'structured' | 'raw'>('structured');
  const [interfaces, setInterfaces] = useState<NetplanInterfaceForm[]>([]);
  const [rawYaml, setRawYaml] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showConfirmApply, setShowConfirmApply] = useState(false);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['server-netplan'],
    queryFn: api.getNetplanConfig,
    enabled: isSuperAdmin,
  });

  useEffect(() => {
    if (!data) return;
    setRawYaml(data.raw_yaml || '');
    setInterfaces(
      (data.interfaces || []).map((i) => ({
        name: i.name,
        dhcp4: i.dhcp4,
        address: i.address || '',
        gateway: i.gateway || '',
        nameserversText: (i.nameservers || []).join(', '),
        searchDomainsText: (i.search_domains || []).join(', '),
        is_default_route: i.is_default_route,
        policy_routing: i.policy_routing,
      }))
    );
  }, [data]);

  const buildPayload = (dryRun: boolean) => {
    if (editorMode === 'raw') {
      return {
        filename: data?.filename,
        mode: 'raw' as const,
        raw_yaml: rawYaml,
        dry_run: dryRun,
      };
    }
    return {
      filename: data?.filename,
      mode: 'structured' as const,
      interfaces: interfaces.map((i) => ({
        name: i.name.trim(),
        dhcp4: i.dhcp4,
        address: i.address.trim(),
        gateway: i.gateway.trim(),
        nameservers: i.nameserversText
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        search_domains: i.searchDomainsText
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        is_default_route: i.is_default_route,
        policy_routing: i.policy_routing,
      })),
      dry_run: dryRun,
    };
  };

  const applyMutation = useMutation({
    mutationFn: (dryRun: boolean) => api.updateNetplanConfig(buildPayload(dryRun)),
    onSuccess: (res) => {
      setShowConfirmApply(false);
      setFeedback({ type: 'ok', text: res.message });
      if (res.generated_yaml) {
        setRawYaml(res.generated_yaml);
      }
      if (!res.dry_run) {
        queryClient.invalidateQueries({ queryKey: ['server-netplan'] });
      }
    },
    onError: (err: any) => {
      setShowConfirmApply(false);
      setFeedback({
        type: 'err',
        text: err.response?.data?.detail || err.message || 'Erreur lors de la mise à jour Netplan.',
      });
    },
  });

  const restoreMutation = useMutation({
    mutationFn: () => api.restoreNetplanBackup(),
    onSuccess: (res) => {
      setFeedback({ type: 'ok', text: res.message });
      queryClient.invalidateQueries({ queryKey: ['server-netplan'] });
    },
    onError: (err: any) => {
      setFeedback({
        type: 'err',
        text: err.response?.data?.detail || err.message || 'Erreur lors de la restauration.',
      });
    },
  });

  const updateIface = (idx: number, patch: Partial<NetplanInterfaceForm>) => {
    setInterfaces((prev) =>
      prev.map((item, i) => {
        if (i === idx) return { ...item, ...patch };
        if (patch.is_default_route) return { ...item, is_default_route: false };
        return item;
      })
    );
  };

  const addInterface = () => {
    const existingNames = new Set(interfaces.map((i) => i.name));
    const liveCandidate = data?.live.interfaces_live.find((l) => !existingNames.has(l.name))?.name;
    setInterfaces((prev) => [
      ...prev,
      {
        name: liveCandidate || `ens${18 + prev.length}`,
        dhcp4: false,
        address: '',
        gateway: '',
        nameserversText: '',
        searchDomainsText: '',
        is_default_route: prev.length === 0,
        policy_routing: true,
      },
    ]);
  };

  const removeInterface = (idx: number) => {
    setInterfaces((prev) => prev.filter((_, i) => i !== idx));
  };

  if (!isSuperAdmin) {
    return (
      <div className="border border-rose-500/40 bg-rose-500/10 p-6 text-sm text-rose-500 font-mono">
        Accès refusé : cette section est strictement réservée au rôle Super Administrateur.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-line">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-widest text-ink-muted">
            Administration Système · Super Admin
          </div>
          <h1 className="text-xl font-bold text-ink tracking-tight mt-0.5 flex items-center space-x-2">
            <Icon name="settings_ethernet" size={22} className="text-accent" />
            <span>Réseau Serveur (Netplan)</span>
          </h1>
          <p className="text-xs text-ink-secondary mt-1">
            Configuration des interfaces réseau de l'hôte MAPT, masques CIDR et routage par source (Policy Routing multi-VLAN).
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={() => refetch()}
            className="flex items-center space-x-1.5 border border-line-strong bg-surface hover:bg-surface-alt text-ink text-xs font-mono uppercase px-3 py-2 transition-colors"
          >
            <Icon name="refresh" size={15} />
            <span>Actualiser</span>
          </button>
          {data?.has_backup && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm('Restaurer la dernière sauvegarde Netplan (.bak) et réappliquer ?')) {
                  restoreMutation.mutate();
                }
              }}
              disabled={restoreMutation.isPending}
              className="flex items-center space-x-1.5 border border-amber-600/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-400 text-xs font-mono uppercase px-3 py-2 transition-colors disabled:opacity-50"
            >
              <Icon name="history" size={15} />
              <span>Restaurer .bak</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`border px-4 py-3 text-xs font-mono flex items-start justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
              : 'border-rose-600/40 bg-rose-500/10 text-rose-700 dark:text-rose-400'
          }`}
        >
          <div className="flex items-start space-x-2">
            <Icon name={feedback.type === 'ok' ? 'check_circle' : 'error'} size={16} className="mt-0.5" />
            <span className="whitespace-pre-wrap">{feedback.text}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="opacity-70 hover:opacity-100">
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="border border-line bg-surface p-8 text-center text-xs font-mono text-ink-muted">
          Chargement de la configuration Netplan...
        </div>
      ) : error ? (
        <div className="border border-rose-500/40 bg-rose-500/10 p-5 text-xs font-mono text-rose-500">
          Impossible de lire la configuration Netplan : {(error as any)?.response?.data?.detail || (error as Error).message}
        </div>
      ) : (
        <>
          {/* État réseau en direct */}
          <div className="border border-line bg-surface">
            <div className="flex items-center justify-between px-4 py-2.5 bg-surface-alt border-b border-line">
              <div className="flex items-center space-x-2">
                <Icon name="lan" size={16} className="text-accent" />
                <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-ink">
                  État en direct de l'hôte
                </h2>
              </div>
              <span className="text-[11px] font-mono text-ink-muted">
                Fichier : <strong className="text-ink">/etc/netplan/{data?.filename}</strong>
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-line">
              {/* Interfaces actives */}
              <div className="p-4">
                <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted font-semibold mb-2">
                  Interfaces physiques / virtuelles
                </div>
                <div className="space-y-2">
                  {(data?.live.interfaces_live || []).map((li) => (
                    <div key={li.name} className="flex items-center justify-between border border-line bg-canvas px-3 py-2 text-xs font-mono">
                      <div className="flex items-center space-x-2">
                        <span className={`w-2 h-2 ${li.status === 'UP' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                        <span className="font-bold text-ink">{li.name}</span>
                      </div>
                      <span className="text-ink-secondary">{li.addresses.join(', ') || 'Aucune IP'}</span>
                    </div>
                  ))}
                  {(data?.live.interfaces_live || []).length === 0 && (
                    <div className="text-xs font-mono text-ink-muted">
                      {data?.live.error || 'Aucune interface détectée.'}
                    </div>
                  )}
                </div>
              </div>

              {/* Routes */}
              <div className="p-4">
                <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted font-semibold mb-2">
                  Table de routage principale (ip route)
                </div>
                <pre className="text-[11px] font-mono text-ink-secondary bg-canvas border border-line p-2.5 overflow-x-auto whitespace-pre-wrap">
                  {data?.live.routes_main || '—'}
                </pre>
              </div>

              {/* Policy Rules */}
              <div className="p-4">
                <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted font-semibold mb-2">
                  Règles Policy Routing (ip rule)
                </div>
                <pre className="text-[11px] font-mono text-ink-secondary bg-canvas border border-line p-2.5 overflow-x-auto whitespace-pre-wrap">
                  {data?.live.rules || '—'}
                </pre>
              </div>
            </div>
          </div>

          {/* Éditeur Netplan */}
          <div className="border border-line bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-surface-alt border-b border-line">
              <div className="flex items-center space-x-1">
                <button
                  type="button"
                  onClick={() => setEditorMode('structured')}
                  className={`px-3 py-1.5 text-xs font-mono uppercase border transition-colors ${
                    editorMode === 'structured'
                      ? 'border-accent bg-surface text-ink font-bold'
                      : 'border-transparent text-ink-secondary hover:text-ink'
                  }`}
                >
                  Formulaire guidé
                </button>
                <button
                  type="button"
                  onClick={() => setEditorMode('raw')}
                  className={`px-3 py-1.5 text-xs font-mono uppercase border transition-colors ${
                    editorMode === 'raw'
                      ? 'border-accent bg-surface text-ink font-bold'
                      : 'border-transparent text-ink-secondary hover:text-ink'
                  }`}
                >
                  YAML Netplan brut
                </button>
              </div>

              {editorMode === 'structured' && (
                <button
                  type="button"
                  onClick={addInterface}
                  className="flex items-center space-x-1.5 border border-line-strong bg-surface hover:bg-surface-alt text-ink px-2.5 py-1 text-xs font-mono uppercase"
                >
                  <Icon name="add" size={15} className="text-accent" />
                  <span>Ajouter une interface</span>
                </button>
              )}
            </div>

            <div className="p-4 space-y-4">
              {editorMode === 'structured' ? (
                <div className="space-y-4">
                  {interfaces.map((iface, idx) => {
                    const netmask = cidrToNetmask(iface.address);
                    return (
                      <div key={idx} className="border border-line bg-canvas p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-line">
                          <div className="flex items-center space-x-2">
                            <Icon name="settings_ethernet" size={16} className="text-accent" />
                            <input
                              type="text"
                              value={iface.name}
                              onChange={(e) => updateIface(idx, { name: e.target.value })}
                              className="bg-surface border border-line-strong px-2.5 py-1 text-xs font-mono font-bold text-ink w-32 outline-none focus:border-accent"
                              placeholder="ens18"
                            />
                            <label className="flex items-center space-x-1.5 text-xs font-mono text-ink-secondary ml-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={iface.dhcp4}
                                onChange={(e) => updateIface(idx, { dhcp4: e.target.checked })}
                              />
                              <span>DHCPv4</span>
                            </label>
                          </div>

                          <div className="flex items-center space-x-3">
                            {!iface.dhcp4 && (
                              <>
                                <label className="flex items-center space-x-1.5 text-xs font-mono text-ink-secondary cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={iface.is_default_route}
                                    onChange={(e) => updateIface(idx, { is_default_route: e.target.checked })}
                                  />
                                  <span>Passerelle par défaut globale</span>
                                </label>
                                <label
                                  className="flex items-center space-x-1.5 text-xs font-mono text-ink-secondary cursor-pointer"
                                  title="Crée une table de routage dédiée pour éviter le routage asymétrique en bi-réseau"
                                >
                                  <input
                                    type="checkbox"
                                    checked={iface.policy_routing}
                                    onChange={(e) => updateIface(idx, { policy_routing: e.target.checked })}
                                  />
                                  <span>Policy Routing</span>
                                </label>
                              </>
                            )}
                            {interfaces.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeInterface(idx)}
                                className="text-ink-muted hover:text-rose-500 p-1"
                                title="Supprimer cette interface"
                              >
                                <Icon name="delete" size={16} />
                              </button>
                            )}
                          </div>
                        </div>

                        {!iface.dhcp4 && (
                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                            <div>
                              <label className="block text-[10px] font-mono uppercase text-ink-muted mb-1">
                                Adresse IP / CIDR *
                              </label>
                              <input
                                type="text"
                                value={iface.address}
                                onChange={(e) => updateIface(idx, { address: e.target.value })}
                                placeholder="10.20.14.142/25"
                                className="w-full bg-surface border border-line-strong px-2.5 py-1.5 text-xs font-mono text-ink outline-none focus:border-accent"
                              />
                              {netmask && (
                                <div className="text-[10px] font-mono text-ink-muted mt-1">
                                  Masque : {netmask}
                                </div>
                              )}
                            </div>

                            <div>
                              <label className="block text-[10px] font-mono uppercase text-ink-muted mb-1">
                                Passerelle (Gateway)
                              </label>
                              <input
                                type="text"
                                value={iface.gateway}
                                onChange={(e) => updateIface(idx, { gateway: e.target.value })}
                                placeholder="10.20.14.245"
                                className="w-full bg-surface border border-line-strong px-2.5 py-1.5 text-xs font-mono text-ink outline-none focus:border-accent"
                              />
                            </div>

                            <div>
                              <label className="block text-[10px] font-mono uppercase text-ink-muted mb-1">
                                Serveurs DNS (virgules)
                              </label>
                              <input
                                type="text"
                                value={iface.nameserversText}
                                onChange={(e) => updateIface(idx, { nameserversText: e.target.value })}
                                placeholder="192.168.224.245"
                                className="w-full bg-surface border border-line-strong px-2.5 py-1.5 text-xs font-mono text-ink outline-none focus:border-accent"
                              />
                            </div>

                            <div>
                              <label className="block text-[10px] font-mono uppercase text-ink-muted mb-1">
                                Domaines de recherche
                              </label>
                              <input
                                type="text"
                                value={iface.searchDomainsText}
                                onChange={(e) => updateIface(idx, { searchDomainsText: e.target.value })}
                                placeholder="pedago.lan"
                                className="w-full bg-surface border border-line-strong px-2.5 py-1.5 text-xs font-mono text-ink outline-none focus:border-accent"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] font-mono uppercase text-ink-muted mb-1.5">
                    Contenu YAML — /etc/netplan/{data?.filename}
                  </label>
                  <textarea
                    value={rawYaml}
                    onChange={(e) => setRawYaml(e.target.value)}
                    rows={18}
                    spellCheck={false}
                    className="w-full bg-canvas border border-line-strong p-3 text-xs font-mono text-ink outline-none focus:border-accent"
                  />
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-line">
                <div className="text-[11px] font-mono text-ink-muted flex items-center space-x-1.5">
                  <Icon name="shield" size={14} className="text-accent" />
                  <span>
                    Validation <code className="text-ink">netplan generate</code> + sauvegarde <code className="text-ink">.bak</code> automatiques avant application.
                  </span>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => applyMutation.mutate(true)}
                    disabled={applyMutation.isPending}
                    className="flex items-center space-x-1.5 border border-line-strong bg-surface hover:bg-surface-alt text-ink px-3.5 py-2 text-xs font-mono uppercase transition-colors disabled:opacity-50"
                  >
                    <Icon name="fact_check" size={16} />
                    <span>Tester la syntaxe</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowConfirmApply(true)}
                    disabled={applyMutation.isPending}
                    className="flex items-center space-x-1.5 bg-accent hover:bg-accent-hover text-white px-4 py-2 text-xs font-mono font-semibold uppercase transition-colors disabled:opacity-50"
                  >
                    <Icon name="save" size={16} />
                    <span>{applyMutation.isPending ? 'Application...' : 'Enregistrer & Appliquer'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Modale de confirmation avant netplan apply */}
      {showConfirmApply && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-surface border border-line p-5 space-y-4">
            <div className="flex items-center space-x-2 text-amber-600 dark:text-amber-400">
              <Icon name="warning" size={20} />
              <h3 className="text-sm font-mono font-bold uppercase">Confirmer netplan apply</h3>
            </div>
            <p className="text-xs text-ink-secondary leading-relaxed">
              Cette action va écrire <code className="font-mono text-ink">/etc/netplan/{data?.filename}</code>, valider avec{' '}
              <code className="font-mono text-ink">netplan generate</code> puis appliquer immédiatement la configuration réseau sur le serveur MAPT.
              Si vous modifiez l'IP sur laquelle vous êtes connecté, vous devrez recharger MAPT sur la nouvelle adresse.
            </p>
            <div className="flex justify-end space-x-2 pt-2 border-t border-line">
              <button
                type="button"
                onClick={() => setShowConfirmApply(false)}
                className="border border-line-strong px-3 py-1.5 text-xs font-mono uppercase text-ink-secondary hover:text-ink"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={() => applyMutation.mutate(false)}
                disabled={applyMutation.isPending}
                className="bg-accent hover:bg-accent-hover text-white px-4 py-1.5 text-xs font-mono font-semibold uppercase disabled:opacity-50"
              >
                {applyMutation.isPending ? 'Application...' : 'Confirmer et Appliquer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
