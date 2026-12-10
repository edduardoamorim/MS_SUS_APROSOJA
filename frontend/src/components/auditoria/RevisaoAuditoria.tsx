import AuditUnifiedInspectionModal from './AuditUnifiedInspectionModal';

export interface Props {
  auditoriaId?: string;
  propriedadeId?: string;
  propriedadeNome: string;
  etapaAtual?: 'Prospecção' | 'Auditoria Prévia' | 'Auditoria Oficial' | string;
  statusAtual?: string;
  onClose: () => void;
  onApproveNextStage?: (
    nextEtapa: 'Auditoria Prévia' | 'Auditoria Oficial',
    nextStatus: string,
    parecerGestor?: string
  ) => void;
  onApproveCertify?: (parecerGestor?: string) => void;
  onReject: (motivoReprovacao: string) => void;
  onApprove?: () => void;
}

export default function RevisaoAuditoria(props: Props) {
  return (
    <AuditUnifiedInspectionModal
      isOpen={true}
      mode="deliberacao"
      auditoriaId={props.auditoriaId}
      propriedadeId={props.propriedadeId}
      propriedadeNome={props.propriedadeNome}
      etapaAtual={props.etapaAtual}
      statusAtual={props.statusAtual}
      onClose={props.onClose}
      onApproveNextStage={props.onApproveNextStage}
      onApproveCertify={props.onApproveCertify}
      onReject={props.onReject}
      onApprove={props.onApprove}
    />
  );
}
