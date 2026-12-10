import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  X,
} from 'lucide-react';
import { cleanEvidenceUrl, isPdfEvidence } from '../../lib/evidenceService';

export interface EvidencePreviewModalProps {
  url: string | null;
  onClose: () => void;
  title?: string;
  onRecoverUrl?: (failedUrl: string) => Promise<string | null>;
}

export default function EvidencePreviewModal({
  url,
  onClose,
  title,
  onRecoverUrl,
}: EvidencePreviewModalProps) {
  const normalizedInput = url ? cleanEvidenceUrl(url) : null;
  const [activeUrl, setActiveUrl] = useState<string | null>(normalizedInput);
  const [imgError, setImgError] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [attemptedAutoRecover, setAttemptedAutoRecover] = useState(false);

  useEffect(() => {
    setActiveUrl(url ? cleanEvidenceUrl(url) : null);
    setImgError(false);
    setRecovering(false);
    setAttemptedAutoRecover(false);
  }, [url]);

  if (!activeUrl) return null;

  const isPdf = isPdfEvidence(activeUrl);
  const isExternalHttp =
    activeUrl.startsWith('http') && !activeUrl.includes('data:image/svg');

  const handleManualRecover = async () => {
    if (!onRecoverUrl || !activeUrl) return;
    setRecovering(true);
    setImgError(false);
    try {
      const recovered = await onRecoverUrl(activeUrl);
      if (recovered && recovered !== activeUrl) {
        setActiveUrl(cleanEvidenceUrl(recovered) || recovered);
        setImgError(false);
      } else {
        setImgError(true);
      }
    } catch {
      setImgError(true);
    } finally {
      setRecovering(false);
    }
  };

  if (isPdf) {
    return createPortal(
      <div
        className="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-md flex flex-col items-center justify-center p-4 animate-fadeIn"
        onClick={onClose}
      >
        <div
          className="relative w-full max-w-5xl h-[88vh] flex flex-col bg-slate-900 rounded-3xl overflow-hidden border border-slate-700 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-5 sm:px-6 py-3.5 bg-slate-800 border-b border-slate-700 text-white gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="w-5 h-5 text-emerald-400 shrink-0" />
              <span className="font-extrabold text-xs sm:text-sm truncate">
                {title || 'Visualizador de Documento PDF'}
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <a
                href={activeUrl}
                download="documento.pdf"
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition-all flex items-center gap-1.5 shadow-sm"
              >
                <Download className="w-4 h-4" />
                <span>Baixar / Abrir PDF</span>
              </a>
              <button
                type="button"
                onClick={onClose}
                className="text-slate-400 hover:text-white p-1.5 rounded-full hover:bg-slate-700 transition-colors cursor-pointer"
                aria-label="Fechar visualizador"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="flex-1 w-full h-full bg-slate-950">
            <iframe
              src={activeUrl}
              className="w-full h-full border-none"
              title={title || 'Documento PDF'}
            />
          </div>
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-md flex flex-col items-center justify-center p-4 animate-fadeIn transition-all"
      onClick={onClose}
    >
      <div
        className="relative max-w-4xl max-h-[90vh] flex flex-col items-center bg-slate-900/95 p-4 rounded-3xl border border-slate-700 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute -top-3 -right-3 text-white bg-slate-800 hover:bg-slate-700 p-2 rounded-full transition-all cursor-pointer shadow-xl border border-slate-600 z-10"
          title="Fechar"
          aria-label="Fechar imagem"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="relative max-h-[75vh] overflow-hidden rounded-2xl flex items-center justify-center bg-slate-950 min-w-[280px] sm:min-w-[360px] min-h-[220px]">
          {recovering ? (
            <div className="p-8 text-center text-slate-400 flex flex-col items-center gap-2">
              <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
              <span className="text-xs font-bold">Localizando arquivo de evidência...</span>
            </div>
          ) : imgError ? (
            <div className="p-8 text-center max-w-md bg-slate-900/95 rounded-2xl border border-red-500/40">
              <AlertCircle className="w-10 h-10 text-red-400 mx-auto mb-2" />
              <p className="font-extrabold text-sm text-red-300 mb-1">
                Prévia Indisponível no Momento
              </p>
              <p className="text-xs text-slate-400 mb-4">
                Não foi possível renderizar esta imagem diretamente na janela atual.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onRecoverUrl && (
                  <button
                    type="button"
                    onClick={handleManualRecover}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-sm transition-all cursor-pointer"
                  >
                    Tentar Recarregar Evidência
                  </button>
                )}
                {isExternalHttp && (
                  <a
                    href={activeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-emerald-300 text-xs font-bold rounded-xl border border-slate-700 flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Abrir em nova guia</span>
                  </a>
                )}
              </div>
            </div>
          ) : (
            <img
              src={activeUrl}
              alt={title || 'Evidência Ampliada'}
              onError={async () => {
                if (onRecoverUrl && !attemptedAutoRecover) {
                  setAttemptedAutoRecover(true);
                  setRecovering(true);
                  try {
                    const recovered = await onRecoverUrl(activeUrl);
                    if (recovered && recovered !== activeUrl) {
                      setActiveUrl(cleanEvidenceUrl(recovered) || recovered);
                      setRecovering(false);
                      return;
                    }
                  } catch {
                    // segue para fallback de erro
                  }
                  setRecovering(false);
                }
                setImgError(true);
              }}
              className="max-w-full max-h-[75vh] object-contain rounded-xl"
            />
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between w-full px-2 gap-3">
          <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{title || 'Evidência Comprovatória de Conformidade'}</span>
          </span>
          {isExternalHttp && (
            <div className="flex items-center gap-2">
              <a
                href={activeUrl}
                download
                target="_blank"
                rel="noreferrer"
                className="text-xs text-slate-200 hover:text-white font-bold flex items-center gap-1 bg-white/10 px-3 py-1.5 rounded-full border border-white/10 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Baixar</span>
              </a>
              <a
                href={activeUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-emerald-400 hover:text-white underline font-bold flex items-center gap-1 bg-white/10 px-3 py-1.5 rounded-full border border-white/10 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Abrir em nova guia</span>
              </a>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
