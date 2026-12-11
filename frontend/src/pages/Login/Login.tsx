import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { api } from '../../services/api';
import { Icon } from '../../components/common/Icon';

export const Login: React.FC = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // État 2FA TOTP
  const [mfaStep, setMfaStep] = useState(false);
  const [mfaToken, setMfaToken] = useState('');
  const [mfaSetupRequired, setMfaSetupRequired] = useState(false);
  const [mfaQrSvg, setMfaQrSvg] = useState<string | null>(null);
  const [mfaSecret, setMfaSecret] = useState<string | null>(null);
  const [mfaIssuer, setMfaIssuer] = useState('');
  const [mfaIssuerApplied, setMfaIssuerApplied] = useState('');
  const [qrUpdating, setQrUpdating] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const qrTimerRef = useRef<number | null>(null);

  const { login, logoutReason, clearLogoutReason } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    clearLogoutReason();
    setLoading(true);

    try {
      const data = await api.login(username, password);
      if (data.requires_2fa) {
        setMfaStep(true);
        setMfaToken(data.mfa_token || '');
        setMfaSetupRequired(Boolean(data.setup_required));
        setMfaQrSvg(data.qr_svg || null);
        setMfaSecret(data.totp_secret || null);
        const defaultIssuer = data.issuer_name || `MAPT (${window.location.hostname})`;
        setMfaIssuer(defaultIssuer);
        setMfaIssuerApplied(defaultIssuer);
        setMfaCode('');
        return;
      }
      login(data.access_token || '', {
        id: data.user_id,
        username: data.username,
        email: 'admin@mapt.local',
        role: data.role,
        is_active: true,
      });
      navigate('/');
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Erreur de connexion. Vérifiez vos identifiants.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerify2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const data = await api.verify2fa(mfaToken, mfaCode);
      login(data.access_token || '', {
        id: data.user_id,
        username: data.username,
        email: 'admin@mapt.local',
        role: data.role,
        is_active: true,
      });
      navigate('/');
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Code 2FA invalide.');
    } finally {
      setLoading(false);
    }
  };

  const applyIssuerName = async (issuerValue: string) => {
    if (!mfaToken || !mfaSetupRequired) return;
    setQrUpdating(true);
    try {
      const data = await api.refresh2faQr(mfaToken, issuerValue);
      setMfaQrSvg(data.qr_svg);
      setMfaIssuerApplied(data.issuer_name);
    } catch {
      // Ignore transient errors while typing
    } finally {
      setQrUpdating(false);
    }
  };

  useEffect(() => {
    if (!mfaStep || !mfaSetupRequired || !mfaToken) return;
    if (mfaIssuer.trim() === mfaIssuerApplied.trim()) return;
    if (qrTimerRef.current) window.clearTimeout(qrTimerRef.current);
    qrTimerRef.current = window.setTimeout(() => {
      applyIssuerName(mfaIssuer);
    }, 350);
    return () => {
      if (qrTimerRef.current) window.clearTimeout(qrTimerRef.current);
    };
  }, [mfaIssuer, mfaStep, mfaSetupRequired, mfaToken]);

  const resetToPasswordStep = () => {
    setMfaStep(false);
    setMfaToken('');
    setMfaCode('');
    setMfaQrSvg(null);
    setMfaSecret(null);
    setMfaIssuer('');
    setMfaIssuerApplied('');
    setError(null);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-canvas text-ink px-4 relative">
      <button
        type="button"
        onClick={toggleTheme}
        className="absolute top-4 right-4 flex items-center space-x-1.5 border border-line bg-surface hover:bg-surface-alt text-ink-secondary hover:text-ink px-2.5 py-1.5 text-xs font-mono uppercase transition-colors"
        title={theme === 'dark' ? 'Passer en thème clair' : 'Passer en thème sombre'}
      >
        <Icon name={theme === 'dark' ? 'light_mode' : 'dark_mode'} size={15} />
        <span>{theme === 'dark' ? 'Clair' : 'Sombre'}</span>
      </button>

      <div className="w-full max-w-sm bg-surface border border-line p-7">
        <div className="flex items-center space-x-3 pb-5 mb-6 border-b border-line">
          <div className="w-10 h-10 bg-accent text-white flex items-center justify-center font-mono font-bold text-lg">
            M
          </div>
          <div>
            <h1 className="text-base font-bold text-ink tracking-wide font-mono">MAPT // CONSOLE</h1>
            <p className="text-xs text-ink-muted mt-0.5">Administration &amp; Déploiement de Parc</p>
          </div>
        </div>

        {logoutReason && !error && !mfaStep && (
          <div className="mb-5 bg-amber-500/10 border border-amber-500/40 text-amber-600 dark:text-amber-400 px-3 py-2.5 text-xs flex items-center space-x-2">
            <Icon name="schedule" size={16} />
            <span>{logoutReason}</span>
          </div>
        )}

        {error && (
          <div className="mb-5 bg-rose-500/10 border border-rose-500/40 text-rose-500 px-3 py-2.5 text-xs flex items-center space-x-2">
            <Icon name="error" size={16} />
            <span>{error}</span>
          </div>
        )}

        {!mfaStep ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-[11px] font-mono font-semibold text-ink-secondary uppercase tracking-wider mb-1.5">
                Identifiant
              </label>
              <div className="relative">
                <Icon
                  name="person"
                  size={16}
                  className="text-ink-muted absolute left-3 top-1/2 -translate-y-1/2"
                />
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  className="w-full bg-canvas border border-line-strong focus:border-accent pl-9 pr-3 py-2 text-sm text-ink outline-none transition-colors"
                  placeholder="admin"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-mono font-semibold text-ink-secondary uppercase tracking-wider mb-1.5">
                Mot de passe
              </label>
              <div className="relative">
                <Icon
                  name="lock"
                  size={16}
                  className="text-ink-muted absolute left-3 top-1/2 -translate-y-1/2"
                />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="w-full bg-canvas border border-line-strong focus:border-accent pl-9 pr-3 py-2 text-sm text-ink outline-none transition-colors"
                  placeholder="••••••••"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 bg-accent hover:bg-accent-hover text-white font-semibold py-2.5 px-4 text-sm transition-colors flex items-center justify-center space-x-2 disabled:opacity-50"
            >
              {loading ? (
                <span className="font-mono text-xs uppercase">Connexion...</span>
              ) : (
                <>
                  <Icon name="login" size={16} />
                  <span>Se connecter</span>
                </>
              )}
            </button>
          </form>
        ) : (
          <form onSubmit={handleVerify2fa} className="space-y-4">
            <div className="flex items-center space-x-2 text-xs font-mono uppercase text-accent font-semibold">
              <Icon name="verified_user" size={16} />
              <span>
                {mfaSetupRequired ? 'Activation 2FA obligatoire' : 'Vérification 2FA (TOTP)'}
              </span>
            </div>

            {mfaSetupRequired && mfaQrSvg && (
              <div className="space-y-2.5 border border-line bg-canvas p-3 text-xs text-ink-secondary">
                <p>
                  Scannez ce QR code avec votre application d'authentification (Google Authenticator,
                  FreeOTP, Bitwarden, Microsoft Authenticator) puis saisissez le code à 6 chiffres :
                </p>
                <div>
                  <label className="block text-[10px] font-mono font-semibold text-ink-muted uppercase tracking-wider mb-1">
                    Nom du serveur dans l'Authenticator
                  </label>
                  <input
                    type="text"
                    maxLength={48}
                    value={mfaIssuer}
                    onChange={(e) => setMfaIssuer(e.target.value)}
                    placeholder="ex: MAPT Lycée Georges"
                    className="w-full bg-surface border border-line-strong focus:border-accent px-2.5 py-1.5 text-xs text-ink outline-none transition-colors"
                  />
                  <div className="text-[10px] font-mono text-ink-muted mt-1 flex items-center justify-between">
                    <span className="truncate">
                      Libellé : <strong className="text-ink">{mfaIssuerApplied || mfaIssuer || 'MAPT'}:{username}</strong>
                    </span>
                    {qrUpdating && <span className="text-accent ml-2">MAJ QR...</span>}
                  </div>
                </div>
                <div
                  className={`bg-white p-2.5 flex items-center justify-center border border-line transition-opacity ${qrUpdating ? 'opacity-60' : 'opacity-100'}`}
                  dangerouslySetInnerHTML={{ __html: mfaQrSvg }}
                />
                {mfaSecret && (
                  <div className="text-[11px] font-mono text-center text-ink-muted break-all">
                    Clé manuelle : <strong className="text-ink select-all">{mfaSecret}</strong>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="block text-[11px] font-mono font-semibold text-ink-secondary uppercase tracking-wider mb-1.5">
                Code TOTP à 6 chiffres
              </label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                autoFocus
                required
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full bg-canvas border border-line-strong focus:border-accent px-3 py-2.5 text-center text-lg font-mono tracking-[0.4em] text-ink outline-none transition-colors"
                placeholder="000000"
              />
            </div>

            <button
              type="submit"
              disabled={loading || mfaCode.length < 6}
              className="w-full bg-accent hover:bg-accent-hover text-white font-semibold py-2.5 px-4 text-sm transition-colors flex items-center justify-center space-x-2 disabled:opacity-50"
            >
              <Icon name="verified_user" size={16} />
              <span>{loading ? 'Vérification...' : 'Valider le code 2FA'}</span>
            </button>

            <button
              type="button"
              onClick={resetToPasswordStep}
              className="w-full border border-line text-ink-secondary hover:text-ink py-2 text-xs font-mono uppercase transition-colors"
            >
              Retour
            </button>
          </form>
        )}

        <div className="mt-6 pt-4 border-t border-line text-center">
          <p className="text-[11px] font-mono text-ink-muted">
            &copy; {new Date().getFullYear()} Emmanuel POIRSON
          </p>
        </div>
      </div>
    </div>
  );
};
