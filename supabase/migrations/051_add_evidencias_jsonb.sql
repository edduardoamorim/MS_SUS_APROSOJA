-- Migration 051: Suporte a multiplos anexos por criterio RTRS (evidencias JSONB)
-- 100% aditiva, idempotente e retrocompativel com evidencia_url e evidencia_uploaded_at.

ALTER TABLE public.respostas_auditoria
  ADD COLUMN IF NOT EXISTS evidencias JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Backfill seguro para evidencias existentes
UPDATE public.respostas_auditoria
SET evidencias = jsonb_build_array(
  jsonb_build_object(
    'url', TRIM(evidencia_url),
    'uploaded_at', to_char(COALESCE(evidencia_uploaded_at, updated_at, created_at, NOW()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  )
)
WHERE evidencia_url IS NOT NULL
  AND TRIM(evidencia_url) <> ''
  AND (evidencias IS NULL OR jsonb_typeof(evidencias) <> 'array' OR jsonb_array_length(evidencias) = 0);

-- Atualiza trigger para sincronizar evidencias <-> evidencia_url <-> evidencia_uploaded_at
CREATE OR REPLACE FUNCTION public.sync_evidencia_uploaded_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_evidencias_changed BOOLEAN := FALSE;
  v_last_uploaded_at TEXT;
BEGIN
  IF NEW.evidencias IS NULL OR jsonb_typeof(NEW.evidencias) <> 'array' THEN
    NEW.evidencias := '[]'::jsonb;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_evidencias_changed := jsonb_array_length(NEW.evidencias) > 0;
  ELSE
    v_evidencias_changed := NEW.evidencias IS DISTINCT FROM OLD.evidencias;
  END IF;

  IF v_evidencias_changed THEN
    IF jsonb_array_length(NEW.evidencias) = 0 THEN
      NEW.evidencia_url := NULL;
      NEW.evidencia_uploaded_at := NULL;
    ELSE
      NEW.evidencia_url := NULLIF(TRIM(COALESCE(NEW.evidencias->0->>'url', '')), '');
      v_last_uploaded_at := NULLIF(TRIM(COALESCE(NEW.evidencias->(jsonb_array_length(NEW.evidencias) - 1)->>'uploaded_at', '')), '');
      IF v_last_uploaded_at IS NOT NULL THEN
        BEGIN
          NEW.evidencia_uploaded_at := v_last_uploaded_at::timestamptz;
        EXCEPTION WHEN OTHERS THEN
          NEW.evidencia_uploaded_at := COALESCE(OLD.evidencia_uploaded_at, NOW());
        END;
      ELSE
        NEW.evidencia_uploaded_at := COALESCE(OLD.evidencia_uploaded_at, NOW());
      END IF;
    END IF;
  ELSE
    IF NEW.evidencia_url IS NULL OR TRIM(NEW.evidencia_url) = '' THEN
      NEW.evidencias := '[]'::jsonb;
      NEW.evidencia_uploaded_at := NULL;
    ELSIF TG_OP = 'INSERT' OR NEW.evidencia_url IS DISTINCT FROM OLD.evidencia_url THEN
      NEW.evidencia_uploaded_at := COALESCE(NEW.evidencia_uploaded_at, NOW());
      NEW.evidencias := jsonb_build_array(
        jsonb_build_object(
          'url', TRIM(NEW.evidencia_url),
          'uploaded_at', to_char(NEW.evidencia_uploaded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        )
      );
    ELSE
      NEW.evidencias := COALESCE(OLD.evidencias, '[]'::jsonb);
      NEW.evidencia_uploaded_at := COALESCE(
        OLD.evidencia_uploaded_at,
        NEW.evidencia_uploaded_at,
        OLD.updated_at,
        OLD.created_at,
        NOW()
      );
    END IF;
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
