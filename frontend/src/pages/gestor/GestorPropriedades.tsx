import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Building2, Search, MapPin, Plus, Loader2, Edit3, Trash2, ClipboardList, Eye, LayoutGrid, Table, AlertTriangle, Clock } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import Modal from '../../components/ui/Modal';
import ConfirmDelete from '../../components/ui/ConfirmDelete';
import PageHeader from '../../components/ui/PageHeader';
import PendenciasManagerModal from '../../components/pendencias/PendenciasManagerModal';
import { useToast } from '../../context/ToastContext';
import PropertyCodeInput from '../../components/form/PropertyCodeInput';
import type { PropertyOrigin } from '../../components/form/PropertyCodeInput';
import ProducerInput from '../../components/form/ProducerInput';
import { TableRowSkeleton } from '../../components/ui/Skeleton';
import AuditDetailModal from '../../components/auditoria/AuditDetailModal';

import { resolveFarmEtapa, persistFarmEtapa } from '../../lib/etapaUtils';

export default function GestorPropriedades() {
  const navigate = useNavigate();
  const { success, error, warning } = useToast();
  const [loading, setLoading] = useState(true);
  const [propriedades, setPropriedades] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'auto' | 'cards' | 'table'>('auto');
  const [searchParams, setSearchParams] = useSearchParams();
  const initialFilter = searchParams.get('filtro');
  const [triagemFiltro, setTriagemFiltro] = useState<'todas' | 'sem_tecnico' | 'em_analise'>(
    initialFilter === 'sem_tecnico' || initialFilter === 'em_analise' ? initialFilter : 'todas'
  );

  // Modal States
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [editingProp, setEditingProp] = useState<any>(null);
  const [itemToDelete, setItemToDelete] = useState<any>(null);

  // Form State
  const [producers, setProducers] = useState<any[]>([]);
  const [produtorMode, setProdutorMode] = useState<'existente' | 'novo'>('existente');
  const [formData, setFormData] = useState({ 
    produtor_id: '',
    nome_fazenda: '', 
    nome_produtor: '', 
    email_produtor: '',
    telefone_produtor: '',
    area_soja_ha: '',
    codigo_car: '', 
    codigo_sigef: '', 
    origem_cadastro: 'CAR' as PropertyOrigin, 
    geom: null as any 
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Pendencies States
  const [selectedPropForPends, setSelectedPropForPends] = useState<any>(null);
  const [technicians, setTechnicians] = useState<any[]>([]);
  const [selectedAuditForModal, setSelectedAuditForModal] = useState<any | null>(null);

  useEffect(() => {
    fetchPropriedades();
    fetchTechnicians();
  }, []);

  async function fetchTechnicians() {
    try {
      let techs: any[] = [];
      const { data: perfisTechs } = await supabase
        .from('perfis')
        .select('id, nome, email')
        .or('role.ilike.%tecnico%,role.ilike.%analista%');

      if (perfisTechs && perfisTechs.length > 0) {
        techs = perfisTechs;
      } else {
        const { data: simplePerf } = await supabase.from('perfis').select('id, nome, email, role');
        techs = (simplePerf || []).filter((p: any) => p.role !== 'gestor' && p.role !== 'produtor');
      }

      setTechnicians(techs);
      return techs;
    } catch (err: any) {
      console.error('Erro ao buscar técnicos:', err);
      return [];
    }
  }

  async function fetchPropriedades() {
    setLoading(true);
    try {
      const techList = await fetchTechnicians();
      const [propsRes, auditsRes, pendsRes, prodsRes] = await Promise.all([
        supabase.from('propriedades').select('*').order('created_at', { ascending: false }),
        supabase.from('auditorias').select('id, propriedade_id, tecnico_responsavel_id, status, etapa').order('created_at', { ascending: false }),
        supabase.from('pendencias').select('id, propriedade_id, status, titulo, tecnico_responsavel_id'),
        supabase.from('perfis').select('id, nome, email, telefone, regiao').eq('role', 'produtor').order('nome', { ascending: true })
      ]);

      const propsData = propsRes.data;
      const propsErr = propsRes.error;
      const auditsData = auditsRes.data;
      const pendsData = pendsRes.data;
      const prodsList = prodsRes.data || [];
      setProducers(prodsList);

      const prodById = new Map<string, any>();
      const prodByName = new Map<string, any>();
      prodsList.forEach((pr: any) => {
        if (pr.id) prodById.set(pr.id, pr);
        if (pr.nome) prodByName.set(pr.nome.trim().toLowerCase(), pr);
      });

      if (!propsErr && propsData) {
        const auditMap = new Map();
        (auditsData || []).forEach((a: any) => {
          if (a.propriedade_id) {
            const existing = auditMap.get(a.propriedade_id);
            if (!existing || (!existing.tecnico_responsavel_id && a.tecnico_responsavel_id)) {
              auditMap.set(a.propriedade_id, a);
            }
          }
        });

        const pendTechMap = new Map();
        const pendAnaliseCountMap = new Map<string, number>();
        const pendAbertasCountMap = new Map<string, number>();
        (pendsData || []).forEach((p: any) => {
          if (p.propriedade_id && p.tecnico_responsavel_id) {
            pendTechMap.set(p.propriedade_id, p.tecnico_responsavel_id);
          }
          if (p.propriedade_id && p.status === 'Em Análise') {
            pendAnaliseCountMap.set(p.propriedade_id, (pendAnaliseCountMap.get(p.propriedade_id) || 0) + 1);
          }
          if (p.propriedade_id && (p.status === 'Pendente' || p.status === 'Em Análise')) {
            pendAbertasCountMap.set(p.propriedade_id, (pendAbertasCountMap.get(p.propriedade_id) || 0) + 1);
          }
        });

        const merged = propsData.map((p: any) => {
          const audit = auditMap.get(p.id);
          const linkedProd = (p.produtor_id && prodById.get(p.produtor_id)) || (p.nome_produtor && prodByName.get(p.nome_produtor.trim().toLowerCase())) || null;
          
          const resolvedTecId = p.tecnico_id || audit?.tecnico_responsavel_id || pendTechMap.get(p.id) || null;

          const e = resolveFarmEtapa(p.id, p.etapa, audit?.etapa);

          return {
            ...p,
            produtor_id: p.produtor_id || linkedProd?.id || null,
            nome_produtor: p.nome_produtor || linkedProd?.nome || 'Produtor Rural',
            email_produtor: p.email_produtor || linkedProd?.email || '',
            telefone_produtor: p.telefone_produtor || linkedProd?.telefone || '',
            etapa: e,
            auditId: audit?.id || null,
            tecnico_id: resolvedTecId,
            audit_status: audit?.status || 'Autoavaliação',
            pend_em_analise_count: pendAnaliseCountMap.get(p.id) || 0,
            pend_abertas_count: pendAbertasCountMap.get(p.id) || 0
          };
        });
        setPropriedades(merged);
      }
    } catch (e) {
      console.error('Erro ao buscar propriedades:', e);
    } finally {
      setLoading(false);
    }
  }

  const handleUpdatePropEtapa = async (propId: string, auditId: string | null, novaEtapa: 'Prospecção' | 'Auditoria Prévia' | 'Auditoria Oficial') => {
    try {
      setPropriedades(prev => prev.map(p => p.id === propId ? { ...p, etapa: novaEtapa } : p));
      await persistFarmEtapa(propId, auditId, novaEtapa);
      success(`Etapa da fazenda atualizada para "${novaEtapa}"!`);
    } catch (err: any) {
      error('Erro ao atualizar etapa: ' + err.message);
    }
  };

  const handleAssignTechnician = async (propId: string, auditId: string | null, newTechId: string) => {
    try {
      const { data: existingAudits } = await supabase
        .from('auditorias')
        .select('id, status')
        .eq('propriedade_id', propId);

      if (existingAudits && existingAudits.length > 0) {
        const primaryAudit = existingAudits[0];
        const nextStatus = newTechId && primaryAudit.status === 'Autoavaliação'
          ? 'Em Andamento'
          : primaryAudit.status;

        await supabase
          .from('auditorias')
          .update({
            tecnico_responsavel_id: newTechId || null,
            status: nextStatus,
            updated_at: new Date().toISOString()
          })
          .eq('id', primaryAudit.id);

        if (existingAudits.length > 1) {
          for (let i = 1; i < existingAudits.length; i++) {
            await supabase.from('auditorias').delete().eq('id', existingAudits[i].id);
          }
        }
      } else if (newTechId) {
        const { data: newAudit, error: err } = await supabase
          .from('auditorias')
          .insert([{
            propriedade_id: propId,
            tecnico_responsavel_id: newTechId,
            status: 'Em Andamento',
            data_agendamento: new Date().toISOString()
          }])
          .select()
          .single();
        if (err) throw err;
        auditId = newAudit?.id || null;
      }

      // Atualizar na tabela de propriedades e pendências vinculadas
      await supabase.from('propriedades').update({ tecnico_id: newTechId || null }).eq('id', propId);
      try {
        await supabase.from('pendencias').update({ tecnico_responsavel_id: newTechId || null }).eq('propriedade_id', propId);
      } catch (e) {}

      setPropriedades(prev => prev.map(p => {
        if (p.id === propId) {
          return {
            ...p,
            tecnico_id: newTechId || null,
            auditId,
            audit_status: newTechId && p.audit_status === 'Autoavaliação' ? 'Em Andamento' : p.audit_status
          };
        }
        return p;
      }));

      const techName = technicians.find(t => t.id === newTechId)?.nome || 'Nenhum';
      success(`Técnico "${techName}" atribuído a esta fazenda!`);
    } catch (err: any) {
      console.error('Erro ao atribuir técnico:', err);
      error('Erro ao atribuir técnico: ' + err.message);
    }
  };

  const handleOpenCreate = () => {
    setEditingProp(null);
    setProdutorMode('existente');
    setFormData({ 
      produtor_id: '',
      nome_fazenda: '', 
      nome_produtor: '', 
      email_produtor: '',
      telefone_produtor: '',
      area_soja_ha: '',
      codigo_car: '', 
      codigo_sigef: '', 
      origem_cadastro: 'CAR', 
      geom: null 
    });
    setIsFormOpen(true);
  };

  const handleOpenEdit = (prop: any) => {
    setEditingProp(prop);
    const matchedProd = producers.find(
      pr => pr.id === prop.produtor_id || (prop.nome_produtor && pr.nome?.trim().toLowerCase() === prop.nome_produtor.trim().toLowerCase())
    );
    setProdutorMode(matchedProd ? 'existente' : 'novo');
    setFormData({ 
      produtor_id: matchedProd?.id || prop.produtor_id || '',
      nome_fazenda: prop.nome_fazenda || '', 
      nome_produtor: matchedProd?.nome || prop.nome_produtor || '', 
      codigo_car: prop.codigo_car || '',
      codigo_sigef: prop.codigo_sigef || '',
      origem_cadastro: prop.origem_cadastro || 'CAR',
      geom: prop.geom || null,
      area_soja_ha: prop.area_soja_ha ? String(prop.area_soja_ha) : '',
      email_produtor: prop.email_produtor || matchedProd?.email || '',
      telefone_produtor: prop.telefone_produtor || matchedProd?.telefone || ''
    });
    setIsFormOpen(true);
  };

  const handleOpenDelete = (prop: any) => {
    setItemToDelete(prop);
    setIsDeleteOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (produtorMode === 'existente' && !formData.produtor_id && !formData.nome_produtor.trim()) {
      warning('Selecione um produtor cadastrado na lista ou mude para "Cadastrar Novo Produtor".');
      return;
    }
    if (!formData.nome_produtor.trim()) {
      warning('Informe o nome completo do produtor rural.');
      return;
    }

    setIsSubmitting(true);

    if (formData.origem_cadastro === 'CAR' && formData.codigo_car) {
      const CAR_REGEX = /^[A-Z]{2}-\d{7}-[0-9A-Z]+$/;
      if (!CAR_REGEX.test(formData.codigo_car)) {
        warning('Formato de CAR inválido. Use o padrão UF-1234567-XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX');
        setIsSubmitting(false);
        return;
      }
    } else if (formData.origem_cadastro === 'SIGEF' && !formData.codigo_sigef) {
      warning('Selecione uma parcela do SIGEF.');
      setIsSubmitting(false);
      return;
    } else if (formData.origem_cadastro === 'KML' && !formData.geom) {
      warning('Faça upload de um arquivo KML/KMZ contendo geometria.');
      setIsSubmitting(false);
      return;
    }
    
    try {
      // 1. Reconciliar/criar conta Auth + Perfil do Produtor de forma atômica
      let resolvedProdutorId: string | null = formData.produtor_id || editingProp?.produtor_id || null;
      let resolvedProdutorNome: string = formData.nome_produtor.trim();
      const emailFilter = formData.email_produtor?.trim() || null;
      const telefoneFilter = formData.telefone_produtor?.trim() || null;

      try {
        const { data: recData, error: recErr } = await supabase.rpc('reconciliar_perfil_produtor', {
          p_auth_id: resolvedProdutorId || null,
          p_email: emailFilter,
          p_nome: resolvedProdutorNome,
          p_telefone: telefoneFilter,
          p_regiao: null,
          p_role: 'produtor'
        });
        if (!recErr && recData?.id) {
          resolvedProdutorId = recData.id;
          resolvedProdutorNome = recData.nome || resolvedProdutorNome;
        }
      } catch (e) {
        console.warn('Aviso ao chamar reconciliar_perfil_produtor:', e);
      }

      // Fallback direto caso a RPC não tenha retornado o ID
      if (!resolvedProdutorId && (emailFilter || resolvedProdutorNome)) {
        let query = supabase.from('perfis').select('id, nome, email').eq('role', 'produtor');
        if (emailFilter) {
          query = query.ilike('email', emailFilter);
        } else {
          query = query.ilike('nome', resolvedProdutorNome);
        }
        const { data: matchedProfiles } = await query.limit(1);
        if (matchedProfiles && matchedProfiles.length > 0) {
          resolvedProdutorId = matchedProfiles[0].id;
          if (telefoneFilter) {
            await supabase.from('perfis').update({ telefone: telefoneFilter, nome: resolvedProdutorNome }).eq('id', resolvedProdutorId);
          }
        } else {
          const newProfPayload: any = {
            nome: resolvedProdutorNome,
            email: emailFilter || `${resolvedProdutorNome.toLowerCase().replace(/[^a-z0-9]+/g, '')}@produtor.ms.gov.br`,
            role: 'produtor',
            telefone: telefoneFilter,
            status: 'Ativo'
          };
          const { data: newProf } = await supabase.from('perfis').insert([newProfPayload]).select('id').single();
          if (newProf?.id) {
            resolvedProdutorId = newProf.id;
          }
        }
      }

      // 2. Sanitizar payload com as colunas válidas da tabela propriedades
      const cleanPayload: any = {
        nome_fazenda: formData.nome_fazenda?.trim() || `Fazenda ${formData.codigo_car || formData.codigo_sigef || 'MS'}`,
        nome_produtor: resolvedProdutorNome,
        codigo_car: formData.codigo_car || null,
        codigo_sigef: formData.codigo_sigef || null,
        origem_cadastro: formData.origem_cadastro || 'CAR',
        geom: formData.geom || null,
        area_soja_ha: formData.area_soja_ha ? parseFloat(formData.area_soja_ha) : null
      };
      if (resolvedProdutorId) {
        cleanPayload.produtor_id = resolvedProdutorId;
      }

      if (editingProp) {
        // Update
        const { error: updErr } = await supabase.from('propriedades').update(cleanPayload).eq('id', editingProp.id);
        if (updErr) throw updErr;
      } else {
        // Create
        cleanPayload.etapa = 'Prospecção';
        const { data: newFarm, error: farmErr } = await supabase.from('propriedades').insert([cleanPayload]).select().single();
        if (farmErr) throw farmErr;
        
        if (newFarm) {
          // Criar auditoria inicial de prospecção vinculada
          try {
            await supabase.from('auditorias').insert([{
              propriedade_id: newFarm.id,
              status: 'Em Andamento',
              etapa: 'Prospecção',
              data_agendamento: new Date().toISOString()
            }]);
          } catch (e) {}
        }
      }

      // 3. Recalcular fazendas_vinculadas do produtor
      if (resolvedProdutorId) {
        try {
          await supabase.rpc('reconciliar_perfil_produtor', {
            p_auth_id: resolvedProdutorId,
            p_role: 'produtor'
          });
        } catch (e) {}
      }

      await fetchPropriedades();
      setIsFormOpen(false);
      success('Propriedade e vínculo do produtor salvos com sucesso!');
    } catch (err: any) {
      console.error('Erro ao salvar no Supabase:', err);
      error('Erro ao salvar no banco de dados: ' + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!itemToDelete) return;
    
    try {
      const { error: err } = await supabase.from('propriedades').delete().eq('id', itemToDelete.id);
      if (err) throw err;
      setPropriedades(propriedades.filter(p => p.id !== itemToDelete.id));
      setIsDeleteOpen(false);
      success('Propriedade excluída com sucesso!');
    } catch (err: any) {
      console.error('Erro ao deletar no Supabase:', err);
      error('Erro ao excluir no banco de dados: ' + err.message);
    }
  };

  // Funções de Pendências
  const handleOpenPendencias = (prop: any) => {
    setSelectedPropForPends(prop);
  };

  const semTecnicoCount = propriedades.filter(p => !p.tecnico_id).length;
  const comAnaliseCount = propriedades.filter(p => (p.pend_em_analise_count || 0) > 0).length;

  const handleSelectTriagemFiltro = (nextFiltro: 'todas' | 'sem_tecnico' | 'em_analise') => {
    setTriagemFiltro(nextFiltro);
    if (nextFiltro === 'todas') {
      searchParams.delete('filtro');
      setSearchParams(searchParams, { replace: true });
    } else {
      setSearchParams({ filtro: nextFiltro }, { replace: true });
    }
  };

  const filteredProperties = propriedades.filter(p => {
    if (triagemFiltro === 'sem_tecnico' && p.tecnico_id) return false;
    if (triagemFiltro === 'em_analise' && !(p.pend_em_analise_count > 0)) return false;
    const q = searchQuery.toLowerCase();
    return (
      (p.nome_fazenda || '').toLowerCase().includes(q) || 
      (p.nome_produtor || '').toLowerCase().includes(q) || 
      (p.codigo_car || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 animate-fade-in-up">
      <PageHeader
        badgeText="Gestão Fundiária MS"
        badgeIcon={<Building2 className="w-3.5 h-3.5" />}
        title="Gestão de Propriedades Rurais"
        subtitle="Gerencie as fazendas cadastradas, delimitação CAR/SIGEF e atribuição técnica de campo."
        actions={
          <button
            onClick={handleOpenCreate}
            className="group relative flex items-center gap-2 bg-gradient-to-r from-[#1B7547] to-[#15613a] hover:from-[#15613a] hover:to-[#0B3B23] text-white px-5 py-3 rounded-2xl font-extrabold text-xs transition-all duration-300 shadow-md shadow-[#1B7547]/20 hover:shadow-xl hover:scale-105 active:scale-95 cursor-pointer"
          >
            <Plus className="w-4 h-4 transition-transform group-hover:rotate-90 duration-300" />
            <span>Nova Propriedade</span>
          </button>
        }
      />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => handleSelectTriagemFiltro('todas')}
          className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
            triagemFiltro === 'todas'
              ? 'bg-[#1B7547] text-white border-[#1B7547] shadow-xs'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          Todas ({propriedades.length})
        </button>
        <button
          type="button"
          onClick={() => handleSelectTriagemFiltro('sem_tecnico')}
          className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer flex items-center gap-1.5 ${
            triagemFiltro === 'sem_tecnico'
              ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
              : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>Sem Técnico Atribuído ({semTecnicoCount})</span>
        </button>
        <button
          type="button"
          onClick={() => handleSelectTriagemFiltro('em_analise')}
          className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer flex items-center gap-1.5 ${
            triagemFiltro === 'em_analise'
              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
              : 'bg-indigo-50 text-indigo-900 border-indigo-200 hover:bg-indigo-100'
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          <span>Resoluções em Análise ({comAnaliseCount})</span>
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative w-full sm:w-96">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
          <input 
            type="text" 
            placeholder="Buscar por nome, CAR ou produtor..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-2xl focus:outline-none focus:ring-4 focus:ring-[#1B7547]/15 focus:border-[#1B7547] shadow-xs text-xs font-medium transition-all"
          />
        </div>

        {/* Seletor de Modo: Cards | Tabela */}
        <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 self-end sm:self-auto">
          <button
            type="button"
            onClick={() => setViewMode('cards')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              viewMode === 'cards' || (viewMode === 'auto' && typeof window !== 'undefined' && window.innerWidth < 768)
                ? 'bg-white text-[#1B7547] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="Exibir em Cards"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>Cards</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              viewMode === 'table' || (viewMode === 'auto' && typeof window !== 'undefined' && window.innerWidth >= 768)
                ? 'bg-white text-[#1B7547] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="Exibir em Tabela"
          >
            <Table className="w-3.5 h-3.5" />
            <span>Tabela</span>
          </button>
        </div>
      </div>

      {loading ? (
        <div className="bg-card rounded-xl shadow-sm border border-border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted/50 border-b border-border">
                <tr>
                  <th className="px-5 py-3 font-semibold text-muted-foreground">Fazenda</th>
                  <th className="px-5 py-3 font-semibold text-muted-foreground">Produtor Responsável</th>
                  <th className="px-5 py-3 font-semibold text-muted-foreground">CAR / SIGEF</th>
                  <th className="px-5 py-3 font-semibold text-muted-foreground">Técnico Vistoriador</th>
                  <th className="px-5 py-3 font-semibold text-muted-foreground text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                <TableRowSkeleton />
                <TableRowSkeleton />
                <TableRowSkeleton />
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-card rounded-xl shadow-sm border border-border overflow-hidden">
          {filteredProperties.length === 0 ? (
            <div className="px-5 py-12 text-center text-muted-foreground">
              Nenhuma propriedade encontrada.
            </div>
          ) : (
            <>
              {/* Modo Cards (Mobile por padrão, ou quando selecionado) */}
              <div className={viewMode === 'cards' ? 'block' : viewMode === 'table' ? 'hidden' : 'block md:hidden'}>
                <div className="divide-y divide-border">
                  {filteredProperties.map((prop: any) => (
                    <div key={prop.id} className="p-4 bg-white space-y-3">
                      {/* Topo: Nome Fazenda, Produtor, Badge Etapa */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-0.5 flex-1 min-w-0">
                          <h3 className="font-extrabold text-slate-900 text-sm leading-snug truncate">
                            {prop.nome_fazenda}
                          </h3>
                          <p className="text-xs text-slate-500 font-medium truncate">
                            {prop.nome_produtor || 'Produtor não informado'}
                          </p>
                          {(prop.municipio || prop.uf) && (
                            <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                              <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                              <span>{prop.municipio ? `${prop.municipio}${prop.uf ? ` - ${prop.uf}` : ''}` : prop.uf}</span>
                            </p>
                          )}
                        </div>
                        <span className={`shrink-0 px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider ${
                          prop.etapa === 'Auditoria Oficial' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                          prop.etapa === 'Auditoria Prévia' ? 'bg-blue-50 text-blue-700 border border-blue-200' :
                          'bg-amber-50 text-amber-700 border border-amber-200'
                        }`}>
                          {prop.etapa || 'Prospecção'}
                        </span>
                      </div>

                      {/* Informações Fundiárias: CAR e Área */}
                      <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                        <div>
                          <span className="text-slate-400 block text-[10px] font-bold uppercase tracking-wider">CAR / SIGEF</span>
                          <span className="font-mono text-[11px] text-slate-700 font-bold truncate block mt-0.5">
                            {prop.origem_cadastro === 'SIGEF' ? (
                              <span className="text-[10px] bg-purple-50 text-purple-800 border border-purple-200 px-1.5 py-0.5 rounded font-bold uppercase">
                                SIGEF: {prop.codigo_sigef?.substring(0, 8)}...
                              </span>
                            ) : prop.origem_cadastro === 'KML' ? (
                              <span className="text-[10px] bg-sky-50 text-sky-800 border border-sky-200 px-1.5 py-0.5 rounded font-bold uppercase">
                                KML / KMZ
                              </span>
                            ) : (
                              prop.codigo_car || 'N/A'
                            )}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px] font-bold uppercase tracking-wider">Área Soja</span>
                          <span className="text-slate-800 font-bold text-xs block mt-0.5">
                            {prop.area_soja_ha ? `${Number(prop.area_soja_ha).toLocaleString('pt-BR')} ha` : (prop.area_total_ha ? `${Number(prop.area_total_ha).toLocaleString('pt-BR')} ha` : 'N/D')}
                          </span>
                        </div>
                      </div>

                      {/* Selects: Técnico e Etapa */}
                      <div className="space-y-2 pt-1">
                        <div>
                          <label className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1 flex items-center justify-between gap-2">
                            <span>Técnico Vistoriador</span>
                            {!prop.tecnico_id && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-black">
                                Aguardando Técnico
                              </span>
                            )}
                          </label>
                          <select
                            value={prop.tecnico_id || ''}
                            onChange={(e) => handleAssignTechnician(prop.id, prop.auditId, e.target.value)}
                            className={`w-full px-3 py-2 border rounded-xl text-xs font-medium focus:ring-2 focus:ring-[#1B7547] outline-none cursor-pointer ${
                              !prop.tecnico_id
                                ? 'bg-amber-50/80 border-amber-300 text-amber-950 font-bold'
                                : 'bg-slate-50 border-slate-200'
                            }`}
                          >
                            <option value="">-- Sem Técnico --</option>
                            {technicians.map(t => (
                              <option key={t.id} value={t.id}>
                                {t.nome}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1 block">
                            Etapa Processual
                          </label>
                          <select
                            value={prop.etapa || 'Prospecção'}
                            onChange={(e) => handleUpdatePropEtapa(prop.id, prop.auditId, e.target.value as any)}
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none cursor-pointer"
                          >
                            <option value="Prospecção">1. Prospecção</option>
                            <option value="Auditoria Prévia">2. Auditoria Prévia</option>
                            <option value="Auditoria Oficial">3. Auditoria Oficial</option>
                          </select>
                        </div>
                      </div>

                      {/* Botões de Ação */}
                      <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                        <button 
                          onClick={() => setSelectedAuditForModal({
                            id: prop.auditId || `audit-${prop.id}`,
                            propriedade_id: prop.id,
                            status: prop.audit_status || 'Autoavaliação',
                            etapa: prop.etapa || 'Prospecção',
                            propriedades: prop
                          })}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 text-[#1B7547] font-extrabold text-xs bg-[#1B7547]/10 hover:bg-[#1B7547]/20 border border-[#1B7547]/20 px-3 py-2 rounded-xl transition-all active:scale-95 cursor-pointer shadow-2xs"
                          title="Visualizar Ficha Técnica & Panorama RTRS"
                        >
                          <Eye className="w-3.5 h-3.5" /> 
                          <span>Panorama</span>
                        </button>

                        <button 
                          onClick={() => handleOpenPendencias(prop)}
                          className={`flex-1 inline-flex items-center justify-center gap-1.5 font-extrabold text-xs px-3 py-2 rounded-xl transition-all active:scale-95 cursor-pointer shadow-2xs border ${
                            prop.pend_em_analise_count > 0
                              ? 'text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border-indigo-300'
                              : 'text-amber-800 bg-amber-50 hover:bg-amber-100 border-amber-200'
                          }`}
                        >
                          <ClipboardList className="w-3.5 h-3.5" /> 
                          <span>Pendências</span>
                          {prop.pend_em_analise_count > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[10px] font-black animate-pulse">
                              {prop.pend_em_analise_count}
                            </span>
                          )}
                        </button>

                        <button 
                          onClick={() => navigate('/app/gestor/mapa')}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 text-[#1B7547] font-extrabold text-xs bg-[#1B7547]/10 hover:bg-[#1B7547]/20 border border-[#1B7547]/20 px-3 py-2 rounded-xl transition-all active:scale-95 cursor-pointer shadow-2xs"
                        >
                          <MapPin className="w-3.5 h-3.5" /> 
                          <span>Mapa</span>
                        </button>

                        <button 
                          onClick={() => handleOpenEdit(prop)}
                          className="p-2 text-slate-500 hover:text-[#1B7547] hover:bg-slate-100 rounded-xl border border-slate-200 transition-all active:scale-90 cursor-pointer"
                          title="Editar Propriedade"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        <button 
                          onClick={() => handleOpenDelete(prop)}
                          className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl border border-slate-200 transition-all active:scale-90 cursor-pointer"
                          title="Excluir Propriedade"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Modo Tabela (Desktop por padrão, ou quando selecionado) */}
              <div className={viewMode === 'table' ? 'block overflow-x-auto' : viewMode === 'cards' ? 'hidden' : 'hidden md:block overflow-x-auto'}>
                <table className="w-full text-left text-sm">
                  <thead className="bg-muted/50 border-b border-border">
                    <tr>
                      <th className="px-5 py-3 font-semibold text-muted-foreground">Fazenda</th>
                      <th className="px-5 py-3 font-semibold text-muted-foreground">Produtor Responsável</th>
                      <th className="px-5 py-3 font-semibold text-muted-foreground">CAR / SIGEF</th>
                      <th className="px-5 py-3 font-semibold text-muted-foreground">Técnico Vistoriador</th>
                      <th className="px-5 py-3 font-semibold text-muted-foreground text-center">Etapa Processual</th>
                      <th className="px-5 py-3 font-semibold text-muted-foreground text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredProperties.map((prop: any) => (
                      <tr key={prop.id} className="hover:bg-primary/[0.03] transition-colors group">
                        <td className="px-5 py-3 font-medium text-foreground">{prop.nome_fazenda}</td>
                        <td className="px-5 py-3 text-muted-foreground">{prop.nome_produtor}</td>
                        <td className="px-5 py-3 text-muted-foreground font-mono text-xs">
                          {prop.origem_cadastro === 'SIGEF' ? (
                            <span className="text-[10px] bg-purple-50 text-purple-855 border border-purple-200 px-2 py-0.5 rounded font-bold uppercase">
                              SIGEF: {prop.codigo_sigef?.substring(0, 8)}...
                            </span>
                          ) : prop.origem_cadastro === 'KML' ? (
                            <span className="text-[10px] bg-sky-50 text-sky-855 border border-sky-200 px-2 py-0.5 rounded font-bold uppercase">
                              KML / KMZ
                            </span>
                          ) : (
                            prop.codigo_car || 'N/A'
                          )}
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex flex-col gap-1">
                            <select
                              value={prop.tecnico_id || ''}
                              onChange={(e) => handleAssignTechnician(prop.id, prop.auditId, e.target.value)}
                              className={`px-2.5 py-1 border rounded-md text-xs font-medium focus:ring-2 focus:ring-primary focus:border-transparent cursor-pointer transition-colors ${
                                !prop.tecnico_id
                                  ? 'bg-amber-50 border-amber-300 text-amber-900 font-bold'
                                  : 'bg-background border-input hover:border-primary/50'
                              }`}
                            >
                              <option value="">-- Sem Técnico --</option>
                              {technicians.map(t => (
                                <option key={t.id} value={t.id}>
                                  {t.nome}
                                </option>
                              ))}
                            </select>
                            {!prop.tecnico_id && (
                              <span className="text-[9px] font-black text-amber-800 uppercase tracking-wider">
                                ⚠ Aguardando atribuição
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-center">
                          <select
                            value={prop.etapa || 'Prospecção'}
                            onChange={(e) => handleUpdatePropEtapa(prop.id, prop.auditId, e.target.value as any)}
                            className="px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 outline-none cursor-pointer hover:bg-slate-100 transition-colors"
                          >
                            <option value="Prospecção">1. Prospecção</option>
                            <option value="Auditoria Prévia">2. Auditoria Prévia</option>
                            <option value="Auditoria Oficial">3. Auditoria Oficial</option>
                          </select>
                        </td>
                        <td className="px-5 py-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button 
                              onClick={() => setSelectedAuditForModal({
                                id: prop.auditId || `audit-${prop.id}`,
                                propriedade_id: prop.id,
                                status: prop.audit_status || 'Autoavaliação',
                                etapa: prop.etapa || 'Prospecção',
                                propriedades: prop
                              })}
                              className="group/btn text-[#1B7547] hover:text-[#15613a] font-extrabold text-xs bg-[#1B7547]/10 hover:bg-[#1B7547]/20 px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition-all duration-300 hover:scale-105 active:scale-95 border border-[#1B7547]/20 shadow-2xs cursor-pointer"
                              title="Visualizar Ficha Técnica & Panorama RTRS"
                            >
                              <Eye className="w-3.5 h-3.5 transition-transform group-hover/btn:scale-110 duration-300" /> 
                              <span>Panorama</span>
                            </button>

                            <button 
                              onClick={() => handleOpenPendencias(prop)}
                              className={`group/btn font-extrabold text-xs px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition-all duration-300 hover:scale-105 active:scale-95 border shadow-2xs cursor-pointer ${
                                prop.pend_em_analise_count > 0
                                  ? 'text-indigo-900 hover:text-indigo-950 bg-indigo-100/90 hover:bg-indigo-200/80 border-indigo-300'
                                  : 'text-amber-800 hover:text-amber-900 bg-amber-100/80 hover:bg-amber-200/80 border-amber-200/80'
                              }`}
                              title={prop.pend_em_analise_count > 0 ? `${prop.pend_em_analise_count} resolução(ões) do produtor aguardando análise` : 'Gerenciar Pendências'}
                            >
                              <ClipboardList className="w-3.5 h-3.5 transition-transform group-hover/btn:scale-110 duration-300" /> 
                              <span>Pendências</span>
                              {prop.pend_em_analise_count > 0 && (
                                <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[10px] font-black animate-pulse">
                                  {prop.pend_em_analise_count}
                                </span>
                              )}
                            </button>
                            <button 
                              onClick={() => navigate('/app/gestor/mapa')}
                              className="group/btn text-[#1B7547] hover:text-[#15613a] font-extrabold text-xs bg-[#1B7547]/10 hover:bg-[#1B7547]/20 px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition-all duration-300 hover:scale-105 active:scale-95 cursor-pointer"
                            >
                              <MapPin className="w-3.5 h-3.5 transition-transform group-hover/btn:scale-110 duration-300" /> 
                              <span>Mapa</span>
                            </button>
                            <button 
                              onClick={() => handleOpenEdit(prop)}
                              className="p-2 text-slate-400 hover:text-[#1B7547] hover:bg-[#1B7547]/10 rounded-xl transition-all duration-300 hover:scale-110 active:scale-90 cursor-pointer"
                              title="Editar Propriedade"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button 
                              onClick={() => handleOpenDelete(prop)}
                              className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all duration-300 hover:scale-110 active:scale-90 cursor-pointer"
                              title="Excluir Propriedade"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Modal Formulário */}
      <Modal 
        isOpen={isFormOpen} 
        onClose={() => setIsFormOpen(false)} 
        title={editingProp ? "Editar Propriedade" : "Nova Propriedade"}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-extrabold text-slate-700 uppercase tracking-wider">
                Produtor Rural Responsável
              </span>
            </div>

            <div className="flex p-1 bg-slate-200/70 rounded-xl">
              <button
                type="button"
                onClick={() => setProdutorMode('existente')}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  produtorMode === 'existente'
                    ? 'bg-white text-slate-800 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Produtor Já Cadastrado
              </button>
              <button
                type="button"
                onClick={() => {
                  setProdutorMode('novo');
                  setFormData(prev => ({ ...prev, produtor_id: '' }));
                }}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  produtorMode === 'novo'
                    ? 'bg-white text-slate-800 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Cadastrar Novo Produtor
              </button>
            </div>

            {produtorMode === 'existente' ? (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-600 uppercase">Buscar Produtor Cadastrado</label>
                  <ProducerInput
                    producers={producers}
                    selectedId={formData.produtor_id}
                    onChange={(selectedId) => {
                      const prod = producers.find(p => p.id === selectedId);
                      if (prod) {
                        setFormData(prev => ({
                          ...prev,
                          produtor_id: prod.id,
                          nome_produtor: prod.nome || '',
                          email_produtor: prod.email || '',
                          telefone_produtor: prod.telefone || ''
                        }));
                      } else {
                        setFormData(prev => ({
                          ...prev,
                          produtor_id: '',
                          nome_produtor: '',
                          email_produtor: '',
                          telefone_produtor: ''
                        }));
                      }
                    }}
                    onCreateNew={(typedName) => {
                      setProdutorMode('novo');
                      setFormData(prev => ({
                        ...prev,
                        produtor_id: '',
                        nome_produtor: typedName,
                        email_produtor: '',
                        telefone_produtor: ''
                      }));
                    }}
                    placeholder="Digite o nome, e-mail ou telefone do produtor..."
                    required
                  />
                </div>

                {formData.produtor_id && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-600 uppercase">E-mail de Contato</label>
                      <input 
                        type="email"
                        placeholder="produtor@email.com"
                        value={formData.email_produtor || ''}
                        onChange={e => setFormData({...formData, email_produtor: e.target.value})}
                        className="w-full px-3 py-2 bg-background border border-input rounded-xl focus:ring-2 focus:ring-primary focus:border-transparent text-xs font-medium"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-600 uppercase">Telefone / WhatsApp</label>
                      <input 
                        type="tel"
                        placeholder="(67) 99999-9999"
                        value={formData.telefone_produtor || ''}
                        onChange={e => setFormData({...formData, telefone_produtor: e.target.value})}
                        className="w-full px-3 py-2 bg-background border border-input rounded-xl focus:ring-2 focus:ring-primary focus:border-transparent text-xs font-medium"
                      />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-700 uppercase">Nome Completo do Produtor</label>
                  <input 
                    required
                    placeholder="Ex: João da Silva"
                    value={formData.nome_produtor}
                    onChange={e => setFormData({...formData, nome_produtor: e.target.value})}
                    className="w-full px-3 py-2 bg-background border border-input rounded-xl focus:ring-2 focus:ring-primary focus:border-transparent text-sm font-medium"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-700 uppercase">E-mail de Contato</label>
                  <input 
                    required
                    type="email"
                    placeholder="produtor@email.com"
                    value={formData.email_produtor || ''}
                    onChange={e => setFormData({...formData, email_produtor: e.target.value})}
                    className="w-full px-3 py-2 bg-background border border-input rounded-xl focus:ring-2 focus:ring-primary focus:border-transparent text-sm font-medium"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-700 uppercase">Telefone / WhatsApp</label>
                  <input 
                    type="tel"
                    placeholder="(67) 99999-9999"
                    value={formData.telefone_produtor || ''}
                    onChange={e => setFormData({...formData, telefone_produtor: e.target.value})}
                    className="w-full px-3 py-2 bg-background border border-input rounded-xl focus:ring-2 focus:ring-primary focus:border-transparent text-sm font-medium"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700 uppercase">Área Plantada de Soja da Fazenda (ha)</label>
            <input 
              type="number"
              step="0.1"
              placeholder="Ex: 1500 (hectares)"
              value={formData.area_soja_ha || ''}
              onChange={e => setFormData({...formData, area_soja_ha: e.target.value})}
              className="w-full px-3 py-2 bg-background border border-input rounded-xl focus:ring-2 focus:ring-primary focus:border-transparent text-sm font-medium"
            />
          </div>

          <PropertyCodeInput
            initialNomeFazenda={formData.nome_fazenda}
            initialCodigoCar={formData.codigo_car}
            onChange={(data) => {
              setFormData(prev => ({
                ...prev,
                nome_fazenda: data.nome_fazenda,
                codigo_car: data.codigo_car,
                codigo_sigef: data.codigo_sigef,
                origem_cadastro: data.origem,
                geom: data.geom
              }));
            }}
          />
          <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-border">
            <button 
              type="button"
              onClick={() => setIsFormOpen(false)}
              className="px-4 py-2 font-medium text-sm rounded-md bg-secondary text-secondary-foreground hover:bg-secondary/80 transition-colors"
            >
              Cancelar
            </button>
            <button 
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2 font-medium text-sm rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors flex items-center gap-2 cursor-pointer"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {editingProp ? "Salvar Alterações" : "Criar Propriedade"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Deleção */}
      <ConfirmDelete 
        isOpen={isDeleteOpen}
        onClose={() => setIsDeleteOpen(false)}
        onConfirm={handleDelete}
        title="Excluir Propriedade"
        description={`Tem certeza que deseja excluir a propriedade "${itemToDelete?.nome_fazenda}"? Esta ação não pode ser desfeita e removerá todos os dados vinculados a ela.`}
      />

      {/* Modal Unificado de Pendências */}
      <PendenciasManagerModal
        isOpen={!!selectedPropForPends}
        propriedade={selectedPropForPends}
        role="gestor"
        technicians={technicians}
        onPendenciasChanged={(propId, nextList) => {
          const emAnaliseCount = nextList.filter((p) => p.status === 'Em Análise').length;
          const abertasCount = nextList.filter((p) => p.status === 'Pendente' || p.status === 'Em Análise').length;
          setPropriedades((prev) =>
            prev.map((pr) =>
              pr.id === propId
                ? { ...pr, pend_em_analise_count: emAnaliseCount, pend_abertas_count: abertasCount }
                : pr
            )
          );
        }}
        onClose={() => setSelectedPropForPends(null)}
      />

      {selectedAuditForModal && (
        <AuditDetailModal
          isOpen={!!selectedAuditForModal}
          onClose={() => setSelectedAuditForModal(null)}
          auditoria={selectedAuditForModal}
          onOpenPendencias={(p) => {
            setSelectedAuditForModal(null);
            handleOpenPendencias(p || selectedAuditForModal.propriedades);
          }}
        />
      )}
    </div>
  );
}
