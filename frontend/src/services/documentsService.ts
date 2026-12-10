import { supabase } from '../lib/supabase';
import { db, getPendingEvidenceKeys } from '../lib/offlineDb';
import { cleanEvidenceUrl, extractEvidenceList, extractEvidenceUrls } from '../lib/evidenceService';
import { normalizePerguntaId } from '../constants/rtrsMapping';
import { getCanonicalRtrsQuestion } from '../lib/rtrsScoreUtils';
import type { DocumentExplorerItem } from '../components/documentos/DocumentsExplorer';

export interface UnifiedDocumentItem extends DocumentExplorerItem {
  auditoria_id?: string;
  pergunta_id?: string;
  dataEnvioReal?: string;
  updated_at?: string;
  created_at?: string;
}

export interface FetchUnifiedDocumentsOptions {
  role: 'gestor' | 'tecnico' | 'produtor';
  propIds?: string[];
  includeLocalOffline?: boolean;
  fallbackProperties?: any[];
  fallbackAuditorias?: any[];
  onLocalSnapshot?: (docs: UnifiedDocumentItem[]) => void;
}

export function normalizeDocumentCategory(cat?: string): string {
  const raw = (cat || '').trim();
  const lower = raw.toLowerCase();
  if (lower === 'checklist rtrs') return 'Checklist RTRS';
  if (lower === 'regularização' || lower === 'regularizacao') return 'Regularização';
  if (lower === 'car') return 'CAR';
  if (lower === 'lau') return 'LAU';
  if (lower === 'epi') return 'EPI';
  if (lower === 'contrato') return 'Contrato';
  if (lower === 'outros') return 'Outros';
  return raw;
}

export function isInternalManagerAdjustment(titulo?: string | null): boolean {
  const t = String(titulo || '').toLowerCase();
  return t.includes('solicitação de ajuste') || t.includes('reprovação') || t.includes('reprovacao');
}

function getCanonicalCrit(item: any): string {
  if (item?.pergunta_id) return normalizePerguntaId(item.pergunta_id);
  const nameStr = String(item?.nome || '');
  const match = nameStr.match(/Critério\s+([\d.a-zA-Z]+)/i);
  if (match && match[1]) {
    return normalizePerguntaId(match[1]);
  }
  return '';
}

function sortDocsByLatest(list: UnifiedDocumentItem[]): UnifiedDocumentItem[] {
  return [...list].sort((a, b) => {
    const timeA = new Date(a.dataEnvioReal || a.data || a.updated_at || a.created_at || 0).getTime();
    const timeB = new Date(b.dataEnvioReal || b.data || b.updated_at || b.created_at || 0).getTime();
    return timeB - timeA;
  });
}

function buildChecklistTitle(
  pergObj: { numero_criterio?: string; secao?: string; enunciado?: string } | null | undefined,
  canonPergId: string,
  fallbackCrit?: string
): string {
  const canonicalQ = getCanonicalRtrsQuestion(canonPergId || fallbackCrit);
  const num = pergObj?.numero_criterio || canonicalQ?.numero_criterio || fallbackCrit || '';
  const enunciado = pergObj?.enunciado || canonicalQ?.enunciado || '';
  const numPrefix = num ? `Critério ${num} - ` : '';
  if (enunciado) return `${numPrefix}${enunciado}`;
  if (numPrefix) return `Critério ${num}`;
  return `Princípio ${pergObj?.secao || 'RTRS'} - N/A`;
}

export async function fetchUnifiedDocuments(
  options: FetchUnifiedDocumentsOptions
): Promise<UnifiedDocumentItem[]> {
  const {
    role,
    propIds = [],
    includeLocalOffline = false,
    fallbackProperties = [],
    fallbackAuditorias = [],
    onLocalSnapshot,
  } = options;

  if (role === 'produtor' && propIds.length === 0) {
    return [];
  }

  const auditMap = new Map<string, any>();
  const propMap = new Map<string, any>();
  const pergMap = new Map<string, any>();

  fallbackProperties.forEach((p: any) => {
    if (p?.id) propMap.set(p.id, p);
  });
  fallbackAuditorias.forEach((a: any) => {
    if (a?.id) auditMap.set(a.id, a);
    if (a?.propriedade_id) auditMap.set(a.propriedade_id, a);
    const p = Array.isArray(a?.propriedades) ? a.propriedades[0] : a?.propriedades;
    if (p && (p.id || a.propriedade_id)) {
      propMap.set(p.id || a.propriedade_id, p);
    }
  });

  const resolveFarmInfo = (auditIdOrPropId?: string) => {
    if (!auditIdOrPropId) return { propId: '', fazendaNome: 'Fazenda', produtorNome: 'Produtor' };
    const audit = auditMap.get(auditIdOrPropId);
    const propRel = Array.isArray(audit?.propriedades) ? audit.propriedades[0] : audit?.propriedades;
    const propId = audit?.propriedade_id || propRel?.id || (propMap.has(auditIdOrPropId) ? auditIdOrPropId : '');
    const prop = propRel || (propId ? propMap.get(propId) : null) || propMap.get(auditIdOrPropId) || {};
    return {
      propId: propId || auditIdOrPropId,
      fazendaNome: prop.nome_fazenda || audit?.nome_fazenda || 'Fazenda',
      produtorNome: prop.nome_produtor || audit?.nome_produtor || 'Produtor',
    };
  };

  let localList: UnifiedDocumentItem[] = [];
  let pendingEvidenceKeys = new Set<string>();
  const deletedEvidenceKeys = new Set<string>();

  if (includeLocalOffline) {
    try {
      const [
        cachedPergs,
        cachedAuds,
        localResps,
        localPends,
        localFiles,
        outboxMutations,
        localJournal,
        fetchedPendingKeys,
      ] = await Promise.all([
        db.cached_perguntas.toArray(),
        db.cached_auditorias.toArray(),
        db.cached_respostas.filter((r) => !!r.evidencia_url).toArray(),
        db.cached_pendencias.filter((p) => !!p.evidencia_url).toArray(),
        db.outbox_files.toArray(),
        db.outbox_mutations.toArray(),
        db.sync_journal.toArray(),
        getPendingEvidenceKeys(),
      ]);

      pendingEvidenceKeys = fetchedPendingKeys;

      cachedPergs.forEach((p) => {
        if (p.id) pergMap.set(p.id, p);
        if (p.numero_criterio) pergMap.set(normalizePerguntaId(p.numero_criterio), p);
      });

      cachedAuds.forEach((a) => {
        if (a.id) auditMap.set(a.id, a);
        if (a.propriedade_id) auditMap.set(a.propriedade_id, a);
        const p = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
        if (p && (p.id || a.propriedade_id)) {
          propMap.set(p.id || a.propriedade_id, p);
        }
      });

      const fileIdToMutationMap = new Map<string, any>();
      outboxMutations.forEach((m) => {
        if (m.file_ids && Array.isArray(m.file_ids)) {
          m.file_ids.forEach((fid: any) => fileIdToMutationMap.set(String(fid), m));
        }
      });

      const strictFileMap = new Map<string, string>();
      localFiles.forEach((f) => {
        if (!f.file_blob) return;
        let bUrl = '';
        try {
          bUrl = URL.createObjectURL(f.file_blob);
        } catch {
          return;
        }
        const mut = fileIdToMutationMap.get(String(f.id));
        let auditId = mut?.payload?.auditoria_id;
        let perguntaId = mut?.payload?.pergunta_id;
        if (!auditId || !perguntaId) {
          const match = (f.storage_path || f.file_name || '').match(/evidencia_([0-9a-fA-F-]+)_([0-9a-fA-F-]+)/);
          if (match) {
            auditId = auditId || match[1];
            perguntaId = perguntaId || match[2];
          }
        }
        if (auditId && perguntaId) {
          strictFileMap.set(`${auditId}_${normalizePerguntaId(perguntaId)}`, bUrl);
        }
      });

      localJournal.forEach((jItem) => {
        if (!jItem.auditoria_id || !jItem.pergunta_id) return;
        const strictKey = `${jItem.auditoria_id}_${normalizePerguntaId(jItem.pergunta_id)}`;
        if (jItem.is_explicit_delete || jItem.evidencia_url === null) {
          deletedEvidenceKeys.add(strictKey);
          strictFileMap.delete(strictKey);
        }
      });

      localJournal.forEach((jItem) => {
        if (!jItem.auditoria_id || !jItem.pergunta_id) return;
        const strictKey = `${jItem.auditoria_id}_${normalizePerguntaId(jItem.pergunta_id)}`;
        if (deletedEvidenceKeys.has(strictKey)) return;
        if (jItem.file_blob) {
          try {
            strictFileMap.set(strictKey, URL.createObjectURL(jItem.file_blob));
          } catch {}
        } else if (jItem.evidencia_url && !strictFileMap.has(strictKey)) {
          strictFileMap.set(strictKey, jItem.evidencia_url);
        }
      });

      const localChecklistMap = new Map<string, UnifiedDocumentItem>();
      const upsertLocalChecklist = (incoming: UnifiedDocumentItem) => {
        const canonCrit = getCanonicalCrit(incoming);
        const dedupKey = `${incoming.propriedade_id || incoming.fazendaNome}_${canonCrit}`;
        const existing = localChecklistMap.get(dedupKey);
        if (!existing) {
          localChecklistMap.set(dedupKey, incoming);
          return;
        }
        const timeExisting = new Date(existing.dataEnvioReal || existing.data || 0).getTime();
        const timeIncoming = new Date(incoming.dataEnvioReal || incoming.data || 0).getTime();
        const preferIncoming = timeIncoming >= timeExisting;
        const isIncomingBlob = Boolean(
          incoming.arquivo_url && (String(incoming.arquivo_url).startsWith('blob:') || String(incoming.arquivo_url).startsWith('data:'))
        );
        const isExistingBlob = Boolean(
          existing.arquivo_url && (String(existing.arquivo_url).startsWith('blob:') || String(existing.arquivo_url).startsWith('data:'))
        );
        const finalUrl =
          isIncomingBlob && !isExistingBlob
            ? incoming.arquivo_url
            : preferIncoming && incoming.arquivo_url
            ? incoming.arquivo_url
            : existing.arquivo_url || incoming.arquivo_url;

        localChecklistMap.set(dedupKey, {
          ...existing,
          ...incoming,
          id: existing.id || incoming.id,
          arquivo_url: finalUrl,
          data: preferIncoming ? incoming.data : existing.data,
          dataEnvioReal: preferIncoming ? incoming.dataEnvioReal : existing.dataEnvioReal,
          isLocalPending: preferIncoming ? !!incoming.isLocalPending : !!(incoming.isLocalPending || existing.isLocalPending),
          fazendaNome: existing.fazendaNome && existing.fazendaNome !== 'Fazenda' ? existing.fazendaNome : incoming.fazendaNome || 'Fazenda',
          produtorNome: existing.produtorNome && existing.produtorNome !== 'Produtor' ? existing.produtorNome : incoming.produtorNome || 'Produtor',
          nome: incoming.nome && incoming.nome.length > (existing.nome?.length || 0) ? incoming.nome : existing.nome,
        });
      };

      localResps.forEach((r) => {
        const canonPergId = normalizePerguntaId(r.pergunta_id);
        const strictKey = `${r.auditoria_id}_${canonPergId}`;
        if (deletedEvidenceKeys.has(strictKey)) return;

        let urlsList = extractEvidenceUrls(r);
        if (urlsList.length === 0 && strictFileMap.has(strictKey)) {
          const fallbackUrl = cleanEvidenceUrl(strictFileMap.get(strictKey));
          if (fallbackUrl) urlsList = [fallbackUrl];
        }
        const cleanPrev = urlsList[0] || null;
        if (!cleanPrev) return;

        const { propId, fazendaNome, produtorNome } = resolveFarmInfo(r.auditoria_id);
        const perg = pergMap.get(canonPergId) || pergMap.get(r.pergunta_id);
        const dataEnvioReal = r.evidencia_uploaded_at || r.data_envio || r.updated_at || r.created_at || new Date().toISOString();

        upsertLocalChecklist({
          id: `resp-${r.auditoria_id}-${canonPergId}`,
          nome: buildChecklistTitle(perg, canonPergId, r.numero_criterio),
          categoria: 'Checklist RTRS',
          propriedade_id: propId,
          auditoria_id: r.auditoria_id,
          pergunta_id: canonPergId,
          fazendaNome,
          produtorNome,
          arquivo_url: cleanPrev,
          arquivos_urls: urlsList,
          origem: 'Auditoria In Loco',
          data: dataEnvioReal,
          dataEnvioReal,
          updated_at: r.updated_at,
          created_at: r.created_at,
          isLocalPending: pendingEvidenceKeys.has(strictKey),
          podeDeletar: false,
        });
      });

      localJournal.forEach((jItem) => {
        if (jItem.is_explicit_delete || jItem.evidencia_url === null) return;
        const hasPendingMulti = Boolean(jItem.pending_attachments && jItem.pending_attachments.length > 0);
        if (!jItem.file_blob && !jItem.evidencia_url && !hasPendingMulti) return;

        const canonPergId = normalizePerguntaId(jItem.pergunta_id);
        const strictKey = `${jItem.auditoria_id}_${canonPergId}`;
        if (deletedEvidenceKeys.has(strictKey)) return;

        const multiUrls: string[] = extractEvidenceUrls(jItem);
        if (jItem.file_blob) {
          try {
            const bUrl = cleanEvidenceUrl(URL.createObjectURL(jItem.file_blob));
            if (bUrl && !multiUrls.includes(bUrl)) multiUrls.unshift(bUrl);
          } catch {}
        }
        if (jItem.pending_attachments) {
          jItem.pending_attachments.forEach((pa) => {
            let pUrl = cleanEvidenceUrl(pa.preview_url);
            if ((!pUrl || pUrl.startsWith('blob:')) && pa.file_blob) {
              try {
                pUrl = cleanEvidenceUrl(URL.createObjectURL(pa.file_blob));
              } catch {}
            }
            if (pUrl && !multiUrls.includes(pUrl)) multiUrls.push(pUrl);
          });
        }
        if (multiUrls.length === 0 && strictFileMap.has(strictKey)) {
          const sUrl = cleanEvidenceUrl(strictFileMap.get(strictKey));
          if (sUrl) multiUrls.push(sUrl);
        }
        const cleanPrev = multiUrls[0] || null;
        if (!cleanPrev) return;

        const { propId, fazendaNome, produtorNome } = resolveFarmInfo(jItem.auditoria_id);
        const perg = pergMap.get(canonPergId) || pergMap.get(jItem.pergunta_id);
        const dataEnvioReal = jItem.updated_at || new Date(jItem.created_at || Date.now()).toISOString();

        upsertLocalChecklist({
          id: `resp-${jItem.auditoria_id}-${canonPergId}`,
          nome: buildChecklistTitle(perg, canonPergId, jItem.numero_criterio),
          categoria: 'Checklist RTRS',
          propriedade_id: propId,
          auditoria_id: jItem.auditoria_id,
          pergunta_id: canonPergId,
          fazendaNome,
          produtorNome,
          arquivo_url: cleanPrev,
          arquivos_urls: multiUrls,
          origem: 'Auditoria In Loco',
          data: dataEnvioReal,
          dataEnvioReal,
          updated_at: jItem.updated_at,
          created_at: new Date(jItem.created_at || Date.now()).toISOString(),
          isLocalPending: pendingEvidenceKeys.has(strictKey),
          podeDeletar: false,
        });
      });

      outboxMutations.forEach((m) => {
        if (m.status !== 'pending' && m.status !== 'pending_retry' && m.status !== 'syncing') return;
        if (m.table === 'respostas_auditoria' && m.payload?.auditoria_id && m.payload?.pergunta_id) {
          const canonPergId = normalizePerguntaId(m.payload.pergunta_id);
          const strictKey = `${m.payload.auditoria_id}_${canonPergId}`;
          if (deletedEvidenceKeys.has(strictKey)) return;
          if (m.payload.evidencia_url === null && (!m.file_ids || m.file_ids.length === 0)) return;

          const rawUrl = m.payload.evidencia_url || strictFileMap.get(strictKey) || '';
          const cleanPrev = cleanEvidenceUrl(rawUrl);
          if (!cleanPrev) return;

          const { propId, fazendaNome, produtorNome } = resolveFarmInfo(m.payload.auditoria_id);
          const perg = pergMap.get(canonPergId) || pergMap.get(m.payload.pergunta_id);
          const dataEnvioReal = m.payload.evidencia_uploaded_at || m.payload.updated_at || m.created_at || new Date().toISOString();

          upsertLocalChecklist({
            id: `resp-${m.payload.auditoria_id}-${canonPergId}`,
            nome: buildChecklistTitle(perg, canonPergId),
            categoria: 'Checklist RTRS',
            propriedade_id: propId,
            auditoria_id: m.payload.auditoria_id,
            pergunta_id: canonPergId,
            fazendaNome,
            produtorNome,
            arquivo_url: cleanPrev,
            origem: 'Auditoria In Loco',
            data: dataEnvioReal,
            dataEnvioReal,
            updated_at: m.payload.updated_at,
            created_at: m.created_at,
            isLocalPending: true,
            podeDeletar: false,
          });
        }
      });

      localFiles.forEach((f) => {
        if (f.status !== 'pending' && f.status !== 'uploading' && f.status !== 'pending_retry') return;
        const mut = fileIdToMutationMap.get(String(f.id));
        let auditId = mut?.payload?.auditoria_id;
        let perguntaId = mut?.payload?.pergunta_id;
        if (!auditId || !perguntaId) {
          const match = (f.storage_path || f.file_name || '').match(/evidencia_([0-9a-fA-F-]+)_([0-9a-fA-F-]+)/);
          if (match) {
            auditId = auditId || match[1];
            perguntaId = perguntaId || match[2];
          }
        }
        if (!auditId || !perguntaId) return;

        const canonPergId = normalizePerguntaId(perguntaId);
        const strictKey = `${auditId}_${canonPergId}`;
        if (deletedEvidenceKeys.has(strictKey)) return;

        const blobUrl = cleanEvidenceUrl(strictFileMap.get(strictKey) || f.public_url || '');
        if (!blobUrl) return;

        const { propId, fazendaNome, produtorNome } = resolveFarmInfo(auditId);
        const perg = pergMap.get(canonPergId) || pergMap.get(perguntaId);

        upsertLocalChecklist({
          id: `resp-${auditId}-${canonPergId}`,
          nome: buildChecklistTitle(perg, canonPergId),
          categoria: 'Checklist RTRS',
          propriedade_id: propId,
          auditoria_id: auditId,
          pergunta_id: canonPergId,
          fazendaNome,
          produtorNome,
          arquivo_url: blobUrl,
          origem: 'Auditoria In Loco',
          data: f.created_at,
          dataEnvioReal: f.created_at,
          isLocalPending: true,
          podeDeletar: false,
        });
      });

      const localPendsList: UnifiedDocumentItem[] = localPends
        .filter((p) => role !== 'produtor' || propIds.includes(p.propriedade_id))
        .map((p) => {
          const prop = propMap.get(p.propriedade_id) || {};
          return {
            id: `pend-${p.id}`,
            nome: p.titulo,
            categoria: 'Regularização',
            propriedade_id: p.propriedade_id,
            fazendaNome: prop.nome_fazenda || 'Fazenda',
            produtorNome: prop.nome_produtor || 'Produtor',
            arquivo_url: p.evidencia_url,
            origem: `Resolução de Pendência (${p.status})`,
            data: p.created_at || new Date().toISOString(),
            isLocalPending: false,
            podeDeletar: false,
          };
        });

      localList = sortDocsByLatest([...localChecklistMap.values(), ...localPendsList]);
      if (localList.length > 0 && onLocalSnapshot) {
        onLocalSnapshot(localList);
      }
    } catch (dexieErr) {
      console.warn('[DocumentsService] Aviso ao ler cache local:', dexieErr);
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return localList;
    }
  }

  const remoteFetchPromise = async (): Promise<{ items: UnifiedDocumentItem[]; respQuerySucceeded: boolean }> => {
    const fetchGenDocs = async () => {
      try {
        let q = supabase
          .from('documentos_propriedade')
          .select(`
            id,
            nome,
            categoria,
            propriedade_id,
            arquivo_url,
            created_at,
            propriedades (
              nome_fazenda,
              nome_produtor
            )
          `)
          .order('created_at', { ascending: false });

        if (role === 'produtor' && propIds.length > 0) {
          q = q.in('propriedade_id', propIds);
        }
        return await q;
      } catch (e) {
        return { data: null, error: e };
      }
    };

    const fetchRespData = async () => {
      try {
        let q = supabase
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
            created_at,
            updated_at,
            auditorias${role === 'produtor' ? '!inner' : ''} (
              id,
              propriedade_id,
              status,
              tecnico_responsavel_id,
              propriedades (
                id,
                nome_fazenda,
                nome_produtor
              )
            ),
            perguntas_rtrs (
              numero_criterio,
              secao,
              enunciado
            )
          `)
          .not('evidencia_url', 'is', null)
          .order('created_at', { ascending: false });

        if (role === 'produtor' && propIds.length > 0) {
          q = q.in('auditorias.propriedade_id', propIds);
        }
        return await q;
      } catch (e) {
        return { data: null, error: e };
      }
    };

    const fetchPendsData = async () => {
      try {
        let q = supabase
          .from('pendencias')
          .select(`
            id,
            propriedade_id,
            titulo,
            evidencia_url,
            status,
            created_at,
            propriedades (
              nome_fazenda,
              nome_produtor
            )
          `)
          .not('evidencia_url', 'is', null)
          .order('created_at', { ascending: false });

        if (role === 'produtor' && propIds.length > 0) {
          q = q.in('propriedade_id', propIds);
        }
        return await q;
      } catch (e) {
        return { data: null, error: e };
      }
    };

    const [genDocsRes, respDataRes, pendsDataRes] = await Promise.all([
      fetchGenDocs(),
      fetchRespData(),
      fetchPendsData(),
    ]);

    const genDocs = genDocsRes?.data || null;
    const respData = respDataRes?.data || null;
    const pendsData = pendsDataRes?.data || null;

    // Hidratação segura no Dexie para respostas com evidência na nuvem
    if (includeLocalOffline && respData && respData.length > 0) {
      try {
        const localRespsAll = await db.cached_respostas.toArray().catch(() => []);
        const localRespMap = new Map<string, any>();
        localRespsAll.forEach((lr) => {
          const canon = normalizePerguntaId(lr.pergunta_id);
          localRespMap.set(`${lr.auditoria_id}_${canon}`, lr);
          localRespMap.set(`${lr.auditoria_id}_${lr.pergunta_id}`, lr);
        });

        const toCacheMap = new Map<string, any>();
        respData.forEach((r: any) => {
          const evList = extractEvidenceList(r);
          const cleanRemoteUrl = evList[0]?.url || cleanEvidenceUrl(r.evidencia_url);
          if (!r.auditoria_id || !r.pergunta_id || !cleanRemoteUrl) return;
          const canonPergId = normalizePerguntaId(r.pergunta_id);
          const dedupKey = `${r.auditoria_id}_${canonPergId}`;

          if (pendingEvidenceKeys.has(dedupKey) || deletedEvidenceKeys.has(dedupKey)) {
            return;
          }

          const existing = localRespMap.get(dedupKey) || localRespMap.get(`${r.auditoria_id}_${r.pergunta_id}`);
          const realUploadDate = (r as any).evidencia_uploaded_at || existing?.evidencia_uploaded_at || r.updated_at || r.created_at;

          toCacheMap.set(dedupKey, {
            id: r.id || existing?.id,
            auditoria_id: r.auditoria_id,
            pergunta_id: canonPergId || r.pergunta_id,
            conforme: r.conforme ?? (existing?.conforme ?? false),
            nao_se_aplica: !!(r.nao_se_aplica ?? existing?.nao_se_aplica),
            observacoes: r.observacoes !== undefined && r.observacoes !== null ? r.observacoes : existing?.observacoes || '',
            evidencia_url: cleanRemoteUrl,
            evidencias: evList,
            numero_criterio: r.perguntas_rtrs?.numero_criterio || existing?.numero_criterio,
            created_at: r.created_at || existing?.created_at,
            updated_at: r.updated_at || existing?.updated_at || new Date().toISOString(),
            evidencia_uploaded_at: realUploadDate,
            data_envio: realUploadDate,
          });
        });

        const toCache = Array.from(toCacheMap.values());
        if (toCache.length > 0) {
          await db.cached_respostas.bulkPut(toCache);
        }
      } catch {}
    }

    const remoteList: UnifiedDocumentItem[] = [];

    if (genDocs) {
      genDocs.forEach((d: any) => {
        const cleanUrl = cleanEvidenceUrl(d.arquivo_url);
        if (!cleanUrl) return;
        const propRel = Array.isArray(d.propriedades) ? d.propriedades[0] : d.propriedades;
        const fallbackProp = d.propriedade_id ? propMap.get(d.propriedade_id) : null;
        remoteList.push({
          id: d.id,
          nome: d.nome,
          categoria: normalizeDocumentCategory(d.categoria),
          propriedade_id: d.propriedade_id,
          fazendaNome: propRel?.nome_fazenda || fallbackProp?.nome_fazenda || 'Geral',
          produtorNome: propRel?.nome_produtor || fallbackProp?.nome_produtor || 'N/A',
          arquivo_url: cleanUrl,
          origem: 'Armazenamento Geral',
          data: d.created_at,
          podeDeletar: true,
        });
      });
    }

    if (respData) {
      respData.forEach((r: any) => {
        const urlsList = extractEvidenceUrls(r);
        const cleanUrl = urlsList[0] || cleanEvidenceUrl(r.evidencia_url);
        if (!cleanUrl) return;
        const audit = Array.isArray(r.auditorias) ? r.auditorias[0] : r.auditorias;
        const propRel = Array.isArray(audit?.propriedades) ? audit.propriedades[0] : audit?.propriedades;
        const fallbackFarm = resolveFarmInfo(r.auditoria_id);
        const propId = audit?.propriedade_id || propRel?.id || fallbackFarm.propId;
        if (!propId) return;

        const canonPergId = normalizePerguntaId(r.pergunta_id);
        const perg = Array.isArray(r.perguntas_rtrs) ? r.perguntas_rtrs[0] : r.perguntas_rtrs;
        const dataEnvioReal = (r as any).evidencia_uploaded_at || r.updated_at || r.created_at;

        remoteList.push({
          id: `resp-${r.auditoria_id || ''}-${canonPergId}`,
          nome: buildChecklistTitle(perg, canonPergId),
          categoria: 'Checklist RTRS',
          propriedade_id: propId,
          auditoria_id: r.auditoria_id,
          pergunta_id: canonPergId,
          fazendaNome: propRel?.nome_fazenda || audit?.nome_fazenda || fallbackFarm.fazendaNome || 'Fazenda',
          produtorNome: propRel?.nome_produtor || audit?.nome_produtor || fallbackFarm.produtorNome || 'N/A',
          arquivo_url: cleanUrl,
          arquivos_urls: urlsList.length > 0 ? urlsList : [cleanUrl],
          origem: audit?.status === 'Autoavaliação' ? 'Autoavaliação RTRS' : 'Auditoria In Loco',
          data: dataEnvioReal,
          dataEnvioReal,
          updated_at: r.updated_at,
          created_at: r.created_at,
          podeDeletar: false,
        });
      });
    }

    if (pendsData) {
      pendsData
        .filter((p: any) => role !== 'produtor' || !isInternalManagerAdjustment(p.titulo))
        .forEach((p: any) => {
          const cleanUrl = cleanEvidenceUrl(p.evidencia_url);
          if (!cleanUrl || !p.propriedade_id) return;
          const propRel = Array.isArray(p.propriedades) ? p.propriedades[0] : p.propriedades;
          const fallbackProp = propMap.get(p.propriedade_id);
          remoteList.push({
            id: `pend-${p.id}`,
            nome: p.titulo,
            categoria: 'Regularização',
            propriedade_id: p.propriedade_id,
            fazendaNome: propRel?.nome_fazenda || fallbackProp?.nome_fazenda || 'Fazenda',
            produtorNome: propRel?.nome_produtor || fallbackProp?.nome_produtor || 'N/A',
            arquivo_url: cleanUrl,
            origem: `Resolução de Pendência (${p.status})`,
            data: p.created_at,
            podeDeletar: false,
          });
        });
    }

    return {
      items: remoteList,
      respQuerySucceeded: !respDataRes?.error && respDataRes?.data !== null,
    };
  };

  try {
    const timeoutPromise = new Promise<{ items: UnifiedDocumentItem[]; respQuerySucceeded: boolean }>((resolve) =>
      setTimeout(() => {
        console.warn('[DocumentsService] Timeout de 15s na busca remota.');
        resolve({ items: [], respQuerySucceeded: false });
      }, 15000)
    );

    const { items: fetchedRemote, respQuerySucceeded } = await Promise.race([remoteFetchPromise(), timeoutPromise]);

    const mergedMap = new Map<string, UnifiedDocumentItem>();

    fetchedRemote.forEach((doc) => {
      if (doc.auditoria_id && doc.pergunta_id) {
        const strictKey = `${doc.auditoria_id}_${normalizePerguntaId(doc.pergunta_id)}`;
        if (deletedEvidenceKeys.has(strictKey)) return;
      }
      const canonPergId = doc.categoria === 'Checklist RTRS' ? getCanonicalCrit(doc) : '';
      const dedupKey =
        doc.categoria === 'Checklist RTRS'
          ? `${doc.propriedade_id || doc.fazendaNome}_${canonPergId || doc.nome}`
          : doc.id;

      mergedMap.set(dedupKey, { ...doc, isLocalPending: false });
    });

    localList.forEach((doc) => {
      const canonPergId = doc.categoria === 'Checklist RTRS' ? getCanonicalCrit(doc) : '';
      const auditId = doc.auditoria_id || (doc.id && doc.id.startsWith('resp-') ? doc.id.split('-')[1] : '');
      const strictKey = `${auditId || ''}_${canonPergId}`;

      if (doc.categoria === 'Checklist RTRS' && deletedEvidenceKeys.has(strictKey)) {
        return;
      }

      const dedupKey =
        doc.categoria === 'Checklist RTRS'
          ? `${doc.propriedade_id || doc.fazendaNome}_${canonPergId || doc.nome}`
          : doc.id;

      const existing = mergedMap.get(dedupKey);
      const hasPendingQueue = pendingEvidenceKeys.has(strictKey);

      if (existing) {
        const isLocalBlob = Boolean(
          doc.arquivo_url && (String(doc.arquivo_url).startsWith('blob:') || String(doc.arquivo_url).startsWith('data:'))
        );
        const isTrulyPending = hasPendingQueue || (isLocalBlob && !existing.arquivo_url);
        const preferLocal = isTrulyPending || (!existing.arquivo_url && !!doc.arquivo_url);
        const finalUrl = preferLocal && doc.arquivo_url ? doc.arquivo_url : existing.arquivo_url || doc.arquivo_url;
        const mergedUrls = Array.from(
          new Set([
            ...(existing.arquivos_urls || (existing.arquivo_url ? [existing.arquivo_url] : [])),
            ...(doc.arquivos_urls || (doc.arquivo_url ? [doc.arquivo_url] : [])),
          ])
        );

        mergedMap.set(dedupKey, {
          ...existing,
          ...doc,
          id: existing.id || doc.id,
          fazendaNome: existing.fazendaNome && existing.fazendaNome !== 'Fazenda' ? existing.fazendaNome : doc.fazendaNome || 'Fazenda',
          produtorNome: existing.produtorNome && existing.produtorNome !== 'Produtor' ? existing.produtorNome : doc.produtorNome || 'Produtor',
          isLocalPending: isTrulyPending,
          data: preferLocal ? doc.data : existing.data || doc.data,
          dataEnvioReal: preferLocal ? doc.dataEnvioReal : existing.dataEnvioReal || doc.dataEnvioReal,
          arquivo_url: finalUrl,
          arquivos_urls: mergedUrls.length > 0 ? mergedUrls : (finalUrl ? [finalUrl] : []),
        });
      } else {
        if (doc.categoria === 'Checklist RTRS' && respQuerySucceeded && !hasPendingQueue) {
          if (auditId && canonPergId) {
            db.cached_respostas
              .where('auditoria_id')
              .equals(auditId)
              .and((r) => normalizePerguntaId(r.pergunta_id) === canonPergId)
              .modify({ evidencia_url: null, evidencia_uploaded_at: null, data_envio: null })
              .catch(() => {});
          }
          return;
        }
        const isTrulyPending = hasPendingQueue || Boolean(doc.arquivo_url && !String(doc.arquivo_url).startsWith('http'));
        mergedMap.set(dedupKey, { ...doc, isLocalPending: isTrulyPending });
      }
    });

    const finalUniqueMap = new Map<string, UnifiedDocumentItem>();
    Array.from(mergedMap.values()).forEach((item) => {
      const canonCrit = item.categoria === 'Checklist RTRS' ? getCanonicalCrit(item) || item.nome : item.id;
      const uniqueKey = `${item.propriedade_id || item.fazendaNome}_${item.categoria}_${canonCrit}`;
      const prev = finalUniqueMap.get(uniqueKey);
      if (!prev) {
        finalUniqueMap.set(uniqueKey, item);
      } else {
        const timePrev = new Date(prev.dataEnvioReal || prev.data || 0).getTime();
        const timeItem = new Date(item.dataEnvioReal || item.data || 0).getTime();
        if (timeItem >= timePrev) {
          finalUniqueMap.set(uniqueKey, {
            ...prev,
            ...item,
            id: prev.id || item.id,
            fazendaNome: prev.fazendaNome && prev.fazendaNome !== 'Fazenda' ? prev.fazendaNome : item.fazendaNome || 'Fazenda',
            produtorNome: prev.produtorNome && prev.produtorNome !== 'Produtor' ? prev.produtorNome : item.produtorNome || 'Produtor',
            isLocalPending: item.isLocalPending !== undefined ? item.isLocalPending : prev.isLocalPending,
            arquivo_url: item.arquivo_url || prev.arquivo_url,
          });
        }
      }
    });

    return sortDocsByLatest(Array.from(finalUniqueMap.values()));
  } catch (err) {
    console.warn('[DocumentsService] Aviso na consulta remota:', err);
    return localList;
  }
}
