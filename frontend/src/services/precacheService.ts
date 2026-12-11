import { RTRS_CRITERIO_TO_UUID, normalizePerguntaId } from '../constants/rtrsMapping';
import { getCanonicalRtrsQuestion } from '../lib/rtrsScoreUtils';
import { extractEvidenceList } from '../lib/evidenceService';
import { supabase } from '../lib/supabase';
import { resolveFarmEtapa } from '../lib/etapaUtils';
import {
  db,
  bulkSavePerguntas,
  getAllCachedPerguntas,
  bulkSaveAuditorias,
  reconcileCachedAuditorias,
  bulkSaveRespostas,
  reconcileCachedPendencias,
  saveAppMetadata,
  getAppMetadata,
  cacheReadData,
  getPendingEvidenceKeys,
  type CachedPergunta,
  type CachedAuditoria,
  type CachedResposta,
  type CachedPendencia
} from '../lib/offlineDb';

// Importa os catálogos mestres compilados como contingência garantida (Zero Skeleton / 0ms)
import rtrsQuestionsJson from '../data/rtrs_questions.json';
import defaultAuditoriasJson from '../data/default_auditorias.json';

export interface PrecacheResult {
  success: boolean;
  perguntasCount: number;
  propriedadesCount: number;
  auditoriasCount: number;
  respostasCount: number;
  pendenciasCount: number;
  timestamp: string;
  error?: string;
}

/**
 * Garante que a tabela cached_perguntas tenha os 115 critérios RTRS
 * utilizando o arquivo JSON local caso o Dexie esteja vazio.
 */
export async function seedDefaultRTRSQuestions(): Promise<CachedPergunta[]> {
  const existing = await getAllCachedPerguntas();
  const hasLegacySyntheticIds = existing && existing.some(p => p.id && p.id.startsWith('rtrs-criterio-'));
  if (existing && existing.length > 0 && !hasLegacySyntheticIds) {
    return existing;
  }

  if (hasLegacySyntheticIds) {
    console.log('[Precache] Detectadas perguntas com IDs sintéticos antigos. Remigrando para UUIDs de produção...');
    await db.cached_perguntas.clear();
  }

  console.log('[Precache] Semeando 115 perguntas RTRS a partir do catálogo mestre local com UUIDs de produção...');
  const seededPerguntas: CachedPergunta[] = (rtrsQuestionsJson as any[]).map((q, idx) => {
    const canonicalId = q.id || RTRS_CRITERIO_TO_UUID[q.numero_criterio] || normalizePerguntaId(q.numero_criterio);
    return {
      id: canonicalId,
      secao: q.principle || q.secao || '',
      criterio: q.criterion || q.criterio || '',
      numero_criterio: q.numero_criterio || '',
      enunciado: q.enunciado || '',
      ponderacao: q.ponderacao || 'Imediata',
      orientacao: q.orientacao || '',
      interpretacao_nacional: q.interpretacao_nacional || '',
      ativo: true,
      ordem: idx + 1
    };
  });

  await bulkSavePerguntas(seededPerguntas);
  console.log(`[Precache] ${seededPerguntas.length} perguntas RTRS semeadas com sucesso no IndexedDB.`);
  return seededPerguntas;
}

/**
 * Garante que a tabela cached_auditorias tenha as auditorias e fazendas
 * com propriedades aninhadas e etapas calculadas para uso imediato em 0ms.
 */
export async function seedDefaultAuditorias(): Promise<CachedAuditoria[]> {
  const existing = await db.cached_auditorias.toArray();
  if (existing && existing.length > 0) {
    return existing;
  }

  console.log('[Precache] Semeando auditorias e fazendas padrão no IndexedDB a partir do catálogo mestre local...');
  const seededAuditorias: CachedAuditoria[] = (defaultAuditoriasJson as any[]).map(a => {
    const propFound = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
    const propId = a.propriedade_id || propFound?.id;
    const resolvedEtapa = resolveFarmEtapa(propId, propFound?.etapa, a.etapa);

    return {
      id: a.id,
      propriedade_id: propId,
      tecnico_responsavel_id: a.tecnico_responsavel_id,
      data_agendamento: a.data_agendamento,
      status: a.status || 'EM ANDAMENTO',
      etapa: resolvedEtapa || 'Prospecção',
      ultima_alteracao_at: a.ultima_alteracao_at || a.updated_at || a.created_at,
      propriedades: propFound || { nome_fazenda: 'Fazenda', nome_produtor: 'Produtor' },
      created_at: a.created_at,
      updated_at: a.updated_at
    };
  });

  await bulkSaveAuditorias(seededAuditorias);
  console.log(`[Precache] ${seededAuditorias.length} auditorias/fazendas semeadas com sucesso no IndexedDB.`);
  return seededAuditorias;
}

/**
 * Hidratação leve e não-bloqueante em background pós-login/startup
 */
export async function hydrateAuditoriasCache(): Promise<CachedAuditoria[]> {
  try {
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;

    // 1. Se estiver offline, retorna imediatamente o cache Dexie (fazendo seed apenas se estiver vazio)
    if (isOffline) {
      const count = await db.cached_auditorias.count();
      if (count === 0) {
        return await seedDefaultAuditorias();
      }
      return await db.cached_auditorias.toArray();
    }

    // 3. Em segundo plano se online, revalida com o Supabase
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
      .order('updated_at', { ascending: false });

    if (!audErr && auditsData && auditsData.length > 0) {
      const [pendingMutationsList, pendingJournalList] = await Promise.all([
        db.outbox_mutations.toArray(),
        db.sync_journal.toArray()
      ]);

      const pendingAuditIds = new Set<string>();
      const pendingPropIds = new Set<string>();
      const pendingKeys = new Set<string>();

      for (const j of pendingJournalList) {
        if (j.auditoria_id) {
          pendingAuditIds.add(j.auditoria_id);
          if (j.pergunta_id) {
            pendingKeys.add(`${j.auditoria_id}_${normalizePerguntaId(j.pergunta_id)}`);
          }
        }
      }

      for (const m of pendingMutationsList) {
        if (m.table === 'auditorias' && m.payload?.id) {
          pendingAuditIds.add(m.payload.id);
        } else if (m.table === 'propriedades' && m.payload?.id) {
          pendingPropIds.add(m.payload.id);
        } else if (m.table === 'respostas_auditoria' && m.payload?.auditoria_id && m.payload?.pergunta_id) {
          pendingAuditIds.add(m.payload.auditoria_id);
          pendingKeys.add(`${m.payload.auditoria_id}_${normalizePerguntaId(m.payload.pergunta_id)}`);
        }
      }

      const existingCachedAuditorias = await db.cached_auditorias.toArray();
      const existingCachedMap = new Map(existingCachedAuditorias.map(a => [a.id, a]));

      const mapped: CachedAuditoria[] = auditsData.map((a: any) => {
        const propFound = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
        const propId = a.propriedade_id || propFound?.id;
        const existingLocal = existingCachedMap.get(a.id);
        if (existingLocal && (pendingAuditIds.has(a.id) || (propId && pendingPropIds.has(propId)))) {
          return existingLocal;
        }
        const resolvedEtapa = resolveFarmEtapa(propId, propFound?.etapa, a.etapa);
        return {
          id: a.id,
          propriedade_id: propId,
          tecnico_responsavel_id: a.tecnico_responsavel_id,
          data_agendamento: a.data_agendamento,
          status: a.status,
          etapa: resolvedEtapa,
          propriedades: propFound || { nome_fazenda: 'Fazenda', nome_produtor: 'Produtor' },
          created_at: a.created_at,
          updated_at: a.updated_at,
          ultima_alteracao_at: a.updated_at || a.created_at
        };
      });
      const reconciled = await reconcileCachedAuditorias(mapped, { preserveNewerLocalTimestamp: true });
      const validAuditIds = new Set(reconciled.map(a => a.id));

      // Hidratação proativa de respostas mais recentes em background para manter tablet e PC perfeitamente sincronizados
      try {
        const { data: latestResps } = await supabase
          .from('respostas_auditoria')
          .select('auditoria_id, pergunta_id, conforme, nao_se_aplica, observacoes, evidencia_url, evidencias, evidencia_uploaded_at, updated_at')
          .order('updated_at', { ascending: false })
          .limit(1000);

        if (latestResps && latestResps.length > 0) {
          const toUpdate: CachedResposta[] = [];
          for (const lr of latestResps) {
            if (!validAuditIds.has(lr.auditoria_id)) continue;
            const canonId = normalizePerguntaId(lr.pergunta_id);
            const key = `${lr.auditoria_id}_${canonId}`;
            // Preserva qualquer alteração que o técnico tenha feito localmente e ainda esteja na outbox/journal deste aparelho
            if (!pendingKeys.has(key)) {
              const evList = extractEvidenceList(lr);
              toUpdate.push({
                auditoria_id: lr.auditoria_id,
                pergunta_id: canonId,
                conforme: lr.conforme,
                nao_se_aplica: lr.nao_se_aplica,
                observacoes: lr.observacoes,
                evidencia_url: evList[0]?.url || lr.evidencia_url || null,
                evidencias: evList,
                evidencia_uploaded_at: (lr as any).evidencia_uploaded_at || null,
                data_envio: (lr as any).evidencia_uploaded_at || null,
                updated_at: lr.updated_at
              });
            }
          }
          if (toUpdate.length > 0) {
            await bulkSaveRespostas(toUpdate);
            console.log(`[Precache] ${toUpdate.length} respostas sincronizadas da nuvem para o cache local.`);
          }
        }
      } catch (respErr) {
        console.warn('[Precache] Aviso ao hidratar respostas em segundo plano:', respErr);
      }

      return reconciled;
    }
  } catch (err) {
    console.warn('[Precache] Falha não-fatal na hidratação em segundo plano:', err);
  }
  return await db.cached_auditorias.toArray();
}

/**
 * Rotina Completa de Pré-carregamento ("Preparar Modo Campo")
 * Baixa e armazena no IndexedDB:
 * 1. Catálogo RTRS completo
 * 2. Propriedades rurais
 * 3. Auditorias e fazendas vinculadas
 * 4. Respostas anteriores registradas
 * 5. Pendências em aberto
 */
export async function prepareFieldModeData(user?: any): Promise<PrecacheResult> {
  console.log('[Precache] Iniciando preparação de dados para Modo Campo...');
  const timestamp = new Date().toISOString();
  let perguntasCount = 0;
  let propriedadesCount = 0;
  let auditoriasCount = 0;
  let respostasCount = 0;
  let pendenciasCount = 0;

  try {
    // 1. Perguntas RTRS
    try {
      const { data: cloudPerguntas, error: pErr } = await supabase
        .from('perguntas_rtrs')
        .select('*')
        .eq('ativo', true);

      if (!pErr && cloudPerguntas && cloudPerguntas.length > 0) {
        const mappedPerguntas: CachedPergunta[] = cloudPerguntas.map((q: any) => ({
          id: q.id,
          secao: q.secao,
          numero_criterio: q.numero_criterio,
          criterio: q.criterio,
          enunciado: q.enunciado,
          ponderacao: q.ponderacao,
          orientacao: q.orientacao,
          interpretacao_nacional: q.interpretacao_nacional,
          ativo: q.ativo !== false,
          ordem: q.ordem || 0
        }));
        await bulkSavePerguntas(mappedPerguntas);
        perguntasCount = mappedPerguntas.length;
      } else {
        const local = await seedDefaultRTRSQuestions();
        perguntasCount = local.length;
      }
    } catch (e) {
      console.warn('[Precache] Erro ao buscar perguntas online, usando seed local:', e);
      const local = await seedDefaultRTRSQuestions();
      perguntasCount = local.length;
    }

    // 2. Propriedades
    let propsList: any[] = [];
    try {
      const { data: propsData, error: propsErr } = await supabase
        .from('propriedades')
        .select('id, nome_fazenda, nome_produtor, codigo_car, codigo_sigef, municipio, geom, etapa, produtor_id, created_at, updated_at');

      if (!propsErr && propsData) {
        propriedadesCount = propsData.length;
        propsList = propsData;
        await cacheReadData('tecnico_propriedades', propsData);
      }
    } catch (e) {
      console.warn('[Precache] Falha ao baixar propriedades:', e);
    }

    // 3. Auditorias e Fazendas
    try {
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
        .order('updated_at', { ascending: false });

      if (!audErr && auditsData && auditsData.length > 0) {
        const cachedAudits: CachedAuditoria[] = auditsData.map((a: any) => {
          const propFound = Array.isArray(a.propriedades) ? a.propriedades[0] : a.propriedades;
          const propId = a.propriedade_id || propFound?.id;
          const resolvedEtapa = resolveFarmEtapa(propId, propFound?.etapa, a.etapa);
          return {
            id: a.id,
            propriedade_id: propId,
            tecnico_responsavel_id: a.tecnico_responsavel_id,
            data_agendamento: a.data_agendamento,
            status: a.status,
            etapa: resolvedEtapa,
            propriedades: propFound || { nome_fazenda: 'Fazenda', nome_produtor: 'Produtor' },
            created_at: a.created_at,
            updated_at: a.updated_at,
            ultima_alteracao_at: a.updated_at || a.created_at
          };
        });

        // Adiciona propriedades sem auditoria registrada como mock-audit
        const existingPropIds = new Set(cachedAudits.map(ca => ca.propriedade_id));
        propsList.forEach(p => {
          if (!existingPropIds.has(p.id)) {
            cachedAudits.push({
              id: `mock-audit-${p.id}`,
              propriedade_id: p.id,
              tecnico_responsavel_id: user?.id || null,
              data_agendamento: new Date().toISOString(),
              status: 'Autoavaliação',
              etapa: resolveFarmEtapa(p.id, p.etapa),
              created_at: p.created_at || new Date().toISOString(),
              updated_at: p.updated_at || new Date().toISOString(),
              ultima_alteracao_at: p.updated_at || p.created_at,
              propriedades: p
            });
          }
        });

        const reconciledAudits = await reconcileCachedAuditorias(cachedAudits, { preserveNewerLocalTimestamp: true });
        auditoriasCount = reconciledAudits.length;
      } else {
        const existingLocal = await db.cached_auditorias.toArray();
        if (existingLocal.length === 0 && typeof navigator !== 'undefined' && !navigator.onLine) {
          const local = await seedDefaultAuditorias();
          auditoriasCount = local.length;
        } else {
          auditoriasCount = existingLocal.length;
        }
      }
    } catch (e) {
      console.warn('[Precache] Falha ao baixar auditorias online:', e);
      const existingLocal = await db.cached_auditorias.toArray();
      if (existingLocal.length === 0 && typeof navigator !== 'undefined' && !navigator.onLine) {
        const local = await seedDefaultAuditorias();
        auditoriasCount = local.length;
      } else {
        auditoriasCount = existingLocal.length;
      }
    }

    // 4. Respostas já gravadas
    try {
      const { data: respData, error: rErr } = await supabase
        .from('respostas_auditoria')
        .select('auditoria_id, pergunta_id, conforme, nao_se_aplica, observacoes, evidencia_url, evidencias, evidencia_uploaded_at, updated_at');

      if (!rErr && respData) {
        respostasCount = respData.length;
        const existingLocal = await db.cached_respostas.toArray();
        const existingMap = new Map<string, CachedResposta>();
        existingLocal.forEach(el => existingMap.set(`${el.auditoria_id}-${el.pergunta_id}`, el));

        const [localJournal, pendingEvidenceKeys] = await Promise.all([
          db.sync_journal.toArray(),
          getPendingEvidenceKeys()
        ]);
        const deletedEvidenceKeys = new Set<string>();
        localJournal.forEach(j => {
          if (j.is_explicit_delete || j.evidencia_url === null) {
            deletedEvidenceKeys.add(`${j.auditoria_id}_${normalizePerguntaId(j.pergunta_id)}`);
          }
        });

        const mappedResps: CachedResposta[] = respData.map((r: any) => {
          const canonPergId = normalizePerguntaId(r.pergunta_id);
          const strictKey = `${r.auditoria_id}_${canonPergId}`;
          const localItem = existingMap.get(`${r.auditoria_id}-${r.pergunta_id}`) || existingMap.get(`${r.auditoria_id}-${canonPergId}`);

          let finalEvUrl = r.evidencia_url;
          // Se foi explicitamente deletado localmente, mantém null absoluto (não ressuscita)
          if (deletedEvidenceKeys.has(strictKey)) {
            finalEvUrl = null;
          } else if (!finalEvUrl && localItem?.evidencia_url && pendingEvidenceKeys.has(strictKey)) {
            // Só preserva URL local se ela for uma evidência ativamente pendente de envio!
            finalEvUrl = localItem.evidencia_url;
          }

          const evList = deletedEvidenceKeys.has(strictKey)
            ? []
            : extractEvidenceList({
                evidencias: (r as any).evidencias,
                evidencia_url: finalEvUrl,
                evidencia_uploaded_at: (r as any).evidencia_uploaded_at || localItem?.evidencia_uploaded_at || r.updated_at || null,
                updated_at: r.updated_at
              });

          return {
            auditoria_id: r.auditoria_id,
            pergunta_id: canonPergId,
            conforme: r.conforme,
            nao_se_aplica: !!r.nao_se_aplica,
            observacoes: r.observacoes || '',
            evidencia_url: evList[0]?.url || finalEvUrl,
            evidencias: evList,
            numero_criterio: getCanonicalRtrsQuestion(canonPergId)?.numero_criterio,
            updated_at: r.updated_at,
            evidencia_uploaded_at: finalEvUrl ? ((r as any).evidencia_uploaded_at || localItem?.evidencia_uploaded_at || r.updated_at || null) : null,
            data_envio: finalEvUrl ? ((r as any).evidencia_uploaded_at || localItem?.data_envio || r.updated_at || null) : null
          };
        });

        // Preserva respostas locais pendentes no journal que ainda não constam na nuvem
        localJournal.forEach(j => {
          if (j.auditoria_id && j.pergunta_id) {
            const canonId = normalizePerguntaId(j.pergunta_id);
            const exists = mappedResps.some(m => m.auditoria_id === j.auditoria_id && m.pergunta_id === canonId);
            if (!exists) {
              mappedResps.push({
                auditoria_id: j.auditoria_id,
                pergunta_id: canonId,
                conforme: j.conforme ?? false,
                nao_se_aplica: !!j.nao_se_aplica,
                observacoes: j.observacoes || '',
                evidencia_url: j.is_explicit_delete ? null : (j.evidencia_url || null),
                updated_at: j.updated_at,
                evidencia_uploaded_at: j.updated_at,
                data_envio: j.updated_at
              });
            }
          }
        });

        await bulkSaveRespostas(mappedResps);
      }
    } catch (e) {
      console.warn('[Precache] Falha ao baixar respostas anteriores:', e);
    }

    // 5. Pendências
    try {
      const { data: pendData, error: pErr } = await supabase
        .from('pendencias')
        .select('*');

      if (!pErr && pendData) {
        pendenciasCount = pendData.length;
        const mappedPends: CachedPendencia[] = pendData.map((p: any) => ({
          id: p.id,
          propriedade_id: p.propriedade_id,
          auditoria_id: p.auditoria_id,
          titulo: p.titulo,
          descricao: p.descricao,
          status: p.status,
          prazo: p.prazo,
          gravidade: p.gravidade,
          evidencia_url: p.evidencia_url,
          resolucao_descricao: p.resolucao_descricao,
          motivo_rejeicao: p.motivo_rejeicao,
          criado_por: p.criado_por,
          created_at: p.created_at,
          updated_at: p.updated_at
        }));
        await reconcileCachedPendencias(mappedPends);
      }
    } catch (e) {
      console.warn('[Precache] Falha ao baixar pendências:', e);
    }

    // Gravar metadata de download
    await saveAppMetadata('last_field_prep', {
      timestamp,
      perguntasCount,
      propriedadesCount,
      auditoriasCount,
      respostasCount,
      pendenciasCount,
      user_email: user?.email || 'tecnico'
    });

    console.log(`[Precache] Dados preparados com sucesso! Perguntas: ${perguntasCount}, Auditorias: ${auditoriasCount}, Respostas: ${respostasCount}, Pendências: ${pendenciasCount}`);

    return {
      success: true,
      perguntasCount,
      propriedadesCount,
      auditoriasCount,
      respostasCount,
      pendenciasCount,
      timestamp
    };
  } catch (err: any) {
    console.error('[Precache] Falha na preparação de dados:', err);
    return {
      success: false,
      perguntasCount,
      propriedadesCount,
      auditoriasCount,
      respostasCount,
      pendenciasCount,
      timestamp,
      error: err.message
    };
  }
}

/**
 * Retorna o timestamp e resumo da última preparação offline
 */
export async function getLastFieldPrepInfo(): Promise<{
  timestamp: string | null;
  summary: string | null;
}> {
  const meta = await getAppMetadata('last_field_prep');
  if (!meta || !meta.timestamp) {
    return { timestamp: null, summary: null };
  }
  const date = new Date(meta.timestamp);
  const formattedTime = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const formattedDate = date.toLocaleDateString('pt-BR');
  const summary = `Última atualização: ${formattedDate} às ${formattedTime} (${meta.perguntasCount} critérios, ${meta.auditoriasCount} vistorias)`;

  return {
    timestamp: meta.timestamp,
    summary
  };
}
