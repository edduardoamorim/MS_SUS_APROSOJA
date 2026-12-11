import { normalizePerguntaId } from '../../constants/rtrsMapping';
import { useState, useEffect, useMemo, useRef } from 'react';
import { CheckCircle2, Camera, AlertCircle, MinusCircle, X, Loader2, Image as ImageIcon, FileText, Save, ChevronLeft, ChevronRight, CloudCheck, WifiOff, UploadCloud, Award, Sparkles, ArrowRight, RotateCcw, Building2, User, Phone, Mail, MapPin, ClipboardList, Clock, ShieldCheck, AlertTriangle } from 'lucide-react';
import PanoramaScoreRTRS, { type PanoramaCriterioItem } from './PanoramaScoreRTRS';
import AuditWorkspaceShell from './AuditWorkspaceShell';
import ProducerOnboardingSummary from './ProducerOnboardingSummary';
import EvidencePreviewModal from '../ui/EvidencePreviewModal';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { useSync } from '../../context/SyncContext';
import { syncEngine } from '../../services/syncEngine';
import { recordAuditChange, bulkRecordAuditChanges, removeJournalItem, removeSingleEvidenceLocally, generateUUID, notifyOutboxChange, enqueueMutation, bulkEnqueueMutations, enqueueFile, removeEvidenceLocally, db, updateCachedAuditoria, getCachedReadData, cacheReadData, getAllCachedPerguntas, bulkSavePerguntas, getCachedRespostasByAuditoria, bulkSaveRespostas, type CachedPergunta, type PendingJournalAttachment } from '../../lib/offlineDb';
import { seedDefaultRTRSQuestions } from '../../services/precacheService';
import {
  cleanEvidenceUrl,
  resolveEvidenceUrlAsync,
  isPdfEvidence,
  extractEvidenceList,
  MAX_EVIDENCES_PER_CRITERION,
  MAX_UPLOAD_FILE_SIZE_BYTES,
  MAX_UPLOAD_FILE_SIZE_MB,
  getFileTooLargeMessage,
  isPayloadTooLargeError,
  type EvidenceAttachment
} from '../../lib/evidenceService';
import { resolveMunicipioFromCarOrName } from '../../lib/geoUtils';
import { resolveFarmEtapa, persistFarmEtapa } from '../../lib/etapaUtils';

interface QuestionarioRTRSProps {
  modo: 'autoavaliacao' | 'auditoria';
  propriedadeNome: string;
  onClose: () => void;
  onComplete: () => void;
  auditoriaId?: string;
  propriedadeId?: string;
  onSubmitted?: (auditoriaId: string, newStatus: string) => void;
  initialMainTab?: 'resumo' | 'criterios' | 'ficha';
  propriedadeData?: any;
  auditoriaStatus?: string;
}

interface Pergunta {
  id: string;
  secao: string;
  numero_criterio: string;
  enunciado: string;
  criterio: string;
  ponderacao: string;
  orientacao: string;
  interpretacao_nacional?: string;
  ativo?: boolean;
}

interface RespostaItem {
  conforme: boolean | null;
  nao_se_aplica?: boolean;
  observacao: string;
  evidenciaUrl: string | null;
  evidencias?: EvidenceAttachment[];
  evidencia_uploaded_at?: string | null;
  numero_criterio?: string;
  data_envio?: string | null;
  updated_at?: string;
}

export default function QuestionarioRTRS({
  modo,
  propriedadeNome,
  onClose,
  onComplete,
  auditoriaId,
  propriedadeId,
  onSubmitted,
  initialMainTab,
  propriedadeData,
  auditoriaStatus
}: QuestionarioRTRSProps) {
  const { user } = useAuth();
  const { success, error, warning, info } = useToast();
  const { isOnline, isSyncing, pendingCounts } = useSync();
  const isDeviceOnline = isOnline && (typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [perguntas, setPerguntas] = useState<Pergunta[]>([]);
  const [loadingPerguntas, setLoadingPerguntas] = useState(true);
  const [respostas, setRespostas] = useState<Record<string, RespostaItem>>({});
  const respostasRef = useRef<Record<string, RespostaItem>>({});
  const fetchExistingRespostasRef = useRef<(() => Promise<void>) | null>(null);

  // Mantém respostasRef sempre em sincronia imediata com o estado
  useEffect(() => {
    respostasRef.current = respostas;
  }, [respostas]);

  const [syncingDb, setSyncingDb] = useState(true);
  const [showSyncBadge, setShowSyncBadge] = useState(true);
  const [loading, setLoading] = useState(false);
  const [savingPartial, setSavingPartial] = useState(false);
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null);
  const [cameraLoadingId, setCameraLoadingId] = useState<string | null>(null);
  const [removingEvidenceId, setRemovingEvidenceId] = useState<string | null>(null);
  const lastMutationAtRef = useRef<Record<string, number>>({});
  const deletedEvidencesRef = useRef<Record<string, number>>({});
  const isSubmittingRef = useRef(false);
  const [currentAuditoriaId, setCurrentAuditoriaId] = useState<string | null>(auditoriaId || null);
  const [secaoAtiva, setSecaoAtiva] = useState<string>('');
  const [expandedOrientacoes, setExpandedOrientacoes] = useState<Record<string, boolean>>({});
  const [fotoAmpliada, setFotoAmpliada] = useState<string | null>(null);
  const [pdfAmpliado, setPdfAmpliado] = useState<string | null>(null);
  const [galleryPreview, setGalleryPreview] = useState<{ urls: string[]; index: number; title?: string } | null>(null);
  const [activeModalPerguntaId, setActiveModalPerguntaId] = useState<string | null>(null);
  const [producerOnboarding, setProducerOnboarding] = useState<any>(null);

  // Controle das 3 Abas Superiores Unificadas da Central Única da Fazenda
  const [activeMainTab, setActiveMainTab] = useState<'resumo' | 'criterios' | 'ficha'>(initialMainTab || 'criterios');
  const autoOpenedPanoramaRef = useRef(false);
  const prevRespondidasCountRef = useRef<number | null>(null);
  const [currentAuditoriaStatus, setCurrentAuditoriaStatus] = useState<string>(auditoriaStatus || 'Em Andamento');
  const [hasUnsavedCriteriaAfterSubmit, setHasUnsavedCriteriaAfterSubmit] = useState(false);
  const [ajustesGestor, setAjustesGestor] = useState<any[]>([]);
  const [savingFicha, setSavingFicha] = useState(false);
  const loadedPropCodesRef = useRef<{ codigo_car: string; codigo_sigef: string }>({
    codigo_car: (propriedadeData?.codigo_car || '').trim(),
    codigo_sigef: (propriedadeData?.matricula || propriedadeData?.codigo_sigef || '').trim()
  });

  // Estado da Aba 3: Ficha da Fazenda & Produtor
  const [fichaForm, setFichaForm] = useState({
    nome_fazenda: propriedadeData?.nome_fazenda || propriedadeNome || '',
    municipio: resolveMunicipioFromCarOrName(propriedadeData?.codigo_car, propriedadeData?.nome_fazenda || propriedadeNome, propriedadeData?.municipio),
    codigo_car: propriedadeData?.codigo_car || '',
    matricula: propriedadeData?.matricula || propriedadeData?.codigo_sigef || '',
    area_total_ha: propriedadeData?.area_total_ha ? String(propriedadeData.area_total_ha) : '',
    area_soja_ha: propriedadeData?.area_soja_ha ? String(propriedadeData.area_soja_ha) : '',
    latitude: propriedadeData?.latitude ? String(propriedadeData.latitude) : '',
    longitude: propriedadeData?.longitude ? String(propriedadeData.longitude) : '',
    etapa: (resolveFarmEtapa(propriedadeId || propriedadeData?.id, propriedadeData?.etapa) || 'Prospecção') as string,
    nome_produtor: propriedadeData?.nome_produtor || '',
    cpf_produtor: propriedadeData?.cpf_produtor || '',
    telefone_produtor: propriedadeData?.telefone_produtor || propriedadeData?.telefone || '',
    email_produtor: propriedadeData?.email_produtor || propriedadeData?.email || '',
    produtor_id: propriedadeData?.produtor_id || ''
  });

  // Auto-hide do badge "Dados carregados" após 2.5s
  useEffect(() => {
    if (syncingDb) {
      setShowSyncBadge(true);
    } else {
      const timer = setTimeout(() => {
        setShowSyncBadge(false);
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [syncingDb]);

  // Sincroniza auditoriaId prop com currentAuditoriaId
  useEffect(() => {
    if (auditoriaId && auditoriaId !== currentAuditoriaId) {
      setCurrentAuditoriaId(auditoriaId);
    }
  }, [auditoriaId]);

  // Disparo automático e unificado de drenagem quando a conexão estiver ativa ("Nuvem Conectada")
  useEffect(() => {
    if (isOnline && pendingCounts.total > 0 && !isSyncing && !loading && !savingPartial && !isSubmittingRef.current) {
      console.log('[QuestionarioRTRS] Nuvem Conectada com pendências na fila. Disparando dreno automático...', pendingCounts);
      syncEngine.syncNow(true);
    }
  }, [isOnline, pendingCounts.total, isSyncing, loading, savingPartial]);

  // Efeito para buscar perguntas
  useEffect(() => {
    async function fetchPerguntas() {
      const sortPerguntas = (items: any[]) => {
        const parseNum = (str: string) => {
          return (str || '').split('.').map(x => {
            const match = x.match(/^(\d*)([a-zA-Z]*)$/);
            if (match) {
              const num = match[1] ? parseInt(match[1], 10) : 0;
              const char = match[2] || '';
              return [num, char];
            }
            return [0, x];
          });
        };

        return [...items].sort((a, b) => {
          const orderA = a.ordem || 0;
          const orderB = b.ordem || 0;
          if (a.criterio && b.criterio && a.criterio === b.criterio && orderA !== orderB) {
            return orderA - orderB;
          }

          const partsA = parseNum(a.numero_criterio || '');
          const partsB = parseNum(b.numero_criterio || '');
          for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
            if (partsA[i] === undefined) return -1;
            if (partsB[i] === undefined) return 1;
            const itemA = partsA[i];
            const itemB = partsB[i];

            const numA = typeof itemA[0] === 'number' ? itemA[0] : 0;
            const numB = typeof itemB[0] === 'number' ? itemB[0] : 0;
            const charA = typeof itemA[1] === 'string' ? itemA[1] : '';
            const charB = typeof itemB[1] === 'string' ? itemB[1] : '';

            if (numA !== numB) return numA - numB;
            if (charA !== charB) return charA.localeCompare(charB);
          }
          return 0;
        });
      };

      // 1. Busca imediata no IndexedDB (Read-Through Cache)
      let local = await getAllCachedPerguntas();
      
      // Se estiver vazio no IndexedDB, semeia imediatamente os 115 critérios RTRS locais!
      if (!local || local.length === 0) {
        local = await seedDefaultRTRSQuestions();
      }

      if (local && local.length > 0) {
        const activeLocal = local.filter((p: any) => p.ativo !== false);
        const sortedLocal = sortPerguntas(activeLocal);
        setPerguntas(sortedLocal as any);
        const secoes = Array.from(new Set(sortedLocal.map(p => p.secao)));
        if (secoes.length > 0) setSecaoAtiva(secoes[0]);
        setLoadingPerguntas(false);
      }

      // 2. Revalidação em background com o Supabase se online
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const { data, error } = await supabase
            .from('perguntas_rtrs')
            .select('*')
            .eq('ativo', true);

          if (!error && data && data.length > 0) {
            const sorted = sortPerguntas(data);
            setPerguntas(sorted as any);
            await bulkSavePerguntas(sorted as any);
          }
        } catch (err) {
          console.warn('[Offline] Usando catálogo RTRS local:', err);
        } finally {
          setLoadingPerguntas(false);
        }
      } else {
        setLoadingPerguntas(false);
      }
    }

    fetchPerguntas();
  }, []);

  useEffect(() => {
    async function initAutoavaliacao() {
      if (modo === 'autoavaliacao' && propriedadeId && !currentAuditoriaId) {
        try {
          const { data, error } = await supabase
            .from('auditorias')
            .select('id')
            .eq('propriedade_id', propriedadeId)
            .eq('status', 'Autoavaliação')
            .limit(1);

          if (error) throw error;

          if (data && data.length > 0) {
            setCurrentAuditoriaId(data[0].id);
          } else {
            const { data: newAudit, error: createError } = await supabase
              .from('auditorias')
              .insert([{
                propriedade_id: propriedadeId,
                status: 'Autoavaliação',
                data_agendamento: new Date().toISOString()
              }])
              .select('id')
              .single();

            if (createError) throw createError;
            if (newAudit) {
              setCurrentAuditoriaId(newAudit.id);
            }
          }
        } catch (err) {
          console.error('Erro ao inicializar autoavaliação:', err);
        }
      }
    }
    initAutoavaliacao();
  }, [modo, propriedadeId, currentAuditoriaId]);

  const TOMBSTONE_TTL_MS = 2 * 60 * 1000;

  const pruneExpiredTombstones = (): Record<string, number> => {
    const now = Date.now();
    const active: Record<string, number> = {};
    Object.entries(deletedEvidencesRef.current).forEach(([k, ts]) => {
      if (!Number.isNaN(ts) && now - ts <= TOMBSTONE_TTL_MS) {
        active[k] = ts;
      }
    });
    deletedEvidencesRef.current = active;
    return active;
  };

  const markEvidenceDeleted = (pId: string) => {
    const canon = normalizePerguntaId(pId);
    const current = pruneExpiredTombstones();
    deletedEvidencesRef.current = { ...current, [canon]: Date.now() };
  };

  const clearEvidenceDeleted = (pId: string) => {
    const canon = normalizePerguntaId(pId);
    if (canon in deletedEvidencesRef.current) {
      const next = { ...deletedEvidencesRef.current };
      delete next[canon];
      deletedEvidencesRef.current = next;
    }
  };

  const isEvidenceTombstoned = (pId: string, serverUpdatedAt?: string | null): boolean => {
    const canon = normalizePerguntaId(pId);
    const delAt = deletedEvidencesRef.current[canon];
    if (!delAt) return false;
    if (Date.now() - delAt > TOMBSTONE_TTL_MS) {
      clearEvidenceDeleted(canon);
      return false;
    }
    if (!serverUpdatedAt) return true;
    const srvMs = new Date(serverUpdatedAt).getTime();
    if (Number.isNaN(srvMs)) return true;
    return srvMs <= delAt + 2000;
  };

  useEffect(() => {
    async function fetchExistingRespostas() {
      fetchExistingRespostasRef.current = fetchExistingRespostas;
      const fetchStartedAt = Date.now();
      pruneExpiredTombstones();
      setSyncingDb(true);
      try {
        let targetAuditId = currentAuditoriaId;
        if (!targetAuditId || targetAuditId.startsWith('mock-') || targetAuditId.startsWith('assigned-pend-')) {
          targetAuditId = await getOrCreateRealAuditoriaId();
        }
        const cleanName = (propriedadeNome || '').split('-')[0].trim();
        const propIdToLook = (propriedadeId && !propriedadeId.startsWith('mock-')) ? propriedadeId : null;
        let localAuditIds = targetAuditId ? [targetAuditId] : [];
        if (propIdToLook) {
          const sisterLocalAuds = await db.cached_auditorias.where('propriedade_id').equals(propIdToLook).toArray().catch(() => []);
          sisterLocalAuds.forEach(sa => {
            if (sa.id && !localAuditIds.includes(sa.id)) localAuditIds.push(sa.id);
          });
        }

        // 1. Tentar ler do IndexedDB (cached_respostas + sync_journal) imediatamente (Local-First)
        if (targetAuditId && !targetAuditId.startsWith('mock-')) {
          const [allLocalResps, allJournalItems, localFiles] = await Promise.all([
            db.cached_respostas.where('auditoria_id').anyOf(localAuditIds).toArray().catch(() => []),
            db.sync_journal.where('auditoria_id').anyOf(localAuditIds).toArray().catch(() => []),
            db.outbox_files.toArray().catch(() => [])
          ]);

          const cachedResps = allLocalResps.length > 0 ? allLocalResps : await getCachedRespostasByAuditoria(targetAuditId).catch(() => []);
          const journalItems = allJournalItems.length > 0 ? allJournalItems : await db.sync_journal.where('auditoria_id').equals(targetAuditId).toArray().catch(() => []);

          // Se houver itens no journal sob um ID irmão desta mesma propriedade, migra para targetAuditId
          for (const j of journalItems) {
            if (j.auditoria_id !== targetAuditId && j.id) {
              await db.sync_journal.update(j.id, { auditoria_id: targetAuditId });
              j.auditoria_id = targetAuditId;
            }
          }

          const loadedFromCache: Record<string, any> = {};

          if (cachedResps && cachedResps.length > 0) {
            cachedResps.forEach(r => {
              const canonR = normalizePerguntaId(r.pergunta_id);
              const evList = extractEvidenceList(r);
              loadedFromCache[canonR] = {
                conforme: r.conforme,
                nao_se_aplica: !!r.nao_se_aplica,
                observacao: r.observacoes || '',
                evidenciaUrl: evList[0]?.url || r.evidencia_url || null,
                evidencias: evList,
                numero_criterio: r.numero_criterio,
                updated_at: r.updated_at
              };
            });
          }

          // Mescla com pendências do sync_journal (recria URL a partir do file_blob ou pending_attachments)
          if (journalItems && journalItems.length > 0) {
            journalItems.forEach(j => {
              let evUrl = cleanEvidenceUrl(j.evidencia_url);
              if (j.file_blob && (!evUrl || evUrl.startsWith('blob:'))) {
                try {
                  evUrl = URL.createObjectURL(j.file_blob);
                } catch {}
              }
              const evList = extractEvidenceList({
                evidencias: j.evidencias,
                evidencia_url: evUrl,
                updated_at: j.updated_at
              });
              if (j.pending_attachments && j.pending_attachments.length > 0) {
                j.pending_attachments.forEach((pa) => {
                  if (evList.length >= MAX_EVIDENCES_PER_CRITERION) return;
                  let paUrl = cleanEvidenceUrl(pa.preview_url);
                  if ((!paUrl || paUrl.startsWith('blob:')) && pa.file_blob) {
                    try {
                      paUrl = URL.createObjectURL(pa.file_blob);
                    } catch {}
                  }
                  if (paUrl && !evList.some((e) => e.url === paUrl)) {
                    evList.push({
                      url: paUrl,
                      uploaded_at: j.updated_at,
                      nome: pa.file_name,
                      mime_type: pa.mime_type
                    });
                  }
                });
              }
              const canonId = normalizePerguntaId(j.pergunta_id);
              const entry = {
                conforme: j.conforme,
                nao_se_aplica: !!j.nao_se_aplica,
                observacao: j.observacoes || '',
                evidenciaUrl: evList[0]?.url || evUrl || null,
                evidencias: evList,
                numero_criterio: j.numero_criterio,
                updated_at: j.updated_at
              };
              loadedFromCache[canonId] = entry;
              if (j.pergunta_id !== canonId) {
                loadedFromCache[j.pergunta_id] = entry;
              }
            });
          }

          // Mescla com arquivos em trânsito de outbox_files
          if (localFiles && localFiles.length > 0) {
            localFiles.forEach(f => {
              const pathOrName = f.storage_path || f.file_name || '';
              const match = pathOrName.match(/evidencia_([0-9a-fA-F-]+)_([0-9a-fA-F-]+)/);
              if (match) {
                const audId = match[1];
                const rawPergId = match[2];
                const canonPergId = normalizePerguntaId(rawPergId);
                if (audId === targetAuditId) {
                  let evUrl = f.public_url;
                  if (!evUrl && f.file_blob) {
                    try {
                      evUrl = URL.createObjectURL(f.file_blob);
                    } catch {}
                  }
                  if (evUrl) {
                    loadedFromCache[canonPergId] = {
                      ...(loadedFromCache[canonPergId] || {}),
                      evidenciaUrl: evUrl
                    };
                    if (rawPergId !== canonPergId) {
                      loadedFromCache[rawPergId] = loadedFromCache[canonPergId];
                    }
                  }
                }
              }
            });
          }

          if (Object.keys(loadedFromCache).length > 0) {
            // Mapeia perguntas com alterações pendentes ou exclusões locais recentes neste aparelho
            const pendingCacheQuestionsSet = new Set<string>();
            const deletedCacheQuestionsSet = new Set<string>();
            if (journalItems && journalItems.length > 0) {
              journalItems.forEach(j => {
                const canonJ = normalizePerguntaId(j.pergunta_id);
                pendingCacheQuestionsSet.add(j.pergunta_id);
                pendingCacheQuestionsSet.add(canonJ);
                if (j.is_explicit_delete || j.evidencia_url === null) {
                  deletedCacheQuestionsSet.add(j.pergunta_id);
                  deletedCacheQuestionsSet.add(canonJ);
                }
              });
            }

            setRespostas(prev => {
              const merged: Record<string, RespostaItem> = { ...loadedFromCache };
              const allKeys = new Set([...Object.keys(loadedFromCache), ...Object.keys(prev)]);

              allKeys.forEach(pid => {
                const canonPid = normalizePerguntaId(pid);
                if ((lastMutationAtRef.current[canonPid] || 0) > fetchStartedAt) {
                  if (respostasRef.current[canonPid]) {
                    merged[pid] = respostasRef.current[canonPid];
                  } else if (prev[pid]) {
                    merged[pid] = prev[pid];
                  }
                  return;
                }

                const incoming = loadedFromCache[pid];
                const localDraft = prev[pid];
                const isDeleted =
                  deletedCacheQuestionsSet.has(pid) ||
                  deletedCacheQuestionsSet.has(canonPid) ||
                  isEvidenceTombstoned(canonPid, incoming?.updated_at);
                const hasPendingChange = pendingCacheQuestionsSet.has(pid) || pendingCacheQuestionsSet.has(canonPid);

                if (incoming && localDraft) {
                  const incomingUrl = isDeleted ? null : (incoming.evidenciaUrl ?? null);
                  const prevUrl = localDraft.evidenciaUrl;
                  const safePrevUrl = prevUrl && !String(prevUrl).startsWith('blob:') ? prevUrl : null;

                  if (hasPendingChange) {
                    merged[pid] = {
                      ...incoming,
                      ...localDraft,
                      evidenciaUrl: isDeleted ? null : (incomingUrl || safePrevUrl || null)
                    };
                  } else {
                    // Verdade do banco/cache prevalece; não ressuscita URL antiga de localDraft
                    merged[pid] = {
                      ...localDraft,
                      ...incoming,
                      conforme: incoming.conforme !== undefined && incoming.conforme !== null ? incoming.conforme : localDraft.conforme,
                      nao_se_aplica: incoming.nao_se_aplica !== undefined ? incoming.nao_se_aplica : localDraft.nao_se_aplica,
                      observacao: incoming.observacao !== undefined && incoming.observacao !== '' ? incoming.observacao : localDraft.observacao,
                      evidenciaUrl: isDeleted ? null : incomingUrl
                    };
                  }
                } else if (incoming) {
                  merged[pid] = {
                    ...incoming,
                    evidenciaUrl: isDeleted ? null : incoming.evidenciaUrl
                  };
                } else if (localDraft) {
                  merged[pid] = {
                    ...localDraft,
                    evidenciaUrl: isDeleted ? null : localDraft.evidenciaUrl
                  };
                }
              });

              respostasRef.current = merged;
              return merged;
            });
            setSyncingDb(false);
          }
        }

        // 2. Se online, consultar Supabase e atualizar cache
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          let targetPropId = (propriedadeId && !propriedadeId.startsWith('mock-')) ? propriedadeId : null;
          if (!targetPropId && targetAuditId && !targetAuditId.startsWith('mock-') && !targetAuditId.startsWith('assigned-pend-')) {
            try {
              const { data: audRow } = await supabase
                .from('auditorias')
                .select('propriedade_id')
                .eq('id', targetAuditId)
                .maybeSingle();
              if (audRow?.propriedade_id) targetPropId = audRow.propriedade_id;
            } catch (e) {}
          }
          if (!targetPropId && cleanName) {
            try {
              const { data: foundProp } = await supabase
                .from('propriedades')
                .select('id')
                .ilike('nome_fazenda', `%${cleanName}%`)
                .limit(1)
                .maybeSingle();
              if (foundProp?.id) targetPropId = foundProp.id;
            } catch (e) {}
          }

          let sisterAuditIds: string[] = [];
          if (targetPropId && !targetPropId.startsWith('mock-')) {
            try {
              const { data: allAuditsForProp } = await supabase
                .from('auditorias')
                .select('id, created_at, updated_at')
                .eq('propriedade_id', targetPropId)
                .order('updated_at', { ascending: false });

              if (allAuditsForProp && allAuditsForProp.length > 0) {
                if (!targetAuditId || targetAuditId.startsWith('mock-') || targetAuditId.startsWith('assigned-pend-')) {
                  const previousId = currentAuditoriaId;
                  targetAuditId = allAuditsForProp[0].id;
                  setCurrentAuditoriaId(allAuditsForProp[0].id);

                  // Se tínhamos um ID sintético antes, atualiza mutações locais pendentes para o ID real
                  if (previousId && previousId !== allAuditsForProp[0].id && (previousId.startsWith('mock-') || previousId.startsWith('assigned-pend-'))) {
                    try {
                      await db.outbox_mutations
                        .where('table')
                        .equals('respostas_auditoria')
                        .and(m => m.payload?.auditoria_id === previousId)
                        .modify(m => {
                          m.payload.auditoria_id = allAuditsForProp[0].id;
                        });
                    } catch (e) {
                      console.warn('[QuestionarioRTRS] Aviso ao reconciliar mutações com novo ID:', e);
                    }
                  }
                }
                sisterAuditIds = allAuditsForProp.map((a: any) => a.id).filter((id: string) => id !== targetAuditId);
              }
            } catch (e) {
              console.warn('[QuestionarioRTRS] Erro ao buscar auditorias da fazenda:', e);
            }
          }

          if (targetAuditId && !targetAuditId.startsWith('mock-') && !targetAuditId.startsWith('assigned-pend-')) {
            // Consulta alterações locais pendentes neste aparelho para proteger apenas os itens não enviados
            const [pendingJournalItems, pendingOutboxMutations] = await Promise.all([
              db.sync_journal.where('auditoria_id').equals(targetAuditId).toArray().catch(() => []),
              db.outbox_mutations.where('table').equals('respostas_auditoria').and(m => m.payload?.auditoria_id === targetAuditId).toArray().catch(() => [])
            ]);

            const pendingQuestionsSet = new Set<string>();
            pendingJournalItems.forEach(j => {
              pendingQuestionsSet.add(j.pergunta_id);
              pendingQuestionsSet.add(normalizePerguntaId(j.pergunta_id));
            });
            pendingOutboxMutations.forEach(m => {
              if (m.payload?.pergunta_id) {
                pendingQuestionsSet.add(m.payload.pergunta_id);
                pendingQuestionsSet.add(normalizePerguntaId(m.payload.pergunta_id));
              }
            });

            const { data, error } = await supabase
              .from('respostas_auditoria')
              .select(`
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
                  numero_criterio
                )
              `)
              .eq('auditoria_id', targetAuditId);

            let finalServerRespostas = data || [];

            // TAREFA 4: Consolidação de auditorias da mesma fazenda
            if (sisterAuditIds.length > 0) {
              try {
                const { data: sisterResps } = await supabase
                  .from('respostas_auditoria')
                  .select(`
                    pergunta_id,
                    conforme,
                    nao_se_aplica,
                    observacoes,
                    evidencia_url,
                    evidencias,
                    evidencia_uploaded_at,
                    updated_at,
                    auditoria_id,
                    perguntas_rtrs (
                      id,
                      numero_criterio
                    )
                  `)
                  .in('auditoria_id', sisterAuditIds);

                if (sisterResps && sisterResps.length > 0) {
                  const countsByAudit: Record<string, number> = {};
                  sisterResps.forEach((sr: any) => {
                    countsByAudit[sr.auditoria_id] = (countsByAudit[sr.auditoria_id] || 0) + 1;
                  });

                  let bestSisterId: string | null = null;
                  let maxSisterCount = 0;
                  Object.entries(countsByAudit).forEach(([sId, count]) => {
                    if (count > maxSisterCount) {
                      maxSisterCount = count;
                      bestSisterId = sId;
                    }
                  });

                  const currentCount = finalServerRespostas.length;
                  if (bestSisterId && maxSisterCount > currentCount) {
                    console.log(`[QuestionarioRTRS] Auditoria irmã ${bestSisterId} tem mais respostas (${maxSisterCount}) que a atual (${currentCount}). Adotando auditoria principal e consolidando.`);
                    targetAuditId = bestSisterId;
                    setCurrentAuditoriaId(bestSisterId);
                  }

                  // Mesclar respostas: a auditoria atual SEMPRE prevalece sobre irmãs antigas (inclusive se evidencia_url === null)
                  const combinedMap = new Map<string, any>();
                  sisterResps.forEach((sr: any) => {
                    combinedMap.set(sr.pergunta_id, sr);
                  });
                  finalServerRespostas.forEach((cr: any) => {
                    combinedMap.set(cr.pergunta_id, cr);
                  });
                  finalServerRespostas = Array.from(combinedMap.values());

                  // Migra proativamente respostas de auditorias irmãs para a auditoria alvo no Supabase
                  if (targetAuditId && !targetAuditId.startsWith('mock-')) {
                    const existingPergsInTarget = new Set((data || []).map((d: any) => normalizePerguntaId(d.pergunta_id)));
                    const toMigrate = sisterResps.filter((sr: any) => !existingPergsInTarget.has(normalizePerguntaId(sr.pergunta_id)));
                    if (toMigrate.length > 0) {
                      const migratePayloads = toMigrate.map((sr: any) => ({
                        auditoria_id: targetAuditId,
                        pergunta_id: normalizePerguntaId(sr.pergunta_id),
                        conforme: sr.conforme ?? false,
                        nao_se_aplica: !!sr.nao_se_aplica,
                        observacoes: sr.observacoes || '',
                        evidencia_url: sr.evidencia_url || null,
                        updated_at: new Date().toISOString()
                      }));
                      supabase.from('respostas_auditoria').upsert(migratePayloads, { onConflict: 'auditoria_id,pergunta_id' }).then(() => {});
                    }
                  }
                }
              } catch (sisterErr) {
                console.warn('[QuestionarioRTRS] Erro ao consolidar respostas irmãs:', sisterErr);
              }
            }

            if (!error && finalServerRespostas && finalServerRespostas.length > 0) {
              // 1. Mapeia exclusões locais pendentes e evidências na outbox para blindar contra ressurreição
              const locallyDeletedEvidencias = new Set<string>();
              const localPendingWithEvidence = new Map<string, any>();
              pendingOutboxMutations.forEach(m => {
                if (!m.payload?.pergunta_id) return;
                const canonM = normalizePerguntaId(m.payload.pergunta_id);
                if (m.payload?.evidencia_url === null) {
                  locallyDeletedEvidencias.add(canonM);
                } else if (m.payload?.evidencia_url) {
                  localPendingWithEvidence.set(canonM, m.payload);
                }
              });
              pendingJournalItems.forEach(j => {
                const canonJ = normalizePerguntaId(j.pergunta_id);
                if (j.is_explicit_delete || j.evidencia_url === null) {
                  locallyDeletedEvidencias.add(canonJ);
                } else if (j.evidencia_url) {
                  localPendingWithEvidence.set(canonJ, j);
                }
              });

              // 2. Buscar dados atuais do Dexie (cached_respostas) para esta auditoria
              const currentLocalResps = await getCachedRespostasByAuditoria(targetAuditId);
              const localCachedMap = new Map<string, any>();
              currentLocalResps.forEach(r => localCachedMap.set(normalizePerguntaId(r.pergunta_id), r));

              const loadedRespostas: Record<string, any> = {};
              const cacheBatch: any[] = [];
              const serverUpdatedAtMap = new Map<string, string | null>();

              finalServerRespostas.forEach((r: any) => {
                const canonR = normalizePerguntaId(r.pergunta_id);
                serverUpdatedAtMap.set(canonR, r.updated_at || null);
                const rawObs = (r as any).observacoes || '';
                const numCrit = (r as any).perguntas_rtrs?.numero_criterio || '';
                let evUrl = cleanEvidenceUrl(r.evidencia_url);
                if (evUrl && (evUrl.includes('supabase.local') || evUrl.includes('1787833477963'))) {
                  evUrl = null;
                }

                const tombstoned = isEvidenceTombstoned(canonR, r.updated_at);
                if (!locallyDeletedEvidencias.has(canonR) && (!evUrl || !tombstoned)) {
                  clearEvidenceDeleted(canonR);
                }
                if (locallyDeletedEvidencias.has(canonR) || tombstoned) {
                  locallyDeletedEvidencias.add(canonR);
                  evUrl = null;
                } else if (!evUrl || evUrl.startsWith('blob:')) {
                  // Só usa pendente se houver upload ativamente pendente na fila (nunca ressuscita de localCachedMap)
                  const localPending = localPendingWithEvidence.get(canonR);
                  if (localPending?.evidencia_url) {
                    evUrl = localPending.evidencia_url;
                  }
                }

                const localExisting = localCachedMap.get(canonR);
                const serverEvList = (locallyDeletedEvidencias.has(canonR) || tombstoned)
                  ? []
                  : extractEvidenceList({
                      evidencias: (r as any).evidencias,
                      evidencia_url: evUrl,
                      evidencia_uploaded_at: (r as any).evidencia_uploaded_at || r.updated_at,
                      updated_at: r.updated_at
                    });
                const resolvedPrimaryUrl = serverEvList[0]?.url || evUrl || null;
                const localEvUploadedAt = resolvedPrimaryUrl ? ((r as any).evidencia_uploaded_at || localExisting?.evidencia_uploaded_at || r.updated_at || null) : null;
                const localDataEnvio = resolvedPrimaryUrl ? ((r as any).data_envio || localExisting?.data_envio || localEvUploadedAt || null) : null;

                loadedRespostas[canonR] = {
                  conforme: r.conforme,
                  nao_se_aplica: !!(r as any).nao_se_aplica,
                  observacao: rawObs,
                  evidenciaUrl: resolvedPrimaryUrl,
                  evidencias: serverEvList,
                  numero_criterio: numCrit,
                  evidencia_uploaded_at: localEvUploadedAt,
                  data_envio: localDataEnvio
                };

                cacheBatch.push({
                  auditoria_id: targetAuditId,
                  pergunta_id: canonR,
                  conforme: r.conforme,
                  nao_se_aplica: !!(r as any).nao_se_aplica,
                  observacoes: rawObs,
                  evidencia_url: resolvedPrimaryUrl,
                  evidencias: serverEvList,
                  numero_criterio: numCrit,
                  updated_at: new Date().toISOString(),
                  evidencia_uploaded_at: localEvUploadedAt,
                  data_envio: localDataEnvio
                });
              });

              // Preserva também respostas locais que ainda não foram inseridas no Supabase
              currentLocalResps.forEach(lr => {
                const canonLr = normalizePerguntaId(lr.pergunta_id);
                const isDel = locallyDeletedEvidencias.has(canonLr) || isEvidenceTombstoned(canonLr, lr.updated_at);
                if (!loadedRespostas[canonLr]) {
                  loadedRespostas[canonLr] = {
                    conforme: lr.conforme,
                    nao_se_aplica: !!lr.nao_se_aplica,
                    observacao: lr.observacoes || '',
                    evidenciaUrl: isDel ? null : lr.evidencia_url,
                    numero_criterio: lr.numero_criterio,
                    evidencia_uploaded_at: isDel ? null : lr.evidencia_uploaded_at,
                    data_envio: isDel ? null : lr.data_envio
                  };
                  cacheBatch.push({
                    ...lr,
                    pergunta_id: canonLr,
                    evidencia_url: isDel ? null : lr.evidencia_url
                  });
                }
              });

              setRespostas(prev => {
                const merged: Record<string, RespostaItem> = { ...loadedRespostas };
                const allKeys = new Set([...Object.keys(loadedRespostas), ...Object.keys(prev)]);

                allKeys.forEach(pid => {
                  const canonPid = normalizePerguntaId(pid);
                  if ((lastMutationAtRef.current[canonPid] || 0) > fetchStartedAt) {
                    if (respostasRef.current[canonPid]) {
                      merged[pid] = respostasRef.current[canonPid];
                    } else if (prev[pid]) {
                      merged[pid] = prev[pid];
                    }
                    return;
                  }

                  const incoming = loadedRespostas[pid] || loadedRespostas[canonPid];
                  const localDraft = prev[pid] || prev[canonPid];
                  const isExplicitlyDeleted =
                    locallyDeletedEvidencias.has(canonPid) ||
                    isEvidenceTombstoned(canonPid, serverUpdatedAtMap.get(canonPid));
                  const hasPendingLocalChange = pendingQuestionsSet.has(pid) || pendingQuestionsSet.has(canonPid);

                  if (incoming && localDraft) {
                    if (hasPendingLocalChange) {
                      merged[pid] = {
                        ...incoming,
                        ...localDraft,
                        evidenciaUrl: isExplicitlyDeleted ? null : (incoming.evidenciaUrl || localDraft.evidenciaUrl || null)
                      };
                    } else {
                      // Servidor PREVALECE sobre rascunho antigo do PC (nunca ressuscita localDraft.evidenciaUrl sobre null)
                      merged[pid] = {
                        ...localDraft,
                        ...incoming,
                        conforme: incoming.conforme !== undefined && incoming.conforme !== null ? incoming.conforme : localDraft.conforme,
                        nao_se_aplica: incoming.nao_se_aplica !== undefined ? incoming.nao_se_aplica : localDraft.nao_se_aplica,
                        observacao: incoming.observacao !== undefined && incoming.observacao !== '' ? incoming.observacao : localDraft.observacao,
                        evidenciaUrl: isExplicitlyDeleted ? null : (incoming.evidenciaUrl ?? null)
                      };
                    }
                  } else if (incoming) {
                    merged[pid] = {
                      ...incoming,
                      evidenciaUrl: isExplicitlyDeleted ? null : incoming.evidenciaUrl
                    };
                  } else if (localDraft) {
                    merged[pid] = {
                      ...localDraft,
                      evidenciaUrl: isExplicitlyDeleted ? null : localDraft.evidenciaUrl
                    };
                  }
                });

                respostasRef.current = merged;
                return merged;
              });

              await bulkSaveRespostas(cacheBatch);
            }
          }
        }
      } catch (err) {
        console.warn('[Offline] Respostas lidas do rascunho local:', err);
      } finally {
        setSyncingDb(false);
      }
    }
    fetchExistingRespostas();
  }, [currentAuditoriaId, propriedadeId, propriedadeNome]);

  // Reconciliação e limpeza automática de rascunhos com as perguntas ativas
  useEffect(() => {
    if (perguntas.length > 0 && Object.keys(respostas).length > 0) {
      const validMap = new Map(perguntas.map(p => [p.id, p]));
      const numMap = new Map(perguntas.map(p => [p.numero_criterio, p.id]));
      
      let needsCleanup = false;
      const sanitized: Record<string, { conforme: boolean | null; nao_se_aplica?: boolean; observacao: string; evidenciaUrl: string | null; numero_criterio?: string }> = {};

      Object.entries(respostas).forEach(([key, val]) => {
        if (validMap.has(key)) {
          sanitized[key] = {
            ...val,
            numero_criterio: validMap.get(key)!.numero_criterio
          };
        } else if (val && (val as any).numero_criterio && numMap.has((val as any).numero_criterio)) {
          const newId = numMap.get((val as any).numero_criterio)!;
          sanitized[newId] = {
            ...val,
            numero_criterio: (val as any).numero_criterio
          };
          needsCleanup = true;
        } else {
          // Chave órfã de IDs legados - ignora e limpa do estado
          needsCleanup = true;
        }
      });

      if (needsCleanup) {
        setRespostas(sanitized);
        respostasRef.current = sanitized;
      }
    }
  }, [perguntas]);

  const touchAuditoriaTimestamp = async (
    activeAuditId?: string | null,
    customTime?: string,
    options?: { explicitStatus?: string; skipRemoteAuditUpdate?: boolean }
  ) => {
    const aid = activeAuditId || currentAuditoriaId;
    const nowIso = customTime || new Date().toISOString();

    // 1. Armazenamento instantâneo em LocalStorage e no Dexie local (0ms)
    try {
      const cleanName = (propriedadeNome || '').split('-')[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
      if (cleanName) {
        localStorage.setItem(`rtrs_last_modified_${cleanName}`, nowIso);
      }
      if (aid && !aid.startsWith('mock-') && !aid.startsWith('assigned-pend-')) {
        localStorage.setItem(`rtrs_last_modified_id_${aid}`, nowIso);
      }
      if (aid) {
        updateCachedAuditoria(aid, {
          updated_at: nowIso,
          ultima_alteracao_at: nowIso
        }).catch(() => {});
      }
    } catch (e) {}

    // 2. Persistir updated_at em tempo real no Supabase
    if (aid && !aid.startsWith('mock-') && !aid.startsWith('assigned-pend-')) {
      if (!options?.skipRemoteAuditUpdate) {
        const preservedStatus =
          options?.explicitStatus ||
          (currentAuditoriaStatus === 'Aguardando Aprovação' || currentAuditoriaStatus === 'Certificada'
            ? currentAuditoriaStatus
            : modo === 'autoavaliacao'
            ? 'Autoavaliação'
            : 'Em Andamento');

        supabase
          .from('auditorias')
          .update({
            updated_at: nowIso,
            status: preservedStatus,
            ...(user?.id && modo !== 'autoavaliacao' ? { tecnico_responsavel_id: user.id } : {})
          })
          .eq('id', aid)
          .then(({ error: aErr }: any) => {
            if (aErr) console.warn('Aviso ao atualizar timestamp da auditoria:', aErr);
          });
      }

      if (propriedadeId && !propriedadeId.startsWith('mock-')) {
        supabase
          .from('propriedades')
          .update({ updated_at: nowIso })
          .eq('id', propriedadeId)
          .then(({ error: pErr }: any) => {
            if (pErr) console.warn('Aviso ao atualizar timestamp da propriedade:', pErr);
          });
      } else {
        supabase
          .from('auditorias')
          .select('propriedade_id')
          .eq('id', aid)
          .maybeSingle()
          .then(({ data: auditRow }: any) => {
            if (auditRow?.propriedade_id) {
              supabase.from('propriedades').update({ updated_at: nowIso }).eq('id', auditRow.propriedade_id).then(() => {});
            }
          });
      }
    }
  };

    /**
   * Pipeline Transacional Local-First Unificado (Critérios RTRS):
   * 1. Grava no React state e LocalStorage imediatamente (UI instantânea)
   * 2. Grava no Dexie (cached_respostas) imediatamente (0ms)
   * 3. Se remoção de evidência: purga outbox_files e limpa cached_respostas
   * 4. Enfileira na outbox_mutations (com coalescência)
   * 5. Se online e remoção: executa update direto no Supabase
   * 6. Se online: drena a fila via syncEngine.syncNow(true)
   */
  const persistRespostaTransactional = async (
    perguntaId: string,
    updates: {
      conforme?: boolean | null;
      nao_se_aplica?: boolean;
      observacao?: string;
      evidenciaUrl?: string | null;
      fileId?: string;
      evidenciaUploadedAt?: string;
    }
  ) => {
    const canonicalId = normalizePerguntaId(perguntaId);
    const mutTs = Date.now();
    lastMutationAtRef.current[canonicalId] = mutTs;
    if (canonicalId !== perguntaId) {
      lastMutationAtRef.current[perguntaId] = mutTs;
    }

    const nowIso = updates.evidenciaUploadedAt || new Date().toISOString();
    const pergunta = perguntas.find(p => p.id === canonicalId || p.id === perguntaId);
    const numCrit = pergunta?.numero_criterio || '';

    const currentAns = respostasRef.current[canonicalId] || respostasRef.current[perguntaId] || respostas[canonicalId] || respostas[perguntaId] || {};
    const isRemovingEvidence = updates.evidenciaUrl === null;
    if (isRemovingEvidence) {
      markEvidenceDeleted(canonicalId);
    }

    let nextEvidenciaUrl = currentAns.evidenciaUrl || null;
    if (updates.evidenciaUrl !== undefined) {
      nextEvidenciaUrl = updates.evidenciaUrl;
    }

    const nextStateForId: RespostaItem = {
      conforme: updates.conforme !== undefined ? updates.conforme : (currentAns.conforme ?? null),
      nao_se_aplica: updates.nao_se_aplica !== undefined ? updates.nao_se_aplica : (currentAns.nao_se_aplica ?? false),
      observacao: updates.observacao !== undefined ? updates.observacao : (currentAns.observacao || ''),
      evidenciaUrl: nextEvidenciaUrl,
      numero_criterio: numCrit,
      evidencia_uploaded_at: isRemovingEvidence
        ? null
        : (updates.evidenciaUploadedAt || currentAns.evidencia_uploaded_at || (nextEvidenciaUrl ? nowIso : null)),
      updated_at: nowIso
    };

    const aliasKeysToClean = new Set<string>();
    if (isRemovingEvidence) {
      if (perguntaId !== canonicalId) aliasKeysToClean.add(perguntaId);
      if (numCrit) {
        aliasKeysToClean.add(numCrit);
        aliasKeysToClean.add(`rtrs-criterio-${numCrit}`);
      }
    }

    // Atualização síncrona imediata da referência para eliminar concorrência do React 19
    const nextRefMap = {
      ...respostasRef.current,
      [canonicalId]: nextStateForId,
      ...(!isRemovingEvidence && canonicalId !== perguntaId ? { [perguntaId]: nextStateForId } : {})
    };
    aliasKeysToClean.forEach(k => { delete nextRefMap[k]; });
    respostasRef.current = nextRefMap;

    // 1. Atualização instantânea da UI (Single Source of Truth em Dexie + React)
    setRespostas(prev => {
      const next = { ...prev, [canonicalId]: nextStateForId };
      if (!isRemovingEvidence && canonicalId !== perguntaId) {
        next[perguntaId] = nextStateForId;
      }
      aliasKeysToClean.forEach(k => { delete next[k]; });
      return next;
    });

    // 2. Resolução do ID de auditoria
    const activeId = await getOrCreateRealAuditoriaId();
    const auditIdToUse = activeId || currentAuditoriaId || auditoriaId;

    if (auditIdToUse) {
      // 3. Gravação Atômica Unificada via recordAuditChange (Unified WAL)
      // Grava simultaneamente em db.cached_respostas e db.sync_journal
      const safeConformeForDb = nextStateForId.conforme !== null && nextStateForId.conforme !== undefined
        ? nextStateForId.conforme
        : false;

      await recordAuditChange({
        auditoria_id: auditIdToUse,
        pergunta_id: canonicalId,
        conforme: safeConformeForDb,
        nao_se_aplica: nextStateForId.nao_se_aplica ?? false,
        observacoes: nextStateForId.observacao,
        evidencia_url: nextStateForId.evidenciaUrl,
        is_explicit_delete: isRemovingEvidence,
        numero_criterio: numCrit,
        status: 'pending',
        created_at: Date.now(),
        updated_at: nowIso,
        attempts: 0
      });

      // 4. Se for remoção de evidência, limpa vestígios locais
      if (updates.evidenciaUrl === null) {
        await removeEvidenceLocally(auditIdToUse, canonicalId);
        if (canonicalId !== perguntaId) {
          await removeEvidenceLocally(auditIdToUse, perguntaId);
        }
      }

      touchAuditoriaTimestamp(auditIdToUse, nowIso);

        // 5. Fast-path online: se conectado e auditoria não for sintética, grava imediatamente no Supabase
        if (isDeviceOnline && !auditIdToUse.startsWith('mock-') && !auditIdToUse.startsWith('assigned-pend-')) {
          let directSuccess = false;
          try {
            // Verifica se existe evidência prévia no cache local que deve ser preservada
            let finalOnlineEvidenciaUrl = nextStateForId.evidenciaUrl || null;
            if (!isRemovingEvidence && !finalOnlineEvidenciaUrl) {
              try {
                const existingCached = await db.cached_respostas.get([auditIdToUse, canonicalId]);
                if (existingCached?.evidencia_url && !existingCached.evidencia_url.startsWith('blob:')) {
                  finalOnlineEvidenciaUrl = existingCached.evidencia_url;
                }
              } catch {}
            }

            const payload: any = {
              auditoria_id: auditIdToUse,
              pergunta_id: canonicalId,
              conforme: safeConformeForDb,
              nao_se_aplica: nextStateForId.nao_se_aplica ?? false,
              observacoes: nextStateForId.observacao || '',
              updated_at: nowIso
            };

            // BLINDAGEM DE OURO: Só inclui evidencia_url se for exclusão explícita OU se tiver uma URL válida.
            // Se for apenas atualização de conformidade/observação e não houver URL nova, NUNCA envia evidencia_url: null!
            if (isRemovingEvidence) {
              payload.evidencia_url = null;
            } else if (finalOnlineEvidenciaUrl) {
              payload.evidencia_url = finalOnlineEvidenciaUrl;
            }

            let { error: dbErr } = await supabase
              .from('respostas_auditoria')
              .upsert(payload, { onConflict: 'auditoria_id,pergunta_id' });

            // Auto-criar auditoria pai caso ainda não exista no servidor (FK 23503)
            if (dbErr && ((dbErr as any).code === '23503' || dbErr.message?.includes('auditoria_id'))) {
              const cachedAud = await db.cached_auditorias.get(auditIdToUse);
              const targetPropId = propriedadeId || cachedAud?.propriedade_id;
              if (targetPropId && !targetPropId.startsWith('mock-')) {
                await supabase.from('auditorias').upsert([{
                  id: auditIdToUse,
                  propriedade_id: targetPropId,
                  tecnico_responsavel_id: modo !== 'autoavaliacao' ? (user?.id || cachedAud?.tecnico_responsavel_id || null) : (cachedAud?.tecnico_responsavel_id || null),
                  status: modo === 'autoavaliacao' ? 'Autoavaliação' : 'Em Andamento',
                  data_agendamento: cachedAud?.data_agendamento || nowIso,
                  updated_at: nowIso
                }], { onConflict: 'id' });
                const retryUpsert = await supabase
                  .from('respostas_auditoria')
                  .upsert(payload, { onConflict: 'auditoria_id,pergunta_id' });
                dbErr = retryUpsert.error;
              }
            }

            if (!dbErr) {
              directSuccess = true;
              // Atualizar auditorias updated_at
              supabase.from('auditorias').update({ updated_at: nowIso }).eq('id', auditIdToUse).then(() => {});

              // Se for remoção de evidência, expurga arquivos correspondentes nos buckets evidencias e documentos-e-midias
              if (updates.evidenciaUrl === null) {
                const prefix1 = `evidencia_${auditIdToUse}_${canonicalId}`;
                const prefix2 = `${auditIdToUse}_${canonicalId}`;
                const [res1, res2, res3, resSec1, resSec2] = await Promise.all([
                  supabase.storage.from('evidencias').list('', { search: prefix1 }),
                  supabase.storage.from('evidencias').list('', { search: prefix2 }),
                  supabase.storage.from('evidencias').list('evidencias', { search: prefix2 }),
                  supabase.storage.from('documentos-e-midias').list('', { search: prefix1 }),
                  supabase.storage.from('documentos-e-midias').list('', { search: prefix2 })
                ]);
                const filesToDelete: string[] = [];
                const secFilesToDelete: string[] = [];
                if (res1.data) res1.data.forEach((f: any) => filesToDelete.push(f.name));
                if (res2.data) res2.data.forEach((f: any) => filesToDelete.push(f.name));
                if (res3.data) res3.data.forEach((f: any) => filesToDelete.push(`evidencias/${f.name}`));
                if (resSec1.data) resSec1.data.forEach((f: any) => secFilesToDelete.push(f.name));
                if (resSec2.data) resSec2.data.forEach((f: any) => secFilesToDelete.push(f.name));

                if (currentAns.evidenciaUrl && typeof currentAns.evidenciaUrl === 'string') {
                  const pubMatch = currentAns.evidenciaUrl.match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)/);
                  if (pubMatch) {
                    const bucketName = pubMatch[1];
                    const pathInBucket = decodeURIComponent(pubMatch[2].split('?')[0]);
                    if (bucketName === 'documentos-e-midias') {
                      secFilesToDelete.push(pathInBucket);
                    } else {
                      filesToDelete.push(pathInBucket);
                    }
                  } else if (currentAns.evidenciaUrl.includes('/evidencias/')) {
                    const splitted = currentAns.evidenciaUrl.split('/evidencias/');
                    if (splitted[1]) filesToDelete.push(decodeURIComponent(splitted[1].split('?')[0]));
                  }
                }

                await Promise.all([
                  filesToDelete.length > 0 ? supabase.storage.from('evidencias').remove([...new Set(filesToDelete)]) : Promise.resolve(),
                  secFilesToDelete.length > 0 ? supabase.storage.from('documentos-e-midias').remove([...new Set(secFilesToDelete)]) : Promise.resolve()
                ]);
              }

              // Remover o item do db.sync_journal
              await removeJournalItem(auditIdToUse, canonicalId);
              if (canonicalId !== perguntaId) {
                await removeJournalItem(auditIdToUse, perguntaId);
              }
              // Disparar notifyOutboxChange()
              notifyOutboxChange();

              // Disparar evento customizado
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('ms:audit-updated', { detail: { auditoriaId: auditIdToUse } }));
              }

              // Sincronização em tempo real de pendências RTRS apenas no fluxo técnico/auditoria
              if (modo !== 'autoavaliacao') {
                try {
                  const targetPropId = propriedadeId || (await db.cached_auditorias.get(auditIdToUse))?.propriedade_id;
                  if (targetPropId && !targetPropId.startsWith('mock-') && pergunta?.numero_criterio) {
                    const critTitulo = `Não conformidade - Critério ${pergunta.numero_criterio}`;
                    if (nextStateForId.conforme === false && !nextStateForId.nao_se_aplica) {
                      supabase.from('pendencias').upsert({
                        propriedade_id: targetPropId,
                        titulo: critTitulo,
                        descricao: `Ação necessária para atender ao critério ${pergunta.numero_criterio}: "${pergunta.enunciado || pergunta.criterio}". Observação: ${nextStateForId.observacao || 'Nenhuma observação informada.'}`,
                        status: 'Pendente',
                        prazo: pergunta.ponderacao === 'Imediata' ? new Date(Date.now() + 15 * 86400000).toISOString().split('T')[0] : new Date(Date.now() + 60 * 86400000).toISOString().split('T')[0],
                        tecnico_responsavel_id: user?.id || null
                      }, { onConflict: 'propriedade_id,titulo' }).then(() => {});
                    } else if (nextStateForId.conforme === true || nextStateForId.nao_se_aplica) {
                      supabase.from('pendencias').update({
                        status: 'Resolvida',
                        resolucao_descricao: 'Critério validado em conformidade pelo técnico.',
                        updated_at: nowIso
                      }).eq('propriedade_id', targetPropId).eq('titulo', critTitulo).then(() => {});
                    }
                  }
                } catch (e) {}
              }
            } else {
              console.warn('[QuestionarioRTRS] Falha no upsert direto de resposta, SyncEngine assumirá em background:', dbErr);
            }
          } catch (fastErr) {
            console.warn('[QuestionarioRTRS] Erro no fast-path online de resposta:', fastErr);
          }

          // Se o fast-path direto falhou por oscilação, o syncNow assume em background
          if (!directSuccess) {
            syncEngine.syncNow(true);
          }
        }
    }
  };

  const handleResposta = (id: string, valor: boolean | 'nao_se_aplica') => {
    if (valor === 'nao_se_aplica') {
      persistRespostaTransactional(id, { conforme: false, nao_se_aplica: true });
    } else {
      persistRespostaTransactional(id, { conforme: valor, nao_se_aplica: false });
    }
  };

  const handleObservacao = (id: string, observacao: string) => {
    persistRespostaTransactional(id, { observacao });
  };

  const handleOpenEvidencia = (url?: string | null, perguntaId?: string, allUrls?: string[], startIndex = 0) => {
    const clean = url ? cleanEvidenceUrl(url) : null;
    const validGallery = (allUrls && allUrls.length > 0 ? allUrls : clean ? [clean] : [])
      .map((u) => cleanEvidenceUrl(u))
      .filter((u): u is string => Boolean(u));

    if (validGallery.length === 0) return;
    setActiveModalPerguntaId(perguntaId || null);

    if (validGallery.length > 1 || (clean && validGallery.length > 0)) {
      const idx = clean ? Math.max(0, validGallery.indexOf(clean)) : startIndex;
      const perguntaObj = perguntaId
        ? perguntas.find((p) => p.id === perguntaId || normalizePerguntaId(p.id) === normalizePerguntaId(perguntaId))
        : undefined;
      setGalleryPreview({
        urls: validGallery,
        index: idx >= 0 ? idx : startIndex,
        title: perguntaObj ? `Critério ${perguntaObj.numero_criterio} — Evidências` : undefined
      });
      return;
    }

    if (!clean) return;

    if (isPdfEvidence(clean)) {
      setPdfAmpliado(clean);
      return;
    }

    setFotoAmpliada(clean);

    const targetAuditId = currentAuditoriaId || auditoriaId;
    if (targetAuditId && perguntaId) {
      resolveEvidenceUrlAsync({
        url: clean,
        auditoriaId: targetAuditId,
        perguntaId
      }).then(resolved => {
        if (resolved && resolved !== clean) {
          setFotoAmpliada(resolved);
        }
      }).catch(err => {
        console.warn('[QuestionarioRTRS] Aviso na auto-resolução de evidência:', err);
      });
    }
  };

  // Compactador leve de imagem para fallback base64 (garante < 300KB para não estourar o limite de payload do PostgREST)
  const compressImageForFallback = (file: File): Promise<string> => {
    return new Promise((resolve) => {
      if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const MAX_WIDTH = 1280;
          const MAX_HEIGHT = 1280;
          let width = img.width;
          let height = img.height;

          if (width > height) {
            if (width > MAX_WIDTH) {
              height = Math.round((height * MAX_WIDTH) / width);
              width = MAX_WIDTH;
            }
          } else {
            if (height > MAX_HEIGHT) {
              width = Math.round((width * MAX_HEIGHT) / height);
              height = MAX_HEIGHT;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', 0.82));
          } else {
            resolve((e.target?.result as string) || '');
          }
        };
        img.onerror = () => resolve((e.target?.result as string) || '');
        img.src = (e.target?.result as string) || '';
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  };

  const dataUrlToMemoryBlob = (dataUrl: string, defaultMime = 'image/jpeg'): Blob | null => {
    try {
      if (!dataUrl || !dataUrl.startsWith('data:')) return null;
      const parts = dataUrl.split(',');
      if (parts.length < 2) return null;
      const mimeMatch = parts[0].match(/:(.*?);/);
      const mime = mimeMatch ? mimeMatch[1] : defaultMime;
      const bstr = atob(parts[1]);
      let n = bstr.length;
      const u8arr = new Uint8Array(n);
      while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
      }
      return new Blob([u8arr.buffer], { type: mime });
    } catch (e) {
      return null;
    }
  };

  const handleUploadEvidencia = async (id: string, filesInput: File | FileList | File[]) => {
    const rawFiles: File[] =
      filesInput instanceof File
        ? [filesInput]
        : Array.from(filesInput || []);

    if (rawFiles.length === 0) return;

    const canonicalId = normalizePerguntaId(id);
    const currentAnsSnapshot =
      respostasRef.current[canonicalId] ||
      respostasRef.current[id] ||
      respostas[canonicalId] ||
      respostas[id] ||
      {};
    const existingList = extractEvidenceList({
      evidencias: currentAnsSnapshot.evidencias,
      evidencia_url: currentAnsSnapshot.evidenciaUrl
    });

    const availableSlots = MAX_EVIDENCES_PER_CRITERION - existingList.length;
    if (availableSlots <= 0) {
      warning(`Limite máximo de ${MAX_EVIDENCES_PER_CRITERION} anexos por critério atingido. Remova um anexo para adicionar outro.`);
      return;
    }

    let filesToProcess = rawFiles.filter((f) => f && f.size > 0);
    if (filesToProcess.length === 0) {
      error('O arquivo selecionado está vazio ou corrompido (0 bytes).');
      return;
    }
    if (filesToProcess.length > availableSlots) {
      warning(`Limite de ${MAX_EVIDENCES_PER_CRITERION} anexos por critério. Serão adicionados apenas os ${availableSlots} primeiros arquivo(s).`);
      filesToProcess = filesToProcess.slice(0, availableSlots);
    }

    setCameraLoadingId(id);
    try {
      const uploadStartedAt = Date.now();
      clearEvidenceDeleted(canonicalId);
      lastMutationAtRef.current[canonicalId] = uploadStartedAt;
      if (canonicalId !== id) {
        lastMutationAtRef.current[id] = uploadStartedAt;
      }

      const nowIso = new Date().toISOString();
      const activeId = await getOrCreateRealAuditoriaId();
      const auditIdToUse = activeId || currentAuditoriaId || auditoriaId;
      const numCrit = perguntas.find(p => p.id === canonicalId || p.id === id)?.numero_criterio || '';

      const preparedItems: Array<{
        attachmentId: string;
        safeUploadBlob: Blob;
        fileName: string;
        filePath: string;
        finalMime: string;
        previewUrl: string;
      }> = [];

      for (let idx = 0; idx < filesToProcess.length; idx++) {
        const file = filesToProcess[idx];
        const rawExt = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '');
        const isImageFile = file.type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'].includes(rawExt);

        // Valida tamanho antes de processar arquivos não-imagem (ex.: PDFs grandes) para não travar a fila offline
        if (!isImageFile && file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
          warning(getFileTooLargeMessage(file.name, file.size));
          continue;
        }

        let rawMemoryBlob: Blob | null = null;
        try {
          const buf = await file.arrayBuffer();
          if (buf && buf.byteLength > 0) {
            rawMemoryBlob = new Blob([buf], { type: file.type || 'image/jpeg' });
          }
        } catch {}

        let previewUrl = '';
        if (isImageFile || file.type === 'application/pdf' || rawExt === 'pdf') {
          previewUrl = await compressImageForFallback(file);
        }
        if (!previewUrl) {
          previewUrl = URL.createObjectURL(rawMemoryBlob || file);
        }

        let safeUploadBlob: Blob = rawMemoryBlob || file;
        let finalExt = rawExt === 'jpeg' || rawExt === 'heic' || rawExt === 'heif' ? 'jpg' : (rawExt || 'jpg');
        let finalMime = file.type && file.type !== 'text/plain'
          ? file.type
          : (finalExt === 'png' ? 'image/png' : finalExt === 'pdf' ? 'application/pdf' : finalExt === 'webp' ? 'image/webp' : 'image/jpeg');

        if (isImageFile && previewUrl.startsWith('data:image/jpeg')) {
          const compressedBlob = dataUrlToMemoryBlob(previewUrl, 'image/jpeg');
          if (compressedBlob && compressedBlob.size > 0) {
            safeUploadBlob = compressedBlob;
            finalExt = 'jpg';
            finalMime = 'image/jpeg';
          }
        } else if (previewUrl.startsWith('data:') && !rawMemoryBlob) {
          const fallbackBlob = dataUrlToMemoryBlob(previewUrl, finalMime);
          if (fallbackBlob && fallbackBlob.size > 0) {
            safeUploadBlob = fallbackBlob;
          }
        }

        if (safeUploadBlob.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
          warning(getFileTooLargeMessage(file.name, safeUploadBlob.size));
          continue;
        }

        const fileName = `evidencia_${auditIdToUse || 'temp'}_${canonicalId}_${Date.now()}_${idx}.${finalExt}`;
        preparedItems.push({
          attachmentId: generateUUID(),
          safeUploadBlob,
          fileName,
          filePath: fileName,
          finalMime,
          previewUrl
        });
      }

      if (preparedItems.length === 0) {
        return;
      }

      const newPreviewAttachments: EvidenceAttachment[] = preparedItems.map((pi) => ({
        url: pi.previewUrl,
        uploaded_at: nowIso,
        nome: pi.fileName,
        mime_type: pi.finalMime
      }));

      const combinedPreviewList = extractEvidenceList({
        evidencias: [...existingList, ...newPreviewAttachments],
        updated_at: nowIso
      });

      const currentAns = respostasRef.current[canonicalId] || respostasRef.current[id] || currentAnsSnapshot;
      const safeConforme = currentAns.conforme ?? false;
      const safeNaoSeAplica = currentAns.nao_se_aplica ?? false;
      const safeObservacoes = currentAns.observacao || '';

      const updatedItem: RespostaItem = {
        ...currentAns,
        conforme: safeConforme,
        nao_se_aplica: safeNaoSeAplica,
        evidenciaUrl: combinedPreviewList[0]?.url || preparedItems[0].previewUrl,
        evidencias: combinedPreviewList,
        numero_criterio: numCrit,
        evidencia_uploaded_at: nowIso,
        updated_at: nowIso
      };

      respostasRef.current = {
        ...respostasRef.current,
        [canonicalId]: updatedItem,
        ...(canonicalId !== id ? { [id]: updatedItem } : {})
      };

      setRespostas(prev => {
        const next = {
          ...prev,
          [canonicalId]: updatedItem
        };
        if (canonicalId !== id) {
          next[id] = next[canonicalId];
        }
        return next;
      });

      const deviceOnlineNow = typeof navigator !== 'undefined' ? navigator.onLine : isOnline;

      if (auditIdToUse) {
        const pendingAttachmentsPayload: PendingJournalAttachment[] = preparedItems.map((pi) => ({
          id: pi.attachmentId,
          file_blob: pi.safeUploadBlob,
          file_name: pi.fileName,
          mime_type: pi.finalMime,
          storage_path: pi.filePath,
          preview_url: pi.previewUrl,
          created_at: Date.now()
        }));

        await recordAuditChange({
          auditoria_id: auditIdToUse,
          pergunta_id: canonicalId,
          conforme: safeConforme,
          nao_se_aplica: safeNaoSeAplica,
          observacoes: safeObservacoes,
          file_blob: preparedItems[0].safeUploadBlob,
          file_name: preparedItems[0].fileName,
          mime_type: preparedItems[0].finalMime,
          storage_path: preparedItems[0].filePath,
          evidencia_url: combinedPreviewList[0]?.url || preparedItems[0].previewUrl,
          evidencias: combinedPreviewList,
          pending_attachments: pendingAttachmentsPayload,
          numero_criterio: numCrit,
          status: deviceOnlineNow ? 'syncing' : 'pending',
          created_at: Date.now(),
          updated_at: nowIso,
          attempts: 0
        });
        touchAuditoriaTimestamp(auditIdToUse, nowIso);
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms:evidence-uploaded', {
          detail: { perguntaId: canonicalId, auditoriaId: auditIdToUse, timestamp: nowIso }
        }));
        window.dispatchEvent(new CustomEvent('ms:outbox-changed'));
      }

      if (deviceOnlineNow && auditIdToUse && !auditIdToUse.startsWith('mock-') && !auditIdToUse.startsWith('assigned-pend-')) {
        let directSuccess = false;
        let cancelledByUserDelete = false;
        try {
          const uploadedMap = new Map<string, EvidenceAttachment>();

          for (const pi of preparedItems) {
            let finalRemoteUrl = '';
            const upRes = await supabase.storage
              .from('evidencias')
              .upload(pi.filePath, pi.safeUploadBlob, {
                cacheControl: '3600',
                upsert: true,
                contentType: pi.finalMime
              });

            if (!upRes.error) {
              const { data: pubData } = supabase.storage.from('evidencias').getPublicUrl(pi.filePath);
              finalRemoteUrl = pubData?.publicUrl || '';
            } else if (isPayloadTooLargeError(upRes.error)) {
              error(getFileTooLargeMessage(pi.fileName, pi.safeUploadBlob.size));
              continue;
            } else {
              const secRes = await supabase.storage
                .from('documentos-e-midias')
                .upload(pi.filePath, pi.safeUploadBlob, {
                  cacheControl: '3600',
                  upsert: true,
                  contentType: pi.finalMime
                });
              if (!secRes.error) {
                const { data: secPub } = supabase.storage.from('documentos-e-midias').getPublicUrl(pi.filePath);
                finalRemoteUrl = secPub?.publicUrl || '';
              }
            }

            if (!finalRemoteUrl && pi.previewUrl.startsWith('data:')) {
              finalRemoteUrl = pi.previewUrl;
            }

            if (finalRemoteUrl) {
              uploadedMap.set(pi.previewUrl, {
                url: finalRemoteUrl,
                uploaded_at: nowIso,
                nome: pi.fileName,
                mime_type: pi.finalMime
              });
            }
          }

          if (
            isEvidenceTombstoned(canonicalId) ||
            (respostasRef.current[canonicalId]?.evidenciaUrl === null &&
              (lastMutationAtRef.current[canonicalId] || 0) > uploadStartedAt)
          ) {
            cancelledByUserDelete = true;
            const paths = preparedItems.map((pi) => pi.filePath);
            await Promise.all([
              supabase.storage.from('evidencias').remove(paths),
              supabase.storage.from('documentos-e-midias').remove(paths)
            ]).catch(() => {});
          }

          if (uploadedMap.size === preparedItems.length && !cancelledByUserDelete) {
            const freshCached = await db.cached_respostas.get([auditIdToUse, canonicalId]);
            const freshState = respostasRef.current[canonicalId] || respostasRef.current[id] || {};

            const freshConforme = freshCached?.conforme !== undefined && freshCached?.conforme !== null
              ? freshCached.conforme
              : (freshState.conforme !== undefined && freshState.conforme !== null ? freshState.conforme : safeConforme);

            const freshNaoSeAplica = freshCached?.nao_se_aplica !== undefined
              ? freshCached.nao_se_aplica
              : (freshState.nao_se_aplica !== undefined ? freshState.nao_se_aplica : safeNaoSeAplica);

            const freshObservacoes = freshCached?.observacoes !== undefined && freshCached?.observacoes !== ''
              ? freshCached.observacoes
              : (freshState.observacao || safeObservacoes);

            const baseList = extractEvidenceList({
              evidencias: freshState.evidencias || freshCached?.evidencias || existingList,
              evidencia_url: freshState.evidenciaUrl || freshCached?.evidencia_url
            });

            const finalRemoteList = extractEvidenceList({
              evidencias: baseList.map((ev) => uploadedMap.get(ev.url) || ev),
              updated_at: nowIso
            });

            if (finalRemoteList.length === 0) {
              uploadedMap.forEach((v) => finalRemoteList.push(v));
            }

            const primaryUrl = finalRemoteList[0]?.url || null;
            const payload = {
              auditoria_id: auditIdToUse,
              pergunta_id: canonicalId,
              conforme: freshConforme,
              nao_se_aplica: freshNaoSeAplica,
              observacoes: freshObservacoes,
              evidencia_url: primaryUrl,
              evidencias: finalRemoteList,
              updated_at: nowIso
            };

            let { error: dbErr } = await supabase
              .from('respostas_auditoria')
              .upsert(payload, { onConflict: 'auditoria_id,pergunta_id' });

            if (dbErr && ((dbErr as any).code === '23503' || dbErr.message?.includes('auditoria_id'))) {
              const cachedAud = await db.cached_auditorias.get(auditIdToUse);
              const targetPropId = propriedadeId || cachedAud?.propriedade_id;
              if (targetPropId && !targetPropId.startsWith('mock-')) {
                await supabase.from('auditorias').upsert([{
                  id: auditIdToUse,
                  propriedade_id: targetPropId,
                  tecnico_responsavel_id: modo !== 'autoavaliacao' ? (user?.id || cachedAud?.tecnico_responsavel_id || null) : (cachedAud?.tecnico_responsavel_id || null),
                  status: modo === 'autoavaliacao' ? 'Autoavaliação' : 'Em Andamento',
                  data_agendamento: cachedAud?.data_agendamento || nowIso,
                  updated_at: nowIso
                }], { onConflict: 'id' });
                const retryUpsert = await supabase
                  .from('respostas_auditoria')
                  .upsert(payload, { onConflict: 'auditoria_id,pergunta_id' });
                dbErr = retryUpsert.error;
              }
            }

            if (!dbErr) {
              if (
                isEvidenceTombstoned(canonicalId) ||
                (respostasRef.current[canonicalId]?.evidenciaUrl === null &&
                  (lastMutationAtRef.current[canonicalId] || 0) > uploadStartedAt)
              ) {
                cancelledByUserDelete = true;
              } else {
                directSuccess = true;
                supabase.from('auditorias').update({ updated_at: nowIso }).eq('id', auditIdToUse).then(() => {});

                await db.cached_respostas.put({
                  auditoria_id: auditIdToUse,
                  pergunta_id: canonicalId,
                  conforme: freshConforme,
                  nao_se_aplica: freshNaoSeAplica,
                  observacoes: freshObservacoes,
                  evidencia_url: primaryUrl,
                  evidencias: finalRemoteList,
                  numero_criterio: numCrit,
                  updated_at: nowIso,
                  evidencia_uploaded_at: nowIso,
                  data_envio: nowIso
                });
                await removeJournalItem(auditIdToUse, canonicalId);
                if (canonicalId !== id) {
                  await removeJournalItem(auditIdToUse, id);
                }
                notifyOutboxChange();

                setRespostas(prev => {
                  const curr = prev[canonicalId] || prev[id] || currentAns;
                  const updated = {
                    ...prev,
                    [canonicalId]: {
                      ...curr,
                      conforme: freshConforme,
                      nao_se_aplica: freshNaoSeAplica,
                      observacao: freshObservacoes,
                      evidenciaUrl: primaryUrl,
                      evidencias: finalRemoteList,
                      evidencia_uploaded_at: nowIso,
                      updated_at: nowIso
                    }
                  };
                  if (canonicalId !== id) updated[id] = updated[canonicalId];
                  respostasRef.current = updated;
                  return updated;
                });

                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('ms:evidence-uploaded', {
                    detail: { perguntaId: canonicalId, auditoriaId: auditIdToUse, timestamp: nowIso, url: primaryUrl }
                  }));
                  window.dispatchEvent(new CustomEvent('ms:audit-updated', {
                    detail: { auditoriaId: auditIdToUse }
                  }));
                  window.dispatchEvent(new CustomEvent('ms:sync-complete', {
                    detail: { drainedCount: preparedItems.length, errorCount: 0 }
                  }));
                }
              }
            }
          }
        } catch (directErr) {
          console.warn('[QuestionarioRTRS] Oscilação no upload direto; SyncEngine assumirá em background:', directErr);
        }

        if (!cancelledByUserDelete && !directSuccess) {
          try {
            const jItem = await db.sync_journal
              .where('[auditoria_id+pergunta_id]')
              .equals([auditIdToUse, canonicalId])
              .first();
            if (jItem?.id && jItem.status === 'syncing' && !jItem.is_explicit_delete) {
              await db.sync_journal.update(jItem.id, { status: 'pending', updated_at: new Date().toISOString() });
            }
          } catch {}
          syncEngine.syncNow(true);
        }

        if (!cancelledByUserDelete) {
          if (directSuccess) {
            success(preparedItems.length > 1 ? `${preparedItems.length} anexos sincronizados com sucesso!` : 'Evidência sincronizada com sucesso na nuvem!');
          } else {
            success('Anexo(s) salvo(s) e sincronizando em segundo plano...');
          }
        }
      } else {
        success(preparedItems.length > 1 ? `${preparedItems.length} anexos salvos no aparelho.` : 'Evidência salva no aparelho. O envio ocorrerá automaticamente assim que a conexão for restabelecida.');
      }
    } catch (err: any) {
      console.error('Erro ao processar evidência:', err);
      error('Falha ao anexar imagem de evidência.');
    } finally {
      setCameraLoadingId(null);
    }
  };

  const handleRemoveEvidencia = async (id: string, targetUrl?: string) => {
    const removalKey = targetUrl ? `${id}::${targetUrl}` : id;
    if (removingEvidenceId === removalKey) return;
    setRemovingEvidenceId(removalKey);

    try {
      const canonicalId = normalizePerguntaId(id);
      const inputEl = document.getElementById(`file-input-${id}`) as HTMLInputElement | null;
      if (inputEl) inputEl.value = '';

      if (activeModalPerguntaId && normalizePerguntaId(activeModalPerguntaId) === canonicalId) {
        setFotoAmpliada(null);
        setPdfAmpliado(null);
        setGalleryPreview(null);
        setActiveModalPerguntaId(null);
      }

      const currentAns = respostasRef.current[canonicalId] || respostasRef.current[id] || respostas[canonicalId] || respostas[id];
      const currentList = extractEvidenceList({
        evidencias: currentAns?.evidencias,
        evidencia_url: currentAns?.evidenciaUrl
      });

      if (!targetUrl || currentList.length <= 1) {
        // Remoção total (último ou único anexo)
        await persistRespostaTransactional(id, { evidenciaUrl: null });
      } else {
        // Remoção seletiva de apenas 1 anexo preservando os demais
        const activeId = await getOrCreateRealAuditoriaId();
        const auditIdToUse = activeId || currentAuditoriaId || auditoriaId;
        const remaining = currentList.filter((ev) => ev.url !== targetUrl);
        const primaryUrl = remaining[0]?.url || null;
        const nowIso = new Date().toISOString();

        const updatedItem: RespostaItem = {
          conforme: currentAns?.conforme ?? false,
          nao_se_aplica: currentAns?.nao_se_aplica ?? false,
          observacao: currentAns?.observacao || '',
          evidenciaUrl: primaryUrl,
          evidencias: remaining,
          numero_criterio: currentAns?.numero_criterio,
          updated_at: nowIso
        };

        respostasRef.current = {
          ...respostasRef.current,
          [canonicalId]: updatedItem,
          ...(canonicalId !== id ? { [id]: updatedItem } : {})
        };
        setRespostas((prev) => {
          const next = { ...prev, [canonicalId]: updatedItem };
          if (canonicalId !== id) next[id] = updatedItem;
          return next;
        });

        if (auditIdToUse) {
          await removeSingleEvidenceLocally(auditIdToUse, canonicalId, targetUrl);
          touchAuditoriaTimestamp(auditIdToUse, nowIso);

          if (isDeviceOnline && !auditIdToUse.startsWith('mock-') && !auditIdToUse.startsWith('assigned-pend-')) {
            try {
              const { error: updErr } = await supabase
                .from('respostas_auditoria')
                .upsert({
                  auditoria_id: auditIdToUse,
                  pergunta_id: canonicalId,
                  conforme: updatedItem.conforme ?? false,
                  nao_se_aplica: updatedItem.nao_se_aplica ?? false,
                  observacoes: updatedItem.observacao || '',
                  evidencia_url: primaryUrl,
                  evidencias: remaining,
                  updated_at: nowIso
                }, { onConflict: 'auditoria_id,pergunta_id' });

              if (!updErr && targetUrl.startsWith('http')) {
                const pubMatch = targetUrl.match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)/);
                if (pubMatch) {
                  const bucketName = pubMatch[1];
                  const pathInBucket = decodeURIComponent(pubMatch[2].split('?')[0]);
                  await supabase.storage.from(bucketName).remove([pathInBucket]).catch(() => {});
                }
              }
              if (!updErr) {
                await removeJournalItem(auditIdToUse, canonicalId);
                notifyOutboxChange();
              }
            } catch {}
          }
        }
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms:evidence-uploaded', { detail: { perguntaId: canonicalId } }));
        window.dispatchEvent(new CustomEvent('ms:outbox-changed'));
      }

      if (isDeviceOnline) {
        info('Anexo removido com sucesso.');
      } else {
        info('Anexo removido do aparelho.');
      }
    } finally {
      setRemovingEvidenceId(null);
    }
  };

  const getOrCreateRealAuditoriaId = async (): Promise<string | null> => {
    let activeId = currentAuditoriaId;
    const isSynthetic = !activeId || activeId.startsWith('mock-') || activeId.startsWith('assigned-pend-');

    if (!isSynthetic && activeId) {
      return activeId;
    }

    const cleanName = (propriedadeNome || '').split('-')[0].trim();
    const cleanNameLower = cleanName.toLowerCase();

    // 1. Tentar resolver LOCALMENTE em db.cached_auditorias (0ms, 100% offline-first)
    try {
      const cachedAudits = await db.cached_auditorias.toArray();
      const match = cachedAudits.find(a => {
        const farmName = (a.propriedades?.nome_fazenda || '').toLowerCase();
        const matchesName = cleanNameLower && (farmName.includes(cleanNameLower) || cleanNameLower.includes(farmName));
        const matchesProp = propriedadeId && !propriedadeId.startsWith('mock-') && a.propriedade_id === propriedadeId;
        return matchesName || matchesProp;
      });

      if (match?.id && !match.id.startsWith('mock-') && !match.id.startsWith('assigned-pend-')) {
        console.log(`[QuestionarioRTRS] Auditoria resolvida localmente via Dexie: ${match.id} (${match.propriedades?.nome_fazenda})`);
        setCurrentAuditoriaId(match.id);
        return match.id;
      }
    } catch (localErr) {
      console.warn('[QuestionarioRTRS] Falha ao consultar cached_auditorias localmente:', localErr);
    }

    // 2. Se online, consultar Supabase
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      let targetPropId = propriedadeId;

      if (!targetPropId || targetPropId.startsWith('mock-')) {
        try {
          const { data: foundProp } = await supabase
            .from('propriedades')
            .select('id')
            .ilike('nome_fazenda', `%${cleanName}%`)
            .limit(1)
            .maybeSingle();

          if (foundProp?.id) {
            targetPropId = foundProp.id;
          } else {
            const { data: firstProp } = await supabase
              .from('propriedades')
              .select('id')
              .limit(1)
              .maybeSingle();
            if (firstProp?.id) targetPropId = firstProp.id;
          }
        } catch (e) {}
      }

      if (targetPropId && !targetPropId.startsWith('mock-')) {
        try {
          const { data: existingAudit } = await supabase
            .from('auditorias')
            .select('id')
            .eq('propriedade_id', targetPropId)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (existingAudit?.id) {
            activeId = existingAudit.id;
            setCurrentAuditoriaId(existingAudit.id);
          } else {
            const { data: newAudit, error: createError } = await supabase
              .from('auditorias')
              .insert([{
                propriedade_id: targetPropId,
                tecnico_responsavel_id: modo !== 'autoavaliacao' ? (user?.id || null) : null,
                status: modo === 'autoavaliacao' ? 'Autoavaliação' : 'Em Andamento',
                data_agendamento: new Date().toISOString()
              }])
              .select('id')
              .single();

            if (!createError && newAudit?.id) {
              activeId = newAudit.id;
              setCurrentAuditoriaId(newAudit.id);
            }
          }
        } catch (err) {
          console.warn('Erro ao resolver/criar auditoria remota:', err);
        }
      }
    }

    // 3. Contingência Offline Estrita: se ainda sintético ou sem ID, cria entrada em cached_auditorias
    if (isSynthetic || !activeId) {
      const stableOfflineId = generateUUID();
      try {
        await db.cached_auditorias.put({
          id: stableOfflineId,
          propriedade_id: propriedadeId || generateUUID(),
          status: modo === 'autoavaliacao' ? 'Autoavaliação' : 'Em Andamento',
          propriedades: {
            id: propriedadeId || generateUUID(),
            nome_fazenda: cleanName || 'Fazenda',
            nome_produtor: 'Produtor'
          },
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        });
        setCurrentAuditoriaId(stableOfflineId);
        return stableOfflineId;
      } catch (saveErr) {
        console.warn('[QuestionarioRTRS] Erro ao salvar auditoria offline de contingência:', saveErr);
        return stableOfflineId;
      }
    }

    return activeId;
  };

  const isPerguntaRespondida = (p: { id: string }) => {
    const r = respostas[p.id] || respostas[normalizePerguntaId(p.id)];
    return r && (r.nao_se_aplica === true || (r.conforme !== null && r.conforme !== undefined));
  };

  const handleGoToNextPending = () => {
    const next = perguntas.find(p => !isPerguntaRespondida(p));
    if (next) {
      if (activeMainTab !== 'criterios') {
        setActiveMainTab('criterios');
      }
      if (next.secao && next.secao !== secaoAtiva) {
        setSecaoAtiva(next.secao);
      }
      setTimeout(() => {
        const el = document.getElementById(`pergunta-${next.id}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('ring-2', 'ring-emerald-400');
          setTimeout(() => el.classList.remove('ring-2', 'ring-emerald-400'), 1500);
        }
      }, 150);
    }
  };

  const handleSavePartial = async () => {
    const currentRespostas = { ...respostasRef.current, ...respostas };
    const answeredIds = Object.keys(currentRespostas).filter(id => {
      const r = currentRespostas[id];
      return r && (r.nao_se_aplica === true || (r.conforme !== null && r.conforme !== undefined));
    });
    if (answeredIds.length === 0) {
      warning('Responda ao menos um indicador para salvar o rascunho.');
      return;
    }

    setSavingPartial(true);
    isSubmittingRef.current = true;
    try {
      const activeId = await getOrCreateRealAuditoriaId();

      if (!activeId || activeId.startsWith('mock-') || activeId.startsWith('assigned-pend-')) {
        throw new Error('Não foi possível registrar ou vincular um ID de auditoria válido.');
      }

      const nowIso = new Date().toISOString();
      const createdAtMs = Date.now();
      const cacheBatch: any[] = [];
      const supabaseBatch: any[] = [];
      const journalBatch: any[] = [];
      const seenCanon = new Set<string>();

      for (const id of answeredIds) {
        const canonicalId = normalizePerguntaId(id);
        if (seenCanon.has(canonicalId)) continue;
        seenCanon.add(canonicalId);

        const ans = currentRespostas[canonicalId] || currentRespostas[id];
        const numCrit = perguntas.find(p => p.id === id || p.id === canonicalId)?.numero_criterio || '';
        const safeConforme = ans?.conforme ?? false;
        const safeNaoSeAplica = ans?.nao_se_aplica ?? false;
        const safeObs = ans?.observacao || '';
        const evList = extractEvidenceList({
          evidencias: ans?.evidencias,
          evidencia_url: ans?.evidenciaUrl
        }).filter((e) => !e.url.startsWith('blob:') && !e.url.includes('supabase.local') && !e.url.includes('1787833477963'));
        let safeEvUrl = evList[0]?.url || null;

        journalBatch.push({
          auditoria_id: activeId,
          pergunta_id: canonicalId,
          conforme: safeConforme,
          nao_se_aplica: safeNaoSeAplica,
          observacoes: safeObs,
          evidencia_url: safeEvUrl,
          evidencias: evList,
          numero_criterio: numCrit,
          status: 'pending' as const,
          created_at: createdAtMs,
          updated_at: nowIso,
          attempts: 0
        });

        cacheBatch.push({
          auditoria_id: activeId,
          pergunta_id: canonicalId,
          conforme: safeConforme,
          nao_se_aplica: safeNaoSeAplica,
          observacoes: safeObs,
          evidencia_url: safeEvUrl,
          evidencias: evList,
          numero_criterio: numCrit,
          updated_at: nowIso,
          evidencia_uploaded_at: ans?.evidencia_uploaded_at || (safeEvUrl ? nowIso : null),
          data_envio: ans?.data_envio || (safeEvUrl ? nowIso : null)
        });

        supabaseBatch.push({
          auditoria_id: activeId,
          pergunta_id: canonicalId,
          conforme: safeConforme,
          nao_se_aplica: safeNaoSeAplica,
          observacoes: safeObs,
          evidencia_url: safeEvUrl,
          evidencias: evList,
          updated_at: nowIso
        });
      }

      await bulkSaveRespostas(cacheBatch);

      const isDeviceOnline = isOnline && (typeof navigator !== 'undefined' ? navigator.onLine : true);
      let onlineSynced = false;

      if (isDeviceOnline && !activeId.startsWith('mock-') && supabaseBatch.length > 0) {
        try {
          const targetPropId = propriedadeId || (await db.cached_auditorias.get(activeId))?.propriedade_id;
          if (targetPropId && !targetPropId.startsWith('mock-')) {
            await supabase.from('auditorias').upsert([{
              id: activeId,
              propriedade_id: targetPropId,
              ...(modo !== 'autoavaliacao' && user?.id ? { tecnico_responsavel_id: user.id } : {}),
              status: modo === 'autoavaliacao' ? 'Autoavaliação' : 'Em Andamento',
              updated_at: nowIso
            }], { onConflict: 'id' });
          }

          const { error: partErr } = await supabase
            .from('respostas_auditoria')
            .upsert(supabaseBatch, { onConflict: 'auditoria_id,pergunta_id' });

          if (!partErr) {
            onlineSynced = true;
            const journalRows = await db.sync_journal.where('auditoria_id').equals(activeId).toArray();
            const idsToDelete = journalRows.filter(j => !j.file_blob && j.id).map(j => j.id!);
            if (idsToDelete.length > 0) {
              await db.sync_journal.bulkDelete(idsToDelete);
            }
            notifyOutboxChange();
          }
        } catch (fastPartErr) {
          console.warn('[QuestionarioRTRS] Aviso no fast batch upsert parcial:', fastPartErr);
        }
      }

      if (!onlineSynced) {
        await bulkRecordAuditChanges(journalBatch);
        if (modo === 'auditoria') {
          await enqueueMutation({
            table: 'auditorias',
            action: 'update',
            match_key: { id: activeId },
            payload: {
              id: activeId,
              status: 'Em Andamento',
              updated_at: nowIso,
              ...(user?.id ? { tecnico_responsavel_id: user.id } : {})
            }
          });
        }
      }

      touchAuditoriaTimestamp(activeId, nowIso, { skipRemoteAuditUpdate: onlineSynced });

      const timeStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      setLastSavedTime(timeStr);

      if (onlineSynced) {
        success(`Rascunho salvo e sincronizado às ${timeStr}!`);
      } else if (isDeviceOnline) {
        syncEngine.syncNow(true);
        success(`Rascunho salvo às ${timeStr} e sincronizando em segundo plano.`);
      } else {
        success(`Rascunho salvo no aparelho às ${timeStr}. O envio ocorrerá automaticamente assim que a conexão for restabelecida.`);
      }
    } catch (err: any) {
      console.error('Erro ao salvar rascunho:', err);
      error('Falha ao salvar rascunho: ' + (err.message || 'Erro local'));
    } finally {
      isSubmittingRef.current = false;
      setSavingPartial(false);
    }
  };

  const handleSubmit = async () => {
    const todasRespondidas = perguntas.every(isPerguntaRespondida);
    if (!todasRespondidas) {
      warning("Responda todas as perguntas antes de finalizar a auditoria.");
      return;
    }

    isSubmittingRef.current = true;
    setLoading(true);
    const isDeviceOnline = isOnline && (typeof navigator !== 'undefined' ? navigator.onLine : true);

    try {
      const activeId = await getOrCreateRealAuditoriaId();
      if (!activeId || activeId.startsWith('mock-') || activeId.startsWith('assigned-pend-')) {
        throw new Error('Não foi possível registrar um ID de auditoria válido.');
      }

      const currentRespostas = { ...respostasRef.current, ...respostas };

      // Calcular scoreConformidade: Conformes / (Conformes + Não Conformes) * 100
      const conformesCount = perguntas.filter(p => {
        const canonicalId = normalizePerguntaId(p.id);
        const ans = currentRespostas[canonicalId] || currentRespostas[p.id];
        return ans && ans.conforme === true && !ans.nao_se_aplica;
      }).length;
      const naoConformesCount = perguntas.filter(p => {
        const canonicalId = normalizePerguntaId(p.id);
        const ans = currentRespostas[canonicalId] || currentRespostas[p.id];
        return ans && ans.conforme === false && !ans.nao_se_aplica;
      }).length;
      const aplicaveisCount = conformesCount + naoConformesCount;
      const scoreConformidade = aplicaveisCount > 0 ? Math.round((conformesCount / aplicaveisCount) * 100) : 100;

      const nowIso = new Date().toISOString();
      const createdAtMs = Date.now();
      const cacheBatch: any[] = [];
      const supabaseBatch: any[] = [];
      const journalBatch: any[] = [];

      // Monta os lotes em memória (zero transações sequenciais no IndexedDB)
      for (const p of perguntas) {
        const canonicalId = normalizePerguntaId(p.id);
        const ans = currentRespostas[canonicalId] || currentRespostas[p.id];
        const safeConforme = ans?.conforme ?? false;
        const safeNaoSeAplica = ans?.nao_se_aplica ?? false;
        const safeObs = ans?.observacao || '';
        const evList = extractEvidenceList({
          evidencias: ans?.evidencias,
          evidencia_url: ans?.evidenciaUrl
        }).filter((e) => !e.url.startsWith('blob:') && !e.url.includes('supabase.local') && !e.url.includes('1787833477963'));
        let safeEvUrl = evList[0]?.url || null;

        journalBatch.push({
          auditoria_id: activeId,
          pergunta_id: canonicalId,
          conforme: safeConforme,
          nao_se_aplica: safeNaoSeAplica,
          observacoes: safeObs,
          evidencia_url: safeEvUrl,
          evidencias: evList,
          numero_criterio: p.numero_criterio,
          status: 'pending' as const,
          created_at: createdAtMs,
          updated_at: nowIso,
          attempts: 0
        });

        cacheBatch.push({
          auditoria_id: activeId,
          pergunta_id: canonicalId,
          conforme: safeConforme,
          nao_se_aplica: safeNaoSeAplica,
          observacoes: safeObs,
          evidencia_url: safeEvUrl,
          evidencias: evList,
          numero_criterio: p.numero_criterio,
          updated_at: nowIso,
          evidencia_uploaded_at: ans?.evidencia_uploaded_at || (safeEvUrl ? nowIso : null),
          data_envio: ans?.data_envio || (safeEvUrl ? nowIso : null)
        });

        supabaseBatch.push({
          auditoria_id: activeId,
          pergunta_id: canonicalId,
          conforme: safeConforme,
          nao_se_aplica: safeNaoSeAplica,
          observacoes: safeObs,
          evidencia_url: safeEvUrl,
          evidencias: evList,
          updated_at: nowIso
        });
      }

      await bulkSaveRespostas(cacheBatch);

      const naoConformes = perguntas.filter(p => {
        const canonicalId = normalizePerguntaId(p.id);
        const ans = currentRespostas[canonicalId] || currentRespostas[p.id];
        return ans && ans.conforme === false && !ans.nao_se_aplica;
      });
      const conformesOuInaplicaveis = perguntas.filter(p => {
        const canonicalId = normalizePerguntaId(p.id);
        const ans = currentRespostas[canonicalId] || currentRespostas[p.id];
        return ans && (ans.conforme === true || ans.nao_se_aplica === true);
      });

      const nextStatus = modo === 'autoavaliacao' ? 'Autoavaliação' : 'Aguardando Aprovação';

      // Atualizar auditoria localmente no Dexie
      try {
        await db.cached_auditorias.update(activeId, {
          status: nextStatus,
          pontuacao_atual: scoreConformidade,
          ultima_alteracao_at: nowIso,
          updated_at: nowIso
        } as any);
      } catch (dexUpdErr) {
        console.warn('[QuestionarioRTRS] Aviso ao atualizar cached_auditorias localmente:', dexUpdErr);
      }

      // Preparar lote de pendências (apenas fluxo técnico/auditoria)
      let finalPropId = propriedadeId || propriedadeData?.id;
      if (modo !== 'autoavaliacao' && (!finalPropId || finalPropId.startsWith('mock-')) && isDeviceOnline) {
        try {
          const { data: auditData } = await supabase
            .from('auditorias')
            .select('propriedade_id')
            .eq('id', activeId)
            .maybeSingle();
          if (auditData?.propriedade_id) finalPropId = auditData.propriedade_id;
        } catch {}
      }

      const pendenciasBatch = (modo !== 'autoavaliacao' && finalPropId && !finalPropId.startsWith('mock-'))
        ? naoConformes.map(p => {
            const canonicalId = normalizePerguntaId(p.id);
            const ans = currentRespostas[canonicalId] || currentRespostas[p.id];
            const lowPond = (p.ponderacao || '').toLowerCase();
            const diasPrazo = lowPond.includes('imediat') ? 15 : lowPond.includes('curto') ? 60 : 120;
            return {
              propriedade_id: finalPropId,
              titulo: `Não conformidade - Critério ${p.numero_criterio}`,
              descricao: `Ação necessária para atender ao critério ${p.numero_criterio}: "${p.enunciado || p.criterio}". Observação registrada: ${ans?.observacao || 'Nenhuma'}`,
              status: 'Pendente',
              prazo: new Date(Date.now() + diasPrazo * 86400000).toISOString().split('T')[0],
              criado_por: user?.id || null,
              tecnico_responsavel_id: user?.id || null
            };
          })
        : [];

      const conformesTitulos = (modo !== 'autoavaliacao' && finalPropId && !finalPropId.startsWith('mock-'))
        ? conformesOuInaplicaveis.map(p => `Não conformidade - Critério ${p.numero_criterio}`)
        : [];

      let onlineSuccess = false;

      if (isDeviceOnline && !activeId.startsWith('local-') && !activeId.startsWith('mock-')) {
        try {
          // 1. Somente se houver fotos/arquivos pendentes no sync_journal para esta auditoria, drena antes
          const pendingMediaForAudit = await db.sync_journal
            .where('auditoria_id')
            .equals(activeId)
            .and(j => !!j.file_blob)
            .toArray();

          if (pendingMediaForAudit.length > 0) {
            await syncEngine.syncNow(true);
            const refreshedCached = await getCachedRespostasByAuditoria(activeId);
            const refreshedMap = new Map(refreshedCached.map(r => [normalizePerguntaId(r.pergunta_id), r.evidencia_url]));
            supabaseBatch.forEach(sp => {
              const latestUrl = refreshedMap.get(sp.pergunta_id);
              if (latestUrl && !String(latestUrl).startsWith('blob:')) {
                sp.evidencia_url = latestUrl;
              }
            });
          }

          // 2. Garante auditoria pai com status final no Supabase
          const targetPropId = finalPropId || (await db.cached_auditorias.get(activeId))?.propriedade_id;
          if (targetPropId && !targetPropId.startsWith('mock-')) {
            await supabase.from('auditorias').upsert([{
              id: activeId,
              propriedade_id: targetPropId,
              ...(modo !== 'autoavaliacao' && user?.id ? { tecnico_responsavel_id: user.id } : {}),
              status: nextStatus,
              updated_at: nowIso
            }], { onConflict: 'id' });
          }

          // 3. Upsert em lote paralelo: 115 respostas + pendências + baixa de conformes
          const respostasPromise = supabaseBatch.length > 0
            ? supabase.from('respostas_auditoria').upsert(supabaseBatch, { onConflict: 'auditoria_id,pergunta_id' })
            : Promise.resolve({ error: null });

          const pendUpsertPromise = pendenciasBatch.length > 0
            ? supabase.from('pendencias').upsert(pendenciasBatch, { onConflict: 'propriedade_id,titulo' })
            : Promise.resolve({ error: null });

          const pendResolvePromise = (conformesTitulos.length > 0 && finalPropId)
            ? supabase
                .from('pendencias')
                .update({
                  status: 'Resolvida',
                  resolucao_descricao: 'Critério validado em conformidade pelo técnico.',
                  updated_at: nowIso
                })
                .eq('propriedade_id', finalPropId)
                .in('titulo', conformesTitulos)
                .eq('status', 'Pendente')
            : Promise.resolve({ error: null });

          const [respsResult, pendResult] = await Promise.all([respostasPromise, pendUpsertPromise, pendResolvePromise]);

          if (pendResult?.error && pendenciasBatch.length > 0) {
            const fallbackPends = pendenciasBatch.map(({ tecnico_responsavel_id: _t, criado_por: _c, ...rest }) => rest);
            await supabase.from('pendencias').upsert(fallbackPends, { onConflict: 'propriedade_id,titulo' });
          }

          if (!respsResult?.error) {
            onlineSuccess = true;
            // Limpa entradas sem mídia pendente no sync_journal e mutações redundantes desta auditoria
            const [journalRows, mutRows] = await Promise.all([
              db.sync_journal.where('auditoria_id').equals(activeId).toArray(),
              db.outbox_mutations
                .where('table')
                .anyOf(['respostas_auditoria', 'auditorias', 'pendencias'])
                .and(m => m.payload?.auditoria_id === activeId || m.payload?.id === activeId || (finalPropId && m.table === 'pendencias' && m.payload?.propriedade_id === finalPropId))
                .toArray()
            ]);

            const jIdsToDelete = journalRows.filter(j => !j.file_blob && j.id).map(j => j.id!);
            const mIdsToDelete = mutRows.filter(m => m.id).map(m => m.id!);
            if (jIdsToDelete.length > 0) await db.sync_journal.bulkDelete(jIdsToDelete);
            if (mIdsToDelete.length > 0) await db.outbox_mutations.bulkDelete(mIdsToDelete);
            notifyOutboxChange();
          }
        } catch (supaAudErr) {
          console.warn('[QuestionarioRTRS] Falha no envio em lote online, enfileirando para contingência offline:', supaAudErr);
        }
      }

      if (!onlineSuccess) {
        await bulkRecordAuditChanges(journalBatch);
        const mutsToEnqueue: any[] = pendenciasBatch.map(pendPayload => ({
          table: 'pendencias',
          action: 'upsert',
          on_conflict: 'propriedade_id,titulo',
          payload: pendPayload
        }));
        mutsToEnqueue.push({
          table: 'auditorias',
          action: 'update',
          match_key: { id: activeId },
          payload: {
            id: activeId,
            status: nextStatus,
            updated_at: nowIso
          }
        });
        await bulkEnqueueMutations(mutsToEnqueue);
      }

      touchAuditoriaTimestamp(activeId, nowIso, {
        explicitStatus: nextStatus,
        skipRemoteAuditUpdate: onlineSuccess
      });
      setCurrentAuditoriaStatus(nextStatus);
      setHasUnsavedCriteriaAfterSubmit(false);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms:audit-updated', { detail: { auditoriaId: activeId } }));
      }

      if (onlineSuccess) {
        success(modo === 'autoavaliacao' ? 'Autoavaliação concluída e sincronizada com sucesso!' : 'Vistoria RTRS submetida! Aguardando deliberação do Gestor.');
      } else if (isDeviceOnline) {
        syncEngine.syncNow(true);
        success(modo === 'autoavaliacao' ? 'Autoavaliação salva e sincronizando em segundo plano!' : 'Vistoria RTRS submetida e sincronizando em segundo plano.');
      } else {
        success(
          modo === 'autoavaliacao'
            ? 'Autoavaliação salva no aparelho. O envio ocorrerá automaticamente assim que a conexão for restabelecida.'
            : 'Vistoria RTRS gravada como Aguardando Aprovação. O envio ocorrerá automaticamente assim que a conexão for restabelecida.'
        );
      }

      onSubmitted?.(activeId, nextStatus);
      onComplete();
    } catch (err: any) {
      console.error('Erro ao salvar auditoria:', err);
      error('Erro ao salvar auditoria: ' + (err.message || 'Erro local'));
    } finally {
      isSubmittingRef.current = false;
      setLoading(false);
    }
  };

  // Reatividade em tempo real: sincroniza com outros dispositivos ou quando o dreno offline termina
  useEffect(() => {
    const handleSyncComplete = () => {
      if (isSubmittingRef.current) return;
      fetchExistingRespostasRef.current?.();
    };

    const handleVisibilityOrFocus = () => {
      if (isSubmittingRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchExistingRespostasRef.current?.();
      }
    };

    window.addEventListener('ms:sync-complete', handleSyncComplete);
    window.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      window.removeEventListener('ms:sync-complete', handleSyncComplete);
      window.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, []);

  const secoesUnicas = Array.from(new Set(perguntas.map(p => p.secao)));
  const perguntasFiltradas = perguntas.filter(p => p.secao === secaoAtiva);

  const totalPerguntas = perguntas.length;
  const totalRespondidas = perguntas.filter(isPerguntaRespondida).length;
  const percentualConcluido = totalPerguntas > 0 ? Math.round((totalRespondidas / totalPerguntas) * 100) : 0;

  // Sincroniza initialMainTab quando passado explicitamente pelo card clicado
  useEffect(() => {
    if (initialMainTab) {
      setActiveMainTab(initialMainTab);
      autoOpenedPanoramaRef.current = true;
    }
  }, [initialMainTab]);

  useEffect(() => {
    if (auditoriaStatus) {
      setCurrentAuditoriaStatus(auditoriaStatus);
    }
  }, [auditoriaStatus]);

  // Carrega dados completos da Ficha da Fazenda & Produtor + Ajustes do Gestor
  useEffect(() => {
    async function loadFichaAndStatus() {
      const targetPropId = propriedadeId || propriedadeData?.id;
      const targetAudId = currentAuditoriaId || auditoriaId;

      // 1. Verificar cache local de ficha salvo no localStorage
      if (targetPropId) {
        try {
          const cachedFicha = localStorage.getItem(`ms_ficha_fazenda_${targetPropId}`);
          if (cachedFicha) {
            const parsed = JSON.parse(cachedFicha);
            setFichaForm(prev => ({ ...prev, ...parsed }));
          }
        } catch {}
      }

      // 2. Consultar Dexie cached_auditorias para status e dados locais
      if (targetAudId) {
        try {
          const localAud = await db.cached_auditorias.get(targetAudId);
          if (localAud) {
            if (localAud.status) setCurrentAuditoriaStatus(localAud.status);
            const lp = localAud.propriedades as any;
            if (lp) {
              loadedPropCodesRef.current = {
                codigo_car: (lp.codigo_car || '').trim(),
                codigo_sigef: (lp.codigo_sigef || lp.matricula || '').trim()
              };
              setFichaForm(prev => ({
                ...prev,
                nome_fazenda: lp.nome_fazenda || prev.nome_fazenda,
                municipio: lp.municipio || prev.municipio,
                codigo_car: lp.codigo_car || prev.codigo_car,
                matricula: lp.matricula || lp.codigo_sigef || prev.matricula,
                area_total_ha: lp.area_total_ha ? String(lp.area_total_ha) : prev.area_total_ha,
                area_soja_ha: lp.area_soja_ha ? String(lp.area_soja_ha) : prev.area_soja_ha,
                etapa: resolveFarmEtapa(targetPropId || lp.id, lp.etapa, localAud.etapa) || prev.etapa,
                nome_produtor: lp.nome_produtor || prev.nome_produtor
              }));
            }
          }
        } catch {}
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) return;

      try {
        // 3. Buscar status da auditoria no Supabase
        if (targetAudId && !targetAudId.startsWith('mock-') && !targetAudId.startsWith('local-')) {
          const { data: audRow } = await supabase
            .from('auditorias')
            .select('status, etapa, propriedade_id')
            .eq('id', targetAudId)
            .maybeSingle();
          if (audRow?.status) {
            setCurrentAuditoriaStatus(audRow.status);
          }
        }

        // 4. Buscar dados da propriedade e do produtor no Supabase
        if (targetPropId && !targetPropId.startsWith('mock-')) {
          const { data: propRow } = await supabase
            .from('propriedades')
            .select('*')
            .eq('id', targetPropId)
            .maybeSingle();

          let prodRow: any = null;
          if (propRow?.produtor_id) {
            const { data: pData } = await supabase
              .from('perfis')
              .select('*')
              .eq('id', propRow.produtor_id)
              .maybeSingle();
            prodRow = pData;
          } else if (propRow?.nome_produtor) {
            const { data: pData } = await supabase
              .from('perfis')
              .select('*')
              .eq('nome', propRow.nome_produtor)
              .maybeSingle();
            prodRow = pData;
          }

          if (prodRow) {
            setProducerOnboarding(prodRow);
          }
          if (propRow || prodRow) {
            if (propRow) {
              loadedPropCodesRef.current = {
                codigo_car: (propRow.codigo_car || '').trim(),
                codigo_sigef: (propRow.codigo_sigef || propRow.matricula || '').trim()
              };
            }
            // Extrair centroide de geom se latitude/longitude não estiverem explícitos
            let latStr = propRow?.latitude ? String(propRow.latitude) : '';
            let lngStr = propRow?.longitude ? String(propRow.longitude) : '';
            if ((!latStr || !lngStr) && propRow?.geom) {
              try {
                const g = typeof propRow.geom === 'string' ? JSON.parse(propRow.geom) : propRow.geom;
                if (g?.type === 'Point' && Array.isArray(g.coordinates)) {
                  lngStr = String(Number(g.coordinates[0]).toFixed(6));
                  latStr = String(Number(g.coordinates[1]).toFixed(6));
                } else if (g?.type === 'Polygon' && Array.isArray(g.coordinates?.[0]?.[0])) {
                  lngStr = String(Number(g.coordinates[0][0][0]).toFixed(6));
                  latStr = String(Number(g.coordinates[0][0][1]).toFixed(6));
                }
              } catch {}
            }

            setFichaForm(prev => ({
              ...prev,
              nome_fazenda: propRow?.nome_fazenda || prev.nome_fazenda,
              municipio: resolveMunicipioFromCarOrName(propRow?.codigo_car, propRow?.nome_fazenda, propRow?.municipio || prev.municipio),
              codigo_car: propRow?.codigo_car || prev.codigo_car,
              matricula: propRow?.matricula || propRow?.codigo_sigef || prev.matricula,
              area_total_ha: propRow?.area_total_ha ? String(propRow.area_total_ha) : prev.area_total_ha,
              area_soja_ha: propRow?.area_soja_ha ? String(propRow.area_soja_ha) : prev.area_soja_ha,
              latitude: latStr || prev.latitude,
              longitude: lngStr || prev.longitude,
              etapa: resolveFarmEtapa(targetPropId, propRow?.etapa) || prev.etapa,
              nome_produtor: prodRow?.nome || propRow?.nome_produtor || prev.nome_produtor,
              cpf_produtor: prodRow?.cpf || propRow?.cpf_produtor || prev.cpf_produtor,
              telefone_produtor: prodRow?.telefone || propRow?.telefone_produtor || prev.telefone_produtor,
              email_produtor: prodRow?.email || propRow?.email_produtor || prev.email_produtor,
              produtor_id: prodRow?.id || propRow?.produtor_id || prev.produtor_id
            }));
          }

          // 5. Buscar pendências de ajuste solicitado pelo gestor para esta propriedade
          const { data: pends } = await supabase
            .from('pendencias')
            .select('*')
            .eq('propriedade_id', targetPropId)
            .neq('status', 'Resolvida')
            .order('created_at', { ascending: false });

          if (pends && pends.length > 0) {
            const managerAdjustments = pends.filter((p: any) =>
              p.motivo_rejeicao ||
              (p.titulo && (
                p.titulo.toLowerCase().includes('ajuste') ||
                p.titulo.toLowerCase().includes('revisão') ||
                p.titulo.toLowerCase().includes('gestor')
              ))
            );
            setAjustesGestor(managerAdjustments);
          }
        }
      } catch (e) {
        console.warn('[QuestionarioRTRS] Aviso ao carregar ficha da fazenda:', e);
      }
    }

    loadFichaAndStatus();
  }, [propriedadeId, currentAuditoriaId]);

  const handleSaveFicha = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setSavingFicha(true);
    const targetPropId = propriedadeId || propriedadeData?.id;
    const targetAudId = currentAuditoriaId || auditoriaId;
    const nowIso = new Date().toISOString();

    try {
      // 1. Persistir no localStorage imediatamente
      if (targetPropId) {
        try {
          localStorage.setItem(`ms_ficha_fazenda_${targetPropId}`, JSON.stringify(fichaForm));
        } catch {}
      }

      // 2. Persistir Etapa e atualizar Dexie cached_auditorias (apenas técnico/gestor altera etapa oficial)
      if (modo !== 'autoavaliacao' && targetPropId && fichaForm.etapa) {
        await persistFarmEtapa(targetPropId, targetAudId || '', fichaForm.etapa as any);
      }

      if (targetAudId) {
        try {
          const existingAud = await db.cached_auditorias.get(targetAudId);
          await db.cached_auditorias.update(targetAudId, {
            ...(modo !== 'autoavaliacao' ? { etapa: fichaForm.etapa } : {}),
            ultima_alteracao_at: nowIso,
            updated_at: nowIso,
            propriedades: {
              ...(existingAud?.propriedades || {}),
              id: targetPropId || existingAud?.propriedade_id || '',
              nome_fazenda: fichaForm.nome_fazenda,
              nome_produtor: fichaForm.nome_produtor,
              codigo_car: fichaForm.codigo_car,
              codigo_sigef: fichaForm.matricula,
              municipio: fichaForm.municipio,
              area_soja_ha: fichaForm.area_soja_ha ? parseFloat(fichaForm.area_soja_ha) : null,
              ...(modo !== 'autoavaliacao' ? { etapa: fichaForm.etapa } : {}),
              updated_at: nowIso
            } as any
          });
        } catch {}
      }

      // 3. Sincronizar com o Supabase
      if (isDeviceOnline && targetPropId && !targetPropId.startsWith('mock-')) {
        const nextCar = fichaForm.codigo_car.trim();
        const nextSigef = fichaForm.matricula.trim();
        const codesChanged =
          nextCar !== loadedPropCodesRef.current.codigo_car ||
          nextSigef !== loadedPropCodesRef.current.codigo_sigef;

        const corePropPayload: any = {
          nome_fazenda: fichaForm.nome_fazenda.trim() || propriedadeNome,
          nome_produtor: fichaForm.nome_produtor.trim() || 'Produtor Rural',
          municipio: fichaForm.municipio.trim() || 'Mato Grosso do Sul, MS',
          codigo_car: nextCar || null,
          codigo_sigef: nextSigef || null,
          area_soja_ha: fichaForm.area_soja_ha ? parseFloat(fichaForm.area_soja_ha) : null,
          ...(codesChanged ? { geom: null } : {}),
          ...(modo !== 'autoavaliacao' ? { etapa: fichaForm.etapa } : {}),
          updated_at: nowIso
        };

        const { data: updatedProp, error: propUpdErr } = await supabase
          .from('propriedades')
          .update(corePropPayload)
          .eq('id', targetPropId)
          .select('codigo_car, codigo_sigef, municipio, geom')
          .maybeSingle();

        let resolvedProp = updatedProp;

        if (propUpdErr) {
          // Fallback mínimo garantido
          const { data: fallbackProp } = await supabase
            .from('propriedades')
            .update({
              nome_fazenda: corePropPayload.nome_fazenda,
              nome_produtor: corePropPayload.nome_produtor,
              municipio: corePropPayload.municipio,
              codigo_car: corePropPayload.codigo_car,
              ...(codesChanged ? { geom: null } : {}),
              updated_at: nowIso
            })
            .eq('id', targetPropId)
            .select('codigo_car, codigo_sigef, municipio, geom')
            .maybeSingle();
          resolvedProp = fallbackProp;
        }

        if (resolvedProp) {
          const resolvedCar = resolvedProp.codigo_car ?? nextCar;
          const resolvedSigef = resolvedProp.codigo_sigef ?? nextSigef;
          const resolvedMunicipio = resolvedProp.municipio || fichaForm.municipio;

          let latStr = fichaForm.latitude;
          let lngStr = fichaForm.longitude;
          if (resolvedProp.geom) {
            try {
              const g = typeof resolvedProp.geom === 'string' ? JSON.parse(resolvedProp.geom) : resolvedProp.geom;
              if (g?.type === 'Point' && Array.isArray(g.coordinates)) {
                lngStr = String(Number(g.coordinates[0]).toFixed(6));
                latStr = String(Number(g.coordinates[1]).toFixed(6));
              } else if (g?.type === 'Polygon' && Array.isArray(g.coordinates?.[0]?.[0])) {
                lngStr = String(Number(g.coordinates[0][0][0]).toFixed(6));
                latStr = String(Number(g.coordinates[0][0][1]).toFixed(6));
              } else if (g?.type === 'MultiPolygon' && Array.isArray(g.coordinates?.[0]?.[0]?.[0])) {
                lngStr = String(Number(g.coordinates[0][0][0][0]).toFixed(6));
                latStr = String(Number(g.coordinates[0][0][0][1]).toFixed(6));
              }
            } catch {}
          }

          const updatedFicha = {
            ...fichaForm,
            codigo_car: resolvedCar || '',
            matricula: resolvedSigef || '',
            municipio: resolvedMunicipio,
            latitude: latStr,
            longitude: lngStr
          };
          setFichaForm(updatedFicha);
          loadedPropCodesRef.current = {
            codigo_car: (resolvedCar || '').trim(),
            codigo_sigef: (resolvedSigef || '').trim()
          };
          try {
            localStorage.setItem(`ms_ficha_fazenda_${targetPropId}`, JSON.stringify(updatedFicha));
          } catch {}
        }

        if (codesChanged) {
          try {
            await db.read_cache.where('key').startsWith('tecnico_map_geojson_').delete();
          } catch {}
        }

        // Atualizar etapa na auditoria apenas para fluxo técnico/gestor
        if (modo !== 'autoavaliacao' && targetAudId && !targetAudId.startsWith('mock-') && !targetAudId.startsWith('local-')) {
          await supabase
            .from('auditorias')
            .update({ etapa: fichaForm.etapa, updated_at: nowIso })
            .eq('id', targetAudId);
        }

        // Atualizar perfil do produtor se houver produtor_id válido
        if (fichaForm.produtor_id && !fichaForm.produtor_id.startsWith('mock-')) {
          await supabase
            .from('perfis')
            .update({
              nome: fichaForm.nome_produtor.trim(),
              telefone: fichaForm.telefone_produtor.trim() || null,
              email: fichaForm.email_produtor.trim() || undefined,
              regiao: fichaForm.municipio.trim() || undefined
            })
            .eq('id', fichaForm.produtor_id);
        }
      } else if (targetPropId) {
        await enqueueMutation({
          table: 'propriedades',
          action: 'update',
          match_key: { id: targetPropId },
          payload: {
            id: targetPropId,
            nome_fazenda: fichaForm.nome_fazenda.trim() || propriedadeNome,
            nome_produtor: fichaForm.nome_produtor.trim() || 'Produtor Rural',
            municipio: fichaForm.municipio.trim() || 'Mato Grosso do Sul, MS',
            codigo_car: fichaForm.codigo_car.trim() || null,
            area_soja_ha: fichaForm.area_soja_ha ? parseFloat(fichaForm.area_soja_ha) : null,
            etapa: fichaForm.etapa,
            updated_at: nowIso
          }
        });
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms:audit-updated', { detail: { auditoriaId: targetAudId, propriedadeId: targetPropId } }));
      }
      success('Dados da Fazenda e do Produtor salvos e sincronizados com sucesso!');
    } catch (err: any) {
      console.error('Erro ao salvar ficha da fazenda:', err);
      error('Não foi possível salvar alguns dados: ' + (err.message || 'Erro local'));
    } finally {
      setSavingFicha(false);
    }
  };

  // Mapeia todas as perguntas e respostas ativas para a visão do Panorama RTRS
  const panoramaCriterios: PanoramaCriterioItem[] = useMemo(() => {
    return perguntas.map(p => {
      const canonId = normalizePerguntaId(p.id);
      const resp = respostas[canonId] || respostas[p.id];
      return {
        id: p.id,
        secao: p.secao,
        criterio: p.numero_criterio,
        enunciado: p.enunciado || p.criterio,
        conforme: resp?.conforme,
        nao_se_aplica: resp?.nao_se_aplica,
        observacao: resp?.observacao,
        evidencia: resp?.evidenciaUrl,
        ponderacao: p.ponderacao
      };
    });
  }, [perguntas, respostas]);

  const { scoreConformidadeAtual, conformesCountAtual, naoConformesCountAtual } = useMemo(() => {
    const conf = panoramaCriterios.filter(c => c.conforme === true && !c.nao_se_aplica).length;
    const nconf = panoramaCriterios.filter(c => c.conforme === false && !c.nao_se_aplica).length;
    const aplic = conf + nconf;
    const score = aplic > 0 ? Math.round((conf / aplic) * 100) : (totalPerguntas > 0 && totalRespondidas === totalPerguntas ? 100 : 0);
    return { scoreConformidadeAtual: score, conformesCountAtual: conf, naoConformesCountAtual: nconf };
  }, [panoramaCriterios, totalPerguntas, totalRespondidas]);

  // Controle de abertura inicial e transição ao completar 115/115 sem sobrescrever initialMainTab
  useEffect(() => {
    if (totalPerguntas === 0) return;

    // Caso initialMainTab não tenha sido forçado nas props e já esteja 100% respondido ao abrir
    if (!initialMainTab && !autoOpenedPanoramaRef.current && totalRespondidas === totalPerguntas) {
      autoOpenedPanoramaRef.current = true;
      setActiveMainTab('resumo');
    } else if (
      prevRespondidasCountRef.current !== null &&
      prevRespondidasCountRef.current < totalPerguntas &&
      totalRespondidas === totalPerguntas
    ) {
      // Transição quando o técnico acaba de responder o último item pendente na sessão
      setActiveMainTab('resumo');
      success(
        modo === 'autoavaliacao'
          ? 'Todos os 115 critérios foram respondidos! Confira o Resumo & Score RTRS para concluir sua autoavaliação.'
          : 'Todos os 115 critérios foram respondidos! Confira o Resumo & Score RTRS para submeter a vistoria.'
      );
    }

    prevRespondidasCountRef.current = totalRespondidas;
  }, [totalRespondidas, totalPerguntas, initialMainTab]);

  const isAwaitingManager = currentAuditoriaStatus === 'Aguardando Aprovação' || currentAuditoriaStatus === 'Em Análise';
  const isCertified = currentAuditoriaStatus === 'Certificada';

  return (
    <>
      <AuditWorkspaceShell
        contextLabel={modo === 'autoavaliacao' ? 'Autoavaliação do Produtor' : 'Vistoria Técnica RTRS'}
        propriedadeNome={fichaForm.nome_fazenda || propriedadeNome}
        municipio={fichaForm.municipio}
        produtorNome={fichaForm.nome_produtor}
        etapa={fichaForm.etapa}
        status={isCertified ? 'Certificada' : isAwaitingManager ? 'Aguardando Aprovação' : currentAuditoriaStatus}
        auditoriaId={currentAuditoriaId}
        propriedadeId={propriedadeId}
        activeTab={activeMainTab}
        onTabChange={setActiveMainTab}
        scorePercent={scoreConformidadeAtual}
        answeredCount={totalRespondidas}
        totalCount={totalPerguntas || 115}
        onboardingAlertsCount={
          Array.isArray(producerOnboarding?.onboarding_alertas)
            ? producerOnboarding.onboarding_alertas.length
            : 0
        }
        onClose={onClose}
        footer={
          <div className="px-3 py-2.5 sm:px-6 sm:py-4 bg-white border-t border-slate-200 shrink-0 flex flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              <span className="font-semibold text-slate-600 truncate text-[11px] sm:text-xs">
                {lastSavedTime ? `Salvo automaticamente às ${lastSavedTime}` : 'Salvo automaticamente em tempo real'}
              </span>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <button
                type="button"
                id="btn-fechar-questionario"
                onClick={onClose}
                className="px-3.5 sm:px-5 py-2 sm:py-2.5 bg-white hover:bg-slate-100 text-slate-700 rounded-xl sm:rounded-2xl font-extrabold text-xs border border-slate-300 transition-all duration-300 hover:scale-102 active:scale-95 cursor-pointer shadow-2xs flex items-center justify-center"
              >
                <span>Fechar</span>
              </button>

              {activeMainTab !== 'criterios' ? (
                <button
                  type="button"
                  onClick={() => setActiveMainTab('criterios')}
                  className="px-3.5 sm:px-4 py-2 sm:py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl sm:rounded-2xl font-extrabold text-xs border border-slate-300/80 transition-all duration-300 hover:scale-102 active:scale-95 cursor-pointer shadow-2xs flex items-center justify-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="hidden sm:inline">Ir aos Critérios ({totalRespondidas}/{totalPerguntas || 115})</span>
                  <span className="sm:hidden">Critérios</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveMainTab('resumo')}
                  className="px-3.5 sm:px-4 py-2 sm:py-2.5 bg-emerald-50 hover:bg-emerald-100 text-[#1B7547] rounded-xl sm:rounded-2xl font-extrabold text-xs border border-emerald-200 transition-all duration-300 hover:scale-102 active:scale-95 cursor-pointer shadow-2xs flex items-center justify-center gap-1.5"
                >
                  <Award className="w-3.5 h-3.5 text-[#C59B27] shrink-0" />
                  <span className="hidden sm:inline">Ver Score & Resumo ({scoreConformidadeAtual}%)</span>
                  <span className="sm:hidden">Score ({scoreConformidadeAtual}%)</span>
                </button>
              )}

              {totalRespondidas < totalPerguntas ? (
                <button
                  type="button"
                  onClick={handleGoToNextPending}
                  className="group relative px-4 sm:px-5 py-2 sm:py-2.5 bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-700 hover:to-amber-800 text-white rounded-xl sm:rounded-2xl font-extrabold text-xs shadow-md shadow-amber-600/20 hover:shadow-xl hover:scale-102 active:scale-95 transition-all duration-300 flex items-center justify-center gap-1.5 cursor-pointer overflow-hidden"
                >
                  <span className="absolute inset-0 w-full h-full bg-white/20 -translate-x-full group-hover:translate-x-full transition-transform duration-1000 ease-out pointer-events-none" />
                  <ArrowRight className="w-3.5 h-3.5 shrink-0 transition-transform group-hover:translate-x-1 duration-300" />
                  <span>
                    Próximo Pendente ({totalPerguntas - totalRespondidas})
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={loading || loadingPerguntas || perguntas.length === 0}
                  className="group relative px-5 sm:px-6 py-2 sm:py-2.5 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white rounded-xl sm:rounded-2xl font-extrabold text-xs shadow-md shadow-[#1B7547]/20 hover:shadow-xl hover:scale-102 active:scale-95 transition-all duration-300 flex justify-center items-center gap-2 disabled:opacity-60 cursor-pointer overflow-hidden"
                >
                  <span className="absolute inset-0 w-full h-full bg-white/20 -translate-x-full group-hover:translate-x-full transition-transform duration-1000 ease-out pointer-events-none" />
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{modo === 'autoavaliacao' ? 'Salvando...' : 'Submetendo...'}</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 transition-transform group-hover:scale-110 duration-300" />
                      <span>{modo === 'autoavaliacao' ? 'Concluir Autoavaliação' : 'Submeter Vistoria RTRS'}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        }
      >

        {/* CONTEÚDO DA ABA 1: RESUMO & SUBMISSÃO (SCORE RTRS) */}
        {activeMainTab === 'resumo' && (
          <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4">
            {/* Banner de Ajustes Solicitados pelo Gestor (quando houver) */}
            {ajustesGestor.length > 0 && (
              <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 shadow-xs space-y-2 animate-fadeIn">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 text-amber-950 font-black text-xs sm:text-sm">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                    <span>Orientação do Gestor — Ajustes Solicitados na Vistoria</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveMainTab('criterios')}
                    className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[11px] font-extrabold transition-all cursor-pointer shrink-0 shadow-2xs"
                  >
                    Revisar Critérios
                  </button>
                </div>
                <div className="space-y-1.5 pl-7">
                  {ajustesGestor.map((aj, idx) => (
                    <div key={aj.id || idx} className="text-xs text-amber-900 bg-white/80 p-2.5 rounded-xl border border-amber-200">
                      <p className="font-extrabold">{aj.titulo}</p>
                      <p className="text-amber-800 mt-0.5">{aj.motivo_rejeicao || aj.descricao}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Banner Informativo quando já submetido ao Gestor */}
            {isAwaitingManager && (
              <div className="bg-amber-50/90 border border-amber-300 rounded-2xl p-3.5 sm:p-4 flex items-center gap-3 shadow-2xs">
                <div className="p-2.5 bg-amber-100 text-amber-800 rounded-xl border border-amber-300 shrink-0">
                  <Clock className="w-5 h-5 text-amber-700" />
                </div>
                <div>
                  <h4 className="text-xs sm:text-sm font-black text-amber-950">
                    Vistoria Submetida • Aguardando Deliberação do Gestor
                  </h4>
                  <p className="text-[11px] sm:text-xs text-amber-800 font-medium mt-0.5">
                    O relatório RTRS ({scoreConformidadeAtual}% de conformidade) já foi enviado para análise. Para baixar o PDF oficial, utilize o botão "Exportar PDF" no cabeçalho acima.
                  </p>
                </div>
              </div>
            )}

            <PanoramaScoreRTRS
              propriedadeNome={fichaForm.nome_fazenda || propriedadeNome}
              municipio={fichaForm.municipio}
              produtorNome={fichaForm.nome_produtor}
              criterios={panoramaCriterios}
              embedded={true}
              onBackToQuestions={() => setActiveMainTab('criterios')}
              onSubmitAuditoria={handleSubmit}
              isSubmitting={loading}
              submitLabel={modo === 'autoavaliacao' ? 'Concluir Autoavaliação' : undefined}
              submittingLabel={modo === 'autoavaliacao' ? 'Salvando Autoavaliação...' : undefined}
              etapa={fichaForm.etapa || (modo === 'autoavaliacao' ? 'Autoavaliação do Produtor' : 'Auditoria In Loco')}
            />
          </div>
        )}

        {/* CONTEÚDO DA ABA 3: FICHA DA FAZENDA & PRODUTOR */}
        {activeMainTab === 'ficha' && (
          <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-5 animate-fadeIn">
            {/* Resumo Executivo Rápido no Topo da Ficha */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-white p-3.5 rounded-2xl border border-emerald-200 shadow-2xs flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Score & Checklist</span>
                  <span className="text-lg font-black text-[#1B7547] font-mono">{scoreConformidadeAtual}% Conformidade</span>
                  <span className="text-[11px] text-slate-500 block font-bold">{totalRespondidas}/{totalPerguntas || 115} respondidos</span>
                </div>
                <div className="p-2.5 bg-emerald-50 text-[#1B7547] rounded-xl border border-emerald-100">
                  <ShieldCheck className="w-5 h-5" />
                </div>
              </div>

              <div className="bg-white p-3.5 rounded-2xl border border-amber-200 shadow-2xs flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Status da Auditoria</span>
                  <span className="text-sm font-black text-slate-900 block mt-0.5">{currentAuditoriaStatus}</span>
                  <span className="text-[11px] text-amber-700 font-bold block">Etapa: {fichaForm.etapa}</span>
                </div>
                <div className="p-2.5 bg-amber-50 text-amber-700 rounded-xl border border-amber-100">
                  <Clock className="w-5 h-5" />
                </div>
              </div>

              <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Não Conformidades</span>
                  <span className="text-lg font-black text-rose-600 font-mono">{naoConformesCountAtual} apontamentos</span>
                  <span className="text-[11px] text-slate-500 block font-bold">{conformesCountAtual} conformes</span>
                </div>
                <div className="p-2.5 bg-rose-50 text-rose-600 rounded-xl border border-rose-100">
                  <AlertCircle className="w-5 h-5" />
                </div>
              </div>
            </div>

            <form onSubmit={handleSaveFicha} className="space-y-5">
              {/* Bloco 1: Dados da Propriedade Rural */}
              <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-[#1B7547]" />
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 uppercase tracking-wider">
                      Dados Cadastrais da Propriedade Rural
                    </h3>
                  </div>
                  <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                    Edição Sincronizada
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Nome da Fazenda</label>
                    <input
                      type="text"
                      required
                      value={fichaForm.nome_fazenda}
                      onChange={e => setFichaForm(prev => ({ ...prev, nome_fazenda: e.target.value }))}
                      placeholder="Nome oficial do imóvel rural"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Etapa do Ciclo RTRS</label>
                    <select
                      value={fichaForm.etapa}
                      disabled={modo === 'autoavaliacao'}
                      onChange={e => setFichaForm(prev => ({ ...prev, etapa: e.target.value }))}
                      className={`w-full px-3 py-2 border border-slate-200 rounded-xl text-xs sm:text-sm font-extrabold transition-all ${
                        modo === 'autoavaliacao'
                          ? 'bg-slate-100 text-slate-500 cursor-not-allowed'
                          : 'bg-slate-50/70 focus:bg-white text-emerald-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none cursor-pointer'
                      }`}
                    >
                      <option value="Prospecção">1. Prospecção</option>
                      <option value="Auditoria Prévia">2. Auditoria Prévia</option>
                      <option value="Auditoria Oficial">3. Auditoria Oficial</option>
                    </select>
                    {modo === 'autoavaliacao' && (
                      <span className="text-[10px] text-slate-500 font-medium block">
                        Etapa oficial definida pela Gestão / Auditoria
                      </span>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Município / UF</label>
                    <input
                      type="text"
                      value={fichaForm.municipio}
                      onChange={e => setFichaForm(prev => ({ ...prev, municipio: e.target.value }))}
                      placeholder="Ex: Maracaju, MS"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Código CAR (SICAR)</label>
                    <input
                      type="text"
                      value={fichaForm.codigo_car}
                      onChange={e => setFichaForm(prev => ({ ...prev, codigo_car: e.target.value }))}
                      placeholder="MS-500..."
                      maxLength={60}
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Matrícula / Parcela SIGEF</label>
                    <input
                      type="text"
                      value={fichaForm.matricula}
                      onChange={e => setFichaForm(prev => ({ ...prev, matricula: e.target.value }))}
                      placeholder="Nº da Matrícula ou Código SIGEF"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Área Total do Imóvel (ha)</label>
                    <input
                      type="number"
                      step="0.1"
                      value={fichaForm.area_total_ha}
                      onChange={e => setFichaForm(prev => ({ ...prev, area_total_ha: e.target.value }))}
                      placeholder="Ex: 1500"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Área Plantada de Soja (ha)</label>
                    <input
                      type="number"
                      step="0.1"
                      value={fichaForm.area_soja_ha}
                      onChange={e => setFichaForm(prev => ({ ...prev, area_soja_ha: e.target.value }))}
                      placeholder="Ex: 950"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold text-slate-600 uppercase">Latitude</label>
                      <input
                        type="text"
                        value={fichaForm.latitude}
                        onChange={e => setFichaForm(prev => ({ ...prev, latitude: e.target.value }))}
                        placeholder="-21.614"
                        className="w-full px-2.5 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs font-mono text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold text-slate-600 uppercase">Longitude</label>
                      <input
                        type="text"
                        value={fichaForm.longitude}
                        onChange={e => setFichaForm(prev => ({ ...prev, longitude: e.target.value }))}
                        placeholder="-55.168"
                        className="w-full px-2.5 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs font-mono text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Bloco 2: Dados do Produtor Rural */}
              <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <User className="w-4 h-4 text-[#C59B27]" />
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 uppercase tracking-wider">
                      Dados do Produtor Rural Responsável
                    </h3>
                  </div>
                  {fichaForm.telefone_produtor && (
                    <a
                      href={`https://wa.me/55${fichaForm.telefone_produtor.replace(/\D/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1 bg-emerald-50 hover:bg-emerald-100 text-[#1B7547] border border-emerald-200 rounded-xl text-[11px] font-extrabold flex items-center gap-1.5 transition-all"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>Contatar via WhatsApp</span>
                    </a>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Nome do Produtor Rural</label>
                    <input
                      type="text"
                      value={fichaForm.nome_produtor}
                      onChange={e => setFichaForm(prev => ({ ...prev, nome_produtor: e.target.value }))}
                      placeholder="Nome completo do produtor"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">CPF / CNPJ do Produtor</label>
                    <input
                      type="text"
                      value={fichaForm.cpf_produtor}
                      onChange={e => setFichaForm(prev => ({ ...prev, cpf_produtor: e.target.value }))}
                      placeholder="000.000.000-00"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">Telefone / WhatsApp</label>
                    <input
                      type="tel"
                      value={fichaForm.telefone_produtor}
                      onChange={e => setFichaForm(prev => ({ ...prev, telefone_produtor: e.target.value }))}
                      placeholder="(67) 99999-9999"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-slate-600 uppercase">E-mail de Contato</label>
                    <input
                      type="email"
                      value={fichaForm.email_produtor}
                      onChange={e => setFichaForm(prev => ({ ...prev, email_produtor: e.target.value }))}
                      placeholder="produtor@email.com"
                      className="w-full px-3 py-2 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none transition-all"
                    />
                  </div>
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={savingFicha}
                    className="px-5 py-2.5 bg-[#1B7547] hover:bg-[#15613a] text-white rounded-xl font-extrabold text-xs flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-60"
                  >
                    {savingFicha ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>Salvar Ficha da Fazenda & Produtor</span>
                  </button>
                </div>
              </div>
            </form>

            <ProducerOnboardingSummary
              onboardingConcluido={producerOnboarding?.onboarding_concluido}
              onboardingRespostas={producerOnboarding?.onboarding_respostas}
              onboardingAlertas={producerOnboarding?.onboarding_alertas}
              producerName={fichaForm.nome_produtor}
            />
          </div>
        )}

        {/* CONTEÚDO DA ABA 2: CHECKLIST DE CRITÉRIOS (115 ITENS) */}
        {activeMainTab === 'criterios' && (
          <>
                    {/* Banner em Destaque do Princípio Ativo (Compacto no Mobile) */}
        {secaoAtiva && (
          <div className="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-900 text-white p-2.5 sm:p-5 shrink-0 border-b border-emerald-700 shadow-md">
            <div className="flex flex-row items-center justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider bg-emerald-700/80 text-emerald-100 px-2 py-0.5 rounded border border-emerald-600/50 shadow-xs">
                    P{secoesUnicas.indexOf(secaoAtiva) + 1} de {secoesUnicas.length}
                  </span>
                  <span className="text-[9px] sm:text-[11px] font-extrabold text-emerald-200 bg-black/20 px-2 py-0.5 rounded border border-white/10">
                    {perguntas.filter(p => p.secao === secaoAtiva && isPerguntaRespondida(p)).length}/{perguntas.filter(p => p.secao === secaoAtiva).length} respondidos
                  </span>
                </div>
                <h3 className="text-xs sm:text-xl font-black text-white leading-snug tracking-tight truncate mt-0.5 sm:mt-1">
                  {secaoAtiva}
                </h3>
              </div>

              {/* Botões de Navegação entre Princípios */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const idx = secoesUnicas.indexOf(secaoAtiva);
                    if (idx > 0) setSecaoAtiva(secoesUnicas[idx - 1]);
                  }}
                  disabled={secoesUnicas.indexOf(secaoAtiva) <= 0}
                  className="px-2 py-1.5 sm:px-3.5 sm:py-2 bg-white/10 hover:bg-white/20 text-white rounded-lg sm:rounded-xl text-xs font-bold transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1 border border-white/10"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span className="hidden sm:inline">Anterior</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const idx = secoesUnicas.indexOf(secaoAtiva);
                    if (idx < secoesUnicas.length - 1) setSecaoAtiva(secoesUnicas[idx + 1]);
                  }}
                  disabled={secoesUnicas.indexOf(secaoAtiva) >= secoesUnicas.length - 1}
                  className="px-2.5 py-1.5 sm:px-4 sm:py-2 bg-emerald-400 hover:bg-emerald-300 text-emerald-950 font-black rounded-lg sm:rounded-xl text-xs transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1 shadow-md"
                >
                  <span className="hidden sm:inline">Próximo</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tabs de Seleção Rápida dos 5 Princípios - Grid 5 no Mobile (100% visível) e Flex no Desktop */}
        <div className="bg-slate-100 border-b border-slate-200 p-1 sm:px-4 sm:py-2.5 shrink-0 grid grid-cols-5 gap-1 sm:flex sm:items-center sm:gap-1.5 sm:overflow-x-auto">
          {secoesUnicas.map((secao, idx) => {
            const isSelected = secaoAtiva === secao;
            const countSec = perguntas.filter(p => p.secao === secao).length;
            const countResp = perguntas.filter(p => p.secao === secao && isPerguntaRespondida(p)).length;
            const isDone = countSec > 0 && countResp === countSec;

            const shortTitles: Record<number, { full: string; mobile: string }> = {
              1: { full: 'Legislação', mobile: 'P1 Leg.' },
              2: { full: 'Trabalhista', mobile: 'P2 Trab.' },
              3: { full: 'Comunidade', mobile: 'P3 Com.' },
              4: { full: 'Meio Ambiente', mobile: 'P4 Amb.' },
              5: { full: 'Boas Práticas', mobile: 'P5 Agro' }
            };
            const titleInfo = shortTitles[idx + 1] || { full: `Princípio ${idx + 1}`, mobile: `P${idx + 1}` };

            return (
              <button
                key={secao}
                type="button"
                onClick={() => setSecaoAtiva(secao)}
                className={`py-1.5 px-0.5 sm:px-3 sm:py-1.5 rounded-lg sm:rounded-xl text-[10px] sm:text-xs font-bold transition-all flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 cursor-pointer border ${
                  isSelected
                    ? 'bg-emerald-800 text-white border-emerald-800 shadow-sm ring-2 ring-emerald-600/30'
                    : isDone
                    ? 'bg-emerald-50 text-emerald-900 border-emerald-300 hover:bg-emerald-100'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-200/80'
                }`}
                title={titleInfo.full}
              >
                <div className="flex items-center gap-1">
                  <span className={`hidden sm:flex w-5 h-5 rounded-lg items-center justify-center text-[10px] font-black ${
                    isSelected ? 'bg-white/20 text-white' : 'bg-emerald-100 text-emerald-800'
                  }`}>
                    {idx + 1}
                  </span>
                  <span className="font-extrabold truncate">
                    <span className="inline sm:hidden">{titleInfo.mobile}</span>
                    <span className="hidden sm:inline">{titleInfo.full}</span>
                  </span>
                </div>
                {isDone ? (
                  <CheckCircle2 className={`w-3 h-3 sm:w-4 sm:h-4 shrink-0 ${isSelected ? 'text-emerald-300' : 'text-emerald-600'}`} />
                ) : (
                  <span className={`text-[8px] sm:text-[10px] px-1 py-0.2 rounded font-black leading-none ${
                    isSelected ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                  }`}>
                    {countResp}/{countSec}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Barra de Progresso e Status de Sincronização — Travamento Rígido Anti-CLS (h-9 flex items-center) */}
        <div className="h-9 px-3 sm:px-6 bg-emerald-50/80 border-b border-emerald-100 flex items-center justify-between gap-2.5 text-[11px] sm:text-xs shrink-0 select-none overflow-hidden">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-bold text-emerald-900 flex items-center gap-1 shrink-0 text-[11px] sm:text-xs leading-none">
              <span className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full bg-emerald-600 animate-pulse shrink-0" />
              Progresso
            </span>

            {/* Status Pill com Dimensão Rígida e Cross-Fade Suave (min-w-[145px] justify-center) */}
            <div className="relative inline-flex items-center shrink-0">
              {loading ? (
                <span className="inline-flex items-center justify-center gap-1.5 h-6 min-w-[155px] px-2.5 rounded-full text-[10px] sm:text-[11px] font-extrabold leading-none border shrink-0 bg-emerald-100 text-emerald-900 border-emerald-300 shadow-xs select-none">
                  <Loader2 className="w-3.5 h-3.5 flex-shrink-0 animate-spin text-emerald-700" />
                  <span className="truncate leading-none">
                    {modo === 'autoavaliacao' ? 'Concluindo envio...' : 'Submetendo vistoria...'}
                  </span>
                </span>
              ) : isOnline ? (
                <span
                  className={`inline-flex items-center justify-center gap-1.5 h-6 min-w-[145px] px-2.5 rounded-full text-[10px] sm:text-[11px] font-extrabold leading-none border shrink-0 transition-opacity duration-200 ease-in-out select-none ${
                    isSyncing
                      ? 'bg-blue-100 text-blue-900 border-blue-300 shadow-xs'
                      : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                  }`}
                >
                  {isSyncing ? (
                    <Loader2 className="w-3.5 h-3.5 flex-shrink-0 animate-spin text-blue-700" />
                  ) : (
                    <CloudCheck className="w-3.5 h-3.5 flex-shrink-0 text-emerald-600" />
                  )}
                  <span className="truncate leading-none">
                    {isSyncing ? 'Sincronizando...' : 'Nuvem Conectada'}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center justify-center gap-1.5 h-6 min-w-[145px] px-2.5 rounded-full bg-amber-100 text-amber-900 text-[10px] sm:text-[11px] font-extrabold leading-none border border-amber-300 shrink-0 select-none animate-pulse transition-opacity duration-200">
                  <WifiOff className="w-3.5 h-3.5 flex-shrink-0 text-amber-700" />
                  <span className="truncate leading-none">Modo Campo (Offline)</span>
                </span>
              )}
            </div>

            {/* Contador Reativo da Fila Local com Dimensão Estabilizada */}
            {!loading && pendingCounts.total > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  (e.currentTarget as HTMLElement).blur();
                  if (isOnline && !isSyncing) {
                    syncEngine.syncNow(true);
                  }
                }}
                onMouseLeave={(e) => (e.currentTarget as HTMLElement).blur()}
                disabled={isSyncing}
                className={`inline-flex items-center justify-center gap-1.5 h-6 min-w-[125px] px-2.5 rounded-full text-[10px] sm:text-[11px] font-extrabold leading-none border shrink-0 transition-opacity duration-200 select-none ${
                  isOnline
                    ? 'bg-blue-50 text-blue-900 border-blue-300 hover:bg-blue-100 cursor-pointer shadow-xs active:scale-95'
                    : 'bg-amber-100 text-amber-900 border-amber-300 cursor-default'
                }`}
                title={
                  isOnline
                    ? `${pendingCounts.total} pendência(s) na fila local. Clique para forçar o envio imediato.`
                    : `${pendingCounts.total} pendência(s) salva(s) no aparelho. O envio ocorrerá automaticamente ao restabelecer a conexão.`
                }
              >
                {isSyncing ? (
                  <Loader2 className="w-3.5 h-3.5 flex-shrink-0 text-blue-700 animate-spin" />
                ) : (
                  <UploadCloud className="w-3.5 h-3.5 flex-shrink-0 text-blue-700" />
                )}
                <span className="truncate leading-none">{pendingCounts.total} na fila local</span>
              </button>
            )}
          </div>

          {/* Barra de Progresso Percentual e Contador Tabular Estabilizado */}
          <div className="flex items-center gap-2 w-28 sm:w-1/3 sm:max-w-xs shrink-0">
            <div className="w-full bg-emerald-200/60 h-2 sm:h-2.5 rounded-full overflow-hidden p-0.5 border border-emerald-200">
              <div
                className="bg-gradient-to-r from-emerald-600 to-teal-500 h-full transition-all duration-300 rounded-full"
                style={{ width: `${percentualConcluido}%` }}
              />
            </div>
            <span className="font-black text-emerald-800 min-w-[34px] text-right text-[11px] sm:text-xs tabular-nums leading-none shrink-0">
              {percentualConcluido}%
            </span>
          </div>
        </div>

        {/* Lista de Perguntas do Princípio (Área Principal com Espaço Maximizado) */}
        <div className="flex-1 overflow-y-auto p-2.5 sm:p-6 space-y-3 sm:space-y-6" style={{ contain: 'layout' }}>
          {loadingPerguntas || (syncingDb && Object.keys(respostas).length === 0) ? (
            <div className="py-6 space-y-4">
              <div className="flex items-center justify-center gap-3 text-emerald-800 bg-emerald-50/90 p-4 rounded-xl border border-emerald-200/80 animate-pulse shadow-xs">
                <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                <span className="text-sm font-extrabold tracking-wide">Carregando questionário e dados da auditoria...</span>
              </div>

              {[1, 2].map((n) => (
                <div key={n} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 animate-pulse shadow-xs">
                  <div className="flex items-center justify-between">
                    <div className="h-5 bg-slate-200 rounded-lg w-28" />
                    <div className="h-4 bg-emerald-100 rounded-full w-20" />
                  </div>
                  <div className="h-4 bg-slate-200 rounded-md w-4/5" />
                  <div className="grid grid-cols-2 gap-3 pt-2">
                    <div className="h-10 bg-slate-100 rounded-xl border border-slate-200" />
                    <div className="h-10 bg-slate-100 rounded-xl border border-slate-200" />
                  </div>
                </div>
              ))}
            </div>
          ) : perguntasFiltradas.length === 0 ? (
            <div className="py-16 text-center text-gray-500 font-medium">Nenhum critério nesta seção.</div>
          ) : (
            perguntasFiltradas.map((pergunta) => {
              const canonPerguntaId = normalizePerguntaId(pergunta.id);
              const resposta = respostas[canonPerguntaId] || respostas[pergunta.id];
              const isConforme = resposta?.conforme === true && !resposta?.nao_se_aplica;
              const isNaoConforme = resposta?.conforme === false && !resposta?.nao_se_aplica;
              const isNaoSeAplica = !!resposta?.nao_se_aplica;

              return (
                <div key={pergunta.id} id={`pergunta-${pergunta.id}`} className={`bg-white rounded-xl sm:rounded-2xl border p-3.5 sm:p-5 transition-all shadow-sm ${
                  isConforme 
                    ? 'border-emerald-300 ring-1 ring-emerald-100 bg-emerald-50/10' 
                    : isNaoConforme 
                    ? 'border-red-300 ring-1 ring-red-100 bg-red-50/10' 
                    : isNaoSeAplica
                    ? 'border-slate-300 ring-1 ring-slate-100 bg-slate-50/25'
                    : 'border-gray-200 hover:border-emerald-200'
                }`}>
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10px] sm:text-xs font-black text-white bg-slate-800 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-md sm:rounded-lg">Indicador {pergunta.numero_criterio}</span>
                        {(() => {
                          const pond = (pergunta.ponderacao || '').toLowerCase();
                          if (pond.includes('imediat')) {
                            return (
                              <span className="text-[9px] sm:text-[10px] font-black px-2 py-0.5 rounded bg-rose-100 text-rose-900 border border-rose-200 flex items-center gap-1">
                                <Clock className="w-3 h-3 text-rose-600" />
                                <span>Prazo Imediato (15d)</span>
                              </span>
                            );
                          }
                          if (pond.includes('curto')) {
                            return (
                              <span className="text-[9px] sm:text-[10px] font-black px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200 flex items-center gap-1">
                                <Clock className="w-3 h-3 text-amber-600" />
                                <span>Curto Prazo (60d)</span>
                              </span>
                            );
                          }
                          return (
                            <span className="text-[9px] sm:text-[10px] font-black px-2 py-0.5 rounded bg-blue-100 text-blue-900 border border-blue-200 flex items-center gap-1">
                              <Clock className="w-3 h-3 text-blue-600" />
                              <span>Médio Prazo (120d)</span>
                            </span>
                          );
                        })()}
                        {isNaoSeAplica && (
                          <span className="text-[9px] sm:text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-300 flex items-center gap-1 shadow-2xs">
                            <MinusCircle className="w-3 h-3 text-slate-500" />
                            <span>Não se Aplica</span>
                          </span>
                        )}
                        {isConforme && (
                          <span className="text-[9px] sm:text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1 shadow-2xs">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            <span>Conforme</span>
                          </span>
                        )}
                        {isNaoConforme && (
                          <span className="text-[9px] sm:text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 flex items-center gap-1 shadow-2xs">
                            <AlertCircle className="w-3 h-3 text-red-600" />
                            <span>Não Conforme</span>
                          </span>
                        )}
                      </div>
                    </div>
                    
                    <h3 className="text-xs sm:text-base font-bold text-gray-900 leading-snug">{pergunta.enunciado || pergunta.criterio}</h3>
                    
                    {(() => {
                      const parseOrientacoes = (orientacao?: string, interpretacao_nacional?: string) => {
                        let nat = (interpretacao_nacional || '').trim();
                        let ori = (orientacao || '').trim();

                        if (!nat && ori.includes('[INTERPRETAÇÃO NACIONAL - BRASIL]')) {
                          const parts = ori.split('[DIRETRIZES GERAIS]');
                          const natPart = parts[0].replace('[INTERPRETAÇÃO NACIONAL - BRASIL]', '').trim();
                          const genPart = parts[1] ? parts[1].trim() : '';
                          nat = natPart;
                          ori = genPart;
                        }

                        return {
                          interpretacaoNacional: nat,
                          orientacaoGeral: ori
                        };
                      };

                      const { interpretacaoNacional, orientacaoGeral } = parseOrientacoes(pergunta.orientacao, pergunta.interpretacao_nacional);
                      if (!interpretacaoNacional && !orientacaoGeral) return null;

                      return (
                        <div className="bg-slate-50 rounded-lg sm:rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
                          <button 
                            type="button" 
                            onClick={() => setExpandedOrientacoes(prev => ({ ...prev, [pergunta.id]: !prev[pergunta.id] }))} 
                            className="w-full px-3 py-2 sm:px-4 sm:py-2.5 text-left text-xs font-bold text-slate-700 flex items-center justify-between hover:bg-slate-100/80 transition-colors cursor-pointer"
                          >
                            <span className="text-emerald-800 font-extrabold uppercase tracking-wide text-[11px]">
                              {expandedOrientacoes[pergunta.id] ? 'Ocultar Orientação' : 'Ver Orientação / Diretrizes'}
                            </span>
                            <span className="text-slate-400 font-extrabold text-sm">{expandedOrientacoes[pergunta.id] ? '−' : '+'}</span>
                          </button>
                          {expandedOrientacoes[pergunta.id] && (
                            <div className="px-3 py-3 sm:px-4 sm:py-3 space-y-2.5 border-t border-slate-200 bg-white">
                              {interpretacaoNacional && (
                                <div className="bg-gradient-to-br from-amber-50/90 to-amber-50/40 border border-amber-200/90 rounded-lg p-2.5 sm:p-3 shadow-2xs">
                                  <div className="flex items-center gap-1.5 text-[10px] font-black text-amber-900 uppercase tracking-wider mb-1">
                                    <span>🇧🇷</span>
                                    <span>Orientações para as Interpretações Nacionais (Brasil)</span>
                                  </div>
                                  <p className="text-[11px] sm:text-xs text-amber-950 leading-relaxed font-medium whitespace-pre-line">
                                    {interpretacaoNacional}
                                  </p>
                                </div>
                              )}
                              {orientacaoGeral && (
                                <div className="bg-slate-50/70 border border-slate-200/70 rounded-lg p-2.5 sm:p-3 shadow-2xs">
                                  <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                                    <span>📋</span>
                                    <span>Diretrizes e Orientações Gerais</span>
                                  </div>
                                  <p className="text-[11px] sm:text-xs text-slate-700 leading-relaxed font-medium whitespace-pre-line">
                                    {orientacaoGeral}
                                  </p>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    
                    <div className="grid grid-cols-3 gap-1.5 sm:gap-3 pt-1">
                      <button 
                        type="button" 
                        onClick={() => handleResposta(pergunta.id, true)} 
                        className={`py-2 px-1.5 sm:py-3 sm:px-4 rounded-xl font-extrabold text-[10px] sm:text-xs transition-all flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 cursor-pointer text-center ${
                          isConforme 
                            ? 'bg-emerald-600 text-white shadow-md ring-2 ring-emerald-600 ring-offset-1 scale-[1.01]' 
                            : 'bg-white border-2 border-emerald-200 text-emerald-800 hover:bg-emerald-50'
                        }`}
                      >
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span className="leading-tight">Sim, Conforme</span>
                      </button>

                      <button 
                        type="button" 
                        onClick={() => handleResposta(pergunta.id, false)} 
                        className={`py-2 px-1.5 sm:py-3 sm:px-4 rounded-xl font-extrabold text-[10px] sm:text-xs transition-all flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 cursor-pointer text-center ${
                          isNaoConforme 
                            ? 'bg-red-600 text-white shadow-md ring-2 ring-red-600 ring-offset-1 scale-[1.01]' 
                            : 'bg-white border-2 border-red-200 text-red-800 hover:bg-red-50'
                        }`}
                      >
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span className="leading-tight">Não Conforme</span>
                      </button>

                      <button 
                        type="button" 
                        onClick={() => handleResposta(pergunta.id, 'nao_se_aplica')} 
                        className={`py-2 px-1.5 sm:py-3 sm:px-4 rounded-xl font-extrabold text-[10px] sm:text-xs transition-all flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 cursor-pointer text-center ${
                          isNaoSeAplica 
                            ? 'bg-slate-700 text-white shadow-md ring-2 ring-slate-700 ring-offset-1 scale-[1.01]' 
                            : 'bg-white border-2 border-slate-300 text-slate-700 hover:bg-slate-100 hover:border-slate-400'
                        }`}
                      >
                        <MinusCircle className="w-4 h-4 shrink-0" />
                        <span className="leading-tight">Não se Aplica</span>
                      </button>
                    </div>

                    {(isConforme || isNaoConforme || isNaoSeAplica) && (
                      <div className="mt-1 pt-3 border-t border-gray-100 space-y-2.5 animate-fadeIn">
                        <div>
                          <label className="block text-xs font-bold text-gray-700 mb-1">
                            Observações do Inspetor
                            {isNaoSeAplica && (
                              <span className="ml-1.5 text-[11px] font-medium text-slate-500">
                                (Justificativa da inaplicabilidade)
                              </span>
                            )}
                          </label>
                          <textarea 
                            rows={2} 
                            value={resposta?.observacao || ''} 
                            onChange={(e) => handleObservacao(pergunta.id, e.target.value)}
                            placeholder={isNaoSeAplica ? "Descreva resumidamente por que este indicador não se aplica a esta propriedade..." : "Detalhe as condições observadas..."}
                            className="w-full p-2.5 bg-white border border-gray-200 rounded-xl text-xs focus:ring-2 focus:ring-emerald-500 focus:border-transparent outline-none transition-all" 
                          />
                        </div>
                        
                        <div>
                          {(() => {
                            const evidenciasList = extractEvidenceList({
                              evidencias: resposta?.evidencias,
                              evidencia_url: resposta?.evidenciaUrl
                            });
                            const galleryUrls = evidenciasList.map((e) => e.url);
                            const canAddMore = evidenciasList.length < MAX_EVIDENCES_PER_CRITERION;

                            return (
                              <div className="space-y-2">
                                <input
                                  type="file"
                                  multiple
                                  id={`file-input-${pergunta.id}`}
                                  accept="image/png,image/jpeg,image/jpg,image/webp,image/*,application/pdf"
                                  className="hidden"
                                  onChange={async (e) => {
                                    const inputEl = e.currentTarget;
                                    if (inputEl.files && inputEl.files.length > 0) {
                                      await handleUploadEvidencia(pergunta.id, inputEl.files);
                                    }
                                    try { inputEl.value = ''; } catch {}
                                  }}
                                />

                                {cameraLoadingId === pergunta.id && (
                                  <div className="flex items-center gap-2.5 bg-amber-50 p-2.5 rounded-xl border border-amber-200 shadow-sm animate-pulse">
                                    <Loader2 className="w-4 h-4 animate-spin text-amber-600 shrink-0" />
                                    <div className="flex-1 min-w-0">
                                      <p className="text-xs font-bold text-amber-900">Sincronizando arquivo(s) na nuvem...</p>
                                      <p className="text-[10px] text-amber-700">Aguarde o término do envio antes de prosseguir.</p>
                                    </div>
                                  </div>
                                )}

                                {evidenciasList.length > 0 && (
                                  <div className="space-y-1.5">
                                    <div className="flex items-center justify-between text-[11px] font-bold text-emerald-800 px-0.5">
                                      <span>Anexos do Critério ({evidenciasList.length}/{MAX_EVIDENCES_PER_CRITERION})</span>
                                      <button
                                        type="button"
                                        onClick={() => handleOpenEvidencia(evidenciasList[0].url, pergunta.id, galleryUrls, 0)}
                                        className="text-emerald-700 underline hover:text-emerald-900 cursor-pointer"
                                      >
                                        Abrir Galeria
                                      </button>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                      {evidenciasList.map((ev, evIdx) => {
                                        const isRemovingThis = removingEvidenceId === `${pergunta.id}::${ev.url}` || removingEvidenceId === pergunta.id;
                                        return (
                                          <div key={`${ev.url}-${evIdx}`} className="flex items-center gap-2 bg-white p-2 rounded-xl border border-emerald-200 shadow-sm">
                                            <div
                                              className="bg-emerald-100 rounded-lg overflow-hidden w-9 h-9 flex items-center justify-center shrink-0 cursor-pointer hover:opacity-85 transition-opacity border border-emerald-200"
                                              onClick={() => handleOpenEvidencia(ev.url, pergunta.id, galleryUrls, evIdx)}
                                            >
                                              {isPdfEvidence(ev.url) ? (
                                                <FileText className="w-4 h-4 text-emerald-700" />
                                              ) : (
                                                <img
                                                  src={ev.url}
                                                  alt={`Evidência ${evIdx + 1}`}
                                                  className="w-full h-full object-cover"
                                                  onError={async (e) => {
                                                    const target = e.currentTarget;
                                                    const recovered = await resolveEvidenceUrlAsync({
                                                      url: ev.url,
                                                      auditoriaId: currentAuditoriaId || auditoriaId,
                                                      perguntaId: pergunta.id
                                                    });
                                                    if (recovered && recovered !== target.src) {
                                                      target.src = recovered;
                                                      return;
                                                    }
                                                    target.style.display = 'none';
                                                    const parent = target.parentElement;
                                                    if (parent && !parent.querySelector('.broken-indicator')) {
                                                      parent.classList.add('bg-amber-50');
                                                      const indicator = document.createElement('span');
                                                      indicator.className = 'broken-indicator text-[10px] font-extrabold text-amber-700';
                                                      indicator.innerText = 'FOTO';
                                                      parent.appendChild(indicator);
                                                    }
                                                  }}
                                                />
                                              )}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                              <p className="text-[11px] font-bold text-gray-900 truncate">
                                                {isPdfEvidence(ev.url) ? `PDF ${evIdx + 1}` : `Anexo ${evIdx + 1}`}
                                              </p>
                                              <button
                                                type="button"
                                                onClick={() => handleOpenEvidencia(ev.url, pergunta.id, galleryUrls, evIdx)}
                                                className="text-[10px] text-emerald-700 underline font-bold hover:text-emerald-900 cursor-pointer block text-left"
                                              >
                                                Visualizar
                                              </button>
                                            </div>
                                            <button
                                              type="button"
                                              disabled={isRemovingThis}
                                              title="Remover este anexo"
                                              onClick={() => handleRemoveEvidencia(pergunta.id, ev.url)}
                                              className="text-gray-400 hover:text-red-500 transition-colors p-1 rounded-lg hover:bg-red-50 cursor-pointer disabled:opacity-50 shrink-0"
                                            >
                                              {isRemovingThis ? (
                                                <Loader2 className="w-3.5 h-3.5 animate-spin text-red-500" />
                                              ) : (
                                                <X className="w-3.5 h-3.5" />
                                              )}
                                            </button>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {canAddMore && cameraLoadingId !== pergunta.id && (
                                  <button
                                    type="button"
                                    onClick={() => document.getElementById(`file-input-${pergunta.id}`)?.click()}
                                    className="w-full flex items-center justify-center gap-1.5 py-2 border-2 border-dashed border-emerald-300 bg-emerald-50/50 text-emerald-700 rounded-xl hover:bg-emerald-100 hover:border-emerald-400 transition-all font-bold cursor-pointer text-xs"
                                  >
                                    <Camera className="w-4 h-4 text-emerald-600 shrink-0" />
                                    <span>
                                      {evidenciasList.length === 0
                                        ? (modo === 'autoavaliacao' ? `Enviar Evidências (PNG, JPEG ou PDF • máx. ${MAX_UPLOAD_FILE_SIZE_MB} MB)` : `Tirar Foto / Enviar Evidências (até 5 • máx. ${MAX_UPLOAD_FILE_SIZE_MB} MB)`)
                                        : `+ Adicionar anexo (${evidenciasList.length}/${MAX_EVIDENCES_PER_CRITERION} • máx. ${MAX_UPLOAD_FILE_SIZE_MB} MB)`}
                                    </span>
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>


          </>
        )}
      </AuditWorkspaceShell>

      <EvidencePreviewModal
        url={galleryPreview?.urls[0] || fotoAmpliada || pdfAmpliado}
        urls={galleryPreview?.urls || null}
        initialIndex={galleryPreview?.index || 0}
        title={galleryPreview?.title}
        onClose={() => {
          setFotoAmpliada(null);
          setPdfAmpliado(null);
          setGalleryPreview(null);
          setActiveModalPerguntaId(null);
        }}
        onRecoverUrl={
          activeModalPerguntaId && (currentAuditoriaId || auditoriaId)
            ? async (failedUrl) =>
                resolveEvidenceUrlAsync({
                  url: failedUrl,
                  auditoriaId: currentAuditoriaId || auditoriaId,
                  perguntaId: activeModalPerguntaId,
                })
            : undefined
        }
      />
    </>
  );
}
