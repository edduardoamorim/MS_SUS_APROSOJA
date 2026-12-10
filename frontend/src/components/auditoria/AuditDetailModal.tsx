import AuditUnifiedInspectionModal from './AuditUnifiedInspectionModal';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  auditoria: any;
  onStartVisita?: (auditoria: any) => void;
  onOpenPendencias?: (propriedade: any) => void;
  onDeliberar?: (auditoria: any) => void;
  startVisitaLabel?: string;
}

export default function AuditDetailModal({
  isOpen,
  onClose,
  auditoria,
  onStartVisita,
  onOpenPendencias,
  onDeliberar,
  startVisitaLabel,
}: Props) {
  return (
    <AuditUnifiedInspectionModal
      isOpen={isOpen}
      mode="inspecao"
      onClose={onClose}
      auditoria={auditoria}
      onStartVisita={onStartVisita}
      onOpenPendencias={onOpenPendencias}
      onDeliberar={onDeliberar}
      startVisitaLabel={startVisitaLabel}
    />
  );
}
