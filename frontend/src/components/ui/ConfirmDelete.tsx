import ConfirmAction from './ConfirmAction';

interface ConfirmDeleteProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
}

export default function ConfirmDelete({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
}: ConfirmDeleteProps) {
  return (
    <ConfirmAction
      isOpen={isOpen}
      onClose={onClose}
      onConfirm={onConfirm}
      title={title}
      description={description}
      confirmText="Excluir Definitivamente"
      actionType="danger"
    />
  );
}
