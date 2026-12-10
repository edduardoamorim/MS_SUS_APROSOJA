import React, { useState, useEffect, createContext, useContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

interface AuthContextType {
  session: Session | null;
  user: User | null;
  role: string | null;
  loading: boolean;
  logout: () => Promise<void>;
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
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const loadUserRole = async (usr: User | null) => {
    if (!usr) {
      setRole(null);
      return;
    }

    const cachedRoleKey = `ms_cached_role_${usr.id}`;
    const localRole = localStorage.getItem(cachedRoleKey);
    if (localRole) {
      setRole(localRole);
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
          setSession(null);
          setUser(null);
          setRole(null);
          return;
        }

        if (perfil?.role) {
          setRole(perfil.role);
          localStorage.setItem(cachedRoleKey, perfil.role);
          return;
        }
      } catch (e) {
        console.warn('Erro ao consultar perfil no Supabase, usando cache escopado:', e);
      }
    }

    const fallbackRole = localRole || usr.user_metadata?.role || 'produtor';
    setRole(fallbackRole);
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
    setSession(null);
    setUser(null);
    setRole(null);
  };

  useEffect(() => {
    // Expurga chaves legadas inseguras de sessões antigas
    localStorage.removeItem('ms_auth_fallback_session');
    localStorage.removeItem('ms_last_active_role');

    let isMounted = true;

    supabase.auth.getSession().then(({ data: { session: currentSession } }: any) => {
      if (!isMounted) return;
      if (currentSession?.user) {
        setLoading(true);
        setSession(currentSession);
        setUser(currentSession.user);
        loadUserRole(currentSession.user).finally(() => {
          if (isMounted) setLoading(false);
        });
      } else {
        setSession(null);
        setUser(null);
        setRole(null);
        setLoading(false);
      }
    }).catch((err: any) => {
      console.warn('Erro ao obter sessão do Supabase:', err);
      if (!isMounted) return;
      setSession(null);
      setUser(null);
      setRole(null);
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event: any, nextSession: any) => {
      if (!isMounted) return;
      if (nextSession?.user) {
        setLoading(true);
        setSession(nextSession);
        setUser(nextSession.user);
        await loadUserRole(nextSession.user);
        if (isMounted) setLoading(false);
      } else {
        setSession(null);
        setUser(null);
        setRole(null);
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
