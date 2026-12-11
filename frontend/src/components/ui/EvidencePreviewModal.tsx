import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  X,
} from 'lucide-react';
import { cleanEvidenceUrl, isPdfEvidence } from '../../lib/evidenceService';

export interface EvidencePreviewModalProps {
  url: string | null;
  urls?: string[] | null;
  initialIndex?: number;
  onClose: () => void;
  title?: string;
  onRecoverUrl?: (failedUrl: string) => Promise<string | null>;
}

export default function EvidencePreviewModal({
  url,
  urls,
  initialIndex = 0,
  onClose,
  title,
  onRecoverUrl,
}: EvidencePreviewModalProps) {
  const galleryUrls = useMemo(() => {
    const rawList = urls && urls.length > 0 ? urls : url ? [url] : [];
    const seen = new Set<string>();
    const cleanList: string[] = [];
    rawList.forEach((raw) => {
      const cleaned = cleanEvidenceUrl(raw);
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        cleanList.push(cleaned);
      }
    });
    return cleanList;
  }, [url, urls]);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [recoveredOverride, setRecoveredOverride] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [attemptedAutoRecover, setAttemptedAutoRecover] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const activeUrl = recoveredOverride || galleryUrls[currentIndex] || null;

  useEffect(() => {
    const safeIdx = Math.max(0, Math.min(initialIndex, Math.max(0, galleryUrls.length - 1)));
    setCurrentIndex(safeIdx);
    setRecoveredOverride(null);
    setImgError(false);
    setImgLoaded(false);
    setRecovering(false);
    setAttemptedAutoRecover(false);
  }, [url, urls, initialIndex, galleryUrls.length]);

  useEffect(() => {
    setRecoveredOverride(null);
    setImgError(false);
    setImgLoaded(false);
    setRecovering(false);
    setAttemptedAutoRecover(false);
  }, [currentIndex]);

  useEffect(() => {
    setImgLoaded(false);
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [activeUrl]);

  useEffect(() => {
    if (galleryUrls.length === 0) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight' && galleryUrls.length > 1) {
        setCurrentIndex((prev) => (prev + 1) % galleryUrls.length);
      } else if (e.key === 'ArrowLeft' && galleryUrls.length > 1) {
        setCurrentIndex((prev) => (prev - 1 + galleryUrls.length) % galleryUrls.length);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [galleryUrls.length, onClose]);

  if (!activeUrl) return null;

  const hasMultiple = galleryUrls.length > 1;
  const goPrev = () => setCurrentIndex((prev) => (prev - 1 + galleryUrls.length) % galleryUrls.length);
  const goNext = () => setCurrentIndex((prev) => (prev + 1) % galleryUrls.length);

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
        setRecoveredOverride(cleanEvidenceUrl(recovered) || recovered);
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

  const renderThumbnailsBar = () => {
    if (!hasMultiple) return null;
    return (
      <div className="flex items-center gap-2 overflow-x-auto max-w-full px-2 py-1">
        {galleryUrls.map((gUrl, idx) => {
          const isThumbPdf = isPdfEvidence(gUrl);
          const isActive = idx === currentIndex;
          return (
            <button
              key={`${gUrl}-${idx}`}
              type="button"
              onClick={() => setCurrentIndex(idx)}
              className={`w-12 h-12 rounded-xl overflow-hidden border-2 shrink-0 flex items-center justify-center transition-all cursor-pointer ${
                isActive
                  ? 'border-emerald-400 ring-2 ring-emerald-400/40 scale-105 bg-slate-800'
                  : 'border-slate-700 opacity-70 hover:opacity-100 bg-slate-900'
              }`}
              title={`Anexo ${idx + 1} de ${galleryUrls.length}`}
            >
              {isThumbPdf ? (
                <div className="flex flex-col items-center justify-center text-emerald-300">
                  <FileText className="w-4 h-4" />
                  <span className="text-[8px] font-black">PDF</span>
                </div>
              ) : (
                <img src={gUrl} alt={`Miniatura ${idx + 1}`} className="w-full h-full object-cover" />
              )}
            </button>
          );
        })}
      </div>
    );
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
              {hasMultiple && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-black shrink-0 border border-emerald-400/30">
                  {currentIndex + 1} de {galleryUrls.length}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {hasMultiple && (
                <div className="flex items-center gap-1 mr-1">
                  <button
                    type="button"
                    onClick={goPrev}
                    className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white cursor-pointer"
                    aria-label="Anexo anterior"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={goNext}
                    className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white cursor-pointer"
                    aria-label="Próximo anexo"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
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
          {hasMultiple && (
            <div className="bg-slate-900 border-t border-slate-800 px-4 py-2 flex justify-center">
              {renderThumbnailsBar()}
            </div>
          )}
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
        className="w-[94vw] max-w-4xl h-[86vh] max-h-[820px] flex flex-col bg-slate-900 rounded-3xl overflow-hidden border border-slate-700/80 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header Bar */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-slate-800/95 border-b border-slate-700/80 gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ImageIcon className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-xs sm:text-sm font-extrabold text-white truncate">
              Visualizador de Evidência
            </span>
            {hasMultiple && (
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-black shrink-0 border border-emerald-400/30">
                {currentIndex + 1} de {galleryUrls.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-300 hover:text-white hover:bg-slate-700/80 transition-colors cursor-pointer shrink-0"
            title="Fechar"
            aria-label="Fechar imagem"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Image Stage */}
        <div className="flex-1 min-h-0 w-full bg-slate-950 relative flex items-center justify-center p-3 sm:p-5 overflow-hidden">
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
            <>
              {!imgLoaded && !imgError && !recovering && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400 pointer-events-none z-10">
                  <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
                  <span className="text-xs font-bold">Carregando imagem...</span>
                </div>
              )}
              <img
                key={activeUrl}
                ref={imgRef}
                src={activeUrl}
                alt={title || 'Evidência Ampliada'}
                decoding="async"
                onLoad={() => setImgLoaded(true)}
                onError={async () => {
                  if (onRecoverUrl && !attemptedAutoRecover) {
                    setAttemptedAutoRecover(true);
                    setRecovering(true);
                    try {
                      const recovered = await onRecoverUrl(activeUrl);
                      if (recovered && recovered !== activeUrl) {
                        setRecoveredOverride(cleanEvidenceUrl(recovered) || recovered);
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
                className={`max-w-full max-h-full object-contain rounded-xl transition-opacity duration-300 ${
                  imgLoaded ? 'opacity-100' : 'opacity-0'
                }`}
              />
            </>
          )}

          {hasMultiple && (
            <>
              <button
                type="button"
                onClick={goPrev}
                className="absolute left-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700/80 flex items-center justify-center shadow-lg transition-all cursor-pointer backdrop-blur-xs"
                aria-label="Anexo anterior"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={goNext}
                className="absolute right-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700/80 flex items-center justify-center shadow-lg transition-all cursor-pointer backdrop-blur-xs"
                aria-label="Próximo anexo"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}
        </div>

        {/* Thumbnails Bar */}
        {hasMultiple && (
          <div className="bg-slate-900 border-t border-slate-800 px-4 py-2 flex justify-center shrink-0">
            {renderThumbnailsBar()}
          </div>
        )}

        {/* Structured Footer */}
        <div className="px-5 py-3.5 bg-slate-900 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span
              className="text-xs font-bold text-slate-200 line-clamp-2"
              title={title || 'Evidência Comprovatória de Conformidade'}
            >
              {title || 'Evidência Comprovatória de Conformidade'}
            </span>
          </div>
          {isExternalHttp && (
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={activeUrl}
                download
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors whitespace-nowrap no-underline"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Baixar</span>
              </a>
              <a
                href={activeUrl}
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-1.5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 hover:text-emerald-200 text-xs font-bold border border-emerald-500/30 flex items-center gap-1.5 transition-colors whitespace-nowrap no-underline"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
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
