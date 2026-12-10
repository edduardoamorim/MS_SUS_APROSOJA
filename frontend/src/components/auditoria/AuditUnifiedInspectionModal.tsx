import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Award,
  CheckCircle2,
  ClipboardList,
  Loader2,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { db } from '../../lib/offlineDb';
import { consolidateAuditCriterios } from '../../lib/rtrsScoreUtils';
import { normalizePerguntaId } from '../../constants/rtrsMapping';
import { resolveFarmEtapa } from '../../lib/etapaUtils';
import { resolveMunicipioFromCarOrName } from '../../lib/geoUtils';
import { formatUltimaAlteracao } from '../../lib/dateUtils';
import PanoramaScoreRTRS, { type PanoramaCriterioItem } from './PanoramaScoreRTRS';
import AuditWorkspaceShell, { type AuditWorkspaceTabId } from './AuditWorkspaceShell';
import AuditReadOnlyCriteriosList from './AuditReadOnlyCriteriosList';
import AuditFichaSummaryView from './AuditFichaSummaryView';
import EvidencePreviewModal from '../ui/EvidencePreviewModal';

const SUGESTOES_REPROVACAO = [
  'Faltam evidências fotográficas nos critérios obrigatórios',
  'Necessário plano de adequação detalhado para as Não Conformidades',
  'Revisar enquadramento de critérios marcados como N/A',
];

const MOCK_CRITERIOS_FALLBACK: PanoramaCriterioItem[] = [
  {
    id: 'm1',
    secao: 'Princípio 1: Legislação & Negócios',
    criterio: '1.1',
    enunciado: 'A propriedade possui reserva legal averbada e protegida?',
    conforme: true,
    nao_se_aplica: false,
    observacao: 'Área devidamente delimitada e preservada.',
    evidencia: 'https://images.unsplash.com/photo-1500382017468-9049fed747ef?w=400&h=300&fit=crop',
    ponderacao: 'Imediata',
  },
  {
    id: 'm2',
    secao: 'Princípio 2: Condições Trabalhistas',
    criterio: '2.1',
    enunciado: 'Todos os colaboradores possuem EPI completo e registro?',
    conforme: true,
    nao_se_aplica: false,
    observacao: 'Treinamentos e fichas de entrega conferidas.',
    evidencia: 'https://images.unsplash.com/photo-1588681664899-f142ff2dc9b1?w=400&h=300&fit=crop',
    ponderacao: 'Curto Prazo',
  },
  {
    id: 'm3',
    secao: 'Princípio 4: Gestão Ambiental',
    criterio: '4.2',
    enunciado: 'Existe sistema de descarte correto para embalagens de defensivos?',
    conforme: false,
    nao_se_aplica: false,
    observacao: 'Necessita ampliação do depósito de descarte tríplice lavagem.',
    evidencia: null,
    ponderacao: 'Médio Prazo',
  },
];

export interface AuditUnifiedInspectionModalProps {
  isOpen: boolean;
  mode: 'deliberacao' | 'inspecao';
  onClose: () => void;
  auditoria?: any;
  auditoriaId?: string;
  propriedadeId?: string;
  propriedadeNome?: string;
  etapaAtual?: string;
  statusAtual?: string;
  // Callbacks do modo 'deliberacao' (Gestor)
  onApproveNextStage?: (
    nextEtapa: 'Auditoria Prévia' | 'Auditoria Oficial',
    nextStatus: string,
    parecerGestor?: string
  ) => void;
  onApproveCertify?: (parecerGestor?: string) => void;
  onReject?: (motivoReprovacao: string) => void;
  onApprove?: () => void;
  // Callbacks do modo 'inspecao'
  onStartVisita?: (auditoria: any) => void;
  onOpenPendencias?: (propriedade: any) => void;
  onDeliberar?: (auditoria: any) => void;
  startVisitaLabel?: string;
}

export default function AuditUnifiedInspectionModal({
  isOpen,
  mode,
  onClose,
  auditoria,
  auditoriaId: propAuditoriaId,
  propriedadeId: propPropriedadeId,
  propriedadeNome: propPropriedadeNome,
  etapaAtual,
  statusAtual,
  onApproveNextStage,
  onApproveCertify,
  onReject,
  onApprove,
  onStartVisita,
  onOpenPendencias,
  onDeliberar,
  startVisitaLabel,
}: AuditUnifiedInspectionModalProps) {
  const [activeTab, setActiveTab] = useState<AuditWorkspaceTabId>('resumo');
  const [loading, setLoading] = useState(true);
  const [allPanoramaCriterios, setAllPanoramaCriterios] = useState<PanoramaCriterioItem[]>([]);
  const [answeredCriterios, setAnsweredCriterios] = useState<PanoramaCriterioItem[]>([]);
  const [pendenciasCount, setPendenciasCount] = useState(0);
  const [farmDetails, setFarmDetails] = useState<any>(null);
  const [producerInfo, setProducerInfo] = useState<any>(null);
  const [previewMedia, setPreviewMedia] = useState<{ urls: string[]; index: number; title?: string } | null>(null);

  // Estados exclusivos do modo 'deliberacao'
  const [showRejectPanel, setShowRejectPanel] = useState(false);
  const [motivoReprovacao, setMotivoReprovacao] = useState('');
  const [rejectError, setRejectError] = useState(false);

  const propObj = Array.isArray(auditoria?.propriedades)
    ? auditoria.propriedades[0]
    : auditoria?.propriedades;
  const resolvedAuditId = propAuditoriaId || auditoria?.id || undefined;
  const resolvedPropId = propPropriedadeId || auditoria?.propriedade_id || propObj?.id || undefined;
  const isMockAudit = typeof resolvedAuditId === 'string' && resolvedAuditId.startsWith('mock-');

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab('resumo');
    setShowRejectPanel(false);
    setMotivoReprovacao('');
    setRejectError(false);

    fetchUnifiedData();

    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const onSync = () => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => fetchUnifiedData(), 250);
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') onSync();
    };
    window.addEventListener('ms:sync-complete', onSync);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      window.removeEventListener('ms:sync-complete', onSync);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [isOpen, resolvedAuditId, resolvedPropId]);

  async function fetchUnifiedData() {
    setLoading(true);
    try {
      let effectivePropId = resolvedPropId;

      if (!effectivePropId && resolvedAuditId && !isMockAudit) {
        try {
          const { data: aRow } = await supabase
            .from('auditorias')
            .select('propriedade_id')
            .eq('id', resolvedAuditId)
            .maybeSingle();
          if (aRow?.propriedade_id) effectivePropId = aRow.propriedade_id;
        } catch {
          // ignore
        }
      }

      if (resolvedAuditId && !isMockAudit) {
        let auditIdsToQuery: string[] = [resolvedAuditId];
        if (effectivePropId && !effectivePropId.startsWith('mock-')) {
          try {
            const { data: propAuds } = await supabase
              .from('auditorias')
              .select('id')
              .eq('propriedade_id', effectivePropId);
            if (propAuds && propAuds.length > 0) {
              auditIdsToQuery = Array.from(
                new Set([resolvedAuditId, ...propAuds.map((a: any) => a.id).filter(Boolean)])
              );
            }
          } catch {
            // fallback para apenas resolvedAuditId
          }
        }

        let serverRows: any[] = [];
        let remoteQuerySucceeded = false;
        try {
          const { data: respData, error: ansErr } = await supabase
            .from('respostas_auditoria')
            .select(`
              id,
              auditoria_id,
              pergunta_id,
              conforme,
              nao_se_aplica,
              observacoes,
              evidencia_url,
              evidencias,
              evidencia_uploaded_at,
              updated_at,
              perguntas_rtrs (
                id,
                secao,
                numero_criterio,
                enunciado,
                ponderacao
              )
            `)
            .in('auditoria_id', auditIdsToQuery);
          if (!ansErr && respData) {
            serverRows = respData;
            remoteQuerySucceeded = respData.length > 0;
          }
        } catch {
          // offline fallback
        }

        let localRows: any[] = [];
        let pendingJournalRows: any[] = [];
        const pendingFileUrlsByKey = new Map<string, string>();
        try {
          let localAuditIds = [resolvedAuditId];
          if (effectivePropId) {
            const localAuds = await db.cached_auditorias
              .where('propriedade_id')
              .equals(effectivePropId)
              .toArray()
              .catch(() => []);
            localAuditIds = Array.from(
              new Set([...localAuditIds, ...localAuds.map((a) => a.id).filter(Boolean)])
            );
          }
          const [cachedResps, journalItems, outboxFiles] = await Promise.all([
            db.cached_respostas.where('auditoria_id').anyOf(localAuditIds).toArray().catch(() => []),
            db.sync_journal.where('auditoria_id').anyOf(localAuditIds).toArray().catch(() => []),
            db.outbox_files.toArray().catch(() => []),
          ]);
          localRows = cachedResps;
          pendingJournalRows = journalItems;

          const localAuditIdSet = new Set(localAuditIds);
          outboxFiles.forEach((f) => {
            if (!f.file_blob && !f.public_url) return;
            const pathOrName = f.storage_path || f.file_name || '';
            const match = pathOrName.match(/evidencia_([0-9a-fA-F-]+)_([0-9a-fA-F-]+)/);
            if (!match) return;
            const audId = match[1];
            const canonPergId = normalizePerguntaId(match[2]);
            if (!localAuditIdSet.has(audId)) return;

            let url = f.public_url || '';
            if (!url && f.file_blob) {
              try {
                url = URL.createObjectURL(f.file_blob);
              } catch {}
            }
            if (url) {
              pendingFileUrlsByKey.set(`${audId}_${canonPergId}`, url);
              pendingFileUrlsByKey.set(canonPergId, url);
            }
          });
        } catch {
          // ignore
        }

        const { allCriterios, answeredCriterios: answered } = consolidateAuditCriterios({
          targetAuditId: resolvedAuditId,
          serverRows,
          localRows,
          pendingJournalRows,
          remoteQuerySucceeded,
          pendingFileUrlsByKey,
        });
        setAllPanoramaCriterios(allCriterios);
        setAnsweredCriterios(answered);
      } else if (isMockAudit || (!resolvedAuditId && mode === 'deliberacao')) {
        setAllPanoramaCriterios(MOCK_CRITERIOS_FALLBACK);
        setAnsweredCriterios(MOCK_CRITERIOS_FALLBACK);
      } else {
        setAllPanoramaCriterios([]);
        setAnsweredCriterios([]);
      }

      if (effectivePropId && !effectivePropId.startsWith('mock-')) {
        try {
          const [pendsRes, propRes] = await Promise.all([
            supabase
              .from('pendencias')
              .select('id', { count: 'exact', head: true })
              .eq('propriedade_id', effectivePropId),
            supabase
              .from('propriedades')
              .select('*')
              .eq('id', effectivePropId)
              .maybeSingle(),
          ]);
          setPendenciasCount(pendsRes.count || 0);
          if (propRes.data) {
            setFarmDetails(propRes.data);
            if (propRes.data.produtor_id) {
              const { data: prodData } = await supabase
                .from('perfis')
                .select('nome, email, telefone, regiao, onboarding_concluido, onboarding_respostas, onboarding_alertas')
                .eq('id', propRes.data.produtor_id)
                .maybeSingle();
              if (prodData) setProducerInfo(prodData);
            } else if (propRes.data.nome_produtor) {
              const { data: prodData } = await supabase
                .from('perfis')
                .select('nome, email, telefone, regiao, onboarding_concluido, onboarding_respostas, onboarding_alertas')
                .eq('nome', propRes.data.nome_produtor)
                .maybeSingle();
              if (prodData) setProducerInfo(prodData);
            }
          }
        } catch {
          // ignore offline
        }
      }
    } finally {
      setLoading(false);
    }
  }

  if (!isOpen) return null;

  const totalQuestions = 115;
  const farmName =
    propPropriedadeNome ||
    propObj?.nome_fazenda ||
    farmDetails?.nome_fazenda ||
    'Fazenda MS';
  const rawProducerName =
    producerInfo?.nome || propObj?.nome_produtor || farmDetails?.nome_produtor;
  const producerName =
    typeof rawProducerName === 'string' && rawProducerName.trim()
      ? rawProducerName.trim()
      : 'Produtor Rural';

  const rawEmail = producerInfo?.email || farmDetails?.email_produtor || propObj?.email;
  const producerEmail =
    rawEmail &&
    typeof rawEmail === 'string' &&
    rawEmail.trim().length > 0 &&
    !rawEmail.includes('edward.produtor@aprosojams.org.br')
      ? rawEmail.trim()
      : 'Não informado';

  const rawPhone =
    producerInfo?.telefone ||
    producerInfo?.whatsapp ||
    farmDetails?.telefone_produtor ||
    propObj?.telefone;
  const producerPhone =
    rawPhone && typeof rawPhone === 'string' && rawPhone.trim().length > 0
      ? rawPhone.trim()
      : 'Não informado';

  const carCode = propObj?.codigo_car || farmDetails?.codigo_car || null;
  const sigefCode = propObj?.codigo_sigef || farmDetails?.codigo_sigef || null;
  const origemCadastro =
    propObj?.origem_cadastro ||
    farmDetails?.origem_cadastro ||
    (sigefCode ? 'SIGEF' : carCode ? 'CAR' : 'Manual');

  const municipioName = resolveMunicipioFromCarOrName(
    carCode,
    farmName,
    propObj?.municipio || farmDetails?.municipio
  );

  const effectiveStatus =
    statusAtual || auditoria?.status || (mode === 'deliberacao' ? 'Aguardando Aprovação' : 'Em Andamento');
  const effectivePropId = resolvedPropId || farmDetails?.id || resolvedAuditId;
  const isCompletedOrReview =
    effectiveStatus === 'Aguardando Aprovação' ||
    effectiveStatus === 'Certificada' ||
    answeredCriterios.length >= totalQuestions;

  const etapaName = resolveFarmEtapa(
    effectivePropId,
    propObj?.etapa || farmDetails?.etapa,
    etapaAtual || auditoria?.etapa || (isCompletedOrReview ? 'Auditoria Oficial' : undefined)
  );

  const normalizedEtapa: 'Prospecção' | 'Auditoria Prévia' | 'Auditoria Oficial' =
    etapaName === 'Prospecção'
      ? 'Prospecção'
      : etapaName === 'Auditoria Prévia'
      ? 'Auditoria Prévia'
      : 'Auditoria Oficial';

  const conformesCount = answeredCriterios.filter(
    (c) => c.conforme === true && !c.nao_se_aplica
  ).length;
  const naoConformesCount = answeredCriterios.filter(
    (c) => c.conforme === false && !c.nao_se_aplica
  ).length;
  const naoSeAplicaCount = answeredCriterios.filter((c) => !!c.nao_se_aplica).length;
  const aplicaveisCount = conformesCount + naoConformesCount;
  const scorePercent =
    aplicaveisCount > 0
      ? Math.round((conformesCount / aplicaveisCount) * 100)
      : answeredCriterios.length > 0 && naoSeAplicaCount === answeredCriterios.length
      ? 100
      : 0;

  const effectivePendenciasCount = Math.max(pendenciasCount, naoConformesCount);
  const formattedDate = auditoria?.data_agendamento
    ? new Date(auditoria.data_agendamento).toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
      })
    : new Date().toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
      });

  const ultimaAlteracaoLabel = auditoria
    ? formatUltimaAlteracao(
        auditoria.ultima_alteracao_at || auditoria.updated_at || auditoria.created_at
      ).badgeText
    : null;

  const handleConfirmReject = () => {
    const trimmed = motivoReprovacao.trim();
    if (!trimmed) {
      setRejectError(true);
      return;
    }
    setRejectError(false);
    onReject?.(trimmed);
  };

  const handleApplySuggestion = (sugestao: string) => {
    setRejectError(false);
    setMotivoReprovacao((prev) => {
      const clean = prev.trim();
      if (!clean) return sugestao;
      if (clean.includes(sugestao)) return clean;
      return `${clean}; ${sugestao}`;
    });
  };

  const renderFooter = () => {
    if (mode === 'deliberacao') {
      return (
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 bg-slate-50 border-t border-slate-200 shrink-0 space-y-3">
          {showRejectPanel && (
            <div className="bg-red-50/90 border border-red-200 rounded-2xl p-4 space-y-3 animate-in fade-in slide-in-from-bottom-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-red-800">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                  <h4 className="text-xs font-extrabold uppercase tracking-wider">
                    Reprovação / Solicitação de Ajustes ({normalizedEtapa})
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowRejectPanel(false);
                    setRejectError(false);
                  }}
                  className="text-xs font-bold text-red-700 hover:text-red-900 px-2 py-0.5 rounded-lg hover:bg-red-100 transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-red-700/80 block">
                  Sugestões rápidas de ajustes (clique para inserir):
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {SUGESTOES_REPROVACAO.map((sugestao) => (
                    <button
                      key={sugestao}
                      type="button"
                      onClick={() => handleApplySuggestion(sugestao)}
                      className="text-[11px] font-bold bg-white hover:bg-red-100 text-red-800 border border-red-200 px-2.5 py-1 rounded-xl transition-all active:scale-95 cursor-pointer text-left shadow-2xs"
                    >
                      + {sugestao}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <textarea
                  rows={2}
                  value={motivoReprovacao}
                  onChange={(e) => {
                    setMotivoReprovacao(e.target.value);
                    if (e.target.value.trim()) setRejectError(false);
                  }}
                  placeholder="Informe o motivo da reprovação ou os ajustes que o Técnico deve realizar nesta etapa..."
                  className={`w-full p-3 bg-white border rounded-xl text-xs font-medium text-slate-800 outline-none focus:ring-2 transition-all ${
                    rejectError ? 'border-red-500 focus:ring-red-400' : 'border-red-200 focus:ring-red-300'
                  }`}
                />
                {rejectError && (
                  <p className="text-[11px] font-bold text-red-600 mt-1">
                    É obrigatório informar o motivo da reprovação ou os ajustes solicitados antes de devolver ao técnico.
                  </p>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleConfirmReject}
                  className="w-full sm:w-auto min-h-[42px] inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl font-extrabold text-xs shadow-md shadow-red-600/20 transition-all active:scale-95 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Confirmar Reprovação e Devolver ao Técnico</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row justify-between items-stretch sm:items-center gap-2.5">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="w-full sm:w-auto min-h-[42px] px-5 py-2 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-2xl font-extrabold text-xs transition-all cursor-pointer flex items-center justify-center"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={() => setShowRejectPanel((prev) => !prev)}
                className={`w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 px-4 py-2 border rounded-2xl font-extrabold text-xs transition-all cursor-pointer ${
                  showRejectPanel
                    ? 'bg-red-100 border-red-300 text-red-800'
                    : 'bg-white border-red-200 text-red-700 hover:bg-red-50'
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reprovar / Solicitar Ajustes</span>
              </button>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              {normalizedEtapa !== 'Auditoria Oficial' && (
                <button
                  type="button"
                  onClick={() => (onApproveCertify ? onApproveCertify() : onApprove?.())}
                  className="w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 px-4 py-2 bg-amber-50/90 hover:bg-amber-100 text-[#9A7414] border border-[#C59B27]/50 rounded-2xl font-extrabold text-xs transition-all cursor-pointer shadow-2xs"
                >
                  <Award className="w-4 h-4 text-[#C59B27]" />
                  <span>Homologar Certificação Direto</span>
                </button>
              )}

              {normalizedEtapa === 'Prospecção' && (
                <button
                  type="button"
                  onClick={() =>
                    onApproveNextStage
                      ? onApproveNextStage('Auditoria Prévia', 'Visita de Campo')
                      : onApprove?.()
                  }
                  className="w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 px-5 py-2 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white shadow-md rounded-2xl font-extrabold text-xs transition-all cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Aprovar para 2ª Etapa (Auditoria Prévia)</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}

              {normalizedEtapa === 'Auditoria Prévia' && (
                <button
                  type="button"
                  onClick={() =>
                    onApproveNextStage
                      ? onApproveNextStage('Auditoria Oficial', 'Visita de Campo')
                      : onApprove?.()
                  }
                  className="w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 px-5 py-2 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white shadow-md rounded-2xl font-extrabold text-xs transition-all cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Aprovar para 3ª Etapa (Auditoria Oficial)</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}

              {normalizedEtapa === 'Auditoria Oficial' && (
                <button
                  type="button"
                  onClick={() => (onApproveCertify ? onApproveCertify() : onApprove?.())}
                  className="w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 px-5 py-2 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white shadow-md rounded-2xl font-extrabold text-xs transition-all cursor-pointer"
                >
                  <Award className="w-4 h-4 text-[#C59B27]" />
                  <span>Aprovar & Emitir Certificado RTRS</span>
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    // Modo 'inspecao'
    return (
      <div className="px-4 sm:px-6 py-3.5 bg-slate-50 border-t border-slate-200 shrink-0 flex flex-col-reverse sm:flex-row justify-between items-stretch sm:items-center gap-2.5">
        <div className="flex items-center gap-2">
          {onOpenPendencias && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenPendencias(propObj || farmDetails || { id: effectivePropId, nome_fazenda: farmName });
              }}
              className="w-full sm:w-auto min-h-[42px] px-4 py-2 bg-amber-100/80 hover:bg-amber-200/80 text-amber-950 border border-amber-300/80 rounded-2xl font-extrabold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer shadow-2xs"
            >
              <ClipboardList className="w-4 h-4 text-[#C59B27]" />
              <span>Gerenciar Pendências ({effectivePendenciasCount})</span>
            </button>
          )}
        </div>

        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto min-h-[42px] px-5 py-2 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-2xl font-extrabold text-xs transition-all cursor-pointer flex items-center justify-center"
          >
            Fechar
          </button>

          {activeTab === 'resumo' && (
            <button
              type="button"
              onClick={() => setActiveTab('criterios')}
              className="w-full sm:w-auto min-h-[42px] px-4 py-2 bg-slate-200/80 hover:bg-slate-300/80 text-slate-800 rounded-2xl font-extrabold text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5"
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>Ver Critérios ({answeredCriterios.length}/115)</span>
            </button>
          )}

          {onDeliberar ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onDeliberar(auditoria);
              }}
              className="w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 px-5 py-2 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white rounded-2xl font-extrabold text-xs shadow-md transition-all cursor-pointer"
            >
              <Award className="w-4 h-4 text-[#C59B27]" />
              <span>Deliberar Vistoria RTRS</span>
            </button>
          ) : onStartVisita ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onStartVisita(auditoria);
              }}
              className="w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 px-5 py-2 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white rounded-2xl font-extrabold text-xs shadow-md transition-all cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>
                {startVisitaLabel ||
                  (answeredCriterios.length > 0 ? 'Abrir Checklist RTRS' : 'Iniciar Vistoria RTRS')}
              </span>
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <>
      <AuditWorkspaceShell
        contextLabel={
          mode === 'deliberacao' ? 'Deliberação Executiva RTRS' : 'Central da Auditoria RTRS'
        }
        propriedadeNome={farmName}
        municipio={municipioName}
        produtorNome={producerName}
        ultimaAlteracaoLabel={ultimaAlteracaoLabel}
        etapa={etapaName}
        status={effectiveStatus}
        auditoriaId={resolvedAuditId}
        propriedadeId={effectivePropId}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        scorePercent={scorePercent}
        answeredCount={answeredCriterios.length}
        totalCount={totalQuestions}
        onboardingAlertsCount={
          Array.isArray(producerInfo?.onboarding_alertas)
            ? producerInfo.onboarding_alertas.length
            : 0
        }
        onClose={onClose}
        footer={renderFooter()}
      >
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-white">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 text-[#1B7547]">
              <Loader2 className="w-8 h-8 animate-spin mb-2" />
              <p className="text-xs font-extrabold text-slate-600">
                Carregando indicadores e ficha da auditoria RTRS...
              </p>
            </div>
          ) : activeTab === 'resumo' ? (
            <PanoramaScoreRTRS
              propriedadeNome={farmName}
              municipio={municipioName}
              produtorNome={producerName}
              criterios={
                allPanoramaCriterios.length > 0 ? allPanoramaCriterios : answeredCriterios
              }
              readOnly={true}
              embedded={true}
              etapa={etapaName}
              onBackToQuestions={() => setActiveTab('criterios')}
            />
          ) : activeTab === 'criterios' ? (
            <AuditReadOnlyCriteriosList
              allCriterios={
                allPanoramaCriterios.length > 0 ? allPanoramaCriterios : answeredCriterios
              }
              onPreviewEvidence={(urlOrUrls, startIndex = 0, title) => {
                const list = Array.isArray(urlOrUrls) ? urlOrUrls : [urlOrUrls];
                setPreviewMedia({ urls: list, index: startIndex, title });
              }}
              initialFilterStatus={answeredCriterios.length > 0 ? 'respondidos' : 'todos'}
            />
          ) : (
            <AuditFichaSummaryView
              farmName={farmName}
              municipioName={municipioName}
              producerName={producerName}
              producerEmail={producerEmail}
              producerPhone={producerPhone}
              carCode={carCode}
              sigefCode={sigefCode}
              origemCadastro={origemCadastro}
              areaTotalHa={farmDetails?.area_total_ha || propObj?.area_total_ha}
              areaSojaHa={farmDetails?.area_soja_ha || propObj?.area_soja_ha}
              etapaName={etapaName}
              statusLabel={effectiveStatus}
              formattedDate={formattedDate}
              scorePercent={scorePercent}
              answeredCount={answeredCriterios.length}
              totalQuestions={totalQuestions}
              conformesCount={conformesCount}
              naoConformesCount={naoConformesCount}
              naoSeAplicaCount={naoSeAplicaCount}
              pendenciasCount={effectivePendenciasCount}
              onboardingConcluido={producerInfo?.onboarding_concluido}
              onboardingRespostas={producerInfo?.onboarding_respostas}
              onboardingAlertas={producerInfo?.onboarding_alertas}
            />
          )}
        </div>
      </AuditWorkspaceShell>

      <EvidencePreviewModal
        url={previewMedia?.urls[0] ?? null}
        urls={previewMedia?.urls ?? null}
        initialIndex={previewMedia?.index ?? 0}
        title={previewMedia?.title}
        onClose={() => setPreviewMedia(null)}
      />
    </>
  );
}
