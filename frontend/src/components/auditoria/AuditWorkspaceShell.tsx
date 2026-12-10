import React from 'react';
import { createPortal } from 'react-dom';
import {
  Award,
  Building2,
  ClipboardList,
  Clock,
  MapPin,
  X,
} from 'lucide-react';
import ExportarPdfButton from '../ui/ExportarPdfButton';

export type AuditWorkspaceTabId = 'resumo' | 'criterios' | 'ficha';

export interface AuditWorkspaceShellProps {
  contextLabel: string;
  propriedadeNome: string;
  municipio?: string | null;
  produtorNome?: string | null;
  ultimaAlteracaoLabel?: string | null;
  etapa?: string | null;
  status?: string | null;
  auditoriaId?: string | null;
  propriedadeId?: string | null;
  activeTab: AuditWorkspaceTabId;
  onTabChange: (tab: AuditWorkspaceTabId) => void;
  scorePercent: number;
  answeredCount: number;
  totalCount?: number;
  onboardingAlertsCount?: number;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

function formatEtapaPill(etapa?: string | null): { label: string; className: string } | null {
  if (!etapa) return null;
  if (etapa === 'Prospecção') {
    return {
      label: '1. Prospecção',
      className: 'bg-amber-400/20 text-amber-100 border-amber-300/40',
    };
  }
  if (etapa === 'Auditoria Prévia') {
    return {
      label: '2. Auditoria Prévia',
      className: 'bg-blue-400/20 text-blue-100 border-blue-300/40',
    };
  }
  return {
    label: '3. Auditoria Oficial',
    className: 'bg-emerald-400/20 text-emerald-100 border-emerald-300/40',
  };
}

function getStatusPillClass(status?: string | null): string {
  if (status === 'Certificada') {
    return 'bg-emerald-400 text-emerald-950 border-emerald-300';
  }
  if (status === 'Aguardando Aprovação' || status === 'Em Análise') {
    return 'bg-amber-400 text-amber-950 border-amber-300';
  }
  return 'bg-white/15 text-white border-white/20';
}

export default function AuditWorkspaceShell({
  contextLabel,
  propriedadeNome,
  municipio,
  produtorNome,
  ultimaAlteracaoLabel,
  etapa,
  status,
  auditoriaId,
  propriedadeId,
  activeTab,
  onTabChange,
  scorePercent,
  answeredCount,
  totalCount = 115,
  onboardingAlertsCount = 0,
  onClose,
  children,
  footer,
}: AuditWorkspaceShellProps) {
  const etapaPill = formatEtapaPill(etapa);
  const statusDisplay =
    status === 'Certificada'
      ? 'Certificada RTRS'
      : status === 'Aguardando Aprovação' || status === 'Em Análise'
      ? 'Aguardando Aprovação'
      : status;

  return createPortal(
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex justify-center items-center p-0 sm:p-4 overflow-y-auto animate-fadeIn">
      <div className="bg-slate-50 w-full max-w-4xl h-full sm:h-auto sm:max-h-[92vh] rounded-none sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden border-0 sm:border sm:border-slate-200/80">
        {/* Cabeçalho Institucional Único */}
        <div className="relative bg-gradient-to-r from-[#1B7547] via-[#16633b] to-[#0f4d2c] text-white px-4 py-3 sm:px-6 sm:py-4 flex items-center justify-between gap-3 shrink-0 shadow-sm overflow-hidden">
          <div className="absolute right-0 top-0 bottom-0 w-1/3 bg-white/5 skew-x-12 transform origin-top-right pointer-events-none" />

          <div className="min-w-0 flex-1 pr-2 relative z-10">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <span className="text-[9px] sm:text-[10px] font-extrabold tracking-wider text-emerald-100 uppercase bg-white/15 px-2.5 py-0.5 rounded-full border border-white/20">
                {contextLabel}
              </span>
              {etapaPill && (
                <span
                  className={`text-[9px] sm:text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${etapaPill.className}`}
                >
                  {etapaPill.label}
                </span>
              )}
              {statusDisplay && (
                <span
                  className={`inline-flex items-center gap-1 text-[9px] sm:text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full border ${getStatusPillClass(status)}`}
                >
                  {(status === 'Aguardando Aprovação' || status === 'Em Análise') && (
                    <Clock className="w-2.5 h-2.5 shrink-0" />
                  )}
                  <span>{statusDisplay}</span>
                </span>
              )}
            </div>

            <h2
              className="text-base sm:text-xl font-black text-white mt-1 leading-tight truncate"
              title={propriedadeNome}
            >
              {propriedadeNome}
            </h2>

            {(municipio || produtorNome || ultimaAlteracaoLabel) && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-emerald-100/90 mt-1 font-medium">
                {municipio && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-[#C59B27] shrink-0" />
                    <span className="truncate max-w-[160px] sm:max-w-none">{municipio}</span>
                  </span>
                )}
                {produtorNome && (
                  <span className="truncate max-w-[190px] sm:max-w-none">
                    {municipio ? '• ' : ''}Produtor: <strong className="text-white">{produtorNome}</strong>
                  </span>
                )}
                {ultimaAlteracaoLabel && (
                  <span className="hidden sm:inline-flex items-center gap-1 text-emerald-100/80">
                    <span>•</span>
                    <Clock className="w-3 h-3 text-[#C59B27] shrink-0" />
                    <span>{ultimaAlteracaoLabel}</span>
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 relative z-10">
            <ExportarPdfButton
              auditoriaId={auditoriaId || undefined}
              propriedadeId={propriedadeId || undefined}
              propriedadeNome={propriedadeNome}
              status={status || undefined}
              variant="header"
            />
            <button
              id="btn-fechar-x"
              type="button"
              onClick={onClose}
              aria-label="Fechar Central da Fazenda"
              title="Fechar Central da Fazenda"
              className="p-1.5 sm:p-2 hover:bg-white/15 rounded-full transition-colors text-emerald-100 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-5 h-5 sm:w-6 sm:h-6" />
            </button>
          </div>
        </div>

        {/* Barra de 3 Abas Superiores Única */}
        <div className="bg-white border-b border-slate-200 px-2.5 sm:px-6 py-2 shrink-0 grid grid-cols-3 gap-1.5 sm:gap-2.5 shadow-2xs">
          <button
            type="button"
            onClick={() => onTabChange('resumo')}
            className={`px-2 py-2 sm:px-3.5 sm:py-2.5 rounded-xl font-extrabold text-[10px] sm:text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${
              activeTab === 'resumo'
                ? 'bg-[#1B7547] text-white border-[#1B7547] shadow-sm ring-2 ring-[#1B7547]/20'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Award
              className={`w-3.5 h-3.5 shrink-0 ${
                activeTab === 'resumo' ? 'text-[#C59B27]' : 'text-amber-600'
              }`}
            />
            <span className="truncate">Panorama & Score</span>
            <span
              className={`inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-mono font-black ${
                activeTab === 'resumo'
                  ? 'bg-white/20 text-white'
                  : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {scorePercent}%
            </span>
          </button>

          <button
            type="button"
            onClick={() => onTabChange('criterios')}
            className={`px-2 py-2 sm:px-3.5 sm:py-2.5 rounded-xl font-extrabold text-[10px] sm:text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${
              activeTab === 'criterios'
                ? 'bg-[#1B7547] text-white border-[#1B7547] shadow-sm ring-2 ring-[#1B7547]/20'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <ClipboardList
              className={`w-3.5 h-3.5 shrink-0 ${
                activeTab === 'criterios' ? 'text-emerald-200' : 'text-emerald-700'
              }`}
            />
            <span className="truncate">Critérios RTRS</span>
            <span
              className={`inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-mono font-black ${
                activeTab === 'criterios'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 text-slate-700'
              }`}
            >
              {answeredCount}/{totalCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onTabChange('ficha')}
            className={`px-2 py-2 sm:px-3.5 sm:py-2.5 rounded-xl font-extrabold text-[10px] sm:text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${
              activeTab === 'ficha'
                ? 'bg-[#1B7547] text-white border-[#1B7547] shadow-sm ring-2 ring-[#1B7547]/20'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Building2
              className={`w-3.5 h-3.5 shrink-0 ${
                activeTab === 'ficha' ? 'text-emerald-200' : 'text-slate-600'
              }`}
            />
            <span className="truncate">Ficha & Diagnóstico</span>
            {onboardingAlertsCount > 0 && (
              <span
                className={`inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  activeTab === 'ficha'
                    ? 'bg-amber-400 text-amber-950'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {onboardingAlertsCount}
              </span>
            )}
          </button>
        </div>

        {/* Corpo Principal */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{children}</div>

        {/* Rodapé Opcional */}
        {footer}
      </div>
    </div>,
    document.body
  );
}
