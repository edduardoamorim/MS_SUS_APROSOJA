import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { useNavigate, Link } from 'react-router-dom';
import {
  KeyRound,
  Loader2,
  Lock,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  Check,
  X,
} from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { hydrateAuditoriasCache, seedDefaultRTRSQuestions } from '../../services/precacheService';

type RecoveryStatus = 'verifying' | 'ready' | 'invalid';

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).{8,}$/;

function mapUpdatePasswordError(message?: string): { text: string; expired?: boolean } {
  const normalized = (message || '').toLowerCase();
  if (normalized.includes('different from the old password') || normalized.includes('same_password')) {
    return { text: 'A nova senha deve ser diferente da senha atual.' };
  }
  if (normalized.includes('weak_password') || normalized.includes('password should be')) {
    return { text: 'A senha informada é muito fraca. Cumpra todos os critérios de segurança abaixo.' };
  }
  if (normalized.includes('auth session missing') || normalized.includes('session_not_found')) {
    return {
      text: 'Sua sessão de recuperação expirou. Solicite um novo link para redefinir sua senha.',
      expired: true,
    };
  }
  return { text: message || 'Não foi possível atualizar a senha. Tente novamente.' };
}

export default function ResetPassword() {
  const navigate = useNavigate();
  const { success } = useToast();

  const [status, setStatus] = useState<RecoveryStatus>('verifying');
  const [invalidReason, setInvalidReason] = useState(
    'Este link de recuperação é inválido, expirou ou já foi utilizado.'
  );

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const passwordChecks = useMemo(
    () => [
      { label: 'Mínimo de 8 caracteres', met: password.length >= 8 },
      { label: 'Letra maiúscula (A-Z)', met: /[A-Z]/.test(password) },
      { label: 'Letra minúscula (a-z)', met: /[a-z]/.test(password) },
      { label: 'Número (0-9)', met: /\d/.test(password) },
      {
        label: 'Caractere especial (!@#$...)',
        met: /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password),
      },
    ],
    [password]
  );

  const isPasswordStrong = PASSWORD_REGEX.test(password);

  useEffect(() => {
    let active = true;

    const finalizeRecoverySession = async (userId?: string | null, email?: string | null) => {
      if (!active) return false;

      if (userId || email) {
        let perfilStatus: string | null = null;
        if (userId) {
          const { data } = await supabase
            .from('perfis')
            .select('status')
            .eq('id', userId)
            .maybeSingle();
          perfilStatus = data?.status ?? null;
        }
        if (!perfilStatus && email) {
          const { data } = await supabase
            .from('perfis')
            .select('status')
            .ilike('email', email.trim().toLowerCase())
            .maybeSingle();
          perfilStatus = data?.status ?? null;
        }

        if (perfilStatus === 'Inativo') {
          await supabase.auth.signOut().catch(() => {});
          if (active) {
            setInvalidReason(
              'Sua conta encontra-se inativa. Entre em contato com o Gestor do programa MS Sustentável.'
            );
            setStatus('invalid');
          }
          return false;
        }
      }

      try {
        if (window.location.hash || window.location.search) {
          window.history.replaceState({}, document.title, '/redefinir-senha');
        }
      } catch {}

      if (active) setStatus('ready');
      return true;
    };

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: string, nextSession: any) => {
      if (!active) return;
      if (event === 'PASSWORD_RECOVERY' && nextSession?.user) {
        finalizeRecoverySession(nextSession.user.id, nextSession.user.email);
      }
    });

    const verifyRecovery = async () => {
      try {
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const searchParams = new URLSearchParams(window.location.search);

        const urlError = hashParams.get('error') || searchParams.get('error');
        const urlErrorCode = hashParams.get('error_code') || searchParams.get('error_code');

        if (urlError || urlErrorCode) {
          if (active) {
            setInvalidReason(
              urlErrorCode === 'otp_expired'
                ? 'Este link de recuperação expirou ou já foi utilizado. Solicite um novo link para continuar.'
                : 'Link de recuperação inválido ou expirado. Solicite um novo link.'
            );
            setStatus('invalid');
          }
          return;
        }

        const tokenHash = searchParams.get('token_hash');
        const otpType = searchParams.get('type');
        const code = searchParams.get('code');
        const accessToken = hashParams.get('access_token');
        const refreshToken = hashParams.get('refresh_token');

        if (tokenHash && otpType === 'recovery') {
          const { data, error: verifyErr } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: 'recovery',
          });
          if (verifyErr || !data?.session?.user) {
            if (active) {
              setInvalidReason('Este link de recuperação expirou ou já foi utilizado. Solicite um novo link.');
              setStatus('invalid');
            }
            return;
          }
          await finalizeRecoverySession(data.session.user.id, data.session.user.email);
          return;
        }

        const { data: initialSessionData } = await supabase.auth.getSession();
        if (initialSessionData?.session?.user) {
          await finalizeRecoverySession(
            initialSessionData.session.user.id,
            initialSessionData.session.user.email
          );
          return;
        }

        if (code) {
          const { data, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
          if (exchangeErr || !data?.session?.user) {
            if (active) {
              setInvalidReason('Não foi possível validar o código de recuperação. Solicite um novo link.');
              setStatus('invalid');
            }
            return;
          }
          await finalizeRecoverySession(data.session.user.id, data.session.user.email);
          return;
        }

        if (accessToken && refreshToken) {
          const { data, error: setSessionErr } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (setSessionErr || !data?.session?.user) {
            if (active) {
              setInvalidReason('Sessão de recuperação inválida ou expirada. Solicite um novo link.');
              setStatus('invalid');
            }
            return;
          }
          await finalizeRecoverySession(data.session.user.id, data.session.user.email);
          return;
        }

        // Pequena janela para hidratação assíncrona do listener PASSWORD_RECOVERY
        await new Promise((resolve) => window.setTimeout(resolve, 450));
        if (!active) return;

        const { data: retrySessionData } = await supabase.auth.getSession();
        if (retrySessionData?.session?.user) {
          await finalizeRecoverySession(
            retrySessionData.session.user.id,
            retrySessionData.session.user.email
          );
          return;
        }

        if (active) {
          setInvalidReason(
            'Nenhuma sessão de recuperação ativa foi encontrada. Clique no link enviado ao seu e-mail ou solicite um novo link.'
          );
          setStatus('invalid');
        }
      } catch {
        if (active) {
          setInvalidReason('Não foi possível validar o link de recuperação. Solicite um novo link.');
          setStatus('invalid');
        }
      }
    };

    verifyRecovery();

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!isPasswordStrong) {
      return setError('A nova senha deve atender a todos os critérios de segurança listados.');
    }

    if (password !== confirmPassword) {
      return setError('As senhas digitadas não coincidem.');
    }

    setLoading(true);

    try {
      const { data, error: updateError } = await supabase.auth.updateUser({
        password,
      });

      if (updateError) {
        const mapped = mapUpdatePasswordError(updateError.message);
        if (mapped.expired) {
          setInvalidReason(mapped.text);
          setStatus('invalid');
        } else {
          setError(mapped.text);
        }
        setLoading(false);
        return;
      }

      const updatedUser = data?.user;
      let resolvedRole = updatedUser?.user_metadata?.role || 'produtor';

      if (updatedUser?.id) {
        const { data: byId } = await supabase
          .from('perfis')
          .select('role')
          .eq('id', updatedUser.id)
          .maybeSingle();

        if (byId?.role) {
          resolvedRole = byId.role;
        } else if (updatedUser.email) {
          const { data: byEmail } = await supabase
            .from('perfis')
            .select('role')
            .ilike('email', updatedUser.email.trim().toLowerCase())
            .maybeSingle();
          if (byEmail?.role) resolvedRole = byEmail.role;
        }

        try {
          localStorage.setItem(`ms_cached_role_${updatedUser.id}`, resolvedRole);
        } catch {}
      }

      seedDefaultRTRSQuestions().catch(() => {});
      hydrateAuditoriasCache().catch(() => {});

      success('Senha redefinida com sucesso!');

      if (resolvedRole === 'tecnico') navigate('/app/tecnico', { replace: true });
      else if (resolvedRole === 'gestor') navigate('/app/gestor', { replace: true });
      else navigate('/app/produtor', { replace: true });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : undefined;
      setError(mapUpdatePasswordError(msg).text);
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[78vh] flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center space-y-3 mb-6">
        <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-[#1B7547]/10 text-[#1B7547] shadow-2xs mx-auto">
          <KeyRound className="w-7 h-7" />
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
          Criar Nova Senha
        </h1>
        <p className="text-sm font-medium text-slate-600 max-w-sm mx-auto">
          Defina uma nova senha forte para acessar sua conta na plataforma MS Sustentável.
        </p>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 sm:px-8 rounded-3xl border border-slate-200/80 shadow-xl">
          {status === 'verifying' && (
            <div className="py-10 text-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin text-[#1B7547] mx-auto" />
              <p className="text-sm font-bold text-slate-700">Validando link de recuperação...</p>
              <p className="text-xs text-slate-500">Aguarde um instante enquanto confirmamos seu acesso.</p>
            </div>
          )}

          {status === 'invalid' && (
            <div className="text-center space-y-5">
              <div className="inline-flex items-center justify-center w-16 h-16 bg-amber-100 rounded-full mx-auto">
                <AlertTriangle className="w-8 h-8 text-amber-600" />
              </div>
              <div className="space-y-2">
                <h2 className="text-lg font-extrabold text-slate-900">Link expirado ou inválido</h2>
                <p className="text-sm text-slate-600 leading-relaxed">{invalidReason}</p>
              </div>
              <div className="space-y-2.5 pt-2">
                <Link
                  to="/esqueci-a-senha"
                  className="w-full inline-flex items-center justify-center gap-2 py-3.5 px-4 rounded-xl text-sm font-extrabold text-white bg-[#1B7547] hover:bg-[#15613a] shadow-md shadow-[#1B7547]/20 transition-all"
                >
                  <span>Solicitar Novo Link de Recuperação</span>
                </Link>
                <Link
                  to="/login"
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-sm font-bold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Voltar para o Login</span>
                </Link>
              </div>
            </div>
          )}

          {status === 'ready' && (
            <form className="space-y-5" onSubmit={handleUpdate}>
              {error && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl text-xs font-semibold text-rose-800 text-center">
                  {error}
                </div>
              )}

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="new-password" className="block text-xs font-extrabold text-slate-700 uppercase tracking-wider">
                    Nova Senha
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="new-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Mínimo 8 caracteres"
                      className="block w-full pl-10 pr-11 py-3 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1B7547] focus:border-[#1B7547] transition-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="confirm-password" className="block text-xs font-extrabold text-slate-700 uppercase tracking-wider">
                    Confirmar Nova Senha
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repita a nova senha"
                      className="block w-full pl-10 pr-11 py-3 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1B7547] focus:border-[#1B7547] transition-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
                      aria-label={showConfirmPassword ? 'Ocultar confirmação' : 'Mostrar confirmação'}
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-3.5 space-y-1.5">
                  <p className="text-[11px] font-extrabold text-slate-600 uppercase tracking-wider mb-1">
                    Critérios da Senha Segura
                  </p>
                  <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                    {passwordChecks.map((item) => (
                      <li
                        key={item.label}
                        className={`flex items-center gap-1.5 font-medium ${
                          item.met ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {item.met ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <X className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span>{item.label}</span>
                      </li>
                    ))}
                    <li
                      className={`flex items-center gap-1.5 font-medium ${
                        confirmPassword && password === confirmPassword ? 'text-emerald-700' : 'text-slate-500'
                      }`}
                    >
                      {confirmPassword && password === confirmPassword ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <X className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span>Senhas idênticas</span>
                    </li>
                  </ul>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !isPasswordStrong || password !== confirmPassword}
                className="w-full flex justify-center items-center gap-2 py-3.5 px-4 rounded-xl text-sm font-extrabold text-white bg-[#1B7547] hover:bg-[#15613a] shadow-md shadow-[#1B7547]/20 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Salvando nova senha...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Salvar Nova Senha e Acessar</span>
                  </>
                )}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
