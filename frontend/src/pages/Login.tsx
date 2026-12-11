import React, { useState, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { ShieldCheck, Loader2, Eye, EyeOff } from 'lucide-react';
import { hydrateAuditoriasCache, seedDefaultRTRSQuestions } from '../services/precacheService';

export default function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState(() => searchParams.get('email') || '');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    try {
      const blockedReason = sessionStorage.getItem('ms_auth_blocked_reason');
      if (blockedReason) {
        setError(blockedReason);
        sessionStorage.removeItem('ms_auth_blocked_reason');
      }
    } catch {}
  }, []);

  const redirectByRole = (role: string) => {
    // Hidratação proativa não-bloqueante no login para garantir modo offline infalível
    seedDefaultRTRSQuestions().catch(() => {});
    hydrateAuditoriasCache().catch(() => {});

    if (role === 'produtor') navigate('/app/produtor');
    else if (role === 'tecnico') navigate('/app/tecnico');
    else if (role === 'gestor') navigate('/app/gestor');
    else navigate('/app/produtor');
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setError('Informe seu e-mail e sua senha para acessar.');
      return;
    }

    setLoading(true);
    try {
      const { data, error: authErr } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (authErr || !data?.user) {
        setError('E-mail ou senha inválidos. Por favor, verifique os dados digitados.');
        setLoading(false);
        return;
      }

      let perfil: { id: string; role?: string | null; status?: string | null } | null = null;
      try {
        perfil = await Promise.race([
          (async () => {
            const { data: byId } = await supabase
              .from('perfis')
              .select('id, role, status')
              .eq('id', data.user.id)
              .maybeSingle();

            if (byId) return byId as { id: string; role?: string | null; status?: string | null };

            const { data: byEmail } = await supabase
              .from('perfis')
              .select('id, role, status')
              .ilike('email', cleanEmail)
              .maybeSingle();
            return (byEmail as { id: string; role?: string | null; status?: string | null }) || null;
          })(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
        ]);
      } catch (perfilErr) {
        console.warn('Aviso ao consultar perfil no login:', perfilErr);
      }

      if (perfil?.status === 'Inativo') {
        await supabase.auth.signOut().catch(() => {});
        setError('Sua conta encontra-se inativa. Entre em contato com o Gestor do programa MS Sustentável.');
        setLoading(false);
        return;
      }

      const resolvedRole = perfil?.role || data.user.user_metadata?.role || 'produtor';

      if (resolvedRole === 'produtor') {
        try {
          await Promise.race([
            supabase.rpc('reconciliar_perfil_produtor', {
              p_auth_id: data.user.id,
              p_email: cleanEmail,
              p_role: 'produtor'
            }),
            new Promise((resolve) => setTimeout(resolve, 5000)),
          ]);
        } catch (recErr) {
          console.warn('Aviso ao reconciliar perfil do produtor no login:', recErr);
        }
      }

      try {
        localStorage.setItem(`ms_cached_role_${data.user.id}`, resolvedRole);
      } catch {}

      redirectByRole(resolvedRole);
    } catch (err) {
      console.error('Erro inesperado no login:', err);
      setError('Não foi possível autenticar no momento. Verifique sua conexão e tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[78vh] flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center space-y-3 mb-6">
        <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-[#1B7547]/10 text-[#1B7547] shadow-2xs mx-auto">
          <ShieldCheck className="w-7 h-7" />
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
          Acesse sua Conta
        </h1>
        <p className="text-sm font-medium text-slate-600 max-w-sm mx-auto">
          Entre com suas credenciais para acessar o painel MS Sustentável.
        </p>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 sm:px-8 rounded-3xl border border-slate-200/80 shadow-xl animate-zoom-in">
          <form className="space-y-5" onSubmit={handleLogin}>
            {error && (
              <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-xs sm:text-sm text-center font-semibold">
                {error}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-slate-700">
                E-mail
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nome@aprosojams.org.br"
                className="block w-full px-3.5 py-2.5 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1B7547] transition-all"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-slate-700">
                  Senha
                </label>
                <Link
                  to={`/esqueci-a-senha${email.trim() ? `?email=${encodeURIComponent(email.trim())}` : ''}`}
                  className="text-xs font-extrabold text-[#1B7547] hover:underline"
                >
                  Esqueceu a senha?
                </Link>
              </div>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Digite sua senha"
                  className="block w-full px-3.5 py-2.5 pr-10 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1B7547] transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-lg transition-colors cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="w-4.5 h-4.5" />
                  ) : (
                    <Eye className="w-4.5 h-4.5" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[44px] flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl shadow-md shadow-[#1B7547]/20 text-sm font-extrabold text-white bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#1B7547] disabled:opacity-70 transition-all cursor-pointer"
            >
              {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Entrar'}
            </button>
          </form>

          <div className="mt-6">
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200" />
              </div>
              <div className="relative flex justify-center text-xs font-semibold">
                <span className="px-3 bg-white text-slate-500">Novo por aqui?</span>
              </div>
            </div>

            <div className="mt-5">
              <Link
                to="/cadastro"
                className="w-full min-h-[42px] flex items-center justify-center py-2.5 px-4 border border-slate-200 rounded-xl shadow-2xs text-xs sm:text-sm font-bold text-slate-700 bg-white hover:bg-slate-50 transition-colors"
              >
                Cadastre-se na Plataforma
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
