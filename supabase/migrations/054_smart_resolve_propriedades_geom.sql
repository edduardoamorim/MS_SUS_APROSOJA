-- ============================================================================
-- 054_smart_resolve_propriedades_geom.sql
-- Evolui public.trg_auto_resolve_propriedade_geom() com resolucao inteligente:
--   1a. Match exato (cod_imovel / codigosica / numerocar)
--   1b. Match alfanumerico sem pontuacao dentro do mesmo municipio IBGE
--   1c. Match por prefixo unico (count(*) = 1)
--   1d. Match tolerante a erro de digitacao / pontos deslocados via pg_trgm (>= 0.60)
--   2.  Fallback SIGEF (parcela_co / codigo_imo)
-- E aplica backfill seguro das propriedades reais sem poligono no banco.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.trg_auto_resolve_propriedade_geom()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  clean_car    text;
  clean_alnum  text;
  ibge_prefix  text;
  clean_sigef  text;
  v_geom       geometry;
  v_cod        text;
  v_mun        text;
  v_cnt        integer;
BEGIN
  -- Preserva geometrias explicitas passadas diretamente no UPDATE (ex: KML, mapa ou multi-parcela)
  IF TG_OP = 'UPDATE' AND NEW.geom IS NOT NULL AND NEW.geom IS DISTINCT FROM OLD.geom THEN
    RETURN NEW;
  END IF;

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

  -- 1. Resolucao via CAR
  clean_car := NULLIF(TRIM(COALESCE(NEW.codigo_car, '')), '');
  IF clean_car IS NOT NULL THEN
    clean_alnum := regexp_replace(UPPER(clean_car), '[^A-Z0-9]', '', 'g');

    -- 1a. Match exato (cod_imovel / codigosica >= 15 chars, ou numerocar CARMS...)
    IF LENGTH(clean_car) >= 15 OR UPPER(clean_car) LIKE 'CARMS%' THEN
      SELECT
        c.geom,
        COALESCE(NULLIF(TRIM(c.cod_imovel), ''), NULLIF(TRIM(c.codigosica), ''), NULLIF(TRIM(c.numerocar), '')),
        c.municipio
      INTO v_geom, v_cod, v_mun
      FROM public.imoveis_car c
      WHERE c.geom IS NOT NULL
        AND (
          c.cod_imovel = clean_car
          OR c.cod_imovel = UPPER(clean_car)
          OR c.codigosica = clean_car
          OR c.codigosica = UPPER(clean_car)
          OR c.numerocar = UPPER(clean_car)
        )
      LIMIT 1;
    END IF;

    -- 1b. Match alfanumerico sem pontuacao (quando >= 25 chars e prefixo UF+IBGE)
    IF v_geom IS NULL AND LENGTH(clean_alnum) >= 25 AND clean_alnum ~ '^MS[0-9]{7}' THEN
      ibge_prefix := LEFT(clean_alnum, 2) || '-' || SUBSTRING(clean_alnum FROM 3 FOR 7) || '-';
      SELECT
        c.geom,
        COALESCE(NULLIF(TRIM(c.cod_imovel), ''), NULLIF(TRIM(c.codigosica), '')),
        c.municipio
      INTO v_geom, v_cod, v_mun
      FROM public.imoveis_car c
      WHERE c.geom IS NOT NULL
        AND c.cod_imovel LIKE ibge_prefix || '%'
        AND regexp_replace(UPPER(c.cod_imovel), '[^A-Z0-9]', '', 'g') = clean_alnum
      LIMIT 1;
    END IF;

    -- 1c. Match por prefixo unico (somente quando count(*) = 1 e >= 15 chars)
    IF v_geom IS NULL AND LENGTH(clean_car) >= 15 THEN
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

    -- 1d. Match tolerante a erro de digitacao / pontos deslocados dentro do mesmo municipio (pg_trgm >= 0.60)
    IF v_geom IS NULL AND LENGTH(clean_alnum) >= 25 AND clean_alnum ~ '^MS[0-9]{7}' THEN
      ibge_prefix := LEFT(clean_alnum, 2) || '-' || SUBSTRING(clean_alnum FROM 3 FOR 7) || '-';
      SELECT
        c.geom,
        COALESCE(NULLIF(TRIM(c.cod_imovel), ''), NULLIF(TRIM(c.codigosica), '')),
        c.municipio
      INTO v_geom, v_cod, v_mun
      FROM public.imoveis_car c
      WHERE c.geom IS NOT NULL
        AND c.cod_imovel LIKE ibge_prefix || '%'
        AND similarity(regexp_replace(UPPER(c.cod_imovel), '[^A-Z0-9]', '', 'g'), clean_alnum) >= 0.60
      ORDER BY similarity(regexp_replace(UPPER(c.cod_imovel), '[^A-Z0-9]', '', 'g'), clean_alnum) DESC
      LIMIT 1;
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

-- ============================================================================
-- Backfill seguro das propriedades reais sem poligono
-- ============================================================================

-- 1. Fazenda Volta Grande (resolve automaticamente pela camada 1d pg_trgm)
UPDATE public.propriedades
SET codigo_car = codigo_car
WHERE id = 'eee29883-8055-4a64-b768-0a1b7f646211'
  AND geom IS NULL;

-- 2. Fazenda Água Tirada (CAR oficial de José Adolfo Lima Souza em Maracaju)
UPDATE public.propriedades
SET codigo_car = 'MS-5005400-CB90.A14E.7516.4D54.A678.45DB.9F64.B2A5'
WHERE id = '864b4443-76c4-45a2-9364-f1945318300d'
  AND geom IS NULL;

-- 3. Faz. Alto piquiri (CAR oficial único em Sonora - Família Introvini)
UPDATE public.propriedades
SET codigo_car = 'MS-5007935-0347.09BC.AF63.4406.A3D3.E561.EA25.7977'
WHERE id = '866e2918-6c57-4bb2-870d-9062ac5e50d5'
  AND geom IS NULL;

-- 4. Confiança I e II (Paulo Keiji Matsumoto - união das 2 parcelas em Chapadão do Sul)
UPDATE public.propriedades
SET
  codigo_car = 'MS-5002951-38C6.3FC4.9797.4C5B.AF67.5F7C.1AB3.7ADE',
  municipio = 'CHAPADAO DO SUL',
  geom = (
    SELECT ST_SetSRID(ST_Multi(ST_Union(geom)), 4326)
    FROM public.imoveis_car
    WHERE cod_imovel IN (
      'MS-5002951-38C6.3FC4.9797.4C5B.AF67.5F7C.1AB3.7ADE',
      'MS-5002951-6C18.284A.A450.4A43.9A1F.1792.0FE8.B72B'
    )
  )
WHERE id = '58bb5948-cfcd-4090-9ee0-0c26311e8460'
  AND geom IS NULL;

-- 5. Faz. Vitórias (Paulo Keiji Matsumoto - união das parcelas Vitória I..VIII em Camapuã)
UPDATE public.propriedades
SET
  codigo_car = 'MS-5002605-4423.BB36.160F.4009.BF70.37A3.08FB.5631',
  municipio = 'CAMAPUA',
  geom = (
    SELECT ST_SetSRID(ST_Multi(ST_Union(geom)), 4326)
    FROM public.imoveis_car
    WHERE cod_imovel IN (
      'MS-5002605-4423.BB36.160F.4009.BF70.37A3.08FB.5631',
      'MS-5002605-991C.9E0A.A1F0.48FE.B663.A3DE.E27D.9640',
      'MS-5002605-98DE.4F0D.A31B.4123.8205.1DA9.67F1.015A',
      'MS-5002605-4C26.AA1E.0B86.4422.BBC6.89D1.E3F7.336E'
    )
  )
WHERE id = 'ab12cedc-b122-44fb-abf5-af1e860feb44'
  AND geom IS NULL;
