import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { User, Mail, Shield, Loader2, CheckCircle2, ArrowLeft, Eye, EyeOff, Phone, MapPin, Save } from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';

export default function ProfileSettings() {
  const { user, role } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');

  // Dados cadastrais editáveis
  const [nome, setNome] = useState('');
  const [telefone, setTelefone] = useState('');
  const [regiao, setRegiao] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSuccess, setProfileSuccess] = useState('');
  const [profileError, setProfileError] = useState('');

  useEffect(() => {
    if (!user?.id) return;
    setNome(user.user_metadata?.full_name || '');
    setTelefone(user.user_metadata?.phone || '');
    supabase
      .from('perfis')
      .select('nome, telefone, regiao')
      .eq('id', user.id)
      .maybeSingle()
      .then(({ data }: any) => {
        if (data) {
          if (data.nome) setNome(data.nome);
          if (data.telefone) setTelefone(data.telefone);
          if (data.regiao) setRegiao(data.regiao);
        }
      });
  }, [user?.id]);

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user?.id) return;
    const cleanNome = nome.trim();
    if (!cleanNome) {
      setProfileError('Informe seu nome completo.');
      return;
    }

    setSavingProfile(true);
    setProfileError('');
    setProfileSuccess('');

    try {
      const cleanTel = telefone.trim() || null;
      const cleanRegiao = regiao.trim() || null;
      const nowIso = new Date().toISOString();

      const { error: perfErr } = await supabase
        .from('perfis')
        .update({
          nome: cleanNome,
          telefone: cleanTel,
          regiao: cleanRegiao,
          updated_at: nowIso
        })
        .eq('id', user.id);

      if (perfErr) throw perfErr;

      try {
        await supabase.auth.updateUser({
          data: { full_name: cleanNome, phone: cleanTel || '' }
        });
      } catch {}

      if (role === 'produtor') {
        await supabase
          .from('propriedades')
          .update({ nome_produtor: cleanNome, updated_at: nowIso })
          .eq('produtor_id', user.id);
      }

      setProfileSuccess('Dados cadastrais atualizados com sucesso!');
    } catch (err: any) {
      setProfileError(err?.message || 'Não foi possível salvar os dados do perfil.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (password.length < 8) {
      return setError('A senha deve ter pelo menos 8 caracteres.');
    }
    const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).{8,}$/;
    if (!PASSWORD_REGEX.test(password)) {
      return setError('A senha deve conter pelo menos uma letra maiúscula, uma letra minúscula, um número e um caractere especial.');
    }
    
    setLoading(true);
    setError('');
    setSuccess('');

    const { error: updateError } = await supabase.auth.updateUser({
      password: password
    });

    if (updateError) {
      setError(updateError.message);
    } else {
      setSuccess('Senha atualizada com sucesso!');
      setPassword('');
    }
    setLoading(false);
  };

  if (!user) return null;

  return (
    <div className="space-y-8 max-w-4xl mx-auto">
      <PageHeader
        badgeText="Conta & Segurança"
        badgeIcon={<Shield className="w-3.5 h-3.5" />}
        title="Meu Perfil"
        subtitle="Gerencie suas informações cadastrais e credenciais de segurança."
        actions={
          <button
            onClick={() => navigate(-1)}
            className="hidden sm:flex items-center gap-2 text-xs font-extrabold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-4 py-2.5 rounded-2xl transition-all cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Voltar ao Painel
          </button>
        }
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        {/* Card 1: Informações de Perfil */}
        <div className="bg-white shadow-xs border border-slate-200/80 rounded-3xl overflow-hidden hover:shadow-md transition-shadow duration-300">
          <div className="px-6 py-5 border-b border-emerald-50 bg-gradient-to-r from-emerald-50 to-teal-50 flex items-center gap-3">
            <div className="bg-white p-2 rounded-lg shadow-sm">
              <User className="w-5 h-5 text-emerald-600" />
            </div>
            <h2 className="font-bold text-lg text-emerald-900">Dados da Conta</h2>
          </div>
          
          <div className="p-6 space-y-5">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="bg-gray-50/70 p-3.5 rounded-xl border border-gray-100">
                <dt className="text-[11px] font-semibold text-gray-500 flex items-center gap-1.5 mb-1 uppercase tracking-wider">
                  <Mail className="w-3.5 h-3.5 text-emerald-600" /> E-mail de Acesso
                </dt>
                <dd className="text-sm text-gray-900 font-semibold truncate">{user.email}</dd>
              </div>
              
              <div className="bg-emerald-50/40 p-3.5 rounded-xl border border-emerald-100/70">
                <dt className="text-[11px] font-semibold text-gray-500 flex items-center gap-1.5 mb-1 uppercase tracking-wider">
                  <Shield className="w-3.5 h-3.5 text-emerald-600" /> Nível de Acesso
                </dt>
                <dd className="mt-0.5">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-black bg-emerald-100 text-emerald-800 uppercase tracking-widest border border-emerald-200">
                    {role || 'Não definido'}
                  </span>
                </dd>
              </div>
            </dl>

            <form onSubmit={handleUpdateProfile} className="space-y-4 pt-2 border-t border-gray-100">
              {profileError && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-2.5 rounded-xl text-xs font-medium">
                  {profileError}
                </div>
              )}
              {profileSuccess && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" /> {profileSuccess}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-emerald-600" /> Nome Completo
                </label>
                <input
                  type="text"
                  required
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  placeholder="Seu nome completo"
                  className="block w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm bg-gray-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-foreground"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-emerald-600" /> Telefone / WhatsApp
                  </label>
                  <input
                    type="tel"
                    value={telefone}
                    onChange={(e) => setTelefone(e.target.value)}
                    placeholder="(67) 99999-9999"
                    className="block w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm bg-gray-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-foreground"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-emerald-600" /> Município / Região
                  </label>
                  <input
                    type="text"
                    value={regiao}
                    onChange={(e) => setRegiao(e.target.value)}
                    placeholder="Ex: Dourados, MS"
                    className="block w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm bg-gray-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-foreground"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="w-full flex justify-center items-center gap-2 py-2.5 px-4 rounded-xl shadow-sm text-sm font-bold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-70 transition-colors cursor-pointer"
              >
                {savingProfile ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>{savingProfile ? 'Salvando...' : 'Salvar Dados do Perfil'}</span>
              </button>
            </form>
          </div>
        </div>

        {/* Card 2: Segurança */}
        <div className="bg-white shadow-xs border border-slate-200/80 rounded-3xl overflow-hidden hover:shadow-md transition-shadow duration-300">
          <div className="px-6 py-5 border-b border-gray-100 bg-gray-50 flex items-center gap-3">
            <div className="bg-white p-2 rounded-lg shadow-sm">
              <Shield className="w-5 h-5 text-gray-700" />
            </div>
            <h2 className="font-bold text-lg text-gray-900">Segurança de Senha</h2>
          </div>
          
          <div className="p-6">
            <form onSubmit={handleUpdatePassword} className="space-y-5">
              {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm font-medium animate-fade-in-down">
                  {error}
                </div>
              )}
              {success && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 px-4 py-3 rounded-xl text-sm font-medium flex items-center gap-2 animate-fade-in-down">
                  <CheckCircle2 className="w-5 h-5" /> {success}
                </div>
              )}

              <div className="space-y-2">
                <label className="block text-sm font-bold text-gray-700">Definir Nova Senha</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Mínimo 8 caracteres (Maiúscula, Minúscula, Número, Símbolo)"
                    className="block w-full px-4 py-3 pr-12 border border-gray-300 rounded-xl shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all text-sm bg-gray-50 focus:bg-white text-foreground"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-gray-400 hover:text-gray-600 rounded-lg transition-colors cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="w-5 h-5" />
                    ) : (
                      <Eye className="w-5 h-5" />
                    )}
                  </button>
                </div>
                <span className="text-[10px] text-gray-500 block mt-1 leading-normal font-semibold">
                  A senha deve conter pelo menos 8 caracteres, com uma letra maiúscula, uma letra minúscula, um número e um caractere especial.
                </span>
              </div>
              
              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center items-center py-3 px-4 border border-transparent rounded-xl shadow-sm text-sm font-bold text-white bg-gray-900 hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-900 disabled:opacity-70 transition-colors"
              >
                {loading ? <Loader2 className="w-5 h-5 animate-spin mr-2" /> : null}
                {loading ? 'Atualizando...' : 'Salvar Nova Senha'}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
