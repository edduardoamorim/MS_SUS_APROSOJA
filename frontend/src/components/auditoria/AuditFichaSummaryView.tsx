import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Mail,
  MinusCircle,
  Phone,
  ShieldCheck,
  User,
} from 'lucide-react';
import ProducerOnboardingSummary from './ProducerOnboardingSummary';

export interface AuditFichaSummaryViewProps {
  farmName: string;
  municipioName: string;
  producerName: string;
  producerEmail: string;
  producerPhone: string;
  carCode?: string | null;
  sigefCode?: string | null;
  origemCadastro?: string;
  areaTotalHa?: number | string | null;
  areaSojaHa?: number | string | null;
  etapaName: string;
  statusLabel: string;
  formattedDate: string;
  scorePercent: number;
  answeredCount: number;
  totalQuestions?: number;
  conformesCount: number;
  naoConformesCount: number;
  naoSeAplicaCount: number;
  pendenciasCount: number;
  onboardingConcluido?: boolean | null;
  onboardingRespostas?: any;
  onboardingAlertas?: string[] | null;
}

export default function AuditFichaSummaryView({
  farmName,
  municipioName,
  producerName,
  producerEmail,
  producerPhone,
  carCode,
  sigefCode,
  origemCadastro = 'CAR',
  areaTotalHa,
  areaSojaHa,
  etapaName,
  statusLabel,
  formattedDate,
  scorePercent,
  answeredCount,
  totalQuestions = 115,
  conformesCount,
  naoConformesCount,
  naoSeAplicaCount,
  pendenciasCount,
  onboardingConcluido,
  onboardingRespostas,
  onboardingAlertas,
}: AuditFichaSummaryViewProps) {
  const hasValidPhone =
    Boolean(producerPhone) && producerPhone !== 'Não informado';

  return (
    <div className="space-y-5">
      {/* Grid de Métricas Principais */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
        <div className="bg-gradient-to-br from-emerald-50/70 to-emerald-100/30 p-4 rounded-2xl border border-emerald-200/70 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs font-bold text-emerald-800 mb-2">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#1B7547]" />
                Score RTRS
              </span>
              <span className="font-mono text-sm text-[#1B7547] font-black">
                {scorePercent}%
              </span>
            </div>
            <div className="w-full bg-emerald-200/60 h-2 rounded-full overflow-hidden mb-2">
              <div
                className="bg-[#1B7547] h-full rounded-full transition-all duration-500"
                style={{
                  width: `${Math.max(answeredCount > 0 ? 5 : 0, Math.round((answeredCount / totalQuestions) * 100))}%`,
                }}
              />
            </div>
            <p className="text-[11px] text-emerald-700 font-medium flex justify-between mb-2">
              <span>Respondidos:</span>
              <strong className="font-mono">
                {answeredCount} / {totalQuestions}
              </strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-emerald-200/60">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100/90 text-emerald-800 border border-emerald-300/80">
              <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
              <span>{conformesCount} Conf.</span>
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-red-100/90 text-red-800 border border-red-300/80">
              <AlertCircle className="w-3 h-3 text-red-600 shrink-0" />
              <span>{naoConformesCount} Não Conf.</span>
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-300/80">
              <MinusCircle className="w-3 h-3 text-slate-500 shrink-0" />
              <span>{naoSeAplicaCount} N/A</span>
            </span>
          </div>
        </div>

        <div className="bg-gradient-to-br from-amber-50/70 to-amber-100/30 p-4 rounded-2xl border border-amber-200/70 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold text-amber-900 mb-2">
            <span className="flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-[#C59B27]" />
              Ciclo & Agendamento
            </span>
            <span
              className={`text-[10px] px-2.5 py-0.5 rounded-full font-bold text-white ${
                etapaName === 'Prospecção'
                  ? 'bg-amber-600'
                  : etapaName === 'Auditoria Prévia'
                  ? 'bg-blue-600'
                  : 'bg-emerald-600'
              }`}
            >
              {etapaName}
            </span>
          </div>
          <p className="text-sm font-extrabold text-amber-950 mt-1">
            {formattedDate}
          </p>
          <p className="text-[11px] text-amber-800/80 mt-1 flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-[#C59B27]" />
            Status: <strong>{statusLabel}</strong>
          </p>
        </div>

        <div className="bg-gradient-to-br from-slate-50 to-slate-100/80 p-4 rounded-2xl border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold text-slate-800 mb-2">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              Pendências
            </span>
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                pendenciasCount > 0
                  ? 'bg-amber-100 text-amber-800 border border-amber-300'
                  : 'bg-emerald-100 text-emerald-800 border border-emerald-300'
              }`}
            >
              {pendenciasCount} ativas
            </span>
          </div>
          <p className="text-sm font-extrabold text-slate-900 mt-1">
            {pendenciasCount === 0
              ? 'Nenhuma pendência'
              : `${pendenciasCount} pendência(s)`}
          </p>
          <p className="text-[11px] text-slate-600 mt-1">
            {pendenciasCount === 0
              ? 'Imóvel em conformidade'
              : 'Requer atenção técnica'}
          </p>
        </div>
      </div>

      {/* Dados do Imóvel e Contato do Produtor */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 space-y-3 shadow-xs">
          <h4 className="text-xs font-extrabold text-slate-600 uppercase tracking-wider flex items-center gap-2 border-b border-slate-100 pb-2">
            <Building2 className="w-4 h-4 text-[#1B7547]" />
            Dados do Imóvel Rural
          </h4>

          <div className="space-y-2 text-xs">
            <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
              <span className="text-slate-500 font-medium shrink-0">
                Nome da Fazenda:
              </span>
              <span className="font-bold text-slate-900 text-right truncate">
                {farmName}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
              <span className="text-slate-500 font-medium shrink-0">
                Município / Estado:
              </span>
              <span className="font-bold text-slate-900 text-right">
                {municipioName}
              </span>
            </div>

            {origemCadastro === 'SIGEF' || sigefCode ? (
              <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                <span className="text-slate-500 font-medium shrink-0">
                  Parcela SIGEF:
                </span>
                <span
                  className="font-mono font-bold text-purple-700 text-[11px] truncate max-w-[200px]"
                  title={sigefCode || ''}
                >
                  {sigefCode || 'Cadastrado via SIGEF'}
                </span>
              </div>
            ) : origemCadastro === 'KML' ? (
              <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                <span className="text-slate-500 font-medium shrink-0">
                  Polígono KML / Desenho:
                </span>
                <span className="font-mono font-bold text-emerald-700 text-[11px]">
                  Geometria KML Vistoriada
                </span>
              </div>
            ) : (
              <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                <span className="text-slate-500 font-medium shrink-0">
                  Código CAR (SICAR):
                </span>
                <span
                  className="font-mono font-bold text-[#1B7547] text-[11px] truncate max-w-[200px]"
                  title={carCode || ''}
                >
                  {carCode || 'Não informado'}
                </span>
              </div>
            )}

            {(areaTotalHa || areaSojaHa) && (
              <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                <span className="text-slate-500 font-medium shrink-0">
                  Área Total / Soja:
                </span>
                <span className="font-bold text-slate-900 text-right">
                  {areaTotalHa ? `${areaTotalHa} ha` : '—'} /{' '}
                  {areaSojaHa ? `${areaSojaHa} ha soja` : '—'}
                </span>
              </div>
            )}

            <div className="flex justify-between py-1">
              <span className="text-slate-500 font-medium">
                Fonte dos Dados:
              </span>
              <span className="font-extrabold text-emerald-900 uppercase bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 rounded text-[10px]">
                {origemCadastro === 'SIGEF' || sigefCode
                  ? 'SIGEF (INCRA)'
                  : origemCadastro === 'KML'
                  ? 'KML / Desenho'
                  : 'CAR (SICAR)'}
              </span>
            </div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 space-y-3 shadow-xs">
          <h4 className="text-xs font-extrabold text-slate-600 uppercase tracking-wider flex items-center gap-2 border-b border-slate-100 pb-2">
            <User className="w-4 h-4 text-[#C59B27]" />
            Contato do Produtor Responsável
          </h4>

          <div className="space-y-2.5 text-xs">
            <div className="flex items-center gap-2.5 py-1">
              <User className="w-4 h-4 text-slate-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-[10px] text-slate-500">Nome Completo</p>
                <p className="font-bold text-slate-900 text-sm truncate">
                  {producerName}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 py-1 border-t border-slate-100">
              <Mail className="w-4 h-4 text-slate-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-[10px] text-slate-500">E-mail de Contato</p>
                <p className="font-semibold text-slate-800 truncate">
                  {producerEmail}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between py-1 border-t border-slate-100 gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <Phone className="w-4 h-4 text-slate-400 shrink-0" />
                <div className="min-w-0">
                  <p className="text-[10px] text-slate-500">
                    Telefone / WhatsApp
                  </p>
                  <p className="font-bold text-slate-900 truncate">
                    {producerPhone}
                  </p>
                </div>
              </div>
              {hasValidPhone && (
                <a
                  href={`https://wa.me/55${producerPhone.replace(/\D/g, '')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-[#1B7547] border border-emerald-200 rounded-xl text-[10px] font-extrabold transition-all shrink-0"
                >
                  WhatsApp
                </a>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Diagnóstico Inicial do Associado */}
      <ProducerOnboardingSummary
        onboardingConcluido={onboardingConcluido}
        onboardingRespostas={onboardingRespostas}
        onboardingAlertas={onboardingAlertas}
        producerName={producerName}
      />
    </div>
  );
}
