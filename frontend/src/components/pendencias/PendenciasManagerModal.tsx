import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import Modal from '../ui/Modal';
import ConfirmAction from '../ui/ConfirmAction';
import EvidencePreviewModal from '../ui/EvidencePreviewModal';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../context/ToastContext';
import { getRemainingTimeLabel } from '../../lib/dateUtils';
import { cleanEvidenceUrl } from '../../lib/evidenceService';
import { syncPendencyStatusWithRtrsAnswer } from '../../lib/pendenciaService';
import {
  bulkSavePendencias,
  enqueueMutation,
  generateUUID,
  getCachedPendenciasByPropriedade,
} from '../../lib/offlineDb';

export function PendenciaStatusBadge({ status }: { status?: string | null }) {
  const s = status || 'Pendente';
  const style =
    s === 'Pendente'
      ? 'bg-amber-100/80 text-amber-800 border-amber-200'
      : s === 'Em Análise'
      ? 'bg-indigo-100/80 text-indigo-800 border-indigo-200'
      : 'bg-emerald-100/80 text-emerald-800 border-emerald-200';

  return (
    <span
      className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full uppercase tracking-wider border ${style}`}
    >
      {s}
    </span>
  );
}

export interface PendenciasManagerModalProps {
  isOpen: boolean;
  propriedade: { id: string; nome_fazenda: string; tecnico_id?: string | null } | null;
  role: 'gestor' | 'tecnico';
  currentUserId?: string | null;
  technicians?: Array<{ id: string; nome: string; email?: string }>;
  mockPendencias?: any[];
  onUpdateMockPendencias?: (updater: (prev: any[]) => any[]) => void;
  onPendenciasChanged?: (propriedadeId: string, updatedList: any[]) => void;
  onClose: () => void;
}

export default function PendenciasManagerModal({
  isOpen,
  propriedade,
  role,
  currentUserId,
  technicians = [],
  mockPendencias = [],
  onUpdateMockPendencias,
  onPendenciasChanged,
  onClose,
}: PendenciasManagerModalProps) {
  const { success, error, warning } = useToast();

  const [pendencias, setPendencias] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [isNewFormOpen, setIsNewFormOpen] = useState(false);
  const [newPendData, setNewPendData] = useState({
    titulo: '',
    descricao: '',
    prazo: '',
    tecnico_responsavel_id: '',
  });

  const [rejectingPendId, setRejectingPendId] = useState<string | null>(null);
  const [motivoRejeicaoText, setMotivoRejeicaoText] = useState('');
  const [deletePendConfirmId, setDeletePendConfirmId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !propriedade?.id) return;
    setIsNewFormOpen(false);
    setRejectingPendId(null);
    setMotivoRejeicaoText('');
    setNewPendData({
      titulo: '',
      descricao: '',
      prazo: '',
      tecnico_responsavel_id: propriedade.tecnico_id || '',
    });
    loadPendencias(propriedade.id);
  }, [isOpen, propriedade?.id]);

  const notifyChanged = (propId: string, nextList: any[]) => {
    setPendencias(nextList);
    onPendenciasChanged?.(propId, nextList);
  };

  async function loadPendencias(propId: string) {
    setLoading(true);

    if (propId.startsWith('mock-')) {
      const list = mockPendencias.filter((p) => p.propriedade_id === propId);
      setPendencias(list);
      setLoading(false);
      return;
    }

    if (role === 'tecnico') {
      try {
        const localPends = await getCachedPendenciasByPropriedade(propId);
        if (localPends && localPends.length > 0) {
          setPendencias(localPends);
        }
      } catch {}

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setLoading(false);
        return;
      }
    }

    try {
      const { data, error: err } = await supabase
        .from('pendencias')
        .select('*')
        .eq('propriedade_id', propId)
        .order('created_at', { ascending: false });

      if (err) throw err;
      if (data) {
        setPendencias(data);
        if (role === 'tecnico') {
          await bulkSavePendencias(data).catch(() => {});
        }
      }
    } catch (err: any) {
      if (role === 'gestor') {
        error('Erro ao carregar pendências: ' + err.message);
      } else {
        console.warn('[PendenciasManagerModal] Aviso ao carregar pendências remotas:', err);
      }
    } finally {
      setLoading(false);
    }
  }

  const handleOpenEvidencia = (url?: string | null) => {
    const cleanUrl = cleanEvidenceUrl(url);
    if (!cleanUrl) {
      warning('Este registro não possui arquivo de evidência anexado.');
      return;
    }
    setPreviewUrl(cleanUrl);
  };

  const handleAddPendency = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!propriedade?.id) return;

    if (newPendData.prazo) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const parts = newPendData.prazo.split('-');
      const selectedDate = new Date(
        Number(parts[0]),
        Number(parts[1]) - 1,
        Number(parts[2])
      );
      selectedDate.setHours(0, 0, 0, 0);

      if (selectedDate < today) {
        warning('O prazo limite não pode ser uma data retroativa (no passado)!');
        return;
      }
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const offlinePend = {
        id: generateUUID(),
        propriedade_id: propriedade.id,
        titulo: newPendData.titulo,
        descricao: newPendData.descricao,
        prazo: newPendData.prazo || null,
        status: 'Pendente',
        criado_por: currentUserId || null,
        created_at: new Date().toISOString(),
      };

      await enqueueMutation({
        table: 'pendencias',
        action: 'insert',
        payload: offlinePend,
      });

      const nextList = [offlinePend, ...pendencias];
      notifyChanged(propriedade.id, nextList);
      setIsNewFormOpen(false);
      setNewPendData({ titulo: '', descricao: '', prazo: '', tecnico_responsavel_id: '' });
      success('Pendência registrada e salva no aparelho (Modo Campo)!');
      return;
    }

    if (propriedade.id.startsWith('mock-')) {
      const newPend = {
        id: `mock-pend-${Date.now()}`,
        propriedade_id: propriedade.id,
        titulo: newPendData.titulo,
        descricao: newPendData.descricao,
        prazo: newPendData.prazo || null,
        status: 'Pendente',
        created_at: new Date().toISOString(),
      };
      onUpdateMockPendencias?.((prev) => [newPend, ...prev]);
      notifyChanged(propriedade.id, [newPend, ...pendencias]);
      setIsNewFormOpen(false);
      setNewPendData({ titulo: '', descricao: '', prazo: '', tecnico_responsavel_id: '' });
      return;
    }

    try {
      let userId = currentUserId || null;
      if (!userId) {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        userId = user?.id || null;
      }

      const payload: any = {
        propriedade_id: propriedade.id,
        titulo: newPendData.titulo,
        descricao: newPendData.descricao,
        prazo: newPendData.prazo || null,
        status: 'Pendente',
        criado_por: userId,
        tecnico_responsavel_id:
          role === 'gestor'
            ? newPendData.tecnico_responsavel_id || null
            : userId,
      };

      let { data, error: err } = await supabase
        .from('pendencias')
        .insert([payload])
        .select()
        .single();

      if (
        err &&
        (err.message?.includes('tecnico_responsavel_id') ||
          err.message?.includes('criado_por') ||
          err.message?.includes('schema cache'))
      ) {
        delete payload.tecnico_responsavel_id;
        delete payload.criado_por;
        const retry = await supabase
          .from('pendencias')
          .insert([payload])
          .select()
          .single();
        data = retry.data;
        err = retry.error;
      }

      if (err) throw err;

      if (data) {
        notifyChanged(propriedade.id, [data, ...pendencias]);
      }
      setIsNewFormOpen(false);
      setNewPendData({ titulo: '', descricao: '', prazo: '', tecnico_responsavel_id: '' });
      success('Pendência criada com sucesso!');
    } catch (err: any) {
      error('Erro ao criar pendência: ' + err.message);
    }
  };

  const handleConfirmReject = async (id: string) => {
    if (!propriedade?.id) return;
    if (!motivoRejeicaoText.trim()) {
      warning('Por favor, informe o motivo da rejeição ou os ajustes necessários.');
      return;
    }

    if (id.startsWith('mock-')) {
      const nextMock = (prev: any[]) =>
        prev.map((p) =>
          p.id === id
            ? { ...p, status: 'Pendente', motivo_rejeicao: motivoRejeicaoText }
            : p
        );
      onUpdateMockPendencias?.(nextMock);
      notifyChanged(
        propriedade.id,
        pendencias.map((p) =>
          p.id === id
            ? { ...p, status: 'Pendente', motivo_rejeicao: motivoRejeicaoText }
            : p
        )
      );
      setRejectingPendId(null);
      setMotivoRejeicaoText('');
      success('Pendência rejeitada e devolvida ao produtor!');
      return;
    }

    try {
      const payload = {
        status: 'Pendente',
        motivo_rejeicao: motivoRejeicaoText,
      };
      const { error: err } = await supabase
        .from('pendencias')
        .update(payload)
        .eq('id', id);
      if (err) throw err;

      const targetPend = pendencias.find((p) => p.id === id);
      if (targetPend) {
        await syncPendencyStatusWithRtrsAnswer(targetPend, 'Pendente');
      }

      const nextList = pendencias.map((p) =>
        p.id === id ? { ...p, ...payload } : p
      );
      notifyChanged(propriedade.id, nextList);
      setRejectingPendId(null);
      setMotivoRejeicaoText('');
      success('Pendência rejeitada e devolvida ao produtor com as observações!');
    } catch (err: any) {
      error('Erro ao rejeitar pendência: ' + err.message);
    }
  };

  const handleUpdateStatus = async (
    id: string,
    newStatus: 'Resolvida' | 'Pendente'
  ) => {
    if (!propriedade?.id) return;

    if (id.startsWith('mock-')) {
      onUpdateMockPendencias?.((prev) =>
        prev.map((p) => (p.id === id ? { ...p, status: newStatus } : p))
      );
      notifyChanged(
        propriedade.id,
        pendencias.map((p) => (p.id === id ? { ...p, status: newStatus } : p))
      );
      return;
    }

    try {
      const targetPend = pendencias.find((p) => p.id === id);
      const payload: any = { status: newStatus };
      if (newStatus === 'Resolvida') {
        payload.resolucao_descricao =
          targetPend?.resolucao_descricao ||
          (role === 'gestor'
            ? 'Resolvido in loco / validado pela gestão.'
            : 'Resolvido in loco pelo técnico.');
      }

      const { error: err } = await supabase
        .from('pendencias')
        .update(payload)
        .eq('id', id);
      if (err) throw err;

      if (targetPend) {
        await syncPendencyStatusWithRtrsAnswer(targetPend, newStatus);
      }

      const nextList = pendencias.map((p) =>
        p.id === id ? { ...p, ...payload } : p
      );
      notifyChanged(propriedade.id, nextList);
      success('Status da pendência atualizado com sucesso!');
    } catch (err: any) {
      error('Erro ao atualizar status: ' + err.message);
    }
  };

  const executeDeletePendency = async () => {
    const id = deletePendConfirmId;
    if (!id || !propriedade?.id) return;

    if (id.startsWith('mock-')) {
      onUpdateMockPendencias?.((prev) => prev.filter((p) => p.id !== id));
      notifyChanged(
        propriedade.id,
        pendencias.filter((p) => p.id !== id)
      );
      setDeletePendConfirmId(null);
      return;
    }

    try {
      const { error: err } = await supabase
        .from('pendencias')
        .delete()
        .eq('id', id);
      if (err) throw err;

      notifyChanged(
        propriedade.id,
        pendencias.filter((p) => p.id !== id)
      );
      success('Pendência removida.');
    } catch (err: any) {
      error('Erro ao deletar pendência: ' + err.message);
    } finally {
      setDeletePendConfirmId(null);
    }
  };

  if (!isOpen || !propriedade) return null;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={`Pendências: ${propriedade.nome_fazenda}`}
      >
        <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
          <div className="flex justify-between items-center border-b border-slate-100 pb-3">
            <span className="text-xs text-slate-500 font-semibold">
              Gestão de exigências e conformidades.
            </span>
            {!isNewFormOpen && (
              <button
                type="button"
                onClick={() => setIsNewFormOpen(true)}
                className="px-3 py-1.5 bg-[#1B7547] hover:bg-[#15613a] text-white font-extrabold rounded-xl text-xs transition-colors flex items-center gap-1 cursor-pointer shadow-2xs"
              >
                <Plus className="w-3.5 h-3.5" /> Nova Exigência
              </button>
            )}
          </div>

          {isNewFormOpen && (
            <form
              onSubmit={handleAddPendency}
              className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3 animate-fade-in-down"
            >
              <div className="font-extrabold text-xs text-slate-800 uppercase tracking-wider">
                Nova Pendência
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600">
                  Título
                </label>
                <input
                  required
                  type="text"
                  placeholder="Ex: Apresentar comprovante de EPI"
                  value={newPendData.titulo}
                  onChange={(e) =>
                    setNewPendData({ ...newPendData, titulo: e.target.value })
                  }
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-[#1B7547] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600">
                  Descrição
                </label>
                <textarea
                  required
                  placeholder="Descreva detalhadamente o que o produtor precisa corrigir..."
                  value={newPendData.descricao}
                  onChange={(e) =>
                    setNewPendData({ ...newPendData, descricao: e.target.value })
                  }
                  rows={3}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs resize-none focus:ring-2 focus:ring-[#1B7547] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600">
                  Prazo Limite
                </label>
                <input
                  type="date"
                  min={new Date().toISOString().split('T')[0]}
                  value={newPendData.prazo}
                  onChange={(e) =>
                    setNewPendData({ ...newPendData, prazo: e.target.value })
                  }
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-[#1B7547] focus:outline-none"
                />
              </div>
              {role === 'gestor' && technicians.length > 0 && (
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600">
                    Técnico Acompanhante
                  </label>
                  <select
                    value={newPendData.tecnico_responsavel_id}
                    onChange={(e) =>
                      setNewPendData({
                        ...newPendData,
                        tecnico_responsavel_id: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-[#1B7547] focus:outline-none text-slate-800"
                  >
                    <option value="">Nenhum (Sem atribuição)</option>
                    {technicians.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.nome} {t.email ? `(${t.email})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsNewFormOpen(false)}
                  className="px-3 py-1.5 bg-slate-200/80 text-slate-700 text-xs rounded-xl font-bold hover:bg-slate-200 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 bg-[#1B7547] text-white text-xs rounded-xl font-extrabold hover:bg-[#15613a] cursor-pointer"
                >
                  Salvar Exigência
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-5 h-5 animate-spin text-[#1B7547]" />
            </div>
          ) : pendencias.length === 0 ? (
            <div className="text-center py-8 text-slate-500 text-xs font-medium border border-dashed border-slate-200 rounded-2xl">
              Nenhuma pendência cadastrada para esta propriedade.
            </div>
          ) : (
            <div className="space-y-3">
              {pendencias.map((pend) => (
                <div
                  key={pend.id}
                  className="p-4 bg-white border border-slate-200 rounded-2xl space-y-2.5 relative group shadow-2xs"
                >
                  <div className="flex justify-between items-start gap-2">
                    <div className="space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <PendenciaStatusBadge status={pend.status} />
                        {pend.prazo && (
                          <span className="text-[10px] text-slate-500 flex items-center gap-0.5 font-medium">
                            <Clock className="w-3 h-3" />{' '}
                            {new Date(pend.prazo).toLocaleDateString('pt-BR')}
                          </span>
                        )}
                        {(() => {
                          const label = getRemainingTimeLabel(
                            pend.prazo,
                            pend.status
                          );
                          if (!label) return null;
                          return (
                            <span
                              className={`text-[9px] font-bold px-2 py-0.5 rounded border uppercase tracking-wider ${label.className}`}
                            >
                              {label.text}
                            </span>
                          );
                        })()}
                      </div>

                      <h4 className="font-extrabold text-slate-900 text-sm tracking-tight">
                        {pend.titulo}
                      </h4>
                      <p className="text-xs text-slate-600 leading-normal font-medium">
                        {pend.descricao}
                      </p>

                      {role === 'gestor' &&
                        pend.tecnico_responsavel_id &&
                        technicians.length > 0 && (
                          <div className="text-[10px] text-[#1B7547] font-bold mt-1.5 flex items-center gap-1">
                            <span className="bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                              Técnico Acompanhante:{' '}
                              {technicians.find(
                                (t) => t.id === pend.tecnico_responsavel_id
                              )?.nome || 'Técnico vinculado'}
                            </span>
                          </div>
                        )}

                      {pend.motivo_rejeicao && pend.status === 'Pendente' && (
                        <div className="p-2.5 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-950 space-y-0.5 mt-2">
                          <span className="font-bold text-amber-900 text-[11px] flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                            Motivo da Última Rejeição / Ajustes Solicitados:
                          </span>
                          <span className="italic text-amber-900 font-medium block pl-4">
                            "{pend.motivo_rejeicao}"
                          </span>
                        </div>
                      )}

                      {pend.status === 'Pendente' && (
                        <div className="pt-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() => handleUpdateStatus(pend.id, 'Resolvida')}
                            className="px-3 py-1.5 bg-[#1B7547] hover:bg-[#15613a] text-white text-[10px] font-extrabold rounded-xl shadow-2xs transition-all cursor-pointer"
                          >
                            Resolver Manualmente (In Loco)
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setDeletePendConfirmId(pend.id)}
                      className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors shrink-0 opacity-0 group-hover:opacity-100 cursor-pointer"
                      title="Deletar Pendência"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {(pend.status === 'Em Análise' ||
                    pend.status === 'Resolvida') && (
                    <div className="p-3 bg-indigo-50/50 rounded-xl border border-indigo-100 space-y-2">
                      <div className="text-[11px] font-extrabold text-indigo-950 uppercase tracking-wider">
                        Solução Enviada pelo Produtor:
                      </div>
                      <p className="text-xs text-indigo-900 font-medium italic">
                        "{pend.resolucao_descricao}"
                      </p>
                      {pend.evidencia_url && (
                        <div className="text-xs">
                          <button
                            type="button"
                            onClick={() =>
                              handleOpenEvidencia(pend.evidencia_url)
                            }
                            className="text-indigo-700 underline font-bold hover:text-indigo-950 flex items-center gap-1.5 cursor-pointer"
                          >
                            <Eye className="w-4 h-4 text-indigo-600 shrink-0" />
                            <span>Ver Evidência Anexada</span>
                          </button>
                        </div>
                      )}

                      {pend.status === 'Em Análise' ? (
                        rejectingPendId === pend.id ? (
                          <div className="p-3 bg-red-50/80 rounded-xl border border-red-200 space-y-2 mt-2">
                            <div className="text-xs font-bold text-red-950 flex items-center gap-1">
                              <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                              Descreva o motivo da rejeição / ajustes necessários:
                            </div>
                            <textarea
                              rows={3}
                              value={motivoRejeicaoText}
                              onChange={(e) =>
                                setMotivoRejeicaoText(e.target.value)
                              }
                              placeholder="Ex: O comprovante enviado está ilegível. Favor anexar foto nítida do documento."
                              className="w-full p-2 bg-white border border-red-200 rounded-xl text-xs focus:ring-1 focus:ring-red-500 focus:outline-none text-slate-900"
                            />
                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectingPendId(null);
                                  setMotivoRejeicaoText('');
                                }}
                                className="px-2.5 py-1 bg-slate-200 text-slate-700 text-[10px] font-bold rounded-lg hover:bg-slate-300 cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                onClick={() => handleConfirmReject(pend.id)}
                                className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white text-[10px] font-extrabold rounded-lg shadow-2xs transition-all cursor-pointer flex items-center gap-1"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                                Confirmar Rejeição & Reabrir
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex gap-2 pt-1.5 justify-end">
                            <button
                              type="button"
                              onClick={() => {
                                setRejectingPendId(pend.id);
                                setMotivoRejeicaoText('');
                              }}
                              className="px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 text-[10px] font-extrabold rounded-xl border border-red-200 transition-all cursor-pointer"
                            >
                              Rejeitar / Pedir Ajuste
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateStatus(pend.id, 'Resolvida')
                              }
                              className="px-3 py-1.5 bg-[#1B7547] hover:bg-[#15613a] text-white text-[10px] font-extrabold rounded-xl shadow-2xs transition-all cursor-pointer"
                            >
                              Aprovar & Regularizar
                            </button>
                          </div>
                        )
                      ) : (
                        <div className="flex items-center justify-end pt-1">
                          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-emerald-800 bg-emerald-100 px-2.5 py-1 rounded-lg border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            Regularização Aprovada
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end pt-4 border-t border-slate-100 mt-4">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 font-extrabold text-xs rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmAction
        isOpen={!!deletePendConfirmId}
        onClose={() => setDeletePendConfirmId(null)}
        onConfirm={executeDeletePendency}
        title="Excluir Pendência"
        description="Tem certeza que deseja remover esta pendência? Esta ação não pode ser desfeita."
        confirmText="Excluir"
        actionType="danger"
      />

      <EvidencePreviewModal
        url={previewUrl}
        onClose={() => setPreviewUrl(null)}
      />
    </>
  );
}
