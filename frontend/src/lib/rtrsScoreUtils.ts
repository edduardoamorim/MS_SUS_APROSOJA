import rtrsQuestionsJson from '../data/rtrs_questions.json';
import { normalizePerguntaId } from '../constants/rtrsMapping';
import { cleanEvidenceUrl, extractEvidenceUrls } from './evidenceService';
import type { PanoramaCriterioItem } from '../components/auditoria/PanoramaScoreRTRS';

export interface CanonicalRtrsQuestion {
  id: string;
  secao: string;
  numero_criterio: string;
  enunciado: string;
  ponderacao: string;
}

export interface ConsolidatedRtrsMetrics {
  total: number;
  respondidos: number;
  conformes: number;
  naoConformes: number;
  naoSeAplica: number;
  aplicaveis: number;
  scorePercent: number;
}

export function compareCriterios(critA: string, critB: string): number {
  const extractParts = (str: string) => {
    if (!str) return [];
    const match = String(str).match(/\d+(?:\.[\da-zA-Z]+)*/);
    const target = match ? match[0] : String(str);
    return target.split('.').map(p => {
      const m = p.match(/^(\d*)([a-zA-Z]*)$/);
      if (m) {
        return { num: m[1] ? parseInt(m[1], 10) : 0, char: m[2] || '' };
      }
      return { num: 0, char: p };
    });
  };

  const partsA = extractParts(critA);
  const partsB = extractParts(critB);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    if (partsA[i] === undefined) return -1;
    if (partsB[i] === undefined) return 1;
    const a = partsA[i];
    const b = partsB[i];
    if (a.num !== b.num) return a.num - b.num;
    if (a.char !== b.char) return a.char.localeCompare(b.char);
  }
  return 0;
}

const CANONICAL_RTRS_CATALOG: CanonicalRtrsQuestion[] = (rtrsQuestionsJson as any[])
  .filter(q => q?.id && q?.numero_criterio)
  .map(q => ({
    id: normalizePerguntaId(q.id),
    secao: String(q.principle || q.secao || 'Geral').trim(),
    numero_criterio: String(q.numero_criterio).trim(),
    enunciado: String(q.enunciado || '').replace(/\s+/g, ' ').trim(),
    ponderacao: String(q.ponderacao || 'Imediata').trim(),
  }))
  .sort((a, b) => compareCriterios(a.numero_criterio, b.numero_criterio));

const CANONICAL_BY_UUID = new Map<string, CanonicalRtrsQuestion>();
const CANONICAL_BY_CRITERIO = new Map<string, CanonicalRtrsQuestion>();

CANONICAL_RTRS_CATALOG.forEach(q => {
  CANONICAL_BY_UUID.set(q.id, q);
  CANONICAL_BY_CRITERIO.set(q.numero_criterio, q);
});

export function getCanonicalRtrsCatalog(): CanonicalRtrsQuestion[] {
  return CANONICAL_RTRS_CATALOG;
}

export function getCanonicalRtrsQuestion(idOrCriterio?: string | null): CanonicalRtrsQuestion | null {
  if (!idOrCriterio) return null;
  const trimmed = String(idOrCriterio).trim();
  const byUuid = CANONICAL_BY_UUID.get(normalizePerguntaId(trimmed));
  if (byUuid) return byUuid;
  return CANONICAL_BY_CRITERIO.get(trimmed.replace(/^rtrs-criterio-/i, '').trim()) || null;
}

function resolveCanonicalQuestionId(row: any): string | null {
  const candidates = [
    row?.pergunta_id,
    row?.perguntas_rtrs?.id,
    row?.perguntas_rtrs?.numero_criterio,
    row?.numero_criterio,
    row?.criterio,
  ];
  for (const cand of candidates) {
    const q = getCanonicalRtrsQuestion(cand);
    if (q) return q.id;
  }
  return null;
}

function isRowAnswered(row: any): boolean {
  if (!row) return false;
  return Boolean(row.nao_se_aplica) || (row.conforme !== null && row.conforme !== undefined);
}

/**
 * Consolida respostas de múltiplas fontes (journal pendente, servidor Supabase, cache local Dexie
 * e auditorias irmãs) projetando sempre sobre o catálogo oficial dos 115 critérios RTRS.
 * Elimina critérios fantasmas (ex.: '1.1', 'N/A', 116º item) e garante cálculo idêntico entre
 * Técnico, Gestor, Produtor e PDF.
 */
export function consolidateAuditCriterios(params: {
  targetAuditId?: string | null;
  serverRows?: any[];
  localRows?: any[];
  pendingJournalRows?: any[];
  remoteQuerySucceeded?: boolean;
  pendingFileUrlsByKey?: Map<string, string>;
}): {
  allCriterios: PanoramaCriterioItem[];
  answeredCriterios: PanoramaCriterioItem[];
  metrics: ConsolidatedRtrsMetrics;
} {
  const {
    targetAuditId,
    serverRows = [],
    localRows = [],
    pendingJournalRows = [],
    remoteQuerySucceeded = false,
    pendingFileUrlsByKey,
  } = params;

  interface CandidateEntry {
    row: any;
    source: 'journal' | 'server' | 'local';
    weight: number;
    updatedMs: number;
  }

  const bestByCanonId = new Map<string, CandidateEntry>();
  const explicitDeletedIds = new Set<string>();
  const serverIds = new Set<string>();

  pendingJournalRows.forEach(r => {
    const canonId = resolveCanonicalQuestionId(r);
    if (canonId && (r?.is_explicit_delete === true || r?.evidencia_url === null)) {
      explicitDeletedIds.add(canonId);
    }
  });

  serverRows.forEach(r => {
    const canonId = resolveCanonicalQuestionId(r);
    if (canonId) serverIds.add(canonId);
  });

  const considerRow = (row: any, source: 'journal' | 'server' | 'local') => {
    const canonId = resolveCanonicalQuestionId(row);
    if (!canonId || !CANONICAL_BY_UUID.has(canonId)) return;

    const isDirect = !targetAuditId || !row?.auditoria_id || row.auditoria_id === targetAuditId;
    let weight = 1;
    if (source === 'journal' && isDirect) weight = 4;
    else if (source === 'server' && isDirect) weight = 3;
    else if (source === 'local' && isDirect) weight = 2;

    const updatedMs = row?.updated_at ? new Date(row.updated_at).getTime() || 0 : 0;
    const existing = bestByCanonId.get(canonId);

    if (!existing) {
      bestByCanonId.set(canonId, { row, source, weight, updatedMs });
      return;
    }

    if (weight > existing.weight) {
      bestByCanonId.set(canonId, { row, source, weight, updatedMs });
    } else if (weight === existing.weight && updatedMs > existing.updatedMs) {
      bestByCanonId.set(canonId, { row, source, weight, updatedMs });
    }
  };

  pendingJournalRows.forEach(r => considerRow(r, 'journal'));
  serverRows.forEach(r => considerRow(r, 'server'));
  localRows.forEach(r => considerRow(r, 'local'));

  const allCriterios: PanoramaCriterioItem[] = [];
  const answeredCriterios: PanoramaCriterioItem[] = [];

  for (const q of CANONICAL_RTRS_CATALOG) {
    const chosen = bestByCanonId.get(q.id);
    const resp = chosen?.row;
    const answered = isRowAnswered(resp);
    const isExplicitDelete = Boolean(resp?.is_explicit_delete) || explicitDeletedIds.has(q.id);

    let resolvedList: string[] = [];
    if (answered && !isExplicitDelete) {
      const baseUrls = extractEvidenceUrls(resp);
      const removedSet = new Set<string>(Array.isArray(resp?.removed_urls) ? resp.removed_urls : []);
      const combined: string[] = [];
      const seen = new Set<string>();

      baseUrls.forEach((u) => {
        if (removedSet.has(u)) return;
        if (!seen.has(u)) {
          seen.add(u);
          combined.push(u);
        }
      });

      if (chosen?.source === 'journal' && Array.isArray(resp?.pending_attachments)) {
        resp.pending_attachments.forEach((pa: any) => {
          let paUrl = cleanEvidenceUrl(pa?.preview_url);
          if ((!paUrl || paUrl.startsWith('blob:')) && pa?.file_blob) {
            try {
              paUrl = cleanEvidenceUrl(URL.createObjectURL(pa.file_blob));
            } catch {}
          }
          if (paUrl && !seen.has(paUrl)) {
            seen.add(paUrl);
            combined.push(paUrl);
          }
        });
      }

      if (chosen?.source === 'journal' && resp?.file_blob && (combined.length === 0 || combined.some((u) => u.startsWith('blob:')))) {
        try {
          const bUrl = cleanEvidenceUrl(URL.createObjectURL(resp.file_blob));
          if (bUrl && !seen.has(bUrl)) {
            seen.add(bUrl);
            combined.unshift(bUrl);
          }
        } catch {}
      }

      if (pendingFileUrlsByKey) {
        const directKey = targetAuditId ? `${targetAuditId}_${q.id}` : '';
        const rowKey = resp?.auditoria_id ? `${resp.auditoria_id}_${q.id}` : '';
        const pendingUrl = cleanEvidenceUrl(
          pendingFileUrlsByKey.get(directKey) || pendingFileUrlsByKey.get(rowKey) || pendingFileUrlsByKey.get(q.id)
        );
        if (pendingUrl && !seen.has(pendingUrl)) {
          seen.add(pendingUrl);
          combined.push(pendingUrl);
        }
      }

      if (remoteQuerySucceeded && chosen?.source === 'local' && !serverIds.has(q.id) && !pendingFileUrlsByKey?.has(q.id)) {
        resolvedList = [];
      } else {
        resolvedList = combined;
      }
    }

    const item: PanoramaCriterioItem = {
      id: q.id,
      secao: resp?.perguntas_rtrs?.secao || q.secao,
      criterio: q.numero_criterio,
      enunciado: resp?.perguntas_rtrs?.enunciado || q.enunciado,
      ponderacao: resp?.perguntas_rtrs?.ponderacao || q.ponderacao,
      conforme: answered ? (resp.nao_se_aplica ? false : Boolean(resp.conforme)) : null,
      nao_se_aplica: answered ? Boolean(resp.nao_se_aplica) : false,
      observacao: answered ? (resp.observacoes ?? resp.observacao ?? '') : '',
      evidencia: resolvedList[0] ?? null,
      evidencias: resolvedList,
    };

    allCriterios.push(item);
    if (answered) {
      answeredCriterios.push(item);
    }
  }

  const conformes = answeredCriterios.filter(c => c.conforme === true && !c.nao_se_aplica).length;
  const naoConformes = answeredCriterios.filter(c => c.conforme === false && !c.nao_se_aplica).length;
  const naoSeAplica = answeredCriterios.filter(c => !!c.nao_se_aplica).length;
  const aplicaveis = conformes + naoConformes;
  const respondidos = answeredCriterios.length;
  const scorePercent =
    aplicaveis > 0
      ? Math.round((conformes / aplicaveis) * 100)
      : respondidos > 0 && naoSeAplica === respondidos
      ? 100
      : 0;

  return {
    allCriterios,
    answeredCriterios,
    metrics: {
      total: CANONICAL_RTRS_CATALOG.length,
      respondidos,
      conformes,
      naoConformes,
      naoSeAplica,
      aplicaveis,
      scorePercent,
    },
  };
}

/**
 * Calcula o score RTRS por auditoria_id usando estritamente os 115 critérios canônicos deduplicados.
 */
export function computeScoresByAuditMap(
  rows: any[]
): Map<string, { respondidos: number; aplicaveis: number; conformes: number; naoConformes: number; score: number }> {
  const byAudit = new Map<string, Map<string, any>>();

  for (const row of rows || []) {
    if (!row?.auditoria_id) continue;
    const canonId = resolveCanonicalQuestionId(row);
    if (!canonId || !CANONICAL_BY_UUID.has(canonId)) continue;

    let auditMap = byAudit.get(row.auditoria_id);
    if (!auditMap) {
      auditMap = new Map<string, any>();
      byAudit.set(row.auditoria_id, auditMap);
    }

    const existing = auditMap.get(canonId);
    if (!existing) {
      auditMap.set(canonId, row);
    } else {
      const exMs = existing.updated_at ? new Date(existing.updated_at).getTime() || 0 : 0;
      const curMs = row.updated_at ? new Date(row.updated_at).getTime() || 0 : 0;
      if (curMs > exMs) {
        auditMap.set(canonId, row);
      }
    }
  }

  const result = new Map<
    string,
    { respondidos: number; aplicaveis: number; conformes: number; naoConformes: number; score: number }
  >();

  byAudit.forEach((auditMap, auditId) => {
    let respondidos = 0;
    let conformes = 0;
    let naoConformes = 0;
    let naoSeAplica = 0;

    auditMap.forEach(r => {
      if (!isRowAnswered(r)) return;
      respondidos += 1;
      if (r.nao_se_aplica) {
        naoSeAplica += 1;
      } else if (r.conforme) {
        conformes += 1;
      } else {
        naoConformes += 1;
      }
    });

    const aplicaveis = conformes + naoConformes;
    const score =
      aplicaveis > 0
        ? Math.round((conformes / aplicaveis) * 100)
        : respondidos > 0 && naoSeAplica === respondidos
        ? 100
        : 0;

    result.set(auditId, { respondidos, aplicaveis, conformes, naoConformes, score });
  });

  return result;
}
