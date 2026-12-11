import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

interface ProtectedRouteProps {
  allowedRoles: string[];
}

export default function ProtectedRoute({ allowedRoles }: ProtectedRouteProps) {
  const { user, role, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50" role="status" aria-busy="true" aria-label="Carregando">
        <div className="h-16 bg-white border-b border-slate-200/80 px-4 sm:px-6 flex items-center justify-between">
          <div className="h-7 w-40 rounded-md bg-slate-200/70 animate-pulse" />
          <div className="h-8 w-28 rounded-full bg-slate-200/70 animate-pulse" />
        </div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
          <div className="h-6 w-48 rounded-md bg-slate-200/70 animate-pulse" />
          <div className="bg-white rounded-xl border border-slate-200/80 p-6 space-y-4 shadow-sm">
            <div className="h-5 w-1/3 rounded bg-slate-200/70 animate-pulse" />
            <div className="h-4 w-2/3 rounded bg-slate-100 animate-pulse" />
            <div className="h-32 w-full rounded-lg bg-slate-100 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  // Se não houver usuário autenticado no AuthContext
  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // Se estiver logado mas a role não tiver permissão para a rota
  if (!role || !allowedRoles.includes(role)) {
    return <Navigate to="/unauthorized" replace />;
  }

  // Se tudo certo, renderiza o componente filho
  return <Outlet />;
}
