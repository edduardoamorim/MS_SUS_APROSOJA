import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  MapPin,
  Plus,
  RotateCw,
  Search,
  ShieldCheck,
  Table2,
  Trash2,
} from 'lucide-react';
import Modal from '../ui/Modal';
import ConfirmAction from '../ui/ConfirmAction';
import EvidencePreviewModal from '../ui/EvidencePreviewModal';
import { useToast } from '../../context/ToastContext';
import {
  cleanEvidenceUrl,
  isPdfEvidence,
  MAX_UPLOAD_FILE_SIZE_BYTES,
  MAX_UPLOAD_FILE_SIZE_MB,
  getFileTooLargeMessage,
} from '../../lib/evidenceService';
import { formatUltimaAlteracao } from '../../lib/dateUtils';
import { normalizeDocumentCategory } from '../../services/documentsService';

export interface DocumentExplorerItem {
  id: string;
  nome: string;
  categoria: string;
  propriedade_id?: string | null;
  fazendaNome: string;
  produtorNome?: string;
  arquivo_url?: string | null;
  arquivos_urls?: string[];
  origem: string;
  data: string;
  podeDeletar?: boolean;
  isLocalPending?: boolean;
  hasError?: boolean;
}

export interface DocumentsExplorerProps {
  role: 'gestor' | 'tecnico' | 'produtor';
  badgeLabel?: string;
  title?: string;
  subtitle?: string;
  documentos: DocumentExplorerItem[];
  propriedades: Array<{ id: string; nome_fazenda: string; nome_produtor?: string }>;
  loading?: boolean;
  initialSelectedPropId?: string;
  deduplicateLatestByCriterion?: boolean;
  isOnline?: boolean;
  isSyncing?: boolean;
  isRetryingSync?: boolean;
  onRetrySync?: () => void;
  uploadButtonLabel?: string;
  onUploadDocument?: (payload: {
    nome: string;
    categoria: string;
    propriedade_id: string;
    file: File;
  }) => Promise<void>;
  onDeleteDocument?: (docId: string) => Promise<void>;
}

const PRINCIPIOS_RTRS = [
  { num: 1, nome: 'Princípio 1: Cumprimento da Legislação e Boas Práticas Empresariais' },
  { num: 2, nome: 'Princípio 2: Condições de Trabalho Fisiológicas e Humanas' },
  { num: 3, nome: 'Princípio 3: Relações Comunitárias e Sociais' },
  { num: 4, nome: 'Princípio 4: Meio Ambiente e Biodiversidade' },
  { num: 5, nome: 'Princípio 5: Boas Práticas Agrícolas e Produção' },
];

function extractPrincipioNum(nome?: string): number | null {
  const str = String(nome || '');
  const critMatch = str.match(/(?:Crit[eé]rio\s*)?([1-5])\.\d+/i);
  if (critMatch) return Number(critMatch[1]);
  const princMatch = str.match(/Princ[ií]pio\s*([1-5])/i);
  if (princMatch) return Number(princMatch[1]);
  return null;
}

function getCategoryBadgeClass(categoria: string): string {
  const norm = normalizeDocumentCategory(categoria);
  if (norm === 'CAR') return 'bg-indigo-50 border-indigo-200 text-indigo-700';
  if (norm === 'LAU') return 'bg-blue-50 border-blue-200 text-blue-700';
  if (norm === 'EPI') return 'bg-amber-50 border-amber-200 text-amber-700';
  if (norm === 'Checklist RTRS') return 'bg-emerald-50 border-emerald-200 text-emerald-700';
  if (norm === 'Regularização') return 'bg-purple-50 border-purple-200 text-purple-700';
  return 'bg-slate-100 border-slate-200 text-slate-700';
}

export default function DocumentsExplorer({
  role,
  badgeLabel = 'Repositório Digital MS',
  title = 'Histórico de Documentação & Evidências',
  subtitle = 'Central de controle de laudos, licenças, CAR, fotos e comprovantes de conformidade RTRS.',
  documentos,
  propriedades,
  loading = false,
  initialSelectedPropId = '',
  deduplicateLatestByCriterion = false,
  isOnline = true,
  isSyncing = false,
  isRetryingSync = false,
  onRetrySync,
  uploadButtonLabel = 'Arquivar Novo Documento',
  onUploadDocument,
  onDeleteDocument,
}: DocumentsExplorerProps) {
  const { warning } = useToast();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPropId, setSelectedPropId] = useState(initialSelectedPropId);
  const [selectedCategoria, setSelectedCategoria] = useState('');
  const [viewMode, setViewMode] = useState<'auto' | 'cards' | 'table' | 'principios'>(
    role === 'produtor' ? 'principios' : 'auto'
  );

  const [previewGallery, setPreviewGallery] = useState<{ urls: string[]; index: number; title?: string } | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [newDocData, setNewDocData] = useState({
    nome: '',
    categoria: 'CAR',
    propriedade_id: initialSelectedPropId || '',
    files: [] as File[],
  });

  // Lista única de fazendas para o seletor
  const farmOptions = useMemo(() => {
    const map = new Map<string, { id: string; nome: string; produtor?: string }>();
    propriedades.forEach((p) => {
      if (p.id && p.nome_fazenda) {
        map.set(String(p.id), {
          id: String(p.id),
          nome: p.nome_fazenda,
          produtor: p.nome_produtor,
        });
      }
    });
    documentos.forEach((d) => {
      if (
        d.propriedade_id &&
        d.fazendaNome &&
        d.fazendaNome !== 'Fazenda' &&
        d.fazendaNome !== 'Geral' &&
        !map.has(String(d.propriedade_id))
      ) {
        map.set(String(d.propriedade_id), {
          id: String(d.propriedade_id),
          nome: d.fazendaNome,
          produtor: d.produtorNome,
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.nome.localeCompare(b.nome));
  }, [propriedades, documentos]);

  const docsFiltrados = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documentos.filter((doc) => {
      const matchSearch =
        q === '' ||
        doc.nome.toLowerCase().includes(q) ||
        doc.fazendaNome.toLowerCase().includes(q) ||
        (doc.produtorNome || '').toLowerCase().includes(q) ||
        (doc.origem || '').toLowerCase().includes(q);
      const matchProp =
        selectedPropId === '' || String(doc.propriedade_id) === String(selectedPropId);
      const matchCat =
        selectedCategoria === '' || normalizeDocumentCategory(doc.categoria) === normalizeDocumentCategory(selectedCategoria);
      return matchSearch && matchProp && matchCat;
    });
  }, [documentos, searchQuery, selectedPropId, selectedCategoria]);

  const handleOpenPreview = (docOrUrl?: DocumentExplorerItem | string | null, startIndex = 0) => {
    if (!docOrUrl) {
      warning('Este registro não possui arquivo de evidência anexado.');
      return;
    }
    if (typeof docOrUrl === 'string') {
      const clean = cleanEvidenceUrl(docOrUrl);
      if (!clean) {
        warning('Este registro não possui arquivo de evidência anexado.');
        return;
      }
      setPreviewGallery({ urls: [clean], index: 0 });
      return;
    }
    const rawList =
      docOrUrl.arquivos_urls && docOrUrl.arquivos_urls.length > 0
        ? docOrUrl.arquivos_urls
        : docOrUrl.arquivo_url
        ? [docOrUrl.arquivo_url]
        : [];
    const cleanList = rawList
      .map((u) => cleanEvidenceUrl(u))
      .filter((u): u is string => Boolean(u));
    if (cleanList.length === 0) {
      warning('Este registro não possui arquivo de evidência anexado.');
      return;
    }
    setPreviewGallery({
      urls: cleanList,
      index: Math.max(0, Math.min(startIndex, cleanList.length - 1)),
      title: docOrUrl.nome,
    });
  };

  const handleOpenUploadModal = () => {
    if (propriedades.length === 0) {
      warning('É necessário possuir pelo menos uma propriedade cadastrada para arquivar documentos.');
      return;
    }
    setNewDocData({
      nome: '',
      categoria: 'CAR',
      propriedade_id: selectedPropId || propriedades[0]?.id || '',
      files: [],
    });
    setShowUploadModal(true);
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUploadDocument) return;
    if (!newDocData.nome.trim() || !newDocData.propriedade_id || newDocData.files.length === 0) {
      warning('Preencha o nome do documento, selecione a propriedade e ao menos um arquivo.');
      return;
    }
    const oversizedFile = newDocData.files.find((f) => f.size > MAX_UPLOAD_FILE_SIZE_BYTES);
    if (oversizedFile) {
      warning(getFileTooLargeMessage(oversizedFile.name, oversizedFile.size));
      return;
    }
    setUploadingFile(true);
    try {
      const baseName = newDocData.nome.trim();
      const total = newDocData.files.length;
      for (let i = 0; i < total; i++) {
        const f = newDocData.files[i];
        const docName = total === 1 ? baseName : `${baseName} (${i + 1}/${total})`;
        await onUploadDocument({
          nome: docName,
          categoria: newDocData.categoria,
          propriedade_id: newDocData.propriedade_id,
          file: f,
        });
      }
      setShowUploadModal(false);
      setNewDocData({ nome: '', categoria: 'CAR', propriedade_id: '', files: [] });
    } finally {
      setUploadingFile(false);
    }
  };

  const renderSyncBadge = (doc: DocumentExplorerItem) => {
    if (doc.hasError) {
      return (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-50 text-rose-800 border border-rose-300">
            <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
            <span>Falha no envio</span>
          </span>
          {onRetrySync && (
            <button
              type="button"
              onClick={onRetrySync}
              disabled={isRetryingSync || isSyncing}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-rose-100 hover:bg-rose-200 text-rose-900 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RotateCw className={`w-2.5 h-2.5 ${isRetryingSync || isSyncing ? 'animate-spin' : ''}`} />
              <span>Tentar novamente</span>
            </button>
          )}
        </div>
      );
    }
    if (doc.isLocalPending) {
      return (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300 shrink-0">
            <Clock className="w-3 h-3 text-amber-700 animate-pulse shrink-0" />
            <span>Pendente no Aparelho</span>
          </span>
          {isOnline && onRetrySync && (
            <button
              type="button"
              onClick={onRetrySync}
              disabled={isRetryingSync || isSyncing}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-amber-200/80 hover:bg-amber-300 text-amber-950 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RotateCw className={`w-2.5 h-2.5 ${isRetryingSync || isSyncing ? 'animate-spin' : ''}`} />
              <span>Enviar</span>
            </button>
          )}
        </div>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200/80 shrink-0">
        <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
        <span>{role === 'produtor' ? 'Versão Vigente' : 'Sincronizado'}</span>
      </span>
    );
  };

  return (
    <div className="space-y-6 animate-fade-in-up">
      {/* Cabeçalho Institucional Único */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 sm:p-6 rounded-3xl border border-slate-200/80 shadow-xs">
        <div>
          <div className="inline-flex items-center gap-2 bg-[#1B7547]/10 text-[#1B7547] px-3 py-1 rounded-full text-xs font-extrabold uppercase tracking-wider mb-2">
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{badgeLabel}</span>
          </div>
          <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
            {title}
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-1 font-medium">
            {subtitle}
          </p>
        </div>

        {onUploadDocument && (
          <button
            type="button"
            onClick={handleOpenUploadModal}
            className="group relative flex items-center justify-center gap-2 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white px-5 py-3 rounded-2xl font-extrabold text-xs transition-all duration-300 shadow-md shadow-[#1B7547]/20 hover:shadow-xl active:scale-95 cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4 transition-transform group-hover:rotate-90 duration-300" />
            <span>{uploadButtonLabel}</span>
          </button>
        )}
      </div>

      {/* Cards de Indicadores Rápidos */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white p-4 sm:p-5 rounded-3xl border border-slate-200/80 shadow-xs flex items-center gap-3.5">
          <div className="p-3 bg-[#1B7547]/10 text-[#1B7547] rounded-2xl shrink-0">
            <FolderOpen className="w-5 h-5" />
          </div>
          <div>
            {loading && documentos.length === 0 ? (
              <div className="h-7 w-12 rounded-lg bg-slate-200 animate-pulse mb-1" />
            ) : (
              <div className="text-xl sm:text-2xl font-extrabold text-slate-900">{documentos.length}</div>
            )}
            <div className="text-[11px] text-slate-500 font-extrabold uppercase tracking-wider">Total de Arquivos</div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-3xl border border-slate-200/80 shadow-xs flex items-center gap-3.5">
          <div className="p-3 bg-blue-50 text-blue-700 rounded-2xl shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            {loading && documentos.length === 0 ? (
              <div className="h-7 w-12 rounded-lg bg-slate-200 animate-pulse mb-1" />
            ) : (
              <div className="text-xl sm:text-2xl font-extrabold text-slate-900">
                {documentos.filter((d) => normalizeDocumentCategory(d.categoria) === 'Checklist RTRS').length}
              </div>
            )}
            <div className="text-[11px] text-slate-500 font-bold uppercase tracking-wider">Evidências RTRS</div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-3xl border border-slate-200/80 shadow-xs flex items-center gap-3.5">
          <div className="p-3 bg-purple-50 text-purple-700 rounded-2xl shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div>
            {loading && documentos.length === 0 ? (
              <div className="h-7 w-12 rounded-lg bg-slate-200 animate-pulse mb-1" />
            ) : (
              <div className="text-xl sm:text-2xl font-extrabold text-slate-900">
                {documentos.filter((d) => normalizeDocumentCategory(d.categoria) === 'Regularização').length}
              </div>
            )}
            <div className="text-[11px] text-slate-500 font-bold uppercase tracking-wider">Regularizações</div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-3xl border border-slate-200/80 shadow-xs flex items-center gap-3.5">
          <div className="p-3 bg-amber-50 text-amber-700 rounded-2xl shrink-0">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            {loading && documentos.length === 0 ? (
              <div className="h-7 w-12 rounded-lg bg-slate-200 animate-pulse mb-1" />
            ) : (
              <div className="text-xl sm:text-2xl font-extrabold text-slate-900">
                {documentos.filter((d) => ['CAR', 'LAU', 'EPI', 'Contrato', 'Outros'].includes(normalizeDocumentCategory(d.categoria))).length}
              </div>
            )}
            <div className="text-[11px] text-slate-500 font-bold uppercase tracking-wider">Docs Gerais</div>
          </div>
        </div>
      </div>

      {/* Barra de Filtros & Seletor de Modo */}
      <div className="bg-white p-4 rounded-3xl border border-slate-200/80 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3 shadow-xs">
        <div className="relative w-full lg:w-72">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Buscar documento, critério ou fazenda..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-2xl text-xs font-medium focus:outline-none focus:ring-4 focus:ring-[#1B7547]/15 focus:border-[#1B7547] shadow-2xs transition-all"
          />
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center w-full lg:w-auto flex-wrap">
          <select
            value={selectedPropId}
            onChange={(e) => setSelectedPropId(e.target.value)}
            className="w-full sm:w-auto px-3.5 py-2.5 bg-white border border-slate-200 rounded-2xl text-xs font-extrabold text-slate-800 outline-none cursor-pointer focus:ring-4 focus:ring-[#1B7547]/15 focus:border-[#1B7547]"
          >
            <option value="">Todas as Fazendas</option>
            {farmOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.nome}
              </option>
            ))}
          </select>

          <select
            value={selectedCategoria}
            onChange={(e) => setSelectedCategoria(e.target.value)}
            className="w-full sm:w-auto px-3.5 py-2.5 bg-white border border-slate-200 rounded-2xl text-xs font-extrabold text-slate-800 outline-none cursor-pointer focus:ring-4 focus:ring-[#1B7547]/15 focus:border-[#1B7547]"
          >
            <option value="">Todas as Categorias</option>
            <option value="CAR">CAR</option>
            <option value="LAU">Licença Ambiental (LAU)</option>
            <option value="EPI">Comprovante de EPI</option>
            <option value="Contrato">Contratos</option>
            <option value="Checklist RTRS">Checklist RTRS</option>
            <option value="Regularização">Regularização</option>
            <option value="Outros">Outros</option>
          </select>

          <div className="flex items-center bg-slate-100 p-1 rounded-2xl border border-slate-200/80 shrink-0 overflow-x-auto">
            {(
              [
                { id: 'auto', label: 'Auto', icon: null },
                { id: 'cards', label: 'Cards', icon: LayoutGrid },
                { id: 'table', label: 'Tabela', icon: Table2 },
                { id: 'principios', label: 'Princípios', icon: Layers },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setViewMode(opt.id)}
                  className={`flex-1 sm:flex-initial px-2.5 py-1.5 rounded-xl text-xs font-extrabold transition-all flex items-center justify-center gap-1 cursor-pointer ${
                    viewMode === opt.id
                      ? 'bg-[#1B7547] text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Área Principal */}
      {loading && documentos.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className={viewMode === 'cards' ? 'block' : viewMode === 'table' ? 'hidden' : 'block md:hidden'}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 p-3.5 sm:p-4">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={`sk-card-${idx}`}
                  className="rounded-2xl p-4 border border-slate-200 bg-white flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-5 w-24 rounded-full bg-slate-200 animate-pulse" />
                      <div className="h-5 w-16 rounded-full bg-slate-200 animate-pulse" />
                    </div>
                    <div className="h-4 w-4/5 rounded-lg bg-slate-200 animate-pulse" />
                    <div className="h-3.5 w-1/2 rounded-lg bg-slate-100 animate-pulse" />
                    <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                      <div className="h-3 w-20 rounded bg-slate-100 animate-pulse" />
                      <div className="h-3 w-24 rounded bg-slate-100 animate-pulse" />
                    </div>
                  </div>
                  <div className="h-10 w-full rounded-xl bg-slate-100 animate-pulse" />
                </div>
              ))}
            </div>
          </div>

          <div className={viewMode === 'table' ? 'block' : viewMode === 'cards' ? 'hidden' : 'hidden md:block'}>
            <div className="overflow-x-auto p-2">
              <table className="w-full text-left text-xs font-medium">
                <thead className="bg-slate-50 border-b border-slate-100 text-slate-500 font-extrabold text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3.5 min-w-[260px] max-w-[440px]">Documento / Critério</th>
                    <th className="px-5 py-3.5">Propriedade</th>
                    <th className="px-5 py-3.5 whitespace-nowrap">Categoria</th>
                    <th className="px-5 py-3.5">Origem</th>
                    <th className="px-5 py-3.5 whitespace-nowrap">Data Envio</th>
                    <th className="px-5 py-3.5 text-center whitespace-nowrap">Arquivo</th>
                    {onDeleteDocument && <th className="px-5 py-3.5 text-right whitespace-nowrap">Ação</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {Array.from({ length: 5 }).map((_, idx) => (
                    <tr key={`sk-row-${idx}`}>
                      <td className="px-5 py-3.5 min-w-[260px] max-w-[440px]">
                        <div className="space-y-1.5">
                          <div className="h-4 w-3/4 rounded-lg bg-slate-200 animate-pulse" />
                          <div className="h-4 w-24 rounded-full bg-slate-100 animate-pulse" />
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="h-4 w-28 rounded-lg bg-slate-200 animate-pulse" />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <div className="h-5 w-20 rounded-full bg-slate-200 animate-pulse" />
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="h-4 w-24 rounded-lg bg-slate-100 animate-pulse" />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <div className="h-4 w-28 rounded-lg bg-slate-100 animate-pulse" />
                      </td>
                      <td className="px-5 py-3.5 text-center whitespace-nowrap">
                        <div className="h-8 w-24 mx-auto rounded-xl bg-slate-200 animate-pulse" />
                      </td>
                      {onDeleteDocument && (
                        <td className="px-5 py-3.5 text-right whitespace-nowrap">
                          <div className="h-7 w-16 ml-auto rounded-lg bg-slate-100 animate-pulse" />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : docsFiltrados.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200/80 py-14 text-center text-slate-400 font-medium">
          <FolderOpen className="w-9 h-9 mx-auto mb-2 text-slate-300" />
          <p className="font-extrabold text-sm text-slate-700">Nenhum documento encontrado</p>
          <p className="text-xs text-slate-400 mt-1">
            {documentos.length === 0
              ? 'Anexe documentos ou evidências no questionário RTRS para visualizá-los aqui.'
              : 'Nenhum resultado corresponde aos filtros selecionados.'}
          </p>
        </div>
      ) : viewMode === 'principios' ? (
        <div className="space-y-6">
          {/* Bloco 1: Documentos Gerais */}
          <div className="bg-white p-4 sm:p-6 rounded-3xl border border-slate-200/80 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-100 pb-3 gap-2">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
                <FileText className="w-5 h-5 text-[#1B7547] shrink-0" />
                <span>Documentos Gerais da Fazenda</span>
              </h3>
              <span className="text-xs font-bold text-slate-500 bg-slate-100 px-3 py-1 rounded-full w-fit">
                CAR, LAU, EPI e Contratos
              </span>
            </div>

            {(() => {
              const rawGen = docsFiltrados.filter(
                (d) =>
                  ['CAR', 'LAU', 'EPI', 'Contrato', 'Outros', 'Armazenamento Geral'].includes(normalizeDocumentCategory(d.categoria)) ||
                  d.origem === 'Armazenamento Geral'
              );
              const genList = deduplicateLatestByCriterion
                ? Array.from(
                    rawGen
                      .reduce((acc, d) => {
                        const k = `${d.propriedade_id}_${d.categoria}_${d.nome}`;
                        const ex = acc.get(k);
                        if (!ex || new Date(d.data).getTime() > new Date(ex.data).getTime()) {
                          acc.set(k, d);
                        }
                        return acc;
                      }, new Map<string, DocumentExplorerItem>())
                      .values()
                  )
                : rawGen;

              if (genList.length === 0) {
                return (
                  <div className="py-6 text-center text-slate-400 text-xs font-medium">
                    Nenhum documento geral anexado ainda.
                  </div>
                );
              }

              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {genList.map((doc) => {
                    const isPdf = !!doc.arquivo_url && isPdfEvidence(doc.arquivo_url);
                    return (
                      <div
                        key={`gen-${doc.id}`}
                        className="p-4 bg-slate-50/70 rounded-2xl border border-slate-200 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full border ${getCategoryBadgeClass(doc.categoria)}`}
                            >
                              {normalizeDocumentCategory(doc.categoria)}
                            </span>
                            {renderSyncBadge(doc)}
                          </div>
                          <h4 className="text-xs sm:text-sm font-extrabold text-slate-900 break-words">
                            {doc.nome}
                          </h4>
                          <p className="text-[11px] text-slate-500 font-medium flex items-center gap-1.5">
                            <MapPin className="w-3.5 h-3.5 text-[#1B7547] shrink-0" />
                            <span>{doc.fazendaNome}</span>
                            <span>•</span>
                            <span>{new Date(doc.data).toLocaleDateString('pt-BR')}</span>
                          </p>
                        </div>

                        <div className="flex items-center gap-2 pt-2 border-t border-slate-200/70">
                          <button
                            type="button"
                            onClick={() => handleOpenPreview(doc.arquivo_url)}
                            className="flex-1 min-h-[38px] px-3 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-[#1B7547] rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            {isPdf ? <FileText className="w-3.5 h-3.5" /> : <ImageIcon className="w-3.5 h-3.5" />}
                            <span>{isPdf ? 'Abrir PDF' : 'Ver Imagem'}</span>
                          </button>
                          {doc.podeDeletar && onDeleteDocument && (
                            <button
                              type="button"
                              onClick={() => setDeleteConfirmId(doc.id)}
                              className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl border border-slate-200 cursor-pointer"
                              title="Excluir documento"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          {/* Bloco 2: Evidências Organizadas pelos 5 Princípios RTRS */}
          <div className="space-y-4">
            {PRINCIPIOS_RTRS.map((principio) => {
              const rawPrincipioDocs = docsFiltrados.filter((doc) => {
                const pExtracted = extractPrincipioNum(doc.nome);
                return (
                  doc.nome.includes(`Princípio ${principio.num}`) ||
                  pExtracted === principio.num ||
                  (principio.num === 1 &&
                    normalizeDocumentCategory(doc.categoria) === 'Checklist RTRS' &&
                    !doc.nome.includes('Princípio') &&
                    !pExtracted)
                );
              });

              const principioDocs = deduplicateLatestByCriterion
                ? Array.from(
                    rawPrincipioDocs
                      .reduce((acc, doc) => {
                        const key = `${doc.propriedade_id || 'geral'}::${doc.nome}`;
                        const existing = acc.get(key);
                        if (!existing || new Date(doc.data).getTime() > new Date(existing.data).getTime()) {
                          acc.set(key, doc);
                        }
                        return acc;
                      }, new Map<string, DocumentExplorerItem>())
                      .values()
                  )
                : rawPrincipioDocs;

              return (
                <div
                  key={principio.num}
                  className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden"
                >
                  <div className="bg-slate-50 px-4 sm:px-6 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-[#1B7547] text-white flex items-center justify-center text-[10px] shrink-0">
                        {principio.num}
                      </span>
                      <span className="truncate">{principio.nome}</span>
                    </span>
                    <span className="text-xs font-bold text-slate-500 bg-white px-2.5 py-0.5 rounded-full border border-slate-200 w-fit shrink-0">
                      {principioDocs.length} critério(s) com evidência
                    </span>
                  </div>

                  <div className="p-4">
                    {principioDocs.length === 0 ? (
                      <div className="py-4 text-center text-slate-400 text-xs font-medium">
                        Nenhuma evidência anexada para os critérios deste princípio ainda.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {principioDocs.map((doc) => {
                          const isPdf = !!doc.arquivo_url && isPdfEvidence(doc.arquivo_url);
                          return (
                            <div
                              key={`princ-${principio.num}-${doc.id}`}
                              className="p-3.5 bg-slate-50/70 rounded-2xl border border-slate-200 flex flex-col justify-between gap-2.5"
                            >
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  {renderSyncBadge(doc)}
                                  <span className="text-[10px] text-slate-400 font-bold">
                                    {new Date(doc.data).toLocaleDateString('pt-BR')}
                                  </span>
                                </div>
                                <h4 className="text-xs font-extrabold text-slate-900 leading-snug">
                                  {doc.nome}
                                </h4>
                                <p className="text-[11px] text-slate-500">
                                  {doc.origem} • {doc.fazendaNome}
                                </p>
                              </div>

                              <button
                                type="button"
                                onClick={() => handleOpenPreview(doc)}
                                className="w-full min-h-[38px] bg-white border border-emerald-300 hover:bg-emerald-50 text-[#1B7547] rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
                              >
                                {isPdf ? <FileText className="w-3.5 h-3.5" /> : <ImageIcon className="w-3.5 h-3.5" />}
                                <span>
                                  {(doc.arquivos_urls?.length || 0) > 1
                                    ? `Ver ${doc.arquivos_urls!.length} Anexos`
                                    : isPdf
                                    ? 'Abrir PDF'
                                    : 'Ver Evidência'}
                                </span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
          {/* Modo Cards */}
          {(viewMode === 'cards' || viewMode === 'auto') && (
            <div className={viewMode === 'cards' ? 'block' : 'block md:hidden'}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 p-3.5 sm:p-4">
                {docsFiltrados.map((doc) => {
                  const isPdf = !!doc.arquivo_url && isPdfEvidence(doc.arquivo_url);
                  const dateInfo = formatUltimaAlteracao(doc.data);
                  return (
                    <div
                      key={`card-${doc.id}-${doc.propriedade_id || 'x'}`}
                      className="rounded-2xl p-4 shadow-2xs border border-slate-200 bg-white flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          {renderSyncBadge(doc)}
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${getCategoryBadgeClass(doc.categoria)}`}
                          >
                            {doc.categoria}
                          </span>
                        </div>
                        <h3 className="text-sm font-extrabold text-slate-900 leading-snug break-words flex flex-wrap items-center gap-1.5">
                          <span>{doc.nome}</span>
                          {(doc.arquivos_urls?.length || 0) > 1 && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200">
                              {doc.arquivos_urls!.length} anexos
                            </span>
                          )}
                        </h3>
                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                          <Building2 className="w-3.5 h-3.5 text-[#1B7547] shrink-0" />
                          <span className="truncate">{doc.fazendaNome}</span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-500 font-medium gap-2 pt-2 border-t border-slate-100">
                          <span>{doc.origem}</span>
                          <span>
                            {dateInfo.fullDate} às {dateInfo.timeStr}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleOpenPreview(doc)}
                          className="flex-1 min-h-[42px] py-2 px-4 bg-emerald-50 hover:bg-emerald-100 text-[#1B7547] border border-emerald-200/80 rounded-xl font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer"
                        >
                          {isPdf ? <FileText className="w-4 h-4 shrink-0" /> : <ImageIcon className="w-4 h-4 shrink-0" />}
                          <span>
                            {(doc.arquivos_urls?.length || 0) > 1
                              ? `Ver ${doc.arquivos_urls!.length} Anexos`
                              : isPdf
                              ? 'Abrir PDF'
                              : 'Ver Imagem'}
                          </span>
                        </button>
                        {doc.podeDeletar && onDeleteDocument && (
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmId(doc.id)}
                            className="p-2.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl border border-slate-200 cursor-pointer"
                            title="Excluir documento"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Modo Tabela */}
          {(viewMode === 'table' || viewMode === 'auto') && (
            <div className={viewMode === 'table' ? 'block' : 'hidden md:block'}>
              {viewMode === 'table' && (
                <div className="md:hidden px-4 py-2 bg-slate-50 border-b border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
                  <span>Deslize horizontalmente para ver todas as colunas</span>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                </div>
              )}
              <div className="overflow-x-auto p-2">
                <table className="w-full text-left text-xs font-medium">
                  <thead className="bg-slate-50 border-b border-slate-100 text-slate-500 font-extrabold text-[10px] uppercase tracking-wider">
                    <tr>
                      <th className="px-5 py-3.5 min-w-[260px] max-w-[440px]">Documento / Critério</th>
                      <th className="px-5 py-3.5">Propriedade</th>
                      <th className="px-5 py-3.5 whitespace-nowrap">Categoria</th>
                      <th className="px-5 py-3.5">Origem</th>
                      <th className="px-5 py-3.5 whitespace-nowrap">Data Envio</th>
                      <th className="px-5 py-3.5 text-center whitespace-nowrap">Arquivo</th>
                      {onDeleteDocument && <th className="px-5 py-3.5 text-right whitespace-nowrap">Ação</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {docsFiltrados.map((doc) => {
                      const isPdf = !!doc.arquivo_url && isPdfEvidence(doc.arquivo_url);
                      const dateInfo = formatUltimaAlteracao(doc.data);
                      return (
                        <tr key={doc.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-5 py-3.5 text-slate-900 font-extrabold min-w-[260px] max-w-[440px]">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span>{doc.nome}</span>
                                {(doc.arquivos_urls?.length || 0) > 1 && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0">
                                    {doc.arquivos_urls!.length} anexos
                                  </span>
                                )}
                              </div>
                              {renderSyncBadge(doc)}
                            </div>
                          </td>
                          <td className="px-5 py-3.5 text-slate-700 font-bold">{doc.fazendaNome}</td>
                          <td className="px-5 py-3.5 whitespace-nowrap">
                            <span
                              className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase border ${getCategoryBadgeClass(doc.categoria)}`}
                            >
                              {doc.categoria}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-slate-500">{doc.origem}</td>
                          <td className="px-5 py-3.5 text-slate-700 font-bold whitespace-nowrap">
                            {dateInfo.fullDate} às {dateInfo.timeStr}
                          </td>
                          <td className="px-5 py-3.5 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleOpenPreview(doc)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1B7547]/10 hover:bg-[#1B7547]/20 text-[#1B7547] rounded-xl text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap shrink-0"
                            >
                              {isPdf ? <FileText className="w-3.5 h-3.5 shrink-0" /> : <ImageIcon className="w-3.5 h-3.5 shrink-0" />}
                              <span>
                                {(doc.arquivos_urls?.length || 0) > 1
                                  ? `Ver ${doc.arquivos_urls!.length} Anexos`
                                  : isPdf
                                  ? 'Abrir PDF'
                                  : 'Ver Imagem'}
                              </span>
                            </button>
                          </td>
                          {onDeleteDocument && (
                            <td className="px-5 py-3.5 text-right whitespace-nowrap">
                              {doc.podeDeletar ? (
                                <button
                                  type="button"
                                  onClick={() => setDeleteConfirmId(doc.id)}
                                  className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
                                  title="Excluir documento"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider bg-slate-100 px-2.5 py-1 rounded-lg">
                                  Vinculado
                                </span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal Único de Upload */}
      {showUploadModal && onUploadDocument && (
        <Modal
          isOpen={showUploadModal}
          onClose={() => setShowUploadModal(false)}
          title="Arquivar Novo Documento"
        >
          <form onSubmit={handleUploadSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Nome do Documento
              </label>
              <input
                type="text"
                required
                placeholder="Ex: Ficha de EPI 2026 / Laudo Solo / CAR"
                value={newDocData.nome}
                onChange={(e) => setNewDocData((prev) => ({ ...prev, nome: e.target.value }))}
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-[#1B7547] outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Propriedade Vinculada
              </label>
              <select
                required
                value={newDocData.propriedade_id}
                onChange={(e) => setNewDocData((prev) => ({ ...prev, propriedade_id: e.target.value }))}
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none cursor-pointer"
              >
                <option value="">Selecione a Fazenda...</option>
                {propriedades.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nome_fazenda}
                    {p.nome_produtor ? ` (${p.nome_produtor})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Categoria do Documento
              </label>
              <select
                value={newDocData.categoria}
                onChange={(e) => setNewDocData((prev) => ({ ...prev, categoria: e.target.value }))}
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none cursor-pointer"
              >
                <option value="CAR">CAR (Cadastro Ambiental Rural)</option>
                <option value="LAU">Licença Ambiental (LAU/LAS)</option>
                <option value="EPI">Comprovante de EPI</option>
                <option value="Contrato">Contratos de Trabalho / Sociais</option>
                <option value="Outros">Outros</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Arquivo(s) (Imagem ou PDF — máx. {MAX_UPLOAD_FILE_SIZE_MB} MB por arquivo)
              </label>
              <input
                type="file"
                multiple
                required
                accept="image/*,application/pdf"
                onChange={(e) => {
                  const selected = e.target.files ? Array.from(e.target.files) : [];
                  const validFiles: File[] = [];
                  for (const file of selected) {
                    if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
                      warning(getFileTooLargeMessage(file.name, file.size));
                    } else {
                      validFiles.push(file);
                    }
                  }
                  if (validFiles.length === 0) {
                    e.target.value = '';
                  }
                  setNewDocData((prev) => ({
                    ...prev,
                    files: validFiles,
                  }));
                }}
                className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs cursor-pointer"
              />
              {newDocData.files.length > 0 && (
                <p className="text-[11px] font-bold text-[#1B7547] mt-1.5">
                  {newDocData.files.length === 1
                    ? `1 arquivo selecionado: ${newDocData.files[0].name}`
                    : `${newDocData.files.length} arquivos selecionados (${newDocData.files.map((f) => f.name).join(', ')})`}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="px-4 py-2.5 border border-slate-200 text-slate-700 rounded-xl font-bold text-xs hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={uploadingFile}
                className="px-5 py-2.5 bg-[#1B7547] hover:bg-[#15613a] text-white rounded-xl font-extrabold text-xs transition-all shadow-md flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {uploadingFile ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Salvando...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-300" />
                    <span>Salvar e Arquivar</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Confirmação de Exclusão */}
      {onDeleteDocument && (
        <ConfirmAction
          isOpen={!!deleteConfirmId}
          onClose={() => setDeleteConfirmId(null)}
          onConfirm={async () => {
            if (!deleteConfirmId) return;
            await onDeleteDocument(deleteConfirmId);
            setDeleteConfirmId(null);
          }}
          title="Excluir Documento"
          description="Deseja realmente excluir este documento do armazenamento? Esta ação não poderá ser desfeita."
          confirmText="Excluir"
          actionType="danger"
        />
      )}

      {/* Visualizador Único de Mídia / PDF */}
      <EvidencePreviewModal
        url={previewGallery?.urls[0] ?? null}
        urls={previewGallery?.urls ?? null}
        initialIndex={previewGallery?.index ?? 0}
        title={previewGallery?.title}
        onClose={() => setPreviewGallery(null)}
      />
    </div>
  );
}
