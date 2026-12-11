-- ============================================================================
-- 053_auto_resolve_propriedades_geom.sql
-- Auto-resolve geometria, codigo_car completo e municipio em public.propriedades
-- a partir de public.imoveis_car e public.imoveis_sigef (match exato ou prefixo unico).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.trg_auto_resolve_propriedade_geom()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  clean_car   text;
  clean_sigef text;
  v_geom      geometry;
  v_cod       text;
  v_mun       text;
  v_cnt       integer;
BEGIN
  -- Apenas executa quando geom esta nulo ou quando codigo_car/codigo_sigef mudou em UPDATE
  IF NOT (
    NEW.geom IS NULL
    OR (
      TG_OP = 'UPDATE'
      AND (
        NEW.codigo_car IS DISTINCT FROM OLD.codigo_car
        OR NEW.codigo_sigef IS DISTINCT FROM OLD.codigo_sigef
      )
    )
  ) THEN
    RETURN NEW;
  END IF;

  -- 1. Resolucao via CAR (codigo_car com >= 15 caracteres)
  clean_car := NULLIF(TRIM(COALESCE(NEW.codigo_car, '')), '');
  IF clean_car IS NOT NULL AND LENGTH(clean_car) >= 15 THEN
    -- 1a. Match exato
    SELECT
      c.geom,
      COALESCE(NULLIF(TRIM(c.cod_imovel), ''), NULLIF(TRIM(c.codigosica), ''), NULLIF(TRIM(c.numerocar), '')),
      c.municipio
    INTO v_geom, v_cod, v_mun
    FROM public.imoveis_car c
    WHERE c.geom IS NOT NULL
      AND (
        c.cod_imovel = clean_car
        OR c.codigosica = clean_car
        OR c.numerocar = clean_car
      )
    LIMIT 1;

    -- 1b. Match por prefixo unico (somente quando count(*) = 1)
    IF v_geom IS NULL THEN
      SELECT COUNT(*)
      INTO v_cnt
      FROM public.imoveis_car c
      WHERE c.geom IS NOT NULL
        AND (
          c.cod_imovel ILIKE clean_car || '%'
          OR c.codigosica ILIKE clean_car || '%'
        );

      IF v_cnt = 1 THEN
        SELECT
          c.geom,
          COALESCE(NULLIF(TRIM(c.cod_imovel), ''), NULLIF(TRIM(c.codigosica), '')),
          c.municipio
        INTO v_geom, v_cod, v_mun
        FROM public.imoveis_car c
        WHERE c.geom IS NOT NULL
          AND (
            c.cod_imovel ILIKE clean_car || '%'
            OR c.codigosica ILIKE clean_car || '%'
          )
        LIMIT 1;
      END IF;
    END IF;

    IF v_geom IS NOT NULL THEN
      NEW.geom := ST_SetSRID(v_geom, 4326);
      NEW.codigo_car := COALESCE(NULLIF(TRIM(v_cod), ''), NEW.codigo_car);

      IF v_mun IS NOT NULL
         AND TRIM(v_mun) <> ''
         AND (
           NEW.municipio IS NULL
           OR TRIM(NEW.municipio) = ''
           OR NEW.municipio IN ('Geral, MS', 'Mato Grosso do Sul')
         ) THEN
        NEW.municipio := TRIM(v_mun);
      END IF;
    END IF;
  END IF;

  -- 2. Resolucao via SIGEF (quando geom continua nulo e codigo_sigef >= 8 caracteres)
  clean_sigef := NULLIF(TRIM(COALESCE(NEW.codigo_sigef, '')), '');
  IF NEW.geom IS NULL AND clean_sigef IS NOT NULL AND LENGTH(clean_sigef) >= 8 THEN
    v_geom := NULL;
    v_mun := NULL;

    -- 2a. Match exato
    SELECT s.geom, s.municipio_
    INTO v_geom, v_mun
    FROM public.imoveis_sigef s
    WHERE s.geom IS NOT NULL
      AND (
        s.parcela_co = clean_sigef
        OR s.codigo_imo = clean_sigef
      )
    LIMIT 1;

    -- 2b. Match por prefixo unico (somente quando count(*) = 1)
    IF v_geom IS NULL THEN
      SELECT COUNT(*)
      INTO v_cnt
      FROM public.imoveis_sigef s
      WHERE s.geom IS NOT NULL
        AND (
          s.parcela_co ILIKE clean_sigef || '%'
          OR s.codigo_imo ILIKE clean_sigef || '%'
        );

      IF v_cnt = 1 THEN
        SELECT s.geom, s.municipio_
        INTO v_geom, v_mun
        FROM public.imoveis_sigef s
        WHERE s.geom IS NOT NULL
          AND (
            s.parcela_co ILIKE clean_sigef || '%'
            OR s.codigo_imo ILIKE clean_sigef || '%'
          )
        LIMIT 1;
      END IF;
    END IF;

    IF v_geom IS NOT NULL THEN
      NEW.geom := ST_SetSRID(v_geom, 4326);

      IF v_mun IS NOT NULL
         AND TRIM(v_mun) <> ''
         AND (
           NEW.municipio IS NULL
           OR TRIM(NEW.municipio) = ''
           OR NEW.municipio IN ('Geral, MS', 'Mato Grosso do Sul')
         ) THEN
        NEW.municipio := TRIM(v_mun);
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS auto_resolve_propriedade_geom ON public.propriedades;
CREATE TRIGGER auto_resolve_propriedade_geom
  BEFORE INSERT OR UPDATE ON public.propriedades
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_auto_resolve_propriedade_geom();

-- Backfill idempotente para propriedades existentes sem geometria
UPDATE public.propriedades
SET codigo_car = codigo_car
WHERE geom IS NULL
  AND (codigo_car IS NOT NULL OR codigo_sigef IS NOT NULL);
