import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import { loginWithPassword, setApiToken } from './api';
import { setCalUnauthorizedHandler } from './calStore';
import { clearToken, loadToken, saveToken } from './storage';
import { cancelAllDeadlineNotifications } from './deadlineNotify';
import { clearDataCaches } from './dataCache';
import { clearWidgetSnapshot } from './widgetSync';

interface AuthState {
  token: string | null;
  ready: boolean;
  signIn: (password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthState>({
  token: null,
  ready: false,
  signIn: async () => {},
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const t = await loadToken();
        if (t) {
          setApiToken(t);
          setToken(t);
        }
      } catch {
        /* トークンが読めなくてもログイン画面へ進める */
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const signIn = useCallback(async (password: string) => {
    const t = await loginWithPassword(password);
    await saveToken(t);
    setApiToken(t);
    setToken(t);
  }, []);

  const signOut = useCallback(async () => {
    // Phase 45: ウィジェット／バッジ／Live Activity に残りタスクを残さない
    await clearWidgetSnapshot();
    // Phase 46: 締切リマインダーも残さない
    await cancelAllDeadlineNotifications();
    // Phase 47: 読み取りキャッシュに前回のタスクを残さない
    await clearDataCaches();
    await clearToken();
    setApiToken(null);
    setToken(null);
  }, []);

  // Phase 11: カレンダーストアの取得が 401 になったらログアウトへ寄せる
  useEffect(() => {
    setCalUnauthorizedHandler(() => {
      void signOut();
    });
    return () => setCalUnauthorizedHandler(null);
  }, [signOut]);

  return (
    <Ctx.Provider value={{ token, ready, signIn, signOut }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth(): AuthState {
  return useContext(Ctx);
}
