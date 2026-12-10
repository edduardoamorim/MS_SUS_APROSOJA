import { ShieldAlert, CheckCircle2, AlertTriangle, ClipboardList, Users, Leaf, Package, Award } from 'lucide-react';

interface ProducerOnboardingSummaryProps {
  onboardingConcluido?: boolean | null;
  onboardingRespostas?: Record<string, any> | null;
  onboardingAlertas?: string[] | null;
  producerName?: string;
}

type Tone = 'good' | 'warn' | 'bad' | 'neutral';

function getToneClasses(tone: Tone): string {
  if (tone === 'good') return 'bg-emerald-50 text-emerald-900 border-emerald-200';
  if (tone === 'warn') return 'bg-amber-50 text-amber-900 border-amber-200';
  if (tone === 'bad') return 'bg-rose-50 text-rose-900 border-rose-200';
  return 'bg-slate-50 text-slate-700 border-slate-200';
}

export default function ProducerOnboardingSummary({
  onboardingConcluido,
  onboardingRespostas,
  onboardingAlertas,
  producerName
}: ProducerOnboardingSummaryProps) {
  const respostas = onboardingRespostas && typeof onboardingRespostas === 'object' ? onboardingRespostas : null;
  const alertas = Array.isArray(onboardingAlertas) ? onboardingAlertas.filter(Boolean) : [];

  if (!respostas && !onboardingConcluido) {
    return (
      <div className="bg-slate-50 border border-dashed border-slate-200 rounded-xl p-4 text-xs text-slate-500 flex items-center gap-2.5">
        <ClipboardList className="w-4 h-4 text-slate-400 shrink-0" />
        <span>
          O associado {producerName ? <strong className="text-slate-700">{producerName}</strong> : ''} ainda não concluiu o Diagnóstico Inicial (Onboarding) no Portal do Produtor.
        </span>
      </div>
    );
  }

  const q1Map: Record<string, { label: string; tone: Tone }> = {
    nao: { label: 'Sem conversão após 2016', tone: 'good' },
    sim_autorizado: { label: 'Conversão com autorização', tone: 'warn' },
    sim_sem_licenca: { label: 'Conversão sem licença (Alerta)', tone: 'bad' },
    nao_certeza: { label: 'Incerto — requer checagem', tone: 'warn' }
  };

  const q2Map: Record<string, { label: string; tone: Tone }> = {
    ativo: { label: 'CAR Ativo e Regular', tone: 'good' },
    em_analise: { label: 'CAR Em Análise / Pendente', tone: 'warn' },
    cancelado: { label: 'CAR Cancelado / Suspenso', tone: 'bad' }
  };

  const q3Map: Record<string, { label: string; tone: Tone }> = {
    conforme: { label: 'RL/APP em conformidade', tone: 'good' },
    com_pra: { label: 'Passivo com PRA ativo', tone: 'warn' },
    sem_pra: { label: 'Passivo sem PRA formalizado', tone: 'bad' }
  };

  const q5Map: Record<string, { label: string; tone: Tone }> = {
    sim_conforme: { label: '100% conforme NR-31', tone: 'good' },
    parcialmente: { label: 'Adequação parcial necessária', tone: 'warn' },
    nao_se_aplica: { label: 'Sem alojamento / N/A', tone: 'neutral' }
  };

  const q6Map: Record<string, { label: string; tone: Tone }> = {
    sim_adequado: { label: 'Depósito padronizado', tone: 'good' },
    em_adequacao: { label: 'Em adequação', tone: 'warn' },
    nao_adequado: { label: 'Não adequado (P5 RTRS)', tone: 'bad' }
  };

  const q1 = q1Map[respostas?.q1_conversao_vegetacao] || { label: respostas?.q1_conversao_vegetacao || 'Não informado', tone: 'neutral' as Tone };
  const q2 = q2Map[respostas?.q2_status_car] || { label: respostas?.q2_status_car || 'Não informado', tone: 'neutral' as Tone };
  const q3 = q3Map[respostas?.q3_passivo_ambiental] || { label: respostas?.q3_passivo_ambiental || 'Não informado', tone: 'neutral' as Tone };
  const q5 = q5Map[respostas?.q5_alojamento_epi] || { label: respostas?.q5_alojamento_epi || 'Não informado', tone: 'neutral' as Tone };
  const q6 = q6Map[respostas?.q6_deposito_defensivos] || { label: respostas?.q6_deposito_defensivos || 'Não informado', tone: 'neutral' as Tone };

  const cltCount = Number(respostas?.q4_qtd_trabalhadores_clt ?? 0);
  const tercCount = Number(respostas?.q4_qtd_trabalhadores_terceirizados ?? 0);
  const outrasCert =
    respostas?.q7_outras_certificacoes === 'sim'
      ? `Sim (${respostas?.q7_quais_certificacoes || 'não especificadas'})`
      : respostas?.q7_outras_certificacoes === 'nao'
      ? 'Nenhuma outra certificação'
      : 'Não informado';

  const items: Array<{ label: string; value: string; tone: Tone; icon: any }> = [
    { label: '1. Marco Temporal 2016', value: q1.label, tone: q1.tone, icon: Leaf },
    { label: '2. Situação do CAR', value: q2.label, tone: q2.tone, icon: ShieldAlert },
    { label: '3. Passivo RL / APP', value: q3.label, tone: q3.tone, icon: AlertTriangle },
    { label: '4. Equipe (CLT / Terceiros)', value: `${cltCount} CLT • ${tercCount} Terceirizado(s)`, tone: 'neutral', icon: Users },
    { label: '5. Alojamento & EPI (NR-31)', value: q5.label, tone: q5.tone, icon: CheckCircle2 },
    { label: '6. Depósito de Defensivos', value: q6.label, tone: q6.tone, icon: Package },
    { label: '7. Outras Certificações', value: outrasCert, tone: respostas?.q7_outras_certificacoes === 'sim' ? 'good' : 'neutral', icon: Award }
  ];

  return (
    <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 space-y-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <h4 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider flex items-center gap-2">
          <ClipboardList className="w-4 h-4 text-[#1B7547]" />
          <span>Diagnóstico Inicial Declarado pelo Associado</span>
        </h4>
        <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
          Onboarding Concluído
        </span>
      </div>

      {alertas.length > 0 && (
        <div className="bg-amber-50/90 border border-amber-200 rounded-xl p-3 space-y-1.5">
          <span className="text-[10px] font-black uppercase tracking-wider text-amber-900 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            Alertas Críticos Identificados ({alertas.length})
          </span>
          <ul className="space-y-1 text-xs text-amber-950 font-medium">
            {alertas.map((al, i) => (
              <li key={i} className="leading-snug">{al}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {items.map((item) => {
          const IconComp = item.icon;
          return (
            <div
              key={item.label}
              className={`p-2.5 rounded-xl border text-xs flex items-start gap-2.5 ${getToneClasses(item.tone)}`}
            >
              <IconComp className="w-4 h-4 shrink-0 mt-0.5 opacity-80" />
              <div className="min-w-0">
                <span className="text-[10px] font-extrabold uppercase tracking-wider opacity-75 block">
                  {item.label}
                </span>
                <span className="font-bold leading-snug block mt-0.5">{item.value}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
