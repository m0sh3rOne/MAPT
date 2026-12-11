import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { User } from '../types';
import { api } from '../services/api';

const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const WARNING_THRESHOLD_MS = 30 * 1000;      // Avertissement 30s avant déconnexion
const LAST_ACTIVITY_KEY = 'mapt_last_activity';

interface AuthContextType {
  user: User | null;
  token: string | null;
  login: (token: string, user: User) => void;
  updateUser: (user: User) => void;
  logout: (reason?: string) => void;
  isLoading: boolean;
  inactivityWarningSeconds: number | null;
  resetInactivityTimer: () => void;
  logoutReason: string | null;
  clearLogoutReason: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(localStorage.getItem('mapt_token'));
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [inactivityWarningSeconds, setInactivityWarningSeconds] = useState<number | null>(null);
  const [logoutReason, setLogoutReason] = useState<string | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const lastThrottleRef = useRef<number>(0);

  const logout = useCallback((reason?: string) => {
    localStorage.removeItem('mapt_token');
    localStorage.removeItem(LAST_ACTIVITY_KEY);
    setToken(null);
    setUser(null);
    setInactivityWarningSeconds(null);
    setLogoutReason(reason || null);
  }, []);

  const resetInactivityTimer = useCallback(() => {
    const now = Date.now();
    lastActivityRef.current = now;
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    } catch {}
    setInactivityWarningSeconds(null);
  }, []);

  useEffect(() => {
    const initAuth = async () => {
      const savedToken = localStorage.getItem('mapt_token');
      if (savedToken) {
        const storedLast = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || '0');
        if (storedLast > 0 && Date.now() - storedLast >= INACTIVITY_TIMEOUT_MS) {
          logout("Session expirée après 5 minutes d'inactivité.");
          setIsLoading(false);
          return;
        }
        try {
          const userData = await api.getMe();
          setUser(userData);
          resetInactivityTimer();
        } catch {
          localStorage.removeItem('mapt_token');
          setToken(null);
          setUser(null);
        }
      }
      setIsLoading(false);
    };
    initAuth();
  }, [logout, resetInactivityTimer]);

  // Surveillance d'inactivité (5 minutes) synchronisée entre onglets
  useEffect(() => {
    if (!token) {
      setInactivityWarningSeconds(null);
      return;
    }

    const markActivity = () => {
      const now = Date.now();
      if (now - lastThrottleRef.current < 1000) return;
      lastThrottleRef.current = now;
      lastActivityRef.current = now;
      try {
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
      } catch {}
      setInactivityWarningSeconds(null);
    };

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === LAST_ACTIVITY_KEY && ev.newValue) {
        const ts = Number(ev.newValue);
        if (!isNaN(ts) && ts > lastActivityRef.current) {
          lastActivityRef.current = ts;
          setInactivityWarningSeconds(null);
        }
      } else if (ev.key === 'mapt_token' && !ev.newValue) {
        setToken(null);
        setUser(null);
        setInactivityWarningSeconds(null);
      }
    };

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'scroll',
      'touchstart',
      'click',
    ];
    events.forEach((evt) => window.addEventListener(evt, markActivity, { passive: true }));
    window.addEventListener('storage', onStorage);

    const interval = window.setInterval(() => {
      const storedLast = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || '0');
      const effectiveLast = Math.max(lastActivityRef.current, storedLast || 0);
      const elapsed = Date.now() - effectiveLast;
      const remaining = INACTIVITY_TIMEOUT_MS - elapsed;

      if (remaining <= 0) {
        logout("Session expirée automatiquement après 5 minutes d'inactivité.");
      } else if (remaining <= WARNING_THRESHOLD_MS) {
        setInactivityWarningSeconds(Math.ceil(remaining / 1000));
      } else {
        setInactivityWarningSeconds(null);
      }
    }, 1000);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, markActivity));
      window.removeEventListener('storage', onStorage);
      window.clearInterval(interval);
    };
  }, [token, logout]);

  const login = (newToken: string, newUser: User) => {
    localStorage.setItem('mapt_token', newToken);
    setLogoutReason(null);
    setToken(newToken);
    setUser(newUser);
    resetInactivityTimer();
  };

  const updateUser = (newUser: User) => {
    setUser(newUser);
  };

  const clearLogoutReason = () => setLogoutReason(null);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        login,
        updateUser,
        logout,
        isLoading,
        inactivityWarningSeconds,
        resetInactivityTimer,
        logoutReason,
        clearLogoutReason,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
