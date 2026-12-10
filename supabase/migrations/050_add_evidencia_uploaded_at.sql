-- Migration 050: Adiciona evidencia_uploaded_at em respostas_auditoria (100% aditiva e idempotente)
-- Mantem a data real de envio da foto/arquivo intacta mesmo quando texto ou status sao editados.

ALTER TABLE public.respostas_auditoria
  ADD COLUMN IF NOT EXISTS evidencia_uploaded_at TIMESTAMPTZ;

-- Backfill seguro para evidencias ja existentes:
-- extrai o timestamp em ms do nome do arquivo (ex.: ..._1789589068183.png) quando plausivel,
-- caso contrario usa COALESCE(updated_at, created_at, NOW()).
UPDATE public.respostas_auditoria
SET evidencia_uploaded_at = COALESCE(
  CASE
    WHEN (regexp_match(evidencia_url, '_([0-9]{13})\.[a-zA-Z0-9]+(?:\?.*)?$'))[1] IS NOT NULL
      AND ((regexp_match(evidencia_url, '_([0-9]{13})\.[a-zA-Z0-9]+(?:\?.*)?$'))[1])::BIGINT > 1577836800000
      AND ((regexp_match(evidencia_url, '_([0-9]{13})\.[a-zA-Z0-9]+(?:\?.*)?$'))[1])::BIGINT < 4102444800000
    THEN to_timestamp((((regexp_match(evidencia_url, '_([0-9]{13})\.[a-zA-Z0-9]+(?:\?.*)?$'))[1])::DOUBLE PRECISION) / 1000.0)
    ELSE NULL
  END,
  updated_at,
  created_at,
  NOW()
)
WHERE evidencia_url IS NOT NULL
  AND TRIM(evidencia_url) <> ''
  AND evidencia_uploaded_at IS NULL;

CREATE OR REPLACE FUNCTION public.sync_evidencia_uploaded_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.evidencia_url IS NULL OR TRIM(NEW.evidencia_url) = '' THEN
    NEW.evidencia_uploaded_at := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.evidencia_uploaded_at := COALESCE(NEW.evidencia_uploaded_at, NOW());
  ELSIF NEW.evidencia_url IS DISTINCT FROM OLD.evidencia_url THEN
    NEW.evidencia_uploaded_at := COALESCE(NEW.evidencia_uploaded_at, NOW());
  ELSE
    NEW.evidencia_uploaded_at := COALESCE(
      OLD.evidencia_uploaded_at,
      NEW.evidencia_uploaded_at,
      OLD.updated_at,
      OLD.created_at,
      NOW()
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_evidencia_uploaded_at ON public.respostas_auditoria;

CREATE TRIGGER trg_sync_evidencia_uploaded_at
  BEFORE INSERT OR UPDATE ON public.respostas_auditoria
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_evidencia_uploaded_at();

NOTIFY pgrst, 'reload schema';
