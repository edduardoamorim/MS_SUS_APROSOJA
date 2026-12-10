import React, { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { Link, useSearchParams } from 'react-router-dom';
import { KeyRound, Loader2, CheckCircle2, ArrowLeft, Mail, RefreshCw, AlertCircle } from 'lucide-react';

interface RecoveryEligibility {
  exists: boolean;
  has_profile: boolean;
  active: boolean;
}

function mapRecoveryErrorMessage(message?: string): string {
  const normalized = (message || '').toLowerCase();
  if (
    normalized.includes('rate limit') ||
    normalized.includes('security purposes') ||
    normalized.includes('too many requests') ||
    normalized.includes('429')
  ) {
    return 'Muitas solicitações recentes de recuperação. Aguarde cerca de 60 segundos ou verifique sua caixa de entrada e pasta de Spam.';
  }
  if (normalized.includes('invalid email')) {
    return 'Informe um endereço de e-mail válido.';
  }
  return message || 'Não foi possível enviar o link de recuperação. Tente novamente em instantes.';
}

export default function ForgotPassword() {
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState(() => searchParams.get('email') || '');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const sendRecoveryEmail = async (targetEmail: string) => {
    const cleanEmail = targetEmail.trim().toLowerCase();
    if (!cleanEmail) {
      setError('Informe o e-mail cadastrado na plataforma.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      const { data: eligibility, error: checkError } = await supabase.rpc('check_recovery_eligibility', {
        p_email: cleanEmail,
      });

      if (!checkError && eligibility && typeof eligibility === 'object') {
        const result = eligibility as RecoveryEligibility;
        if (result.active === false) {
          setError('Esta conta encontra-se inativa. Entre em contato com o Gestor do programa MS Sustentável.');
          setLoading(false);
          return;
        }
        if (result.exists === false) {
          if (result.has_profile) {
            setError(
              'Este e-mail possui pré-cadastro, mas ainda não concluiu a criação de senha. Utilize "Cadastre-se na Plataforma" ou solicite apoio ao Gestor.'
            );
          } else {
            setError('Este e-mail não está cadastrado na plataforma. Verifique o endereço digitado.');
          }
          setLoading(false);
          return;
        }
      }

      const redirectUrl = `${window.location.origin}/redefinir-senha`;
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: redirectUrl,
      });

      if (resetError) {
        setError(mapRecoveryErrorMessage(resetError.message));
      } else {
        setEmail(cleanEmail);
        setSuccess(true);
        setCooldownSeconds(60);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : undefined;
      setError(mapRecoveryErrorMessage(msg));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendRecoveryEmail(email);
  };

  return (
    <div className="min-h-[78vh] flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center space-y-3 mb-6">
        <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-[#1B7547]/10 text-[#1B7547] shadow-2xs mx-auto">
          <KeyRound className="w-7 h-7" />
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
          Recuperar Senha
        </h1>
        <p className="text-sm font-medium text-slate-600 max-w-sm mx-auto">
          Informe seu e-mail de acesso para receber o link seguro de redefinição.
        </p>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 sm:px-8 rounded-3xl border border-slate-200/80 shadow-xl">
          {success ? (
            <div className="text-center space-y-5">
              <div className="inline-flex items-center justify-center w-16 h-16 bg-emerald-100 rounded-full mx-auto">
                <CheckCircle2 className="w-9 h-9 text-[#1B7547]" />
              </div>

              <div className="space-y-2">
                <h2 className="text-xl font-extrabold text-slate-900">Link enviado com sucesso!</h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Enviamos as instruções de redefinição para{' '}
                  <span className="font-bold text-slate-900 break-all">{email}</span>.
                </p>
                <p className="text-xs text-slate-500">
                  Verifique sua caixa de entrada e também a pasta de Spam/Lixo Eletrônico.
                </p>
              </div>

              {error && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs font-semibold text-rose-700 flex items-start gap-2 text-left">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-2.5 pt-2">
                <button
                  type="button"
                  disabled={loading || cooldownSeconds > 0}
                  onClick={() => sendRecoveryEmail(email)}
                  className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-bold text-white bg-[#1B7547] hover:bg-[#15613a] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Reenviando...</span>
                    </>
                  ) : cooldownSeconds > 0 ? (
                    <>
                      <RefreshCw className="w-4 h-4" />
                      <span>Reenviar em {cooldownSeconds}s</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw className="w-4 h-4" />
                      <span>Reenviar link de recuperação</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSuccess(false);
                    setError('');
                  }}
                  className="w-full py-2.5 px-4 rounded-xl text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Informar outro e-mail
                </button>

                <Link
                  to="/login"
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-sm font-bold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Voltar para o Login</span>
                </Link>
              </div>
            </div>
          ) : (
            <form className="space-y-5" onSubmit={handleSubmit}>
              {error && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl text-xs font-semibold text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="forgot-email" className="block text-xs font-extrabold text-slate-700 uppercase tracking-wider">
                  E-mail Cadastrado
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="forgot-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="usuario@exemplo.com.br"
                    className="block w-full pl-10 pr-4 py-3 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1B7547] focus:border-[#1B7547] transition-all"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !email.trim()}
                className="w-full flex justify-center items-center gap-2 py-3.5 px-4 rounded-xl text-sm font-extrabold text-white bg-[#1B7547] hover:bg-[#15613a] shadow-md shadow-[#1B7547]/20 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Enviando...</span>
                  </>
                ) : (
                  <span>Enviar Link de Recuperação</span>
                )}
              </button>

              <div className="pt-2 border-t border-slate-100 text-center">
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#1B7547] hover:underline"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Lembrei minha senha — Voltar ao Login</span>
                </Link>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
