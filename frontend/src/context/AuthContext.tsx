import React, { useState, useEffect, useRef, createContext, useContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, supabaseUrl } from '../lib/supabase';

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

  const loadUserRole = async (usr: User | null) => {
    if (!usr) {
      updateResolvedRole(null, null);
      return;
    }

    const cachedRoleKey = `ms_cached_role_${usr.id}`;
    const localRole = localStorage.getItem(cachedRoleKey);
    if (localRole) {
      updateResolvedRole(usr.id, localRole);
    }

    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    if (isOnline) {
      try {
        let perfil: { id: string; role?: string | null; status?: string | null } | null = null;
        const { data: byId } = await supabase
          .from('perfis')
          .select('id, role, status')
          .eq('id', usr.id)
          .maybeSingle();

        if (byId) {
          perfil = byId;
        } else if (usr.email) {
          const cleanEmail = usr.email.trim().toLowerCase();
          const { data: byEmail } = await supabase
            .from('perfis')
            .select('id, role, status')
            .ilike('email', cleanEmail)
            .maybeSingle();
          if (byEmail) perfil = byEmail;
        }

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
          clearAuthState();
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

    supabase.auth.getSession().then(({ data: { session: currentSession } }: any) => {
      if (!isMounted) return;
      if (currentSession?.user) {
        const alreadyResolved = hasResolvedRoleForUser(currentSession.user.id);
        if (!alreadyResolved) {
          setLoading(true);
        }
        setSession(currentSession);
        setUser(currentSession.user);
        loadUserRole(currentSession.user).finally(() => {
          if (isMounted) setLoading(false);
        });
      } else {
        clearAuthState();
        setLoading(false);
      }
    }).catch((err: any) => {
      console.warn('Erro ao obter sessão do Supabase:', err);
      if (!isMounted) return;
      clearAuthState();
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event: string, nextSession: any) => {
      if (!isMounted) return;
      if (nextSession?.user) {
        const skipLoading =
          event === 'INITIAL_SESSION' ||
          event === 'TOKEN_REFRESHED' ||
          hasResolvedRoleForUser(nextSession.user.id);

        if (!skipLoading) {
          setLoading(true);
        }
        setSession(nextSession);
        setUser(nextSession.user);
        try {
          await loadUserRole(nextSession.user);
        } finally {
          if (isMounted) setLoading(false);
        }
      } else {
        clearAuthState();
        if (isMounted) setLoading(false);
      }
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  return (
    <AuthContext.Provider value={{ session, user, role, loading, logout }}>
      {children}
    </AuthContext.Provider>
  );
};
