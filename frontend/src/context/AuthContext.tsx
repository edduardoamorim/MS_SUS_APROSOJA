import React, { useState, useEffect, useRef, createContext, useContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, supabaseUrl } from '../lib/supabase';

function withTimeout<T>(promise: PromiseLike<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`Timeout (${ms}ms) ao consultar ${label}`));
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

interface AuthContextType {
  session: Session | null;
  user: User | null;
  role: string | null;
  loading: boolean;
  logout: () => Promise<void>;
}

interface InitialAuthState {
  session: Session | null;
  user: User | null;
  role: string | null;
  loading: boolean;
}

function getSupabaseAuthStorageKey(url: string): string | null {
  try {
    if (!url) return null;
    const hostname = new URL(url).hostname;
    const ref = hostname.split('.')[0];
    return ref ? `sb-${ref}-auth-token` : null;
  } catch {
    return null;
  }
}

function readInitialAuthState(): InitialAuthState {
  const empty: InitialAuthState = {
    session: null,
    user: null,
    role: null,
    loading: true,
  };

  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return empty;
  }

  try {
    const storageKey = getSupabaseAuthStorageKey(supabaseUrl);
    if (!storageKey) return empty;

    const raw = localStorage.getItem(storageKey);
    if (!raw) return empty;

    const parsed = JSON.parse(raw);
    const candidateSession = parsed?.currentSession ?? parsed?.session ?? parsed;
    const candidateUser = candidateSession?.user;

    if (
      !candidateSession ||
      typeof candidateSession !== 'object' ||
      typeof candidateSession.access_token !== 'string' ||
      !candidateSession.access_token ||
      !candidateUser ||
      typeof candidateUser.id !== 'string' ||
      !candidateUser.id
    ) {
      return empty;
    }

    const cachedRole = localStorage.getItem(`ms_cached_role_${candidateUser.id}`);
    if (!cachedRole) {
      return empty;
    }

    return {
      session: candidateSession as Session,
      user: candidateUser as User,
      role: cachedRole,
      loading: false,
    };
  } catch {
    return empty;
  }
}

const AuthContext = createContext<AuthContextType>({
  session: null,
  user: null,
  role: null,
  loading: true,
  logout: async () => {},
});

export const useAuth = () => useContext(AuthContext);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [initialAuth] = useState<InitialAuthState>(() => readInitialAuthState());
  const [session, setSession] = useState<Session | null>(initialAuth.session);
  const [user, setUser] = useState<User | null>(initialAuth.user);
  const [role, setRole] = useState<string | null>(initialAuth.role);
  const [loading, setLoading] = useState<boolean>(initialAuth.loading);

  const resolvedUserIdRef = useRef<string | null>(initialAuth.user?.id ?? null);
  const resolvedRoleRef = useRef<string | null>(initialAuth.role ?? null);
  const roleRequestSeqRef = useRef(0);

  const updateResolvedRole = (userId: string | null, nextRole: string | null) => {
    resolvedUserIdRef.current = userId;
    resolvedRoleRef.current = nextRole;
    setRole(nextRole);
  };

  const clearAuthState = () => {
    setSession(null);
    setUser(null);
    updateResolvedRole(null, null);
  };

  const hasResolvedRoleForUser = (userId: string): boolean => {
    if (resolvedUserIdRef.current === userId && Boolean(resolvedRoleRef.current)) {
      return true;
    }
    try {
      return Boolean(localStorage.getItem(`ms_cached_role_${userId}`));
    } catch {
      return false;
    }
  };

  const loadUserRole = async (usr: User | null, requestSeq?: number) => {
    const isStale = () => requestSeq !== undefined && requestSeq !== roleRequestSeqRef.current;

    if (!usr) {
      if (!isStale()) updateResolvedRole(null, null);
      return;
    }

    const cachedRoleKey = `ms_cached_role_${usr.id}`;
    const localRole = localStorage.getItem(cachedRoleKey);
    if (localRole && !isStale()) {
      updateResolvedRole(usr.id, localRole);
    }

    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    if (isOnline) {
      try {
        const perfil = await withTimeout(
          (async () => {
            const { data: byId } = await supabase
              .from('perfis')
              .select('id, role, status')
              .eq('id', usr.id)
              .maybeSingle();

            if (byId) return byId as { id: string; role?: string | null; status?: string | null };

            if (usr.email) {
              const cleanEmail = usr.email.trim().toLowerCase();
              const { data: byEmail } = await supabase
                .from('perfis')
                .select('id, role, status')
                .ilike('email', cleanEmail)
                .maybeSingle();
              if (byEmail) return byEmail as { id: string; role?: string | null; status?: string | null };
            }
            return null;
          })(),
          8000,
          'perfis'
        );

        if (isStale()) return;

        if (perfil?.status === 'Inativo') {
          try {
            sessionStorage.setItem(
              'ms_auth_blocked_reason',
              'Sua conta encontra-se inativa. Entre em contato com o Gestor do programa MS Sustentável.'
            );
          } catch {}
          localStorage.removeItem(cachedRoleKey);
          localStorage.removeItem('ms_auth_fallback_session');
          localStorage.removeItem('ms_last_active_role');
          try {
            await supabase.auth.signOut();
          } catch {}
          if (!isStale()) clearAuthState();
          return;
        }

        if (perfil?.role) {
          updateResolvedRole(usr.id, perfil.role);
          localStorage.setItem(cachedRoleKey, perfil.role);
          return;
        }
      } catch (e) {
        console.warn('Erro ao consultar perfil no Supabase, usando cache escopado:', e);
      }
    }

    if (isStale()) return;

    const fallbackRole = localRole || usr.user_metadata?.role || 'produtor';
    updateResolvedRole(usr.id, fallbackRole);
    localStorage.setItem(cachedRoleKey, fallbackRole);
  };

  const logout = async () => {
    const currentUserId = user?.id;
    localStorage.removeItem('ms_auth_fallback_session');
    localStorage.removeItem('ms_last_active_role');
    if (currentUserId) {
      localStorage.removeItem(`ms_cached_role_${currentUserId}`);
    }
    try {
      await supabase.auth.signOut();
    } catch (e) {
      console.warn('Erro ao fazer logout do Supabase:', e);
    }
    clearAuthState();
    setLoading(false);
  };

  useEffect(() => {
    // Expurga chaves legadas inseguras de sessões antigas
    localStorage.removeItem('ms_auth_fallback_session');
    localStorage.removeItem('ms_last_active_role');

    let isMounted = true;

    const scheduleRoleLoad = (usr: User, showLoadingIfUnresolved: boolean) => {
      let cached: string | null = null;
      try {
        cached = localStorage.getItem(`ms_cached_role_${usr.id}`);
      } catch {}

      if (cached) {
        updateResolvedRole(usr.id, cached);
        setLoading(false);
      } else if (!hasResolvedRoleForUser(usr.id) && showLoadingIfUnresolved) {
        setLoading(true);
      }

      const seq = ++roleRequestSeqRef.current;
      // Executa fora do lock interno (navigator.locks) do GoTrueClient para evitar deadlock no Supabase JS v2
      window.setTimeout(() => {
        if (!isMounted || seq !== roleRequestSeqRef.current) return;
        loadUserRole(usr, seq).finally(() => {
          if (isMounted && seq === roleRequestSeqRef.current) {
            setLoading(false);
          }
        });
      }, 0);
    };

    withTimeout<any>(supabase.auth.getSession(), 10000, 'getSession')
      .then(({ data: { session: currentSession } }: any) => {
        if (!isMounted) return;
        if (currentSession?.user) {
          setSession(currentSession);
          setUser(currentSession.user);
          scheduleRoleLoad(currentSession.user, true);
        } else {
          roleRequestSeqRef.current++;
          clearAuthState();
          setLoading(false);
        }
      })
      .catch((err: any) => {
        console.warn('Erro ao obter sessão do Supabase:', err);
        if (!isMounted) return;
        if (!initialAuth.user) {
          clearAuthState();
        }
        setLoading(false);
      });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event: string, nextSession: any) => {
      if (!isMounted) return;
      if (nextSession?.user) {
        const showLoadingIfUnresolved =
          event !== 'INITIAL_SESSION' &&
          event !== 'TOKEN_REFRESHED' &&
          !hasResolvedRoleForUser(nextSession.user.id);

        setSession(nextSession);
        setUser(nextSession.user);
        scheduleRoleLoad(nextSession.user, showLoadingIfUnresolved);
      } else {
        roleRequestSeqRef.current++;
        clearAuthState();
        setLoading(false);
      }
    });

    return () => {
      isMounted = false;
      roleRequestSeqRef.current++;
      subscription.unsubscribe();
    };
  }, []);

  return (
    <AuthContext.Provider value={{ session, user, role, loading, logout }}>
      {children}
    </AuthContext.Provider>
  );
};
