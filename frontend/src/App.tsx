import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { supabase } from './lib/supabase';

import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './components/security/ProtectedRoute';

import PublicLayout from './components/layout/PublicLayout';
import BaseLayout from './components/layout/BaseLayout';

import LandingPage from './pages/public/LandingPage';
import TermosUso from './pages/public/TermosUso';
import PoliticaPrivacidade from './pages/public/PoliticaPrivacidade';
import Login from './pages/Login';
import Register from './pages/auth/Register';
import ForgotPassword from './pages/auth/ForgotPassword';
import ResetPassword from './pages/auth/ResetPassword';
import Unauthorized from './pages/Unauthorized';

import DashboardProdutor from './pages/produtor/DashboardProdutor';
import DashboardTecnico from './pages/tecnico/DashboardTecnico';
import DashboardGestor from './pages/gestor/DashboardGestor';
import GestorLayout from './components/layout/GestorLayout';
import GestorPropriedades from './pages/gestor/GestorPropriedades';
import GestorUsuarios from './pages/gestor/GestorUsuarios';
import GestorAuditorias from './pages/gestor/GestorAuditorias';
import GestorQuestionarios from './pages/gestor/GestorQuestionarios';
import GestorMapa from './pages/gestor/GestorMapa';
import GestorDocumentos from './pages/gestor/GestorDocumentos';
import ProfileSettings from './pages/profile/ProfileSettings';
import { ToastProvider } from './context/ToastContext';
import { SyncProvider } from './context/SyncContext';

function PasswordRecoveryRedirector() {
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    const searchParams = new URLSearchParams(location.search);

    const isRecoveryLink =
      hashParams.get('type') === 'recovery' ||
      searchParams.get('type') === 'recovery' ||
      hashParams.get('error_code') === 'otp_expired' ||
      searchParams.get('error_code') === 'otp_expired';

    if (isRecoveryLink && location.pathname !== '/redefinir-senha') {
      navigate(`/redefinir-senha${location.search}${location.hash}`, { replace: true });
    }
  }, [location.pathname, location.search, location.hash, navigate]);

  useEffect(() => {
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: string) => {
      if (event === 'PASSWORD_RECOVERY' && window.location.pathname !== '/redefinir-senha') {
        navigate('/redefinir-senha', { replace: true });
      }
    });

    return () => subscription.unsubscribe();
  }, [navigate]);

  return null;
}

function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <SyncProvider>
        <BrowserRouter>
          <PasswordRecoveryRedirector />
          <Routes>
            {/* Rotas Abertas / Públicas */}
            <Route element={<PublicLayout />}>
              <Route path="/" element={<LandingPage />} />
              <Route path="/termos" element={<TermosUso />} />
              <Route path="/privacidade" element={<PoliticaPrivacidade />} />
              <Route path="/login" element={<Login />} />
              <Route path="/cadastro" element={<Register />} />
              <Route path="/esqueci-a-senha" element={<ForgotPassword />} />
              <Route path="/redefinir-senha" element={<ResetPassword />} />
              <Route path="/unauthorized" element={<Unauthorized />} />
            </Route>

            {/* Rotas Privadas da Intranet / App */}
            <Route path="/app" element={<BaseLayout />}>
              
              {/* Perfil compartilhado */}
              <Route element={<ProtectedRoute allowedRoles={['produtor', 'tecnico', 'gestor']} />}>
                <Route path="perfil" element={<ProfileSettings />} />
              </Route>

              {/* Portal do Produtor */}
              <Route element={<ProtectedRoute allowedRoles={['produtor']} />}>
                <Route path="produtor" element={<DashboardProdutor />} />
              </Route>

              {/* Portal do Técnico */}
              <Route element={<ProtectedRoute allowedRoles={['tecnico']} />}>
                <Route path="tecnico" element={<DashboardTecnico />} />
              </Route>

              {/* Portal do Gestor */}
              <Route element={<ProtectedRoute allowedRoles={['gestor']} />}>
                <Route path="gestor" element={<GestorLayout />}>
                  <Route index element={<DashboardGestor />} />
                  <Route path="propriedades" element={<GestorPropriedades />} />
                  <Route path="auditorias" element={<GestorAuditorias />} />
                  <Route path="documentos" element={<GestorDocumentos />} />
                  <Route path="mapa" element={<GestorMapa />} />
                  <Route path="usuarios" element={<GestorUsuarios />} />
                  <Route path="questionario" element={<GestorQuestionarios />} />
                </Route>
              </Route>
              
            </Route>

            {/* Redirecionamentos de Compatibilidade (Retrocompatibilidade com URLs antigas) */}
            <Route path="/produtor/*" element={<Navigate to="/app/produtor" replace />} />
            <Route path="/tecnico/*" element={<Navigate to="/app/tecnico" replace />} />
            <Route path="/gestor/*" element={<Navigate to="/app/gestor" replace />} />
            <Route path="/perfil" element={<Navigate to="/app/perfil" replace />} />

            {/* Fallback Geral */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
        </SyncProvider>
      </AuthProvider>
    </ToastProvider>
  );
}

export default App;
