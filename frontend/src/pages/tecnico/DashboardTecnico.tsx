import { useSync } from '../../context/SyncContext';
import defaultAuditoriasJson from '../../data/default_auditorias.json';
import { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { MapPin, ClipboardList, CheckCircle2, CalendarDays, Clock, Plus, Trash2, Loader2, Search, Map as MapIcon, AlertTriangle, Eye, FileText, ChevronRight, FolderOpen, Image as ImageIcon, Download, ExternalLink, X, WifiOff, Database, DownloadCloud, ClipboardCheck, LayoutGrid, Table2, RotateCw, RefreshCw, ShieldCheck, Award } from 'lucide-react';
import type { FeatureCollection } from 'geojson';
import MapView from '../../components/map/MapView';
import { supabase, createIsolatedAuthClient } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import QuestionarioRTRS from '../../components/auditoria/QuestionarioRTRS';
import Modal from '../../components/ui/Modal';
import { useToast } from '../../context/ToastContext';
import { getRemainingTimeLabel, formatUltimaAlteracao } from '../../lib/dateUtils';
import PropertyCodeInput from '../../components/form/PropertyCodeInput';
import CityInput from '../../components/form/CityInput';
import ProducerInput from '../../components/form/ProducerInput';
import { ListSkeleton, AuditCardSkeleton } from '../../components/ui/Skeleton';
import ConfirmAction from '../../components/ui/ConfirmAction';
import EvidencePreviewModal from '../../components/ui/EvidencePreviewModal';
import DocumentsExplorer from '../../components/documentos/DocumentsExplorer';
import PendenciasManagerModal from '../../components/pendencias/PendenciasManagerModal';
import AuditDetailModal from '../../components/auditoria/AuditDetailModal';
import ModalErrorBoundary from '../../components/ui/ModalErrorBoundary';
import { resolveMunicipioFromCarOrName } from '../../lib/geoUtils';
import { resolveFarmEtapa, persistFarmEtapa, normalizeEtapa } from '../../lib/etapaUtils';
import { db, enqueueMutation, getCachedReadData, cacheReadData, generateUUID, getCachedAuditorias, bulkSaveAuditorias, reconcileCachedAuditorias, deduplicateCachedAuditorias, useLiveAuditorias, updateCachedAuditoria, compareAuditoriasDeterministically, resetAuthFailedQueueItems, getPendingEvidenceKeys, getCachedPendenciasByPropriedade, bulkSavePendencias } from '../../lib/offlineDb';
import { prepareFieldModeData, getLastFieldPrepInfo, seedDefaultAuditorias, hydrateAuditoriasCache } from '../../services/precacheService';
import { fetchUnifiedDocuments } from '../../services/documentsService';
import { syncEngine } from '../../services/syncEngine';
import { normalizePerguntaId } from '../../constants/rtrsMapping';
import { cleanEvidenceUrl, isPdfEvidence } from '../../lib/evidenceService';
import { syncPendencyStatusWithRtrsAnswer } from '../../lib/pendenciaService';


// Helper canônico de identificação de critério (disponível em todo o módulo sem erro de escopo)
export function getCanonicalCrit(item: any): string {
  if (!item) return '';
  if (item.pergunta_id) {
    const canon = normalizePerguntaId(item.pergunta_id);
    if (canon) return canon;
  }
  if (item.id && typeof item.id === 'string' && item.id.startsWith('resp-')) {
    const withoutResp = item.id.slice(5);
    const m = withoutResp.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/);
    if (m) return normalizePerguntaId(m[0]);
    const critMatch = withoutResp.match(/\d+\.\d+\.\d+/);
    if (critMatch) return normalizePerguntaId(critMatch[0]);
  }
  return normalizePerguntaId(item.id) || item.nome || '';
}

// Helper unificado estrito para verificar se a fazenda pertence ao técnico logado (usado no filtro "Minhas Fazendas")
export function isFarmAssignedToUser(tecId: string | null | undefined, user: any): boolean {
  if (!tecId || !user?.id) return false;
  if (tecId === user.id) return true;
  const userEmail = (user?.email || '').toLowerCase();
  if (tecId === 'tec-patricia-01' && userEmail.includes('analistacampo1')) return true;
  if (tecId === 'tec-alexandre-02' && userEmail.includes('analistacampo2')) return true;
  if (userEmail.includes('analistacampo1') && tecId === 'b02f1f87-b998-4f4f-a66b-e169b28c0df5') return true;
  if (userEmail.includes('analistacampo2') && tecId === 'cf4ebd0f-f933-4853-8adc-3a65da55ec6d') return true;
  return false;
}

// Helper unificado para associação de técnico responsável
export function isTechnicianMatch(tecId: string | null | undefined, user: any): boolean {
  if (!tecId) return true;
  const userEmail = (user?.email || '').toLowerCase();
  const userId = user?.id;
  if (userId && tecId === userId) return true;
  if (tecId === 'tec-patricia-01' && userEmail.includes('analistacampo1')) return true;
  if (tecId === 'tec-alexandre-02' && userEmail.includes('analistacampo2')) return true;
  if (userEmail.includes('analistacampo1') && tecId === 'b02f1f87-b998-4f4f-a66b-e169b28c0df5') return true;
  if (userEmail.includes('analistacampo2') && tecId === 'cf4ebd0f-f933-4853-8adc-3a65da55ec6d') return true;
  return false;
}

// Helpers de Inicialização Imediata (Zero Skeleton / 0ms Cold Start Offline)
export function getInitialDefaultAuditorias(): any[] {
  try {
    return (defaultAuditoriasJson as any[]).map(a => {
      const propFound = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
      const propId = a.propriedade_id || propFound?.id;
      return {
        id: a.id,
        propriedade_id: propId,
        tecnico_responsavel_id: a.tecnico_responsavel_id,
        data_agendamento: a.data_agendamento,
        status: a.status || 'EM ANDAMENTO',
        etapa: normalizeEtapa(a.etapa) || 'Prospecção',
        ultima_alteracao_at: a.ultima_alteracao_at || a.updated_at || a.created_at || new Date().toISOString(),
        propriedades: propFound || { nome_fazenda: 'Fazenda', nome_produtor: 'Produtor' },
        created_at: a.created_at || new Date().toISOString(),
        updated_at: a.updated_at || new Date().toISOString()
      };
    }).sort(compareAuditoriasDeterministically);
  } catch {
    return [];
  }
}

export function getInitialDefaultProperties(): any[] {
  return getInitialDefaultAuditorias().map(c => {
    const prop = Array.isArray(c.propriedades) ? c.propriedades[0] : c.propriedades;
    return {
      id: c.propriedade_id || prop?.id || c.id,
      nome_fazenda: prop?.nome_fazenda || 'Fazenda',
      nome_produtor: prop?.nome_produtor || 'Produtor',
      codigo_car: prop?.codigo_car || ''
    };
  });
}

export function getInitialFarmsGeoJSON(): FeatureCollection {
  try {
    const features = (defaultAuditoriasJson as any[]).map((a, index) => {
      const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
      const geom = p?.geom || {
        type: 'Point',
        coordinates: [-54.5, -20.5]
      };
      return {
        type: 'Feature' as const,
        properties: {
          id: a.propriedade_id || p?.id || a.id,
          name: p?.nome_fazenda || 'Fazenda',
          municipio: formatMunicipioName(p?.municipio || 'Mato Grosso do Sul'),
          tecnico_nome: 'Técnico de Campo',
          tecnico_id: a.tecnico_responsavel_id || 'tec-campo',
          color: '#1B7547',
          isMine: true,
          status: a.status || 'EM ANDAMENTO',
          produtor: p?.nome_produtor || 'Produtor Rural',
          ultima_alteracao_at: a.ultima_alteracao_at || a.updated_at || a.created_at,
          data_agendamento: a.data_agendamento || null
        },
        geometry: geom
      };
    });
    return { type: 'FeatureCollection', features };
  } catch {
    return { type: 'FeatureCollection', features: [] };
  }
}

function formatMunicipioName(str?: string | null): string {
  return resolveMunicipioFromCarOrName(null, null, str);
}

function getTechnicianColor(nameOrId?: string, index: number = 0): string {
  if (!nameOrId) return '#94a3b8';
  const str = nameOrId.toLowerCase();
  if (str.includes('patr') || str.includes('vilela')) return '#a855f7'; // Roxo
  if (str.includes('alexandre') || str.includes('soares')) return '#3b82f6'; // Azul
  if (str.includes('técnico ms') || str.includes('tecnico ms')) return '#10b981'; // Verde Esmeralda

  const fallbackPalette = ['#f59e0b', '#ec4899', '#06b6d4', '#8b5cf6', '#f97316'];
  return fallbackPalette[index % fallbackPalette.length];
}

export default function DashboardTecnico() {
  const { success, error, warning } = useToast();
  const { user } = useAuth();

  // Limpeza reativa de erros de auth e reabilitação de fila local ao montar ou autenticar
  useEffect(() => {
    if (user) {
      syncEngine.clearAuthError();
      resetAuthFailedQueueItems().catch(e => console.warn('[DashboardTecnico] Erro ao resetar fila local:', e));
    }
  }, [user]);

  const [selectedAuditForDetail, setSelectedAuditForDetail] = useState<any>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const activeTab = (rawTab === 'mapa' || rawTab === 'auditorias' || rawTab === 'documentacao') ? rawTab : 'mapa';
  const setActiveTab = (tab: 'mapa' | 'auditorias' | 'documentacao') => setSearchParams({ tab });

  // Documentação e Evidências States
  const [documentos, setDocumentos] = useState<any[]>([]);
  const documentosCountRef = useRef(0);
  documentosCountRef.current = documentos.length;
  const [loadingDocs, setLoadingDocs] = useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('tab') === 'documentacao';
    }
    return false;
  });
  const isFetchingDocsRef = useRef(false);
  const hasQueuedDocsFetchRef = useRef(false);
  const [selectedDocPropId, setSelectedDocPropId] = useState('');
  const [selectedDocCategoria, setSelectedDocCategoria] = useState('');
  const [docSearchQuery, setDocSearchQuery] = useState('');
  const [docViewMode, setDocViewMode] = useState<'auto' | 'cards' | 'table'>('auto');
  const [isRetryingSync, setIsRetryingSync] = useState(false);
  const [deleteDocConfirmId, setDeleteDocConfirmId] = useState<string | null>(null);
  const [showUploadDocModal, setShowUploadDocModal] = useState(false);
  const [uploadingDocFile, setUploadingDocFile] = useState(false);
  const [docFormData, setDocFormData] = useState({
    nome: '',
    categoria: 'CAR',
    propriedade_id: '',
    file: null as File | null
  });

  useEffect(() => {
    if (activeTab === 'documentacao') {
      fetchTechnicalDocuments();
      fetchAudits();
    } else if (activeTab === 'auditorias') {
      fetchAudits(true);
    } else if (activeTab === 'mapa') {
      fetchCollaborativeMapData();
    }
  }, [activeTab]);

  useEffect(() => {
    const handleRecheck = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastAuditsFetchRef.current > 3000) {
        if (activeTab === 'auditorias') fetchAudits(true);
        else if (activeTab === 'mapa') fetchCollaborativeMapData();
        else if (activeTab === 'documentacao') {
          fetchTechnicalDocuments();
          fetchAudits(true);
        }
      }
    };
    window.addEventListener('focus', handleRecheck);
    document.addEventListener('visibilitychange', handleRecheck);
    return () => {
      window.removeEventListener('focus', handleRecheck);
      document.removeEventListener('visibilitychange', handleRecheck);
    };
  }, [activeTab]);

  const showQuestionarioRef = useRef(false);

  useEffect(() => {
    const handleEvidenceUploaded = () => {
      if (showQuestionarioRef.current) return;
      fetchTechnicalDocuments();
    };
    let syncRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleDashboardRefresh = () => {
      if (showQuestionarioRef.current) return;
      if (syncRefreshTimer) clearTimeout(syncRefreshTimer);
      syncRefreshTimer = setTimeout(() => {
        if (showQuestionarioRef.current) return;
        fetchAudits(true);
        fetchTechnicalDocuments();
      }, 350);
    };

    window.addEventListener('ms:evidence-uploaded', handleEvidenceUploaded);
    window.addEventListener('ms:sync-complete', scheduleDashboardRefresh);
    window.addEventListener('ms:audit-updated', scheduleDashboardRefresh);

    // Inscrição Realtime leve do Supabase em auditorias e respostas_auditoria
    let realtimeChannel: any = null;
    if (supabase) {
      try {
        let timer: any = null;
        const debouncedRefresh = () => {
          if (showQuestionarioRef.current) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            if (showQuestionarioRef.current) return;
            fetchAudits(true);
            fetchTechnicalDocuments();
          }, 400);
        };

        realtimeChannel = supabase
          .channel('tecnico-dashboard-realtime')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'auditorias' }, debouncedRefresh)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'respostas_auditoria' }, debouncedRefresh)
          .subscribe();
      } catch (err) {
        console.warn('[Realtime] Falha ao assinar mudanças:', err);
      }
    }

    return () => {
      if (syncRefreshTimer) clearTimeout(syncRefreshTimer);
      window.removeEventListener('ms:evidence-uploaded', handleEvidenceUploaded);
      window.removeEventListener('ms:sync-complete', scheduleDashboardRefresh);
      window.removeEventListener('ms:audit-updated', scheduleDashboardRefresh);
      if (realtimeChannel && supabase) {
        try {
          supabase.removeChannel(realtimeChannel);
        } catch {}
      }
    };
  }, []);

  const resolveTechnicianProperties = async (): Promise<{
    assignedPropIds: Set<string>;
    realAudits: any[];
    realProps: any[];
  }> => {
    const assignedPropIds = new Set<string>();
    let realAudits: any[] = [];
    let realProps: any[] = [];

    const defaultMockIds = new Set((defaultAuditoriasJson as any[]).map(a => a.id));
    const defaultMockPropIds = new Set((defaultAuditoriasJson as any[]).map(a => a.propriedade_id));

    // 1. Tentar ler do Dexie auditorias que sejam reais (não apenas os mocks iniciais)
    try {
      const cached = await db.cached_auditorias.toArray();
      const realCached = cached.filter(c => !c.id.startsWith('mock-') && !defaultMockIds.has(c.id));
      if (realCached.length > 0) {
        realAudits = cached;
        cached.forEach(a => {
          if (isTechnicianMatch(a.tecnico_responsavel_id, user)) {
            if (a.propriedade_id) assignedPropIds.add(a.propriedade_id);
            const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
            if (p?.id) assignedPropIds.add(p.id);
          }
        });
      }
    } catch (e) {}

    // 2. Se estiver online e ainda não tivermos propriedades reais mapeadas (ou apenas mocks padrão)
    const hasOnlyMocks = assignedPropIds.size === 0 || Array.from(assignedPropIds).every(id => defaultMockPropIds.has(id));
    if (hasOnlyMocks && typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const { data: remoteAuds, error: audErr } = await supabase
          .from('auditorias')
          .select(`
            id,
            propriedade_id,
            tecnico_responsavel_id,
            status,
            etapa,
            data_agendamento,
            created_at,
            updated_at,
            propriedades (
              id,
              nome_fazenda,
              nome_produtor,
              codigo_car,
              codigo_sigef,
              municipio,
              etapa
            )
          `)
          .order('updated_at', { ascending: false, nullsFirst: false });

        if (!audErr && remoteAuds && remoteAuds.length > 0) {
          realAudits = remoteAuds;
          const propMap = new Map<string, any>();

          remoteAuds.forEach((a: any) => {
            const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
            const pId = a.propriedade_id || p?.id;
            if (p && pId) propMap.set(pId, p);

            if (isTechnicianMatch(a.tecnico_responsavel_id, user)) {
              if (pId) assignedPropIds.add(pId);
            }
          });

          realProps = Array.from(propMap.values());

          // Hidrata o cache do Dexie e o estado em background com reconciliação segura
          if (remoteAuds.length > 0) {
            const mappedRemoteAuds = remoteAuds.map((a: any) => {
              const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
              const pId = a.propriedade_id || p?.id;
              return {
                id: a.id,
                propriedade_id: pId,
                tecnico_responsavel_id: a.tecnico_responsavel_id,
                data_agendamento: a.data_agendamento,
                status: a.status,
                etapa: resolveFarmEtapa(pId, p?.etapa, a.etapa),
                propriedades: p || { nome_fazenda: 'Fazenda', nome_produtor: 'Produtor' },
                created_at: a.created_at,
                updated_at: a.updated_at,
                ultima_alteracao_at: a.updated_at || a.created_at
              };
            });
            reconcileCachedAuditorias(mappedRemoteAuds as any).catch(() => {});
            setAuditorias(mappedRemoteAuds);
            if (realProps.length > 0) {
              setProperties(realProps);
            }
          }
        }
      } catch (err) {
        console.warn('[Docs] Falha ao resolver auditorias do Supabase:', err);
      }
    }

    // 3. Fallback para auditorias em memória
    if (assignedPropIds.size === 0) {
      (auditorias || []).forEach(a => {
        if (a.propriedade_id) assignedPropIds.add(a.propriedade_id);
        const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
        if (p?.id) assignedPropIds.add(p.id);
      });
    }

    return { assignedPropIds, realAudits, realProps };
  };

  const getAssignedPropIdsForCurrentTech = async (): Promise<Set<string>> => {
    const { assignedPropIds } = await resolveTechnicianProperties();
    return assignedPropIds;
  };

  const handleUploadTechnicalDocument = async ({
    nome,
    categoria,
    propriedade_id,
    file,
  }: {
    nome: string;
    categoria: string;
    propriedade_id: string;
    file: File;
  }) => {
    const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
    const filePath = `doc_${propriedade_id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;

    let publicUrl = '';
    const upMain = await supabase.storage.from('evidencias').upload(filePath, file, {
      cacheControl: '3600',
      upsert: true,
      contentType: file.type || undefined,
    });
    if (!upMain.error) {
      publicUrl = supabase.storage.from('evidencias').getPublicUrl(filePath).data?.publicUrl || '';
    } else {
      const upSec = await supabase.storage.from('documentos-e-midias').upload(filePath, file, {
        cacheControl: '3600',
        upsert: true,
        contentType: file.type || undefined,
      });
      if (!upSec.error) {
        publicUrl = supabase.storage.from('documentos-e-midias').getPublicUrl(filePath).data?.publicUrl || '';
      } else {
        throw upSec.error;
      }
    }

    const { error: insErr } = await supabase.from('documentos_propriedade').insert([{
      nome,
      categoria,
      propriedade_id,
      arquivo_url: publicUrl,
      ...(user?.id ? { uploaded_by: user.id } : {}),
    }]);
    if (insErr) {
      error('Erro ao salvar documento: ' + insErr.message);
      throw insErr;
    }
    success(`Documento "${nome}" arquivado com sucesso!`);
    await fetchTechnicalDocuments();
  };

  const sanitizeDocsForCache = (docs: any[]): any[] => {
    const cleanUrl = (u: any) => (typeof u === 'string' && u.startsWith('blob:') ? '' : u);
    return docs.map(doc => {
      if (!doc || typeof doc !== 'object') return doc;
      const next: any = {
        ...doc,
        url: cleanUrl(doc.url),
        arquivo_url: cleanUrl(doc.arquivo_url)
      };
      if (Array.isArray(doc.anexos)) {
        next.anexos = doc.anexos.map((a: any) =>
          typeof a === 'string' ? cleanUrl(a) : a && typeof a === 'object' ? { ...a, url: cleanUrl(a.url) } : a
        );
      }
      return next;
    });
  };

  const fetchTechnicalDocuments = async () => {
    if (isFetchingDocsRef.current) {
      hasQueuedDocsFetchRef.current = true;
      return;
    }
    isFetchingDocsRef.current = true;
    if (documentosCountRef.current === 0) {
      setLoadingDocs(true);
    }
    try {
      const docs = await fetchUnifiedDocuments({
        role: 'tecnico',
        includeLocalOffline: true,
        fallbackProperties: properties,
        fallbackAuditorias: auditorias,
        onLocalSnapshot: (localDocs) => {
          setDocumentos(localDocs);
          if (localDocs.length > 0) setLoadingDocs(false);
        },
      });
      setDocumentos(docs);
      if (docs && docs.length > 0) {
        cacheReadData('tecnico_documentos_unified', sanitizeDocsForCache(docs)).catch(() => {});
      }
    } catch (err: any) {
      console.error('Erro ao carregar documentos no técnico:', err);
    } finally {
      setLoadingDocs(false);
      isFetchingDocsRef.current = false;
      if (hasQueuedDocsFetchRef.current) {
        hasQueuedDocsFetchRef.current = false;
        fetchTechnicalDocuments();
      }
    }
  };

  const { isOnline, connectionState, syncNow, isSyncing } = useSync();
  const isOfflineMode = (typeof navigator !== 'undefined' && !navigator.onLine) || !isOnline || connectionState === 'OFFLINE';

  const [loading, setLoading] = useState(true);
  const liveAuditorias = useLiveAuditorias();
  const [auditorias, setAuditorias] = useState<any[]>([]);
  const [properties, setProperties] = useState<any[]>([]);
  const [isPreparingField, setIsPreparingField] = useState(false);
  const [lastPrepSummary, setLastPrepSummary] = useState<string | null>(null);

  // Sincronização reativa contínua com o Dexie (SSOT)
  useEffect(() => {
    if (liveAuditorias && liveAuditorias.length > 0) {
      setAuditorias(liveAuditorias);
      setLoading(false);
    }
  }, [liveAuditorias]);

  // Prioridade de leitura local imediata (~5ms) ao montar (sem competir com fetchAudits)
  useEffect(() => {
    let isMounted = true;
    const initLocalData = async () => {
      getCachedReadData('tecnico_documentos_unified').then((cachedDocs: any) => {
        if (!isMounted) return;
        if (Array.isArray(cachedDocs) && cachedDocs.length > 0) {
          setDocumentos(prev => (prev.length > 0 ? prev : cachedDocs));
          setLoadingDocs(false);
        }
      }).catch(() => {});

      try {
        let local = await db.cached_auditorias.toArray();
        if ((!local || local.length === 0) && typeof navigator !== 'undefined' && !navigator.onLine) {
          local = await seedDefaultAuditorias();
        }
        if (!isMounted) return;
        if (local && local.length > 0) {
          const sorted = deduplicateCachedAuditorias(local);
          setAuditorias(sorted);
          setLoading(false);
          const propMapLocal = new Map<string, any>();
          sorted.forEach(c => {
            const prop = Array.isArray(c.propriedades) ? c.propriedades[0] : c.propriedades;
            const pId = c.propriedade_id || prop?.id || c.id;
            if (!pId || propMapLocal.has(pId)) return;
            propMapLocal.set(pId, {
              id: pId,
              nome_fazenda: prop?.nome_fazenda || 'Fazenda',
              nome_produtor: prop?.nome_produtor || 'Produtor',
              codigo_car: prop?.codigo_car || ''
            });
          });
          setProperties(Array.from(propMapLocal.values()));
        }
      } catch (e) {
        if (isMounted) setLoading(false);
      }

      getLastFieldPrepInfo().then(info => {
        if (isMounted && info?.summary) setLastPrepSummary(info.summary);
      }).catch(() => {});
    };
    initLocalData();
    return () => { isMounted = false; };
  }, []);
  const [showQuestionario, setShowQuestionario] = useState(false);
  const [activeAuditoria, setActiveAuditoria] = useState<any>(null);
  const [questionarioInitialTab, setQuestionarioInitialTab] = useState<'resumo' | 'criterios' | 'ficha'>('criterios');
  const [fotoAmpliada, setFotoAmpliada] = useState<string | null>(null);
  const [pdfAmpliado, setPdfAmpliado] = useState<string | null>(null);

  // Map & Collaborative States
  const [farmsData, setFarmsData] = useState<FeatureCollection>({ type: 'FeatureCollection', features: [] });
  const [loadingMap, setLoadingMap] = useState(true);
  const isFetchingMapRef = useRef(false);
  const lastMapFetchRef = useRef(0);
  const lastMapFetchUserIdRef = useRef<string | null>(null);
  const hasQueuedMapFetchRef = useRef(false);
  const [selectedFarmId, setSelectedFarmId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [allAuditorias, setAllAuditorias] = useState<any[]>([]);
  const [filterMode, setFilterMode] = useState<'minhas' | 'todas'>('minhas');
  const [mapResetNonce, setMapResetNonce] = useState(0);
  const [allTechnicians, setAllTechnicians] = useState<any[]>([]);

  // Pendencies States
  const [technicalEtapaTab, setTechnicalEtapaTab] = useState<'Prospecção' | 'Auditoria Prévia' | 'Auditoria Oficial'>('Prospecção');
  const isFetchingAuditsRef = useRef(false);
  const lastAuditsFetchRef = useRef(0);
  const hasQueuedAuditsFetchRef = useRef(false);

  // Lista memoizada para a etapa ativa (elimina re-cálculos a cada render)
  const filteredAuditorias = useMemo(() => {
    const filtered = auditorias.filter(a => {
      const etapa = normalizeEtapa(a.etapa);
      return etapa === technicalEtapaTab;
    });
    return filtered.sort(compareAuditoriasDeterministically);
  }, [auditorias, technicalEtapaTab]);

  // Contadores memoizados para os botões das 3 etapas
  const etapaCounts = useMemo(() => {
    let prospecao = 0;
    let previa = 0;
    let oficial = 0;
    auditorias.forEach(a => {
      const etapa = normalizeEtapa(a.etapa);
      if (etapa === 'Auditoria Prévia') previa++;
      else if (etapa === 'Auditoria Oficial') oficial++;
      else prospecao++;
    });
    return { prospecao, previa, oficial };
  }, [auditorias]);
  const [selectedPropForPends, setSelectedPropForPends] = useState<any>(null);

  // Autonomy States
  // properties initialized above with getInitialDefaultProperties
  const [producers, setProducers] = useState<any[]>([]);
  const [showCreateFarmModal, setShowCreateFarmModal] = useState(false);
  const [showScheduleAuditModal, setShowScheduleAuditModal] = useState(false);
  const [certifyConfirmId, setCertifyConfirmId] = useState<string | null>(null);

  // Prospecção States
  const [produtorOption, setProdutorOption] = useState<'existente' | 'novo'>('existente');
  const [selectedProdutorId, setSelectedProdutorId] = useState<string>('');
  const [novoProdutorData, setNovoProdutorData] = useState({ nome: '', email: '', telefone: '', regiao: '' });
  const [propertiesList, setPropertiesList] = useState<{
    nome_fazenda: string;
    codigo_car: string;
    codigo_sigef: string;
    origem: string;
    geom: any | null;
    errorCar: string;
    area_soja_ha?: string;
  }[]>([
    { nome_fazenda: '', codigo_car: '', codigo_sigef: '', origem: 'CAR', geom: null, errorCar: '', area_soja_ha: '' }
  ]);
  const [autoScheduleAudit, setAutoScheduleAudit] = useState(true);

  const handleOpenCreateFarmModal = () => {
    setProdutorOption('existente');
    setSelectedProdutorId('');
    setNovoProdutorData({ nome: '', email: '', telefone: '', regiao: '' });
    setPropertiesList([{ nome_fazenda: '', codigo_car: '', codigo_sigef: '', origem: 'CAR', geom: null, errorCar: '', area_soja_ha: '' }]);
    setAutoScheduleAudit(true);
    setShowCreateFarmModal(true);
  };

  const [auditFormData, setAuditFormData] = useState({
    propriedade_id: '',
    data_agendamento: new Date().toISOString().split('T')[0]
  });
  const [pendenciasReviewByProp, setPendenciasReviewByProp] = useState<Record<string, number>>({});

  useEffect(() => {
    let active = true;
    if (user?.id) {
      getCachedReadData(`tecnico_map_geojson_${user.id}`).then((cached: any) => {
        if (!active) return;
        if (
          cached &&
          cached.type === 'FeatureCollection' &&
          Array.isArray(cached.features) &&
          cached.features.length > 0 &&
          cached.features.every((f: any) => typeof f?.properties?.hasGeometry === 'boolean')
        ) {
          setFarmsData(prev => (prev.features.length > 0 ? prev : cached));
          setLoadingMap(false);
        }
      }).catch(() => {});
    }
    fetchAudits();
    fetchAuxiliaryData();
    fetchCollaborativeMapData(Boolean(user?.id && lastMapFetchUserIdRef.current !== user.id));
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  async function fetchAuxiliaryData() {
    try {
      // 1. Fetch properties
      const { data: propsData } = await supabase
        .from('propriedades')
        .select('id, nome_fazenda, nome_produtor, codigo_car');
      if (propsData && propsData.length > 0) {
        setProperties(propsData);
      } else {
        const local = await db.cached_auditorias.toArray();
        if (local && local.length > 0) {
          setProperties(local.map(c => {
            const p = Array.isArray(c.propriedades) ? c.propriedades[0] : c.propriedades;
            return {
              id: c.propriedade_id || p?.id || c.id,
              nome_fazenda: p?.nome_fazenda || 'Fazenda',
              nome_produtor: p?.nome_produtor || 'Produtor',
              codigo_car: p?.codigo_car || ''
            };
          }));
        }
      }

      // 2. Fetch producers
      const { data: prodsData } = await supabase
        .from('perfis')
        .select('id, nome, email, telefone, regiao')
        .eq('role', 'produtor')
        .order('nome', { ascending: true });
      if (prodsData && prodsData.length > 0) {
        setProducers(prodsData);
      }

      // 3. Fetch all technicians
      const { data: tecsData } = await supabase
        .from('perfis')
        .select('id, nome')
        .eq('role', 'tecnico');
      if (tecsData) setAllTechnicians(tecsData);
    } catch (err) {
      try {
        const local = await db.cached_auditorias.toArray();
        if (local && local.length > 0) {
          setProperties(local.map(c => {
            const p = Array.isArray(c.propriedades) ? c.propriedades[0] : c.propriedades;
            return {
              id: c.propriedade_id || p?.id || c.id,
              nome_fazenda: p?.nome_fazenda || 'Fazenda',
              nome_produtor: p?.nome_produtor || 'Produtor',
              codigo_car: p?.codigo_car || ''
            };
          }));
        }
      } catch (e) {}
    }
  }

  async function fetchLatestActivityTimestamps(): Promise<{
    auditRespMap: Map<string, string>;
    propPendsMap: Map<string, string>;
  }> {
    const auditRespMap = new Map<string, string>();
    const propPendsMap = new Map<string, string>();

    try {
      const [respRes, pendRes] = await Promise.all([
        supabase.from('respostas_auditoria').select('auditoria_id, updated_at, created_at'),
        supabase.from('pendencias').select('propriedade_id, status, updated_at, created_at')
      ]);

      if (respRes.data) {
        respRes.data.forEach((r: any) => {
          if (!r.auditoria_id) return;
          const ts = r.updated_at || r.created_at;
          if (!ts) return;
          const currentMax = auditRespMap.get(r.auditoria_id);
          if (!currentMax || new Date(ts).getTime() > new Date(currentMax).getTime()) {
            auditRespMap.set(r.auditoria_id, ts);
          }
        });
      }

      if (pendRes.data) {
        const reviewCounts: Record<string, number> = {};
        pendRes.data.forEach((p: any) => {
          if (!p.propriedade_id) return;
          if (p.status === 'Em Análise') {
            reviewCounts[p.propriedade_id] = (reviewCounts[p.propriedade_id] || 0) + 1;
          }
          const ts = p.updated_at || p.created_at;
          if (!ts) return;
          const currentMax = propPendsMap.get(p.propriedade_id);
          if (!currentMax || new Date(ts).getTime() > new Date(currentMax).getTime()) {
            propPendsMap.set(p.propriedade_id, ts);
          }
        });
        setPendenciasReviewByProp(reviewCounts);
      }
    } catch (err) {
      console.warn('Erro ao carregar timestamps de atividade:', err);
    }

    return { auditRespMap, propPendsMap };
  }

  function computeCompositeUltimaAlteracao(params: {
    auditUpdatedAt?: string | null;
    auditCreatedAt?: string | null;
    propUpdatedAt?: string | null;
    propCreatedAt?: string | null;
    auditId?: string | null;
    propId?: string | null;
    farmName?: string | null;
    auditRespMap?: Map<string, string>;
    propPendsMap?: Map<string, string>;
  }): string {
    const {
      auditUpdatedAt,
      auditCreatedAt,
      propUpdatedAt,
      propCreatedAt,
      auditId,
      propId,
      farmName,
      auditRespMap,
      propPendsMap
    } = params;

    const cleanName = (farmName || '').split('-')[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
    const localModTime = (cleanName ? localStorage.getItem(`rtrs_last_modified_${cleanName}`) : null) || 
                         (auditId ? localStorage.getItem(`rtrs_last_modified_id_${auditId}`) : null);

    const respTime = auditId && auditRespMap ? auditRespMap.get(auditId) : null;
    const pendTime = propId && propPendsMap ? propPendsMap.get(propId) : null;

    const candidates = [
      auditUpdatedAt,
      auditCreatedAt,
      propUpdatedAt,
      propCreatedAt,
      respTime,
      pendTime,
      localModTime
    ].filter(Boolean);

    let maxTs = auditUpdatedAt || auditCreatedAt || propUpdatedAt || propCreatedAt || new Date().toISOString();
    candidates.forEach(ts => {
      if (ts && new Date(ts).getTime() > new Date(maxTs).getTime()) {
        maxTs = ts;
      }
    });

    return maxTs;
  }

  async function fetchCollaborativeMapData(force = false) {
    const now = Date.now();
    const currentUserId = user?.id || null;
    if (isFetchingMapRef.current) {
      if (force || lastMapFetchUserIdRef.current !== currentUserId) hasQueuedMapFetchRef.current = true;
      return;
    }
    if (!force && lastMapFetchRef.current > 0 && now - lastMapFetchRef.current < 3000 && lastMapFetchUserIdRef.current === currentUserId) {
      return;
    }
    isFetchingMapRef.current = true;
    lastMapFetchRef.current = now;
    lastMapFetchUserIdRef.current = currentUserId;
    try {
      // 1. Carregar TODAS as propriedades cadastradas na tabela 'propriedades'
      let propsList: any[] = [];
      let auds: any[] = [];
      try {
        const { data: pData, error: pErr } = await supabase
          .from('propriedades')
          .select('id, nome_fazenda, nome_produtor, codigo_car, codigo_sigef, municipio, geom, produtor_id, tecnico_id, created_at, updated_at')
          .order('updated_at', { ascending: false, nullsFirst: false });
        if (!pErr && pData && pData.length > 0) {
          propsList = pData;
          cacheReadData('tecnico_propriedades', pData).catch(() => {});
        }
      } catch (e) {}

      // 2. Carregar TODAS as auditorias com técnicos responsáveis
      try {
        const { data: aData, error: aErr } = await supabase
          .from('auditorias')
          .select('id, status, data_agendamento, tecnico_responsavel_id, propriedade_id, created_at, updated_at')
          .order('updated_at', { ascending: false, nullsFirst: false });
        if (!aErr && aData && aData.length > 0) {
          auds = aData;
          setAllAuditorias(aData);
        }
      } catch (e) {}

      // Fallback local-first do Dexie se offline ou retorno vazio
      if (propsList.length === 0) {
        let cached = await db.cached_auditorias.toArray();
        if ((!cached || cached.length === 0) && typeof navigator !== 'undefined' && !navigator.onLine) {
          cached = await seedDefaultAuditorias();
        }
        if (cached && cached.length > 0) {
          cached = deduplicateCachedAuditorias(cached);
          auds = cached;
          setAllAuditorias(cached);
          propsList = cached.map(c => {
            const prop = Array.isArray(c.propriedades) ? c.propriedades[0] : c.propriedades;
            return {
              id: c.propriedade_id || prop?.id || c.id,
              nome_fazenda: prop?.nome_fazenda || 'Fazenda',
              nome_produtor: prop?.nome_produtor || 'Produtor',
              codigo_car: prop?.codigo_car || null,
              codigo_sigef: prop?.codigo_sigef || null,
              municipio: prop?.municipio || 'Mato Grosso do Sul',
              geom: prop?.geom || null,
              produtor_id: null,
              created_at: c.created_at,
              updated_at: c.updated_at
            };
          });
        }
      }

      // 2.5 Buscar carimbos de atividade compostos
      const { auditRespMap, propPendsMap } = await fetchLatestActivityTimestamps();

      // 3. Mapear técnicos e atribuir paleta de cores exclusiva
      const { data: tecsData } = await supabase
        .from('perfis')
        .select('id, nome')
        .eq('role', 'tecnico');

      const techColorMapLocal: Record<string, string> = {};
      const tecMap: Record<string, string> = {};

      if (tecsData && tecsData.length > 0) {
        setAllTechnicians(tecsData);
        tecsData.forEach((t: any, idx: number) => {
          tecMap[t.id] = t.nome;
          techColorMapLocal[t.id] = getTechnicianColor(t.nome, idx);
        });
      } else {
        const tecIds = [...new Set((auds || []).map((a: any) => a.tecnico_responsavel_id).filter(Boolean))];
        if (tecIds.length > 0) {
          const { data: tecs } = await supabase
            .from('perfis')
            .select('id, nome')
            .in('id', tecIds);
          if (tecs) {
            tecs.forEach((t: any, idx: number) => {
              tecMap[t.id] = t.nome;
              techColorMapLocal[t.id] = getTechnicianColor(t.nome, idx);
            });
          }
        }
      }

      // Combinar propriedades com dados de auditoria e geometrias KML/CAR
      const allProps = propsList || [];
      const features = await Promise.all(
        allProps.map(async (p: any, index: number) => {
          const propAudits = (auds || []).filter((a: any) => a.propriedade_id === p.id);
          const latestAudit = propAudits[0];
          const tecId = latestAudit?.tecnico_responsavel_id || p.tecnico_id || null;
          const tecName = tecId ? (tecMap[tecId] || 'Técnico Atribuído') : 'Sem técnico';
          const auditStatus = latestAudit?.status || 'Autoavaliação';

          // Calcular carimbo de última alteração composto blindado
          const ultima_alteracao_at = computeCompositeUltimaAlteracao({
            auditUpdatedAt: latestAudit?.updated_at,
            auditCreatedAt: latestAudit?.created_at,
            propUpdatedAt: p.updated_at,
            propCreatedAt: p.created_at,
            auditId: latestAudit?.id,
            propId: p.id,
            farmName: p.nome_fazenda,
            auditRespMap,
            propPendsMap
          });

          let geom = p.geom;

          // --- BLINDAGEM DE GEOMETRIA ---
          // Passo 1: Parse de geom se for string JSON
          if (typeof geom === 'string') {
            try {
              const trimmed = geom.trim();
              if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                geom = JSON.parse(trimmed);
              } else {
                geom = null;
              }
            } catch (e) {
              geom = null;
            }
          }

          // Passo 2: Validar GeoJSON (preservando Polygon, MultiPolygon e Point completos)
          if (
            geom &&
            typeof geom === 'object' &&
            (!geom.type || !Array.isArray(geom.coordinates) || geom.coordinates.length === 0)
          ) {
            geom = null;
          }

          // Passo 4: Buscar no banco geoespacial de backup (se a geometria for nula)
          if (!geom) {
            try {
              if (p.codigo_car) {
                const cleanCar = p.codigo_car.trim();
                let { data: carGeomData } = await supabase
                  .from('imoveis_car')
                  .select('geom')
                  .eq('cod_imovel', cleanCar)
                  .limit(1)
                  .maybeSingle();
                if (!carGeomData?.geom) {
                  const { data: carGeomData2 } = await supabase
                    .from('imoveis_car')
                    .select('geom')
                    .eq('codigosica', cleanCar)
                    .limit(1)
                    .maybeSingle();
                  carGeomData = carGeomData2;
                }
                if (carGeomData?.geom) {
                  geom = typeof carGeomData.geom === 'string' && carGeomData.geom.trim().startsWith('{') ? JSON.parse(carGeomData.geom) : carGeomData.geom;
                }
              }
              if (!geom && p.codigo_sigef) {
                const cleanSigef = p.codigo_sigef.trim();
                let { data: sigefGeomData } = await supabase
                  .from('imoveis_sigef')
                  .select('geom')
                  .eq('parcela_co', cleanSigef)
                  .limit(1)
                  .maybeSingle();
                if (!sigefGeomData?.geom) {
                  const { data: sigefGeomData2 } = await supabase
                    .from('imoveis_sigef')
                    .select('geom')
                    .eq('codigo_imo', cleanSigef)
                    .limit(1)
                    .maybeSingle();
                  sigefGeomData = sigefGeomData2;
                }
                if (sigefGeomData?.geom) {
                  geom = typeof sigefGeomData.geom === 'string' && sigefGeomData.geom.trim().startsWith('{') ? JSON.parse(sigefGeomData.geom) : sigefGeomData.geom;
                }
              }
            } catch (e) {}
          }

          // Passo 5: MultiPolygon → Polygon (backup result)
          if (geom && geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
            geom = { type: 'Polygon', coordinates: geom.coordinates[0] || [] };
          }

          // Passo 6: Sem geometria válida — não gerar polígono falso; marcar hasGeometry: false
          const hasRealGeometry = Boolean(
            geom &&
            typeof geom === 'object' &&
            geom.type &&
            Array.isArray(geom.coordinates) &&
            geom.coordinates.length > 0
          );
          if (!hasRealGeometry) {
            geom = null;
          }

          let resolvedMunicipio = p.municipio;
          const isGeneric = (val?: string | null) => !val || val.trim() === '' || val.toLowerCase().includes('geral');

          if (isGeneric(resolvedMunicipio)) {
            try {
              if (p.codigo_car) {
                const cleanCar = p.codigo_car.trim();
                const { data: carMuni } = await supabase
                  .from('imoveis_car')
                  .select('municipio')
                  .eq('cod_imovel', cleanCar)
                  .limit(1)
                  .maybeSingle();
                if (carMuni?.municipio) resolvedMunicipio = carMuni.municipio;
              }
              if (isGeneric(resolvedMunicipio) && p.codigo_sigef) {
                const cleanSigef = p.codigo_sigef.trim();
                const { data: sigefMuni } = await supabase
                  .from('imoveis_sigef')
                  .select('municipio_')
                  .eq('parcela_co', cleanSigef)
                  .limit(1)
                  .maybeSingle();
                if (sigefMuni?.municipio_) resolvedMunicipio = sigefMuni.municipio_;
              }
            } catch (e) {}
          }

          if (isGeneric(resolvedMunicipio)) {
            const nameLower = (p.nome_fazenda || '').toLowerCase();
            if (nameLower.includes('chapad')) resolvedMunicipio = 'Chapadão do Sul';
            else if (nameLower.includes('campanar')) resolvedMunicipio = 'Maracaju';
            else if (nameLower.includes('rio verde')) resolvedMunicipio = 'Água Clara';
            else if (nameLower.includes('santa virg')) resolvedMunicipio = 'Ponta Porã';
            else if (nameLower.includes('caceres') || nameLower.includes('cáceres')) resolvedMunicipio = 'Corumbá';
            else resolvedMunicipio = 'Mato Grosso do Sul';
          }

          const finalMunicipio = formatMunicipioName(resolvedMunicipio);

          const featureColor = tecId ? getTechnicianColor(tecName, index) : '#94a3b8';
          const isMineFarm = isFarmAssignedToUser(tecId, user);

          return {
            type: 'Feature' as const,
            properties: {
              id: p.id,
              name: p.nome_fazenda,
              municipio: finalMunicipio,
              tecnico_nome: tecName,
              tecnico_id: tecId,
              color: featureColor,
              isMine: isMineFarm,
              hasGeometry: hasRealGeometry,
              status: auditStatus,
              produtor: p.nome_produtor || 'Produtor Rural',
              ultima_alteracao_at: ultima_alteracao_at,
              data_agendamento: latestAudit?.data_agendamento || null
            },
            geometry: hasRealGeometry ? geom : (null as any)
          };
        })
      );

      // Ordenar estritamente por última alteração (mais recente PRIMEIRO)
      features.sort((a, b) => {
        const timeA = new Date(a.properties.ultima_alteracao_at || 0).getTime();
        const timeB = new Date(b.properties.ultima_alteracao_at || 0).getTime();
        return timeB - timeA;
      });

      const nextGeoJSON: FeatureCollection = { type: 'FeatureCollection', features };
      setFarmsData(nextGeoJSON);
      setLoadingMap(false);
      if (user?.id && typeof navigator !== 'undefined' && navigator.onLine && features.length > 0) {
        cacheReadData(`tecnico_map_geojson_${user.id}`, nextGeoJSON).catch(() => {});
      }
    } catch (err) {
      console.error('Erro ao carregar mapa colaborativo:', err);
    } finally {
      setLoadingMap(false);
      isFetchingMapRef.current = false;
      if (hasQueuedMapFetchRef.current) {
        hasQueuedMapFetchRef.current = false;
        fetchCollaborativeMapData(true);
      }
    }
  }

  const isUUID = (str: any) => typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

  const handleCreateFarm = async (e: React.FormEvent) => {
    e.preventDefault();

    // 0. Validar seleção/cadastro do produtor antes de prosseguir
    if (produtorOption === 'existente' && !selectedProdutorId) {
      warning('Por favor, selecione um produtor cadastrado na lista ou mude para "Cadastrar Novo Produtor".');
      return;
    }
    if (produtorOption === 'novo' && !novoProdutorData.nome.trim()) {
      warning('Por favor, informe o nome completo do novo produtor rural.');
      return;
    }
    
    // 1. Validar e limpar a lista de propriedades
    let hasError = false;
    const updatedList = propertiesList.map(p => {
      const isCarEmpty = p.origem === 'CAR' && (!p.codigo_car || p.codigo_car.trim().length < 2);
      const isSigefEmpty = p.origem === 'SIGEF' && (!p.codigo_sigef || p.codigo_sigef.trim().length < 2);
      const isKmlEmpty = p.origem === 'KML' && !p.geom;

      if (isCarEmpty) {
        hasError = true;
        return { ...p, errorCar: 'Informe o código do CAR ou selecione uma opção da busca.' };
      }
      if (isSigefEmpty) {
        hasError = true;
        return { ...p, errorCar: 'Selecione uma parcela válida do SIGEF.' };
      }
      if (isKmlEmpty) {
        hasError = true;
        return { ...p, errorCar: 'Faça upload de um arquivo KML/KMZ com geometria.' };
      }
      return { ...p, errorCar: '' };
    });

    setPropertiesList(updatedList);
    if (hasError) {
      warning('Por favor, preencha os dados da propriedade antes de confirmar!');
      return;
    }

    setLoading(true);
    try {
      const selectedProdObj = producers.find(p => p.id === selectedProdutorId);
      const defaultMunicipio = (produtorOption === 'novo' ? novoProdutorData.regiao : selectedProdObj?.regiao) || 'Geral, MS';

      // Garantir nome de fazenda padrão caso fique em branco e preservar todos os campos
      const processedProps = propertiesList.map(p => ({
        nome_fazenda: p.nome_fazenda?.trim() || `Fazenda ${p.codigo_car || p.codigo_sigef || 'Prospecção'}`,
        codigo_car: p.codigo_car || '',
        codigo_sigef: p.codigo_sigef || '',
        origem: p.origem,
        origem_cadastro: p.origem || 'CAR',
        geom: p.geom,
        area_soja_ha: p.area_soja_ha ? parseFloat(p.area_soja_ha) : null,
        municipio: defaultMunicipio
      }));

      const validProdId = isUUID(selectedProdutorId) ? selectedProdutorId : null;
      const validTecId = isUUID(user?.id) ? user?.id : null;

      // Pré-reconciliar ou criar Auth + Perfil para o produtor via RPC reconciliar_perfil_produtor (com fallback Auth isolado)
      let preCreatedAuthUserId: string | null = null;
      if (produtorOption === 'novo' && novoProdutorData.nome.trim()) {
        const cleanNome = novoProdutorData.nome.trim();
        const defaultEmail = (novoProdutorData.email?.trim() || `${cleanNome.toLowerCase().replace(/[^a-z0-9]+/g, '')}@produtor.ms.gov.br`).toLowerCase();
        try {
          const { data: recData, error: recErr } = await supabase.rpc('reconciliar_perfil_produtor', {
            p_auth_id: null,
            p_email: defaultEmail,
            p_nome: cleanNome,
            p_telefone: novoProdutorData.telefone?.trim() || null,
            p_regiao: novoProdutorData.regiao?.trim() || null,
            p_role: 'produtor'
          });
          if (!recErr && recData?.id && isUUID(recData.id)) {
            preCreatedAuthUserId = recData.id;
          }
        } catch (e) {
          console.warn('Aviso ao chamar reconciliar_perfil_produtor:', e);
        }

        if (!preCreatedAuthUserId) {
          try {
            const isolatedAuth = createIsolatedAuthClient();
            const { data: signUpData } = await isolatedAuth.auth.signUp({
              email: defaultEmail,
              password: 'Senha@123',
              options: {
                data: {
                  full_name: cleanNome,
                  role: 'produtor'
                }
              }
            });
            if (signUpData?.user?.id && isUUID(signUpData.user.id)) {
              preCreatedAuthUserId = signUpData.user.id;
            }
          } catch (e) {
            console.warn('Aviso ao criar conta Auth do produtor:', e);
          }
        }
      }

      const payload = {
        produtor_option: produtorOption,
        produtor_id: produtorOption === 'existente' ? validProdId : preCreatedAuthUserId,
        novo_produtor: produtorOption === 'novo' ? { ...novoProdutorData, id: preCreatedAuthUserId } : null,
        propriedades_list: processedProps,
        tecnico_id: validTecId,
        auto_schedule: autoScheduleAudit
      };

      let isSuccess = false;

      // Estratégia 1: Tentar via RPC cadastrar_prospeccao_completa
      try {
        const { error: rpcError } = await supabase.rpc('cadastrar_prospeccao_completa', payload);
        if (!rpcError) {
          isSuccess = true;
        } else {
          console.warn('RPC cadastrar_prospeccao_completa respondeu com erro:', rpcError);
        }
      } catch (e) {
        console.warn('Falha na chamada RPC, executando fallback direto...', e);
      }

      // Estratégia 2: Fallback de inserção direta nas tabelas do Supabase
      if (!isSuccess) {
        let prodId = validProdId || preCreatedAuthUserId;
        let prodNome = 'Produtor Rural';

        // 2a. Tratar produtor (sem duplicar signUp nem perfis)
        if (produtorOption === 'novo' && novoProdutorData.nome.trim()) {
          const cleanNome = novoProdutorData.nome.trim();
          const defaultEmail = (novoProdutorData.email?.trim() || `${cleanNome.toLowerCase().replace(/[^a-z0-9]+/g, '')}@produtor.ms.gov.br`).toLowerCase();

          // Verificar se o perfil já existe por ID ou e-mail antes de fazer upsert
          let existingProd: any = null;
          if (prodId) {
            const { data } = await supabase.from('perfis').select('id, nome, email').eq('id', prodId).maybeSingle();
            existingProd = data;
          }
          if (!existingProd) {
            const { data } = await supabase.from('perfis').select('id, nome, email').ilike('email', defaultEmail).maybeSingle();
            existingProd = data;
          }

          if (existingProd && isUUID(existingProd.id)) {
            prodId = existingProd.id;
            prodNome = cleanNome || existingProd.nome;
            await supabase
              .from('perfis')
              .update({
                nome: prodNome,
                telefone: novoProdutorData.telefone?.trim() || null,
                regiao: novoProdutorData.regiao || 'Geral, MS'
              })
              .eq('id', prodId);
          } else {
            const profileInsert: any = {
              nome: cleanNome,
              email: defaultEmail,
              role: 'produtor',
              telefone: novoProdutorData.telefone?.trim() || null,
              regiao: novoProdutorData.regiao || 'Geral, MS',
              status: 'Ativo'
            };
            if (preCreatedAuthUserId) {
              profileInsert.id = preCreatedAuthUserId;
            }

            const { data: newProd, error: prodErr } = await supabase
              .from('perfis')
              .upsert([profileInsert])
              .select()
              .single();

            if (!prodErr && newProd && isUUID(newProd.id)) {
              prodId = newProd.id;
              prodNome = newProd.nome;
            } else {
              prodNome = cleanNome;
            }
          }
        } else if (selectedProdutorId) {
          const foundProd = producers.find(p => p.id === selectedProdutorId || p.nome === selectedProdutorId);
          if (foundProd) {
            prodNome = foundProd.nome;
            if (isUUID(foundProd.id)) prodId = foundProd.id;
          } else {
            prodNome = selectedProdutorId;
          }
        }

        // 2b. Inserir cada propriedade na tabela 'propriedades'
        for (const p of processedProps) {
          const nowIso = new Date().toISOString();
          const propInsertPayload: any = {
            nome_fazenda: p.nome_fazenda,
            nome_produtor: prodNome,
            produtor_id: isUUID(prodId) ? prodId : null,
            tecnico_id: validTecId,
            codigo_car: p.origem === 'CAR' ? p.codigo_car : null,
            codigo_sigef: p.origem === 'SIGEF' ? p.codigo_sigef : null,
            origem_cadastro: p.origem || 'CAR',
            municipio: p.municipio || 'Geral, MS',
            area_soja_ha: p.area_soja_ha,
            etapa: 'Prospecção',
            created_at: nowIso,
            updated_at: nowIso
          };

          if (p.geom) {
            propInsertPayload.geom = p.geom;
          }

          let insertedPropId: string | null = null;

          const { data: insertedProp, error: propErr } = await supabase
            .from('propriedades')
            .insert([propInsertPayload])
            .select()
            .single();

          if (!propErr && insertedProp) {
            insertedPropId = insertedProp.id;
            isSuccess = true;
          } else {
            console.warn('Inserção direta com geom falhou, tentando sem geom...', propErr);
            delete propInsertPayload.geom;
            const { data: retryProp, error: retryErr } = await supabase
              .from('propriedades')
              .insert([propInsertPayload])
              .select()
              .single();

            if (!retryErr && retryProp) {
              insertedPropId = retryProp.id;
              isSuccess = true;
            } else {
              console.error('Erro fatal ao inserir propriedade:', retryErr);
            }
          }

          // 2c. Criar auditoria se auto_schedule estiver ativo
          if (isSuccess && insertedPropId && autoScheduleAudit) {
            const { data: existingAuds } = await supabase
              .from('auditorias')
              .select('id')
              .eq('propriedade_id', insertedPropId);

            if (!existingAuds || existingAuds.length === 0) {
              const auditPayload: any = {
                propriedade_id: insertedPropId,
                data_agendamento: new Date().toISOString(),
                status: 'Em Andamento',
                etapa: 'Prospecção'
              };
              if (validTecId) {
                auditPayload.tecnico_responsavel_id = validTecId;
              }
              await supabase.from('auditorias').insert([auditPayload]);
            }
          }
        }

        // 2d. Atualizar fazendas_vinculadas no perfil do produtor
        if (isUUID(prodId)) {
          try {
            await supabase.rpc('reconciliar_perfil_produtor', {
              p_auth_id: prodId,
              p_role: 'produtor'
            });
          } catch (e) {}
        }
      }

      if (!isSuccess) {
        // MODO CAMPO LOCAL-FIRST: Se a rede falhar ou estiver offline, salva no Dexie e enfileira na Outbox
        const nowIso = new Date().toISOString();
        const prodNome = novoProdutorData.nome || selectedProdutorId || 'Produtor Rural';

        for (const p of processedProps) {
          const propId = generateUUID();
          const auditId = generateUUID();
          const farmName = p.nome_fazenda || `Fazenda Prospecção`;

          const newAuditItem = {
            id: auditId,
            propriedade_id: propId,
            tecnico_responsavel_id: user?.id || 'b02f1f87-b998-4f4f-a66b-e169b28c0df5',
            data_agendamento: nowIso.split('T')[0],
            status: 'EM ANDAMENTO',
            etapa: 'Prospecção',
            ultima_alteracao_at: nowIso,
            created_at: nowIso,
            updated_at: nowIso,
            propriedades: {
              id: propId,
              nome_fazenda: farmName,
              nome_produtor: prodNome,
              codigo_car: p.codigo_car || null,
              codigo_sigef: p.codigo_sigef || null,
              municipio: 'Mato Grosso do Sul',
              geom: p.geom || null,
              etapa: 'Prospecção',
              created_at: nowIso,
              updated_at: nowIso
            }
          };

          await db.cached_auditorias.put(newAuditItem as any);

          // Enfileira inserção da propriedade e da auditoria
          await enqueueMutation({
            table: 'propriedades',
            action: 'insert',
            payload: {
              id: propId,
              nome_fazenda: farmName,
              nome_produtor: prodNome,
              codigo_car: p.codigo_car || null,
              codigo_sigef: p.codigo_sigef || null,
              origem_cadastro: p.origem || 'CAR',
              geom: p.geom || null,
              created_at: nowIso,
              updated_at: nowIso
            },
            on_conflict: 'id'
          });

          if (autoScheduleAudit) {
            await enqueueMutation({
              table: 'auditorias',
              action: 'insert',
              payload: {
                id: auditId,
                propriedade_id: propId,
                tecnico_responsavel_id: user?.id,
                data_agendamento: nowIso.split('T')[0],
                status: 'EM ANDAMENTO',
                etapa: 'Prospecção',
                created_at: nowIso,
                updated_at: nowIso
              },
              on_conflict: 'id'
            });
          }

          setAuditorias(prev => [newAuditItem, ...prev]);
          setProperties(prev => [{ id: propId, nome_fazenda: farmName, nome_produtor: prodNome, codigo_car: p.codigo_car || '' }, ...prev]);
        }

        isSuccess = true;
      }

      if (isSuccess) {
        success('Cadastro de prospecção e fazendas realizado com sucesso!');
        setShowCreateFarmModal(false);
        
        // Resetar estados
        setPropertiesList([{ nome_fazenda: '', codigo_car: '', codigo_sigef: '', origem: 'CAR', geom: null, errorCar: '', area_soja_ha: '' }]);
        setNovoProdutorData({ nome: '', email: '', telefone: '', regiao: '' });
        setSelectedProdutorId('');
        
        // Recarregar dados
        fetchAuxiliaryData();
        fetchAudits();
        fetchCollaborativeMapData();
      }
    } catch (err: any) {
      console.error('Erro ao cadastrar:', err);
      error('Erro ao cadastrar: ' + (err.message || 'Verifique as informações digitadas.'));
    } finally {
      setLoading(false);
      isFetchingAuditsRef.current = false;
    }
  };

  const handleScheduleAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auditFormData.propriedade_id) {
      warning('Selecione uma fazenda!');
      return;
    }

    try {
      const nowIso = new Date().toISOString();
      const payload = {
        propriedade_id: auditFormData.propriedade_id,
        tecnico_responsavel_id: user?.id,
        data_agendamento: auditFormData.data_agendamento,
        status: 'Visita de Campo',
        updated_at: nowIso
      };

      let scheduledOnline = false;
      try {
        const { data: existingAudits, error: fetchErr } = await supabase
          .from('auditorias')
          .select('id')
          .eq('propriedade_id', auditFormData.propriedade_id)
          .order('created_at', { ascending: false });

        if (!fetchErr) {
          if (existingAudits && existingAudits.length > 0) {
            const targetId = existingAudits[0].id;
            const { error: err } = await supabase
              .from('auditorias')
              .update({
                tecnico_responsavel_id: user?.id,
                data_agendamento: auditFormData.data_agendamento,
                status: 'Visita de Campo',
                updated_at: nowIso
              })
              .eq('id', targetId);

            if (!err) scheduledOnline = true;
          } else {
            const { error: err } = await supabase
              .from('auditorias')
              .insert([{ ...payload, created_at: nowIso }]);

            if (!err) scheduledOnline = true;
          }

          if (scheduledOnline) {
            await supabase
              .from('propriedades')
              .update({ updated_at: nowIso })
              .eq('id', auditFormData.propriedade_id);
          }
        }
      } catch (netErr) {
        console.warn('[OFFLINE] Falha de rede ao agendar online, aplicando persistência local:', netErr);
      }

      // Sempre garante persistência local no Dexie e enfileiramento na Outbox (Local-First)
      const existing = auditorias.find(a => a.propriedade_id === auditFormData.propriedade_id);
      const targetAuditId = existing ? existing.id : generateUUID();
      const propObj = properties.find(p => p.id === auditFormData.propriedade_id);

      const updatedItem = {
        ...(existing || {}),
        id: targetAuditId,
        propriedade_id: auditFormData.propriedade_id,
        tecnico_responsavel_id: user?.id || existing?.tecnico_responsavel_id || 'b02f1f87-b998-4f4f-a66b-e169b28c0df5',
        data_agendamento: auditFormData.data_agendamento,
        status: 'Visita de Campo',
        etapa: existing?.etapa || 'Prospecção',
        ultima_alteracao_at: nowIso,
        updated_at: nowIso,
        propriedades: existing?.propriedades || propObj || {
          id: auditFormData.propriedade_id,
          nome_fazenda: propObj?.nome_fazenda || 'Fazenda',
          nome_produtor: propObj?.nome_produtor || 'Produtor Rural'
        }
      };

      await db.cached_auditorias.put(updatedItem as any);

      if (!scheduledOnline) {
        await enqueueMutation({
          table: 'auditorias',
          action: existing && !existing.id.startsWith('mock-') ? 'update' : 'upsert',
          payload: {
            id: targetAuditId,
            propriedade_id: auditFormData.propriedade_id,
            tecnico_responsavel_id: user?.id,
            data_agendamento: auditFormData.data_agendamento,
            status: 'Visita de Campo',
            updated_at: nowIso
          },
          on_conflict: 'id'
        });
      }

      setAuditorias(prev => {
        const found = prev.some(a => a.id === targetAuditId);
        if (found) {
          return prev.map(a => a.id === targetAuditId ? { ...a, ...updatedItem } : a);
        }
        return [updatedItem, ...prev];
      });

      success('Vistoria agendada e salva com sucesso!');
      setShowScheduleAuditModal(false);
      
      fetchAudits();
      fetchCollaborativeMapData();
    } catch (err: any) {
      console.error('Erro ao agendar vistoria:', err);
      error('Erro ao agendar vistoria: ' + (err.message || 'Erro inesperado'));
    }
  };

  const handleUpdateTechnicalAuditEtapa = async (auditId: string, novaEtapa: 'Prospecção' | 'Auditoria Prévia' | 'Auditoria Oficial') => {
    try {
      const target = auditorias.find(a => a.id === auditId);
      const propId = target?.propriedade_id || target?.propriedades?.id;
      const nowIso = new Date().toISOString();

      if (propId) {
        await persistFarmEtapa(propId, auditId, novaEtapa);
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          try {
            await supabase.from('propriedades').update({ updated_at: nowIso }).eq('id', propId);
          } catch {
            await enqueueMutation({
              table: 'propriedades',
              action: 'update',
              payload: { id: propId, updated_at: nowIso }
            });
          }
        } else {
          await enqueueMutation({
            table: 'propriedades',
            action: 'update',
            payload: { id: propId, updated_at: nowIso }
          });
        }
      }

      if (auditId && !auditId.startsWith('v-audit-') && !auditId.startsWith('mock-')) {
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          try {
            await supabase.from('auditorias').update({ etapa: novaEtapa, updated_at: nowIso }).eq('id', auditId);
          } catch {
            await enqueueMutation({
              table: 'auditorias',
              action: 'update',
              payload: { id: auditId, etapa: novaEtapa, updated_at: nowIso }
            });
          }
        } else {
          await enqueueMutation({
            table: 'auditorias',
            action: 'update',
            payload: { id: auditId, etapa: novaEtapa, updated_at: nowIso }
          });
        }
      }

      if (auditId) {
        await updateCachedAuditoria(auditId, { etapa: novaEtapa, ultima_alteracao_at: nowIso });
      }

      success(`Etapa atualizada para ${novaEtapa} com sucesso!`);
      fetchAudits();
      fetchCollaborativeMapData();
    } catch (err: any) {
      console.error('Erro ao alterar etapa:', err);
      error('Falha ao atualizar etapa da auditoria.');
    }
  };

  const handleLiberarAuditoria = async (auditoriaId: string) => {
    setCertifyConfirmId(auditoriaId);
  };

  const executeCertify = async () => {
    const auditoriaId = certifyConfirmId;
    if (!auditoriaId) return;

    if (auditoriaId) {
      await updateCachedAuditoria(auditoriaId, { status: 'Certificada' });
    }

    if (auditoriaId.startsWith('mock-') || auditoriaId.startsWith('prop-audit-')) {
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await enqueueMutation({
        table: 'auditorias',
        action: 'update',
        payload: { id: auditoriaId, status: 'Certificada' }
      });
      success('Auditoria liberada e certificada localmente (Modo Campo)!');
      setCertifyConfirmId(null);
      return;
    }

    try {
      const { error: err } = await supabase
        .from('auditorias')
        .update({ status: 'Certificada' })
        .eq('id', auditoriaId);
      if (err) throw err;
      
      success('Auditoria liberada e certificada com sucesso!');
    } catch (err: any) {
      await enqueueMutation({
        table: 'auditorias',
        action: 'update',
        payload: { id: auditoriaId, status: 'Certificada' }
      });
      success('Auditoria liberada e enfileirada para envio.');
    } finally {
      setCertifyConfirmId(null);
    }
  };

  const handlePrepareFieldMode = async () => {
    setIsPreparingField(true);
    try {
      const res = await prepareFieldModeData(user);
      if (res.success) {
        const info = await getLastFieldPrepInfo();
        setLastPrepSummary(info.summary);
        success(`Modo Campo Pronto! ${res.perguntasCount} critérios RTRS e ${res.auditoriasCount} vistorias salvos no aparelho.`);
      } else {
        warning('Alguns dados não puderam ser baixados, mas a base local foi preservada.');
      }
    } catch (e: any) {
      console.error('Erro ao preparar modo campo:', e);
      error('Falha ao preparar modo campo: ' + e.message);
    } finally {
      setIsPreparingField(false);
      fetchAudits();
    }
  };

  async function fetchAudits(force = false) {
    const now = Date.now();
    // Previne execuções concorrentes ou requisições repetitivas no intervalo de 4 segundos
    if (isFetchingAuditsRef.current) {
      if (force) {
        hasQueuedAuditsFetchRef.current = true;
      }
      return;
    }
    if (!force && lastAuditsFetchRef.current > 0 && now - lastAuditsFetchRef.current < 4000) return;

    isFetchingAuditsRef.current = true;
    lastAuditsFetchRef.current = now;

    // 1. CARREGAMENTO IMEDIATO LOCAL-FIRST DO DEXIE (CACHE-FIRST / 0ms)
    try {
      let local = await db.cached_auditorias.toArray();
      if ((!local || local.length === 0) && typeof navigator !== 'undefined' && !navigator.onLine) {
        local = await seedDefaultAuditorias();
      }
      if (local && local.length > 0) {
        const sorted = deduplicateCachedAuditorias(local);
        setAuditorias(sorted);
        setLoading(false);
      }
    } catch (e) {
      console.warn('[OFFLINE] Falha na leitura imediata do Dexie:', e);
    }

    // 2. Se offline pelo navigator, encerra a busca remota imediatamente preservando o cache local
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setLoading(false);
      isFetchingAuditsRef.current = false;
      return;
    }

    // 3. Em segundo plano (se online), consulta o Supabase com proteção absoluta contra esvaziamento
    try {
      const fetchPromise = (async () => {
        const { data: propsData, error: propsErr } = await supabase
          .from('propriedades')
          .select('id, nome_fazenda, nome_produtor, codigo_car, codigo_sigef, municipio, geom, etapa, created_at, updated_at');

        const { data: auditsData, error: audErr } = await supabase
          .from('auditorias')
          .select(`
            id,
            data_agendamento,
            status,
            etapa,
            tecnico_responsavel_id,
            propriedade_id,
            created_at,
            updated_at,
            propriedades (
              id,
              nome_fazenda,
              nome_produtor,
              codigo_car,
              codigo_sigef,
              municipio,
              geom,
              etapa,
              created_at,
              updated_at
            )
          `)
          .order('updated_at', { ascending: false, nullsFirst: false });

        // PROTEÇÃO CRÍTICA CONTRA RESPOSTA NULA/VAZIA OU ERRO DE REDE:
        // Se a rede falhar ou não retornar registros, NUNCA zerar o estado local!
        if (propsErr || audErr || !propsData || propsData.length === 0 || !auditsData || auditsData.length === 0) {
          console.warn('[OFFLINE/REVALIDATION] Falha de rede ou resposta vazia do Supabase. Mantendo dados locais intactos.');
          return;
        }

        const propMap = new Map<string, any>();
        propsData.forEach((p: any) => propMap.set(p.id, p));

        const { auditRespMap, propPendsMap } = await fetchLatestActivityTimestamps();

        const userEmail = (user?.email || '').toLowerCase();

        const auditByProp = new Map<string, any>();

        auditsData.forEach((a: any) => {
          const propRel = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
          const propFound = propRel || propMap.get(a.propriedade_id);
          const propId = a.propriedade_id || propFound?.id;
          if (!propId) return;

          const resolvedEtapa = resolveFarmEtapa(propId, propFound?.etapa, a.etapa);

          const lastTs = computeCompositeUltimaAlteracao({
            auditUpdatedAt: a.updated_at,
            auditCreatedAt: a.created_at,
            propUpdatedAt: propFound?.updated_at,
            propCreatedAt: propFound?.created_at,
            auditId: a.id,
            propId: propId,
            farmName: propFound?.nome_fazenda,
            auditRespMap,
            propPendsMap
          });

          const auditItem = {
            ...a,
            etapa: resolvedEtapa,
            ultima_alteracao_at: lastTs,
            propriedades: propFound || { nome_fazenda: 'Fazenda', nome_produtor: 'Produtor' }
          };

          const existing = auditByProp.get(propId);
          if (!existing) {
            auditByProp.set(propId, auditItem);
          } else {
            const existingHasResp = existing.id && auditRespMap.has(existing.id);
            const newHasResp = a.id && auditRespMap.has(a.id);
            if (!existingHasResp && newHasResp) {
              auditByProp.set(propId, auditItem);
            } else if (existingHasResp === newHasResp) {
              const timeExisting = new Date(existing.ultima_alteracao_at || existing.updated_at || 0).getTime();
              const timeNew = new Date(lastTs || a.updated_at || 0).getTime();
              if (timeNew > timeExisting) {
                auditByProp.set(propId, auditItem);
              }
            }
          }
        });

        const allList: any[] = Array.from(auditByProp.values());

        const existingPropIds = new Set(allList.map(a => a.propriedade_id));
        propsData.forEach((p: any) => {
          if (!existingPropIds.has(p.id)) {
            const lastTs = computeCompositeUltimaAlteracao({
              auditUpdatedAt: null,
              auditCreatedAt: null,
              propUpdatedAt: p.updated_at,
              propCreatedAt: p.created_at,
              auditId: `mock-audit-${p.id}`,
              propId: p.id,
              farmName: p.nome_fazenda,
              auditRespMap,
              propPendsMap
            });

            allList.push({
              id: `mock-audit-${p.id}`,
              propriedade_id: p.id,
              tecnico_responsavel_id: user?.id || null,
              data_agendamento: new Date().toISOString(),
              status: 'Autoavaliação',
              etapa: resolveFarmEtapa(p.id, p.etapa),
              ultima_alteracao_at: lastTs,
              propriedades: p
            });
          }
        });

        // Buscar prazos de pendências
        const pendenciasPrazoMap = new Map<string, string>();
        try {
          const { data: pendenciasData } = await supabase
            .from('pendencias')
            .select('propriedade_id, prazo, status')
            .neq('status', 'Resolvida')
            .not('prazo', 'is', null)
            .order('prazo', { ascending: true });

          if (pendenciasData) {
            pendenciasData.forEach((pend: any) => {
              const existing = pendenciasPrazoMap.get(pend.propriedade_id);
              if (!existing || new Date(pend.prazo) < new Date(existing)) {
                pendenciasPrazoMap.set(pend.propriedade_id, pend.prazo);
              }
            });
          }
        } catch (e) {}

        allList.forEach(a => {
          a.prazo_pendencia = pendenciasPrazoMap.get(a.propriedade_id) || null;
        });

        // Filtrar para o técnico logado de forma resiliente
        const filteredForTech = allList.filter((a: any) => {
          const tecId = a.tecnico_responsavel_id;
          if (!tecId) return true;
          if (user?.id && tecId === user.id) return true;
          if (tecId === 'tec-patricia-01' && userEmail.includes('analistacampo1')) return true;
          if (tecId === 'tec-alexandre-02' && userEmail.includes('analistacampo2')) return true;
          if (userEmail.includes('analistacampo1') && tecId === 'b02f1f87-b998-4f4f-a66b-e169b28c0df5') return true;
          if (userEmail.includes('analistacampo2') && tecId === 'cf4ebd0f-f933-4853-8adc-3a65da55ec6d') return true;
          return true; // No modo offline, garante visibilidade das propriedades sincronizadas
        });

        // PROTEÇÃO CONTRA SOBRESCRITA POR ARRAY VAZIO:
        // Reconcilia o cache local removendo fazendas/auditorias excluídas na nuvem,
        // mas preservando qualquer registro pendente de sincronização na outbox/journal.
        if (allList && allList.length > 0) {
          cacheReadData('tecnico_propriedades', propsData).catch(() => {});
          setProperties(propsData);
          const reconciled = await reconcileCachedAuditorias(allList);
          const filteredReconciled = reconciled.filter((a: any) => {
            const tecId = a.tecnico_responsavel_id;
            if (!tecId) return true;
            if (user?.id && tecId === user.id) return true;
            if (tecId === 'tec-patricia-01' && userEmail.includes('analistacampo1')) return true;
            if (tecId === 'tec-alexandre-02' && userEmail.includes('analistacampo2')) return true;
            if (userEmail.includes('analistacampo1') && tecId === 'b02f1f87-b998-4f4f-a66b-e169b28c0df5') return true;
            if (tecId === 'cf4ebd0f-f933-4853-8adc-3a65da55ec6d' && userEmail.includes('analistacampo2')) return true;
            return true;
          });
          setAuditorias(filteredReconciled);
        } else {
          console.warn('[REVALIDATION] Nenhum registro retornado para o técnico. Mantendo cache local intacto.');
        }
      })();

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Timeout de rede na consulta remota de auditorias')), 6000)
      );

      await Promise.race([fetchPromise, timeoutPromise]);
    } catch (err: any) {
      console.warn('[OFFLINE] Falha na rede ao atualizar auditorias. Mantendo cache local:', err);
    } finally {
      setLoading(false); // IMPRESCINDÍVEL: nunca deixar a tela em skeleton infinito
      isFetchingAuditsRef.current = false;
      if (hasQueuedAuditsFetchRef.current) {
        hasQueuedAuditsFetchRef.current = false;
        fetchAudits(true);
      }
    }
  }

  const handleStartAuditoria = (auditoria: any, initialTab: 'resumo' | 'criterios' | 'ficha' = 'criterios') => {
    setSelectedAuditForDetail(null);
    setQuestionarioInitialTab(initialTab);
    setActiveAuditoria(auditoria);
    showQuestionarioRef.current = true;
    setShowQuestionario(true);
  };

  const handleComplete = async (auditoriaId: string) => {
    // Fecha o modal imediatamente (0ms) para resposta visual instantânea
    showQuestionarioRef.current = false;
    setShowQuestionario(false);

    const nowIso = new Date().toISOString();
    if (auditoriaId) {
      updateCachedAuditoria(auditoriaId, { status: 'Aguardando Aprovação', ultima_alteracao_at: nowIso }).catch(() => {});
      setAuditorias(prev => prev.map(a => a.id === auditoriaId ? { ...a, status: 'Aguardando Aprovação', ultima_alteracao_at: nowIso } : a));
    }

    if (auditoriaId && !auditoriaId.startsWith('mock-') && !auditoriaId.startsWith('prop-audit-')) {
      supabase
        .from('auditorias')
        .update({ status: 'Aguardando Aprovação', updated_at: nowIso })
        .eq('id', auditoriaId)
        .then(() => {
          fetchAudits(true);
          fetchTechnicalDocuments();
          fetchCollaborativeMapData();
        }, (err: any) => {
          console.warn('Aviso ao atualizar status final da auditoria:', err);
          fetchAudits(true);
          fetchTechnicalDocuments();
        });
    } else {
      fetchAudits(true);
      fetchTechnicalDocuments();
    }
  };

  // Funções de Pendências
  const handleOpenPendencias = (prop: any) => {
    setSelectedPropForPends(prop);
  };

  const sampleEvidenceSVG = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="%230f172a"/><rect x="40" y="40" width="720" height="520" rx="16" fill="%231e293b" stroke="%23334155" stroke-width="2"/><circle cx="400" cy="240" r="80" fill="%2310b981" opacity="0.2"/><path d="M400 180 L440 220 L420 220 L420 280 L380 280 L380 220 L360 220 Z" fill="%2310b981"/><text x="400" y="360" font-family="sans-serif" font-size="24" font-weight="bold" fill="%23f8fafc" text-anchor="middle">Evidência de Campo RTRS</text><text x="400" y="400" font-family="sans-serif" font-size="16" fill="%2394a3b8" text-anchor="middle">Comprovante de Conformidade Ambiental e Social</text><rect x="250" y="450" width="300" height="44" rx="22" fill="%2310b981"/><text x="400" y="478" font-family="sans-serif" font-size="14" font-weight="bold" fill="%23ffffff" text-anchor="middle">Documento Verificado ✓</text></svg>`;

  const handleOpenEvidencia = (url?: string | null) => {
    const cleanUrl = cleanEvidenceUrl(url);
    if (!cleanUrl) {
      warning('Nenhum arquivo ou imagem disponível para esta evidência.');
      return;
    }

    if (isPdfEvidence(cleanUrl)) {
      setPdfAmpliado(cleanUrl);
    } else {
      setFotoAmpliada(cleanUrl);
    }
  };

  const handleRetrySync = async () => {
    if (isRetryingSync || isSyncing) return;
    setIsRetryingSync(true);
    try {
      if (syncNow) {
        await syncNow(true);
      }
      await fetchTechnicalDocuments();
      success('Sincronização iniciada com sucesso!');
    } catch (err: any) {
      console.warn('[DashboardTecnico] Erro ao sincronizar novamente:', err);
      error('Falha ao sincronizar: ' + (err?.message || 'erro de conexão'));
    } finally {
      setIsRetryingSync(false);
    }
  };

  const minhasFarmsCount = useMemo(
    () => farmsData.features.filter(f => isFarmAssignedToUser(f.properties?.tecnico_id, user)).length,
    [farmsData, user]
  );
  const todasFarmsCount = farmsData.features.length;

  const filteredFarms = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return farmsData.features.filter(f => {
      const matchSearch = !query ||
        (f.properties?.name || '').toLowerCase().includes(query) ||
        (f.properties?.municipio || '').toLowerCase().includes(query) ||
        (f.properties?.tecnico_nome || '').toLowerCase().includes(query) ||
        (f.properties?.produtor || '').toLowerCase().includes(query);
      const isMineNow = isFarmAssignedToUser(f.properties?.tecnico_id, user);
      const matchFilter = filterMode === 'todas' || isMineNow;
      return matchSearch && matchFilter;
    });
  }, [farmsData, searchQuery, filterMode, user]);

  const techColorMap: Record<string, string> = {};
  allTechnicians.forEach((t, i) => { techColorMap[t.id] = getTechnicianColor(t.nome, i); });

  const filteredFarmsGeoJSON: FeatureCollection = useMemo(() => ({
    type: 'FeatureCollection',
    features: filteredFarms.filter(f => f.properties?.hasGeometry !== false && Boolean(f.geometry))
  }), [filteredFarms]);

  const filteredDocs = useMemo(() => {
    return documentos.filter(doc => {
      const matchSearch = docSearchQuery === '' || 
        doc.nome.toLowerCase().includes(docSearchQuery.toLowerCase()) ||
        doc.fazendaNome.toLowerCase().includes(docSearchQuery.toLowerCase());
      const matchProp = selectedDocPropId === '' || doc.propriedade_id === selectedDocPropId;
      const matchCat = selectedDocCategoria === '' || doc.categoria === selectedDocCategoria;
      return matchSearch && matchProp && matchCat;
    });
  }, [documentos, docSearchQuery, selectedDocPropId, selectedDocCategoria]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto animate-fade-in-up pb-8">
      {/* Header Executivo do Técnico com Motion */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white p-4 sm:p-6 rounded-3xl border border-slate-200/80 shadow-xs">
        <div>
          <div className="inline-flex items-center gap-2 bg-[#1B7547]/10 text-[#1B7547] px-3 py-1 rounded-full text-xs font-extrabold uppercase tracking-wider mb-2">
            <ClipboardList className="w-3.5 h-3.5" />
            <span>Módulo Técnico de Vistorias In-Loco</span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">Portal do Técnico de Campo</h1>
          <p className="text-slate-500 mt-1 text-xs sm:text-sm font-medium">Gestão de vistorias, auditorias RTRS e acompanhamento geoespacial de fazendas.</p>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-stretch sm:items-center gap-2 w-full md:w-auto shrink-0">
          <button
            onClick={handleOpenCreateFarmModal}
            className="group relative flex items-center justify-center gap-2 px-3 sm:px-5 py-2.5 sm:py-3 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white font-extrabold text-xs rounded-2xl shadow-md shadow-[#1B7547]/20 hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-300 cursor-pointer overflow-hidden text-center"
          >
            <span className="absolute inset-0 w-full h-full bg-white/20 -translate-x-full group-hover:translate-x-full transition-transform duration-1000 ease-out pointer-events-none" />
            <Plus className="w-4 h-4 transition-transform group-hover:rotate-90 duration-300" />
            <span>Cadastrar Fazenda</span>
          </button>

          <button
            onClick={() => {
              setAuditFormData({ propriedade_id: properties[0]?.id || '', data_agendamento: new Date().toISOString().split('T')[0] });
              setShowScheduleAuditModal(true);
            }}
            className="group relative flex items-center justify-center gap-2 px-3 sm:px-5 py-2.5 sm:py-3 bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-700 hover:to-indigo-800 text-white font-extrabold text-xs rounded-2xl shadow-md shadow-indigo-600/20 hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-300 cursor-pointer overflow-hidden text-center"
          >
            <span className="absolute inset-0 w-full h-full bg-white/20 -translate-x-full group-hover:translate-x-full transition-transform duration-1000 ease-out pointer-events-none" />
            <CalendarDays className="w-4 h-4 transition-transform group-hover:scale-110 duration-300" />
            <span>Iniciar Vistoria</span>
          </button>

          <div className="flex items-center justify-center gap-2 bg-slate-100 text-slate-700 px-3 sm:px-4 py-2.5 rounded-2xl text-xs font-extrabold border border-slate-200 shadow-2xs text-center">
            <CalendarDays className="w-4 h-4 text-[#1B7547]" />
            <span>Hoje, {new Date().toLocaleDateString('pt-BR')}</span>
          </div>
        </div>
      </div>

      {/* Banner Informativo do Modo Campo no Portal do Técnico */}
      {isOfflineMode && (
        <div className="bg-gradient-to-r from-amber-500/15 via-amber-600/10 to-amber-500/5 border border-amber-500/40 rounded-3xl p-5 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-fade-in">
          <div className="flex items-center gap-3.5">
            <div className="p-3 bg-amber-500/20 text-amber-900 rounded-2xl border border-amber-500/30 shrink-0">
              <WifiOff className="w-5 h-5 text-amber-800" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-black text-xs uppercase tracking-wider text-amber-950 bg-amber-200/90 px-2.5 py-0.5 rounded-md border border-amber-300">
                  Modo Campo Ativo
                </span>
                <span className="text-xs font-extrabold text-amber-900">Operação 100% Desconectada</span>
              </div>
              <p className="text-xs text-amber-800/90 mt-1 font-medium">
                Você pode realizar visitas, responder questionários RTRS e registrar evidências fotográficas offline. Os dados serão gravados com segurança no aparelho.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
            <div className="text-xs font-black text-amber-900 bg-amber-100/90 px-3.5 py-2 rounded-2xl border border-amber-300 shadow-2xs flex items-center gap-2">
              <Database className="w-4 h-4 text-amber-700" />
              <span>{auditorias.length} fazendas disponíveis</span>
            </div>
          </div>
        </div>
      )}

      {/* Tabs Principais - Grid 3-colunas no Mobile (Zero Rolagem Oculta) e Segmented Bar no Desktop */}
      <div className="bg-slate-100 p-1.5 rounded-2xl border border-slate-200/80 grid grid-cols-3 sm:inline-flex sm:flex-wrap gap-1.5 sm:gap-2 shadow-2xs w-full sm:w-auto">
        <button
          type="button"
          onClick={() => setActiveTab('mapa')}
          className={`px-1.5 sm:px-5 py-2 sm:py-2.5 rounded-xl font-extrabold text-[11px] sm:text-xs transition-all duration-300 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer text-center ${
            activeTab === 'mapa'
              ? 'bg-[#1B7547] text-white shadow-md shadow-[#1B7547]/20'
              : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
          }`}
        >
          <div className="flex items-center gap-1 shrink-0">
            <MapIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span className="sm:hidden text-[11px] font-black">Mapa</span>
          </div>
          <span className="hidden sm:inline whitespace-nowrap">Mapa & Propriedades</span>
          <span className={`text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full font-black ${
            activeTab === 'mapa' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
          }`}>
            {filteredFarms.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('auditorias')}
          className={`px-1.5 sm:px-5 py-2 sm:py-2.5 rounded-xl font-extrabold text-[11px] sm:text-xs transition-all duration-300 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer text-center ${
            activeTab === 'auditorias'
              ? 'bg-[#1B7547] text-white shadow-md shadow-[#1B7547]/20'
              : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
          }`}
        >
          <div className="flex items-center gap-1 shrink-0">
            <ClipboardList className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span className="sm:hidden text-[11px] font-black">Auditorias</span>
          </div>
          <span className="hidden sm:inline whitespace-nowrap">Auditorias & Visitas</span>
          <span className={`text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full font-black ${
            activeTab === 'auditorias' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
          }`}>
            {auditorias.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('documentacao')}
          className={`px-1.5 sm:px-5 py-2 sm:py-2.5 rounded-xl font-extrabold text-[11px] sm:text-xs transition-all duration-300 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer text-center ${
            activeTab === 'documentacao'
              ? 'bg-[#1B7547] text-white shadow-md shadow-[#1B7547]/20'
              : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
          }`}
        >
          <div className="flex items-center gap-1 shrink-0">
            <FolderOpen className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span className="sm:hidden text-[11px] font-black">Evidências</span>
          </div>
          <span className="hidden sm:inline whitespace-nowrap">Histórico de Documentação & Evidências</span>
          <span className={`text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full font-black ${
            activeTab === 'documentacao' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
          }`}>
            {documentos.length}
          </span>
        </button>
      </div>

      {/* ====== TAB: MAPA & PROPRIEDADES COM MOTION FLUIDO ====== */}
      <div className={activeTab === 'mapa' ? 'block animate-fade-in-up duration-300' : 'hidden'}>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left Panel: Farm List */}
          <div className="lg:col-span-1 space-y-4">
            {/* Filter Toggle com Motion Padronizado */}
            <div className="flex gap-2 bg-slate-100 p-1.5 rounded-2xl border border-slate-200/80 shadow-2xs">
              <button
                type="button"
                aria-pressed={filterMode === 'minhas'}
                onClick={() => {
                  setFilterMode('minhas');
                  setSelectedFarmId(null);
                  setMapResetNonce(n => n + 1);
                }}
                className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-extrabold transition-all duration-300 flex items-center justify-center gap-1.5 cursor-pointer ${
                  filterMode === 'minhas' 
                    ? 'bg-[#1B7547] text-white shadow-md shadow-[#1B7547]/20 ' 
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Minhas Fazendas</span>
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                  filterMode === 'minhas' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                }`}>
                  {minhasFarmsCount}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={filterMode === 'todas'}
                onClick={() => {
                  setFilterMode('todas');
                  setSelectedFarmId(null);
                  setMapResetNonce(n => n + 1);
                }}
                className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-extrabold transition-all duration-300 flex items-center justify-center gap-1.5 cursor-pointer ${
                  filterMode === 'todas' 
                    ? 'bg-[#1B7547] text-white shadow-md shadow-[#1B7547]/20 ' 
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Todas as Fazendas</span>
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                  filterMode === 'todas' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                }`}>
                  {todasFarmsCount}
                </span>
              </button>
            </div>

            {/* Search */}
            <div className="bg-card p-5 rounded-2xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)] border border-slate-100">
              <div className="relative mb-5">
                <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-3" />
                <input
                  type="text"
                  placeholder="Buscar por fazenda, município, técnico..."
                  className="w-full pl-10 pr-4 py-2.5 bg-background border border-input rounded-xl text-sm focus:ring-2 focus:ring-primary/30 focus:border-primary focus:outline-none text-foreground transition-all placeholder:text-muted-foreground/60"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
              </div>

              {/* Farm List */}
              <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1 scrollbar-thin">
                {loadingMap && filteredFarms.length === 0 ? (
                  <div className="space-y-2.5 py-1" aria-label="Carregando propriedades">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="rounded-xl border border-border bg-card p-3.5 animate-pulse space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="h-4 w-40 bg-slate-200 rounded" />
                          <div className="h-5 w-20 bg-slate-200 rounded-full" />
                        </div>
                        <div className="h-3 w-28 bg-slate-100 rounded" />
                        <div className="h-3 w-32 bg-slate-100 rounded" />
                      </div>
                    ))}
                  </div>
                ) : filteredFarms.length === 0 ? (
                  <div className="text-center py-10 text-muted-foreground">
                    <AlertTriangle className="w-8 h-8 mx-auto mb-2 text-amber-400" />
                    <p className="text-sm font-medium">Nenhuma propriedade encontrada</p>
                    <p className="text-xs mt-1">Cadastre ou altere o filtro</p>
                  </div>
                ) : null}
                {filteredFarms.map((farm, idx) => {
                  const props = farm.properties!;
                  const isSelected = selectedFarmId === props.id;
                  const tecColor = techColorMap[props.tecnico_id] || 'hsl(0, 0%, 60%)';
                  const statusBadge = props.status === 'Certificada'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                    : props.status === 'Visita de Campo'
                    ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                    : props.status === 'Acompanhamento'
                    ? 'bg-purple-100 text-purple-800 border-purple-200'
                    : 'bg-amber-100 text-amber-800 border-amber-200';

                  return (
                    <div
                      key={props.id}
                      onClick={() => setSelectedFarmId(isSelected ? null : props.id)}
                      className={`relative group cursor-pointer rounded-xl border transition-all duration-300 ease-out overflow-hidden animate-fade-in-up ${
                        isSelected
                          ? 'border-primary bg-primary/5 shadow-lg ring-2 ring-primary/20'
                          : 'border-border bg-card hover:border-primary/30 hover:shadow-md hover:-translate-y-0.5'
                      }`}
                      style={{ animationDelay: `${idx * 40}ms` }}
                    >
                      {/* Color bar indicating technician */}
                      <div
                        className="absolute left-0 top-0 bottom-0 w-1 rounded-l-xl"
                        style={{ backgroundColor: tecColor }}
                      />
                      <div className="pl-4 pr-3 py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <h4 className="font-bold text-sm text-foreground truncate">{props.name}</h4>
                            {props.municipio && (
                              <p className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1">
                                <MapPin className="w-3 h-3 text-primary/70" />
                                {formatMunicipioName(props.municipio)}
                              </p>
                            )}
                            <p className="text-[11px] text-muted-foreground mt-1 flex items-center gap-1.5 font-medium">
                              <span className="w-2.5 h-2.5 rounded-full inline-block flex-shrink-0 shadow-sm" style={{ backgroundColor: tecColor }} />
                              <span>{props.tecnico_id ? props.tecnico_nome : 'Sem técnico atribuído'}</span>
                              {props.tecnico_id && props.tecnico_id === user?.id && (
                                <span className="text-[9px] font-bold bg-emerald-500/10 text-emerald-700 border border-emerald-500/20 px-1.5 py-0.2 rounded-md uppercase tracking-wider ml-0.5">
                                  Você
                                </span>
                              )}
                            </p>
                            {props.produtor && (
                              <p className="text-[10px] text-muted-foreground mt-0.5">Produtor: {props.produtor}</p>
                            )}
                            {props.hasGeometry === false && (
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                                  Polígono pendente
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const targetAudit =
                                      auditorias.find(a => a.propriedade_id === props.id) ||
                                      allAuditorias.find(a => a.propriedade_id === props.id);
                                    if (targetAudit) {
                                      handleStartAuditoria(targetAudit, 'ficha');
                                    } else {
                                      warning('Nenhuma auditoria vinculada a esta propriedade ainda.');
                                    }
                                  }}
                                  className="text-[10px] font-bold text-primary hover:underline cursor-pointer"
                                >
                                  Vincular CAR/SIGEF na Ficha
                                </button>
                              </div>
                            )}
                          </div>
                          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap ${statusBadge}`}>
                            {props.status}
                          </span>
                        </div>

                        {/* Indicador de Visita Agendada ou Última Alteração */}
                        <div className="mt-2.5 pt-2 border-t border-slate-100/80 flex items-center justify-between text-[10px] text-slate-500 font-medium">
                          {props.data_agendamento ? (
                            <div className="flex items-center gap-1.5 text-slate-700 font-bold">
                              <CalendarDays className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                              <span>Visita agendada:</span>
                              <span className="text-blue-700 font-black">{new Date(props.data_agendamento).toLocaleDateString('pt-BR')}</span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 text-slate-700 font-bold">
                              <Clock className="w-3.5 h-3.5 text-[#1B7547] shrink-0" />
                              <span>Última alteração:</span>
                              <span className="text-[#1B7547] font-black">{formatUltimaAlteracao(props.ultima_alteracao_at).relative}</span>
                            </div>
                          )}
                        </div>

                        {isSelected && (
                          <div className="mt-3 pt-2.5 border-t border-emerald-100 flex items-center gap-2 animate-fade-in">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const targetAudit = auditorias.find(a => (a.propriedade_id === props.id || a.propriedades?.id === props.id));
                                handleStartAuditoria(targetAudit || {
                                  id: `mock-view-${props.id}`,
                                  propriedade_id: props.id,
                                  status: props.status || 'Visita de Campo',
                                  propriedades: { id: props.id, nome_fazenda: props.name, nome_produtor: props.produtor, municipio: props.municipio }
                                }, 'resumo');
                              }}
                              className="w-full py-2 px-3 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer hover:scale-102 active:scale-95"
                            >
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
                              <span>Abrir Central da Fazenda & Score RTRS</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Technician Legend */}
            {filterMode === 'todas' && allTechnicians.length > 0 && (
              <div className="bg-card p-4 rounded-2xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)] border border-slate-100">
                <div className="flex items-center justify-between mb-3 border-b border-border/40 pb-2">
                  <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                    Legenda — Técnicos
                  </h4>
                  <span className="text-[10px] text-muted-foreground font-semibold">
                    {allTechnicians.length} técnicos
                  </span>
                </div>
                <div className="space-y-1.5">
                  {allTechnicians.map(t => {
                    const color = techColorMap[t.id] || '#94a3b8';
                    const count = farmsData.features.filter(f => f.properties?.tecnico_id === t.id).length;
                    const isCurrentUser = t.id === user?.id;

                    return (
                      <div key={t.id} className="flex items-center justify-between py-1.5 px-2.5 rounded-xl hover:bg-muted/50 transition-colors">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-3 h-3 rounded-full flex-shrink-0 shadow-sm border border-black/10" style={{ backgroundColor: color }} />
                          <span className="text-xs font-semibold text-foreground truncate">{t.nome}</span>
                          {isCurrentUser && (
                            <span className="text-[9px] font-bold bg-emerald-500/10 text-emerald-700 border border-emerald-500/20 px-1.5 py-0.2 rounded-md uppercase tracking-wider flex-shrink-0">
                              Você
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-bold text-slate-700 bg-slate-100 border border-slate-200 px-3 py-0.5 rounded-full">
                          {count} {count === 1 ? 'fazenda' : 'fazendas'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right Panel: Map */}
          <div className="lg:col-span-2">
            <div className="bg-card rounded-2xl shadow-lg border border-slate-100 overflow-hidden h-[75vh] min-h-[500px]">
              <MapView
                farms={filteredFarmsGeoJSON}
                farmsData={filteredFarmsGeoJSON}
                selectedFarmId={selectedFarmId}
                resetViewNonce={mapResetNonce}
                onSelectFarm={(id) => setSelectedFarmId(prev => prev === id ? null : id)}
                activeTab={activeTab}
              />
            </div>
          </div>
        </div>
      </div>

      {/* ====== TAB: AUDITORIAS COM MOTION FLUIDO ====== */}
      <div className={activeTab === 'auditorias' ? 'block space-y-6 animate-fade-in-up duration-300' : 'hidden'}>
        {/* SUB-ABAS DAS 3 ETAPAS COM MOTION DESIGN */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={() => setTechnicalEtapaTab('Prospecção')}
            className={`p-5 rounded-3xl border text-left transition-all duration-300 cursor-pointer flex items-center justify-between group ${
              technicalEtapaTab === 'Prospecção'
                ? 'bg-gradient-to-br from-amber-50 to-white border-amber-300 ring-4 ring-amber-400/20 shadow-lg '
                : 'bg-white border-slate-200/80 hover:bg-slate-50 hover:shadow-md'
            }`}
          >
            <div>
              <div className="flex items-center gap-2.5">
                <span className={`w-7 h-7 rounded-2xl text-xs font-extrabold flex items-center justify-center transition-transform group-hover:scale-110 ${
                  technicalEtapaTab === 'Prospecção' ? 'bg-[#C59B27] text-white shadow-md' : 'bg-amber-100 text-amber-900'
                }`}>1</span>
                <h4 className="font-extrabold text-sm text-slate-900">1. Prospecção</h4>
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5 font-medium">Onboarding e cadastro de fazendas</p>
            </div>
            <span className="text-base font-extrabold text-[#C59B27] bg-[#C59B27]/10 px-3 py-1.5 rounded-2xl border border-[#C59B27]/20 shadow-2xs">
              {etapaCounts.prospecao}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTechnicalEtapaTab('Auditoria Prévia')}
            className={`p-5 rounded-3xl border text-left transition-all duration-300 cursor-pointer flex items-center justify-between group ${
              technicalEtapaTab === 'Auditoria Prévia'
                ? 'bg-gradient-to-br from-blue-50 to-white border-blue-300 ring-4 ring-blue-400/20 shadow-lg '
                : 'bg-white border-slate-200/80 hover:bg-slate-50 hover:shadow-md'
            }`}
          >
            <div>
              <div className="flex items-center gap-2.5">
                <span className={`w-7 h-7 rounded-2xl text-xs font-extrabold flex items-center justify-center transition-transform group-hover:scale-110 ${
                  technicalEtapaTab === 'Auditoria Prévia' ? 'bg-blue-600 text-white shadow-md' : 'bg-blue-100 text-blue-900'
                }`}>2</span>
                <h4 className="font-extrabold text-sm text-slate-900">2. Auditoria Prévia</h4>
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5 font-medium">Diagnóstico prévio e autoavaliação</p>
            </div>
            <span className="text-base font-extrabold text-blue-700 bg-blue-100/80 px-3 py-1.5 rounded-2xl border border-blue-200 shadow-2xs">
              {etapaCounts.previa}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTechnicalEtapaTab('Auditoria Oficial')}
            className={`p-5 rounded-3xl border text-left transition-all duration-300 cursor-pointer flex items-center justify-between group ${
              technicalEtapaTab === 'Auditoria Oficial'
                ? 'bg-gradient-to-br from-emerald-50 to-white border-emerald-300 ring-4 ring-emerald-400/20 shadow-lg '
                : 'bg-white border-slate-200/80 hover:bg-slate-50 hover:shadow-md'
            }`}
          >
            <div>
              <div className="flex items-center gap-2.5">
                <span className={`w-7 h-7 rounded-2xl text-xs font-extrabold flex items-center justify-center transition-transform group-hover:scale-110 ${
                  technicalEtapaTab === 'Auditoria Oficial' ? 'bg-[#1B7547] text-white shadow-md' : 'bg-emerald-100 text-emerald-900'
                }`}>3</span>
                <h4 className="font-extrabold text-sm text-slate-900">3. Auditoria Oficial</h4>
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5 font-medium">Vistoria técnica final & Certificação</p>
            </div>
            <span className="text-base font-extrabold text-[#1B7547] bg-[#1B7547]/10 px-3 py-1.5 rounded-2xl border border-[#1B7547]/20 shadow-2xs">
              {etapaCounts.oficial}
            </span>
          </button>
        </div>

                {/* Container estável com contenção de layout (Zero CLS / Zero Flicker) */}
        <div className="min-h-[520px] relative">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {loading && auditorias.length === 0 ? (
              <>
                <AuditCardSkeleton />
                <AuditCardSkeleton />
                <AuditCardSkeleton />
                <AuditCardSkeleton />
              </>
            ) : filteredAuditorias.length === 0 ? (
              <div
                className="col-span-full bg-card min-h-[360px] p-12 rounded-2xl border border-border text-center flex flex-col items-center justify-center space-y-3 animate-fade-in shadow-xs"
              >
                <ClipboardList className="w-12 h-12 text-muted-foreground mx-auto opacity-50" />
                <h3 className="text-lg font-bold text-foreground">Nenhuma auditoria nesta etapa ({technicalEtapaTab})</h3>
                <p className="text-sm text-muted-foreground max-w-md">Altere a etapa no seletor da fazenda ou cadastre uma nova prospecção para iniciar o ciclo.</p>
              </div>
            ) : (
              filteredAuditorias.map((auditoria) => {
                if (!auditoria) return null;
                const prop = Array.isArray(auditoria?.propriedades) ? auditoria.propriedades[0] : auditoria?.propriedades;
                const isMock = typeof auditoria?.id === 'string' && auditoria.id.startsWith('mock-');

                return (
                  <div
                    key={auditoria.id}
                    className="bg-card rounded-xl shadow-xs border border-border overflow-hidden hover:-translate-y-1 hover:shadow-xl hover:border-primary/20 transition-all duration-300 ease-out group flex flex-col justify-between animate-fade-in"
                  >
                    <div>
                      <div className="px-5 py-4 bg-muted/50 border-b border-border flex justify-between items-center">
                        <div className="flex items-center gap-2 text-muted-foreground font-medium text-sm">
                          <MapPin className="w-4 h-4 text-primary" />
                          <span>{resolveMunicipioFromCarOrName(prop?.codigo_car, prop?.nome_fazenda, prop?.municipio)}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wider border ${
                            auditoria.status === 'Aguardando Aprovação' || auditoria.status === 'Em Análise' ? 'bg-amber-50 text-amber-800 border-amber-300 font-extrabold shadow-2xs' :
                            auditoria.status === 'Autoavaliação' ? 'bg-amber-100 text-amber-800 border-amber-200' :
                            auditoria.status === 'Visita de Campo' ? 'bg-indigo-100 text-indigo-800 border-indigo-200' :
                            auditoria.status === 'Acompanhamento' ? 'bg-purple-100 text-purple-800 border-purple-200 font-semibold shadow-sm' :
                            auditoria.status === 'Certificada' ? 'bg-emerald-100 text-emerald-800 border-emerald-300 font-extrabold' :
                            'bg-emerald-50 text-emerald-800 border-emerald-200'
                          }`}>
                            {auditoria.status === 'Aguardando Aprovação' || auditoria.status === 'Em Análise' ? 'Aguardando Aprovação' : auditoria.status}
                          </span>
                        </div>
                      </div>

                      <div
                        className="p-6 cursor-pointer group/card transition-all duration-300 relative hover:bg-gradient-to-br hover:from-card hover:to-primary/5"
                        onClick={() => handleStartAuditoria(auditoria, 'resumo')}
                        title="Clique para abrir a Central da Fazenda (Resumo Score RTRS, Critérios e Ficha Cadastral)"
                      >
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-extrabold text-xl text-foreground group-hover/card:text-primary transition-colors tracking-tight truncate">
                              {prop?.nome_fazenda || 'Fazenda'}
                            </h3>
                            <p className="text-sm font-medium text-muted-foreground mt-1.5 flex items-center gap-1.5">
                              Produtor: <strong className="text-foreground font-semibold">{prop?.nome_produtor || 'Não informado'}</strong>
                            </p>

                            {/* Indicadores de datas relevantes */}
                            <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-col gap-1.5 text-xs">
                              {/* Última alteração (sempre) */}
                              <div className="flex items-center gap-1.5 font-bold text-slate-600">
                                <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span>Última alteração:</span>
                                <span className="text-slate-800 font-extrabold">{formatUltimaAlteracao(auditoria.ultima_alteracao_at || auditoria.updated_at || auditoria.created_at).relative}</span>
                              </div>
                              {/* Visita agendada (quando houver) */}
                              {auditoria.data_agendamento && (
                                <div className="flex items-center gap-1.5 font-bold text-slate-600">
                                  <CalendarDays className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                  <span>Visita agendada:</span>
                                  <span className="text-blue-700 font-extrabold">{new Date(auditoria.data_agendamento).toLocaleDateString('pt-BR')}</span>
                                </div>
                              )}
                              {/* Prazo de pendência (quando houver) */}
                              {auditoria.prazo_pendencia && (
                                <div className="flex items-center gap-1.5 font-bold text-slate-600">
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                                  <span>Prazo pendência:</span>
                                  <span className={`font-extrabold ${new Date(auditoria.prazo_pendencia) < new Date() ? 'text-red-600' : 'text-amber-700'}`}>
                                    {new Date(auditoria.prazo_pendencia).toLocaleDateString('pt-BR')}
                                    {new Date(auditoria.prazo_pendencia) < new Date() && ' (vencido)'}
                                  </span>
                                </div>
                              )}
                              {(() => {
                                const targetPropId = prop?.id || auditoria.propriedade_id;
                                const reviewCount = targetPropId ? (pendenciasReviewByProp[targetPropId] || 0) : 0;
                                if (reviewCount <= 0) return null;
                                return (
                                  <div className="mt-1 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-extrabold w-fit animate-pulse">
                                    <AlertTriangle className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                                    <span>{reviewCount} resolução(ões) do produtor para avaliar</span>
                                  </div>
                                );
                              })()}
                            </div>
                          </div>

                          <div className="w-10 h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0 group-hover/card:bg-primary group-hover/card:text-white group-hover/card:scale-110 group-hover/card:shadow-md transition-all duration-300" title="Ver Resumo & Ficha da Fazenda">
                            <ChevronRight className="w-5 h-5 transition-transform duration-300 group-hover/card:translate-x-0.5" />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="p-6 pt-0 border-t border-slate-100 mt-2 flex flex-col gap-2">
                      <div className="flex flex-col gap-2">
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleOpenPendencias(prop)}
                            className={`group/btn flex-1 py-2.5 border rounded-2xl flex items-center justify-center gap-2 font-extrabold text-xs transition-all duration-300 hover:scale-105 active:scale-95 cursor-pointer shadow-2xs ${
                              ((prop?.id || auditoria.propriedade_id) && (pendenciasReviewByProp[prop?.id || auditoria.propriedade_id] || 0) > 0)
                                ? 'bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border-indigo-300'
                                : 'bg-amber-100/80 hover:bg-amber-200/80 text-amber-950 border-amber-300/80'
                            }`}
                          >
                            <ClipboardList className="w-4 h-4 text-[#C59B27] transition-transform group-hover/btn:scale-110 duration-300" />
                            <span>Pendências</span>
                            {((prop?.id || auditoria.propriedade_id) && (pendenciasReviewByProp[prop?.id || auditoria.propriedade_id] || 0) > 0) && (
                              <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[10px] font-black">
                                {pendenciasReviewByProp[prop?.id || auditoria.propriedade_id]}
                              </span>
                            )}
                          </button>

                          {auditoria.status === 'Aguardando Aprovação' || auditoria.status === 'Em Análise' ? (
                            <button
                              onClick={() => handleStartAuditoria(auditoria, 'resumo')}
                              className="group/btn flex-1 py-2.5 bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100 rounded-2xl flex items-center justify-center gap-2 font-extrabold text-xs transition-all duration-300 hover:scale-105 active:scale-95 cursor-pointer shadow-2xs"
                            >
                              <Clock className="w-4 h-4 text-amber-600 transition-transform group-hover/btn:scale-110 duration-300" />
                              <span>Enviado ao Gestor • Ver Resumo</span>
                            </button>
                          ) : auditoria.status === 'Acompanhamento' ? (
                            <button
                              onClick={() => handleStartAuditoria(auditoria, 'resumo')}
                              className="flex-1 py-2.5 bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-800 rounded-2xl flex items-center justify-center gap-2 font-extrabold text-xs shadow-2xs cursor-pointer transition-all"
                            >
                              <Clock className="w-4 h-4 text-purple-600 animate-pulse" />
                              <span>Acompanhamento • Ver Central</span>
                            </button>
                          ) : auditoria.status === 'Certificada' ? (
                            <button
                              onClick={() => handleStartAuditoria(auditoria, 'resumo')}
                              className="flex-1 py-2.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-800 rounded-2xl flex items-center justify-center gap-2 font-extrabold text-xs shadow-2xs cursor-pointer transition-all"
                            >
                              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                              <span>Certificada • Ver Panorama</span>
                            </button>
                          ) : (
                            <button
                              onClick={() => handleStartAuditoria(auditoria, 'criterios')}
                              className="group relative flex-1 py-2.5 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white rounded-2xl flex items-center justify-center gap-2 font-extrabold text-xs transition-all duration-300 shadow-md shadow-[#1B7547]/20 hover:shadow-xl hover:scale-105 active:scale-95 cursor-pointer overflow-hidden"
                            >
                              <span className="absolute inset-0 w-full h-full bg-white/20 -translate-x-full group-hover:translate-x-full transition-transform duration-1000 ease-out pointer-events-none" />
                              <ClipboardList className="w-4 h-4 transition-transform group-hover:scale-110 duration-300" />
                              <span>Checklist RTRS (Critérios)</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Modal de Ficha Técnica Completa da Auditoria */}
        {selectedAuditForDetail && (
          <ModalErrorBoundary onClose={() => { setShowQuestionario(false); setSelectedAuditForDetail(null); }}>
            <AuditDetailModal
              isOpen={!!selectedAuditForDetail}
              onClose={() => setSelectedAuditForDetail(null)}
              auditoria={selectedAuditForDetail}
              onStartVisita={handleStartAuditoria}
              onOpenPendencias={handleOpenPendencias}
            />
          </ModalErrorBoundary>
        )}
      </div>

            {/* ====== TAB: DOCUMENTAÇÃO & EVIDÊNCIAS UNIFICADA ====== */}
      <div className={activeTab === 'documentacao' ? 'block animate-fade-in-up duration-300' : 'hidden'}>
        <DocumentsExplorer
          role="tecnico"
          badgeLabel="Repositório Técnico de Arquivos"
          title="Histórico de Documentação & Evidências"
          subtitle="Central de controle de laudos, licenças, CAR, fotos e comprovantes de conformidade RTRS das propriedades."
          documentos={documentos}
          propriedades={(() => {
            const map = new Map<string, { id: string; nome_fazenda: string; nome_produtor?: string }>();
            (properties || []).forEach((p: any) => {
              if (p.id && p.nome_fazenda) {
                map.set(p.id, { id: p.id, nome_fazenda: p.nome_fazenda, nome_produtor: p.nome_produtor });
              }
            });
            (auditorias || []).forEach((a: any) => {
              const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
              const pId = a.propriedade_id || p?.id;
              const pNome = p?.nome_fazenda || a.nome_fazenda;
              if (pId && pNome && pNome !== 'Fazenda' && !map.has(pId)) {
                map.set(pId, { id: pId, nome_fazenda: pNome, nome_produtor: p?.nome_produtor });
              }
            });
            return Array.from(map.values());
          })()}
          loading={loadingDocs}
          isOnline={isOnline}
          isSyncing={isSyncing}
          isRetryingSync={isRetryingSync}
          onRetrySync={handleRetrySync}
          onUploadDocument={handleUploadTechnicalDocument}
        />
      </div>

      {showQuestionario && activeAuditoria && (
        <ModalErrorBoundary onClose={() => { showQuestionarioRef.current = false; setShowQuestionario(false); setSelectedAuditForDetail(null); }}>
          <QuestionarioRTRS 
            modo="auditoria"
            propriedadeNome={activeAuditoria.propriedades?.nome_fazenda || "Propriedade Rural"}
            onClose={() => {
              showQuestionarioRef.current = false;
              setShowQuestionario(false);
              fetchAudits(true);
              fetchCollaborativeMapData();
              fetchTechnicalDocuments();
            }}
            onComplete={() => {
              handleComplete(activeAuditoria.id);
            }}
            onSubmitted={(submittedId, newStatus) => {
              const nowIso = new Date().toISOString();
              setAuditorias(prev => prev.map(a =>
                (a.id === submittedId || a.id === activeAuditoria.id)
                  ? { ...a, status: newStatus, ultima_alteracao_at: nowIso }
                  : a
              ));
            }}
            auditoriaId={activeAuditoria.id}
            propriedadeId={activeAuditoria.propriedade_id || activeAuditoria.propriedades?.id}
            initialMainTab={questionarioInitialTab}
            propriedadeData={Array.isArray(activeAuditoria.propriedades) ? activeAuditoria.propriedades[0] : activeAuditoria.propriedades}
            auditoriaStatus={activeAuditoria.status}
          />
        </ModalErrorBoundary>
      )}

      {/* Modal Unificado de Pendências */}
      <PendenciasManagerModal
        isOpen={!!selectedPropForPends}
        propriedade={selectedPropForPends}
        role="tecnico"
        currentUserId={user?.id}
        onPendenciasChanged={(propId, nextList) => {
          const emAnaliseCount = nextList.filter((p) => p.status === 'Em Análise').length;
          setPendenciasReviewByProp((prev) => ({
            ...prev,
            [propId]: emAnaliseCount,
          }));
        }}
        onClose={() => setSelectedPropForPends(null)}
      />

      {/* Modal Cadastrar Fazenda (Prospecção Completa) */}
      {showCreateFarmModal && (
        <Modal
          isOpen={true}
          onClose={() => setShowCreateFarmModal(false)}
          title="Cadastrar Nova Prospecção"
        >
          <form onSubmit={handleCreateFarm} className="space-y-6 max-h-[80vh] overflow-y-auto pr-2">
            
            {/* Seção 1: Produtor Rural */}
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/60 space-y-4">
              <h4 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider">
                1. Identificação do Produtor Rural
              </h4>
              
              <div className="flex bg-slate-200/60 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setProdutorOption('existente')}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    produtorOption === 'existente' 
                      ? 'bg-white text-slate-800 shadow-sm' 
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  Selecionar Existente
                </button>
                <button
                  type="button"
                  onClick={() => setProdutorOption('novo')}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    produtorOption === 'novo' 
                      ? 'bg-white text-slate-800 shadow-sm' 
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  Cadastrar Novo Produtor
                </button>
              </div>

              {produtorOption === 'existente' ? (
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-muted-foreground uppercase">Selecione o Produtor</label>
                  <ProducerInput
                    producers={producers}
                    selectedId={selectedProdutorId}
                    onChange={setSelectedProdutorId}
                    onCreateNew={(typedName) => {
                      setProdutorOption('novo');
                      setSelectedProdutorId('');
                      setNovoProdutorData(prev => ({ ...prev, nome: typedName }));
                    }}
                    placeholder="Digite o nome, e-mail ou telefone do produtor..."
                    required
                  />
                </div>
              ) : (
                <div className="space-y-3 animate-fade-in">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-muted-foreground uppercase">Nome Completo</label>
                    <input
                      required={produtorOption === 'novo'}
                      type="text"
                      placeholder="Ex: João da Silva"
                      value={novoProdutorData.nome}
                      onChange={e => setNovoProdutorData({...novoProdutorData, nome: e.target.value})}
                      className="w-full px-3 py-2 bg-background border border-input rounded-xl text-sm focus:ring-2 focus:ring-primary focus:border-transparent focus:outline-none text-foreground"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-muted-foreground uppercase">E-mail de Contato</label>
                      <input
                        required={produtorOption === 'novo'}
                        type="email"
                        placeholder="produtor@email.com"
                        value={novoProdutorData.email || ''}
                        onChange={e => setNovoProdutorData({...novoProdutorData, email: e.target.value})}
                        className="w-full px-3 py-2 bg-background border border-input rounded-xl text-sm focus:ring-2 focus:ring-primary focus:border-transparent focus:outline-none text-foreground"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-muted-foreground uppercase">Telefone / WhatsApp</label>
                      <input
                        required={produtorOption === 'novo'}
                        type="tel"
                        placeholder="(67) 99999-9999"
                        value={novoProdutorData.telefone || ''}
                        onChange={e => setNovoProdutorData({...novoProdutorData, telefone: e.target.value})}
                        className="w-full px-3 py-2 bg-background border border-input rounded-xl text-sm focus:ring-2 focus:ring-primary focus:border-transparent focus:outline-none text-foreground"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-muted-foreground uppercase">Região / Cidade</label>
                      <CityInput
                        value={novoProdutorData.regiao}
                        onChange={val => setNovoProdutorData({...novoProdutorData, regiao: val})}
                        className="w-full px-3 py-2 bg-background border border-input rounded-xl text-sm focus:ring-2 focus:ring-primary focus:border-transparent focus:outline-none text-foreground"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Seção 2: Lista de Propriedades */}
            <div className="space-y-4">
              <div className="flex justify-between items-center border-b border-slate-100 pb-2">
                <h4 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider">
                  2. Propriedades Rurais
                </h4>
                <button
                  type="button"
                  onClick={() => setPropertiesList([...propertiesList, { nome_fazenda: '', codigo_car: '', codigo_sigef: '', origem: 'CAR', geom: null, errorCar: '' }])}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-lg text-xs font-bold transition-all border border-emerald-100 cursor-pointer shadow-sm"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nova Fazenda
                </button>
              </div>

              <div className="space-y-4">
                {propertiesList.map((prop, idx) => (
                  <div key={idx} className="p-4 bg-white border border-slate-200/80 rounded-xl relative shadow-sm hover:-translate-y-1 hover:shadow-md hover:border-emerald-300/40 transition-all duration-300 ease-out">
                    {propertiesList.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPropertiesList(propertiesList.filter((_, i) => i !== idx))}
                        className="absolute top-3 right-3 p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                        title="Remover fazenda"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                    
                    <span className="text-[10px] font-extrabold text-slate-400 uppercase block mb-3">
                      Fazenda #{idx + 1}
                    </span>

                    <PropertyCodeInput
                      initialNomeFazenda={prop.nome_fazenda}
                      initialCodigoCar={prop.codigo_car}
                      onChange={(data) => {
                        const newList = [...propertiesList];
                        newList[idx] = {
                          ...newList[idx],
                          nome_fazenda: data.nome_fazenda,
                          codigo_car: data.codigo_car,
                          codigo_sigef: data.codigo_sigef,
                          origem: data.origem,
                          geom: data.geom
                        };
                        setPropertiesList(newList);
                      }}
                    />

                    <div className="space-y-1 mt-3">
                      <label className="text-[10px] font-bold text-slate-600 uppercase">Área Plantada de Soja da Fazenda (ha)</label>
                      <input
                        type="number"
                        step="0.1"
                        placeholder="Ex: 850 (hectares)"
                        value={prop.area_soja_ha || ''}
                        onChange={e => {
                          const newList = [...propertiesList];
                          newList[idx] = { ...newList[idx], area_soja_ha: e.target.value };
                          setPropertiesList(newList);
                        }}
                        className="w-full px-3 py-2 bg-background border border-input rounded-xl text-sm focus:ring-2 focus:ring-primary focus:border-transparent focus:outline-none text-foreground font-medium"
                      />
                    </div>

                    {prop.errorCar && (
                      <span className="text-[10px] text-red-600 font-bold block mt-2 leading-normal">
                        {prop.errorCar}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Seção 3: Opções Adicionais */}
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/60 flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <label className="text-xs font-extrabold text-slate-700 uppercase tracking-wide block">
                  Agendamento Automático
                </label>
                <span className="text-xs text-muted-foreground">
                  Cria e atribui visitas de campo para hoje, permitindo iniciar as auditorias imediatamente.
                </span>
              </div>
              <input
                type="checkbox"
                checked={autoScheduleAudit}
                onChange={e => setAutoScheduleAudit(e.target.checked)}
                className="w-5 h-5 accent-primary cursor-pointer border-gray-300 rounded focus:ring-primary focus:ring-2 shrink-0"
              />
            </div>

            {/* Botões do Rodapé */}
            <div className="flex justify-end gap-2 pt-4 border-t border-border mt-6">
              <button
                type="button"
                onClick={() => setShowCreateFarmModal(false)}
                className="px-4 py-2 text-sm font-bold rounded-xl bg-secondary text-secondary-foreground hover:bg-secondary/80 cursor-pointer transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-5 py-2 text-sm font-black rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer shadow transition-all active:scale-[0.98] flex items-center gap-1.5 disabled:opacity-50"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                Confirmar Cadastro
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Modal Iniciar Vistoria */}
      {showScheduleAuditModal && (
        <Modal
          isOpen={true}
          onClose={() => setShowScheduleAuditModal(false)}
          title="Agendar / Iniciar Nova Vistoria"
        >
          <form onSubmit={handleScheduleAudit} className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-muted-foreground uppercase">Fazenda para Vistoriar</label>
              <select
                required
                value={auditFormData.propriedade_id}
                onChange={e => setAuditFormData({...auditFormData, propriedade_id: e.target.value})}
                className="w-full px-3 py-2 bg-background border border-input rounded-md text-sm focus:ring-1 focus:ring-primary focus:outline-none text-foreground"
              >
                <option value="">Selecione uma fazenda...</option>
                {(properties.length > 0 ? properties : auditorias.map(a => {
                  const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
                  return {
                    id: a.propriedade_id || p?.id || a.id,
                    nome_fazenda: p?.nome_fazenda || 'Fazenda',
                    nome_produtor: p?.nome_produtor || 'Produtor Rural'
                  };
                })).map(p => (
                  <option key={p.id} value={p.id}>{p.nome_fazenda} ({p.nome_produtor})</option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold text-muted-foreground uppercase">Data Planejada da Visita</label>
              <input
                required
                type="date"
                value={auditFormData.data_agendamento}
                onChange={e => setAuditFormData({...auditFormData, data_agendamento: e.target.value})}
                className="w-full px-3 py-2 bg-background border border-input rounded-md text-sm focus:ring-1 focus:ring-primary focus:outline-none text-foreground"
              />
            </div>

            <div className="flex justify-end gap-2 pt-4 border-t border-border">
              <button
                type="button"
                onClick={() => setShowScheduleAuditModal(false)}
                className="px-4 py-2 text-sm font-medium rounded-md bg-secondary text-secondary-foreground hover:bg-secondary/80 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-bold rounded-md bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer shadow active:scale-[0.98]"
              >
                Confirmar Vistoria
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Confirmação Bonita de Certificação */}
      <ConfirmAction
        isOpen={!!certifyConfirmId}
        onClose={() => setCertifyConfirmId(null)}
        onConfirm={executeCertify}
        title="Confirmar Certificação"
        description="Deseja realmente aprovar e certificar esta propriedade diretamente? Esta ação irá atestar a conformidade da propriedade no sistema."
        confirmText="Certificar Propriedade"
        actionType="success"
      />

      <EvidencePreviewModal
        url={fotoAmpliada || pdfAmpliado}
        onClose={() => {
          setFotoAmpliada(null);
          setPdfAmpliado(null);
        }}
      />

    </div>
  );
}
