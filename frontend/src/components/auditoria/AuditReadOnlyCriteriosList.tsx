import { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Clock,
  Download,
  Eye,
  Image as ImageIcon,
  MinusCircle,
  Search,
} from 'lucide-react';
import { resolvePonderacao, type PanoramaCriterioItem } from './PanoramaScoreRTRS';
import { isPdfEvidence } from '../../lib/evidenceService';

export type CriteriosFilterStatus =
  | 'respondidos'
  | 'nao_conformes'
  | 'conformes'
  | 'na'
  | 'todos';

export interface AuditReadOnlyCriteriosListProps {
  allCriterios: PanoramaCriterioItem[];
  onPreviewEvidence: (urlOrUrls: string | string[], startIndex?: number, title?: string) => void;
  initialFilterStatus?: CriteriosFilterStatus;
}

const PRINCIPIOS_OPTIONS = [
  { id: 'todos', label: 'Todos' },
  { id: '1', label: 'P1 Legislação' },
  { id: '2', label: 'P2 Trabalho' },
  { id: '3', label: 'P3 Comunidade' },
  { id: '4', label: 'P4 Ambiente' },
  { id: '5', label: 'P5 Agrícola' },
];

export default function AuditReadOnlyCriteriosList({
  allCriterios,
  onPreviewEvidence,
  initialFilterStatus = 'respondidos',
}: AuditReadOnlyCriteriosListProps) {
  const [filterPrincipio, setFilterPrincipio] = useState<string>('todos');
  const [filterStatus, setFilterStatus] =
    useState<CriteriosFilterStatus>(initialFilterStatus);
  const [searchText, setSearchText] = useState('');

  const filtered = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    return allCriterios.filter((c) => {
      const isAnswered =
        c.nao_se_aplica === true ||
        (c.conforme !== null && c.conforme !== undefined);
      const isConf = c.conforme === true && !c.nao_se_aplica;
      const isNConf = c.conforme === false && !c.nao_se_aplica;
      const isNA = !!c.nao_se_aplica;

      if (filterStatus === 'respondidos' && !isAnswered) return false;
      if (filterStatus === 'nao_conformes' && !isNConf) return false;
      if (filterStatus === 'conformes' && !isConf) return false;
      if (filterStatus === 'na' && !isNA) return false;

      if (filterPrincipio !== 'todos') {
        const critPrefix = String(c.criterio || '').trim().split('.')[0];
        const secMatch = String(c.secao || '').match(/Princ[ií]pio\s*(\d+)/i)?.[1];
        const pNum = critPrefix || secMatch || '';
        if (pNum !== filterPrincipio) return false;
      }

      if (query) {
        const hay = `${c.criterio || ''} ${c.secao || ''} ${c.enunciado || ''} ${c.observacao || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }

      return true;
    });
  }, [allCriterios, filterPrincipio, filterStatus, searchText]);

  return (
    <div className="space-y-4">
      {/* Barra Compacta de Filtros */}
      <div className="bg-slate-50 p-3 sm:p-4 rounded-2xl border border-slate-200/80 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {PRINCIPIOS_OPTIONS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setFilterPrincipio(p.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-all cursor-pointer ${
                filterPrincipio === p.id
                  ? 'bg-[#1B7547] text-white shadow-2xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'respondidos', label: 'Avaliados' },
                { id: 'nao_conformes', label: 'Não Conformes' },
                { id: 'conformes', label: 'Conformes' },
                { id: 'na', label: 'N/A' },
                { id: 'todos', label: `Todos (${allCriterios.length})` },
              ] as Array<{ id: CriteriosFilterStatus; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilterStatus(opt.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer border ${
                  filterStatus === opt.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Buscar critério ou observação..."
              className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-[#1B7547]"
            />
          </div>
        </div>
      </div>

      {/* Lista de Critérios */}
      {filtered.length === 0 ? (
        <div className="text-center py-12 px-4 bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-slate-500 text-xs font-medium space-y-2">
          <ClipboardList className="w-8 h-8 text-slate-400 mx-auto opacity-60" />
          <p className="font-bold text-slate-700 text-sm">
            Nenhum critério encontrado para este filtro
          </p>
          <p className="text-slate-500 max-w-sm mx-auto">
            Ajuste os filtros acima ou aguarde o preenchimento da vistoria RTRS desta fazenda.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((crit) => {
            const prazo = resolvePonderacao(crit.criterio, crit.ponderacao);
            const isAnswered =
              crit.nao_se_aplica === true ||
              (crit.conforme !== null && crit.conforme !== undefined);
            const isPdf = crit.evidencia ? isPdfEvidence(crit.evidencia) : false;

            return (
              <div
                key={crit.id}
                className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden flex flex-col md:flex-row shadow-2xs hover:shadow-xs transition-shadow"
              >
                <div className="flex-1 p-4 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-black text-white bg-slate-800 px-2 py-0.5 rounded-md">
                      Indicador {crit.criterio}
                    </span>
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                      {crit.secao}
                    </span>
                    <span
                      className={`text-[10px] font-black px-2 py-0.5 rounded border flex items-center gap-1 ${
                        prazo === 'Imediato'
                          ? 'bg-rose-100 text-rose-900 border-rose-200'
                          : prazo === 'Curto Prazo'
                          ? 'bg-amber-100 text-amber-900 border-amber-200'
                          : 'bg-blue-100 text-blue-900 border-blue-200'
                      }`}
                    >
                      <Clock className="w-3 h-3" />
                      <span>
                        {prazo === 'Imediato'
                          ? 'Prazo Imediato (15d)'
                          : prazo === 'Curto Prazo'
                          ? 'Curto Prazo (60d)'
                          : 'Médio Prazo (120d)'}
                      </span>
                    </span>
                    {isAnswered ? (
                      <span
                        className={`inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded border ${
                          crit.nao_se_aplica
                            ? 'bg-slate-100 text-slate-700 border-slate-300'
                            : crit.conforme
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-red-50 text-red-700 border-red-200'
                        }`}
                      >
                        {crit.nao_se_aplica ? (
                          <MinusCircle className="w-3 h-3 text-slate-500" />
                        ) : crit.conforme ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <AlertCircle className="w-3 h-3 text-red-600" />
                        )}
                        <span>
                          {crit.nao_se_aplica
                            ? 'Não se Aplica'
                            : crit.conforme
                            ? 'Conforme'
                            : 'Não Conforme'}
                        </span>
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-50 text-slate-500 border border-slate-200">
                        Não avaliado
                      </span>
                    )}
                  </div>

                  <p className="font-bold text-slate-900 text-xs sm:text-sm leading-snug">
                    {crit.enunciado}
                  </p>

                  {crit.observacao && crit.observacao.trim() && (
                    <p className="text-xs text-slate-600 leading-normal bg-slate-50 px-3 py-2 rounded-xl border border-slate-100">
                      <span className="font-bold text-slate-800">Observação: </span>
                      {crit.observacao}
                    </p>
                  )}
                </div>

                {/* Coluna Direita: Evidência(s) Anexada(s) */}
                <div className="w-full md:w-56 bg-slate-50/80 border-t md:border-t-0 md:border-l border-slate-200 flex flex-col items-center justify-center p-3 gap-2 shrink-0">
                  {(() => {
                    const evUrls =
                      crit.evidencias && crit.evidencias.length > 0
                        ? crit.evidencias
                        : crit.evidencia
                        ? [crit.evidencia]
                        : [];
                    if (evUrls.length === 0) {
                      return (
                        <div className="w-full py-3 border border-dashed border-slate-300 rounded-xl flex flex-col items-center justify-center text-slate-400">
                          <ImageIcon className="w-4 h-4 mb-1" />
                          <span className="text-[11px] font-medium">Sem arquivo</span>
                        </div>
                      );
                    }
                    const primaryUrl = evUrls[0];
                    const hasMultiple = evUrls.length > 1;
                    return (
                      <>
                        {hasMultiple && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200">
                            {evUrls.length} anexos
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onPreviewEvidence(
                              evUrls,
                              0,
                              `Indicador ${crit.criterio} — Evidências`
                            )
                          }
                          className="w-full min-h-[38px] px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-[#1B7547] border border-emerald-300 rounded-xl text-xs font-extrabold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {hasMultiple
                              ? `Ver ${evUrls.length} Evidências`
                              : isPdf
                              ? 'Abrir PDF'
                              : 'Ver Evidência'}
                          </span>
                        </button>
                        <a
                          href={primaryUrl}
                          target="_blank"
                          rel="noreferrer"
                          download
                          className="w-full min-h-[34px] px-3 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-[11px] font-bold transition-all flex items-center justify-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          <span>{hasMultiple ? 'Baixar 1º Anexo' : 'Download'}</span>
                        </a>
                      </>
                    );
                  })()}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
