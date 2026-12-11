-- Otimiza buscas ILIKE em imoveis_car (316 MB / 84.9k linhas) e imoveis_sigef (111 MB / 84.3k linhas)
-- eliminando full table scans que esgotam o Disk IO Budget no Supabase.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_imoveis_car_cod_imovel_trgm
  ON public.imoveis_car USING gin (cod_imovel gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_car_codigosica_trgm
  ON public.imoveis_car USING gin (codigosica gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_car_numerocar_trgm
  ON public.imoveis_car USING gin (numerocar gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_car_nomeprop_1_trgm
  ON public.imoveis_car USING gin (nomeprop_1 gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_car_nome_imovel_trgm
  ON public.imoveis_car USING gin (nome_imovel gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_sigef_parcela_co_trgm
  ON public.imoveis_sigef USING gin (parcela_co gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_sigef_codigo_imo_trgm
  ON public.imoveis_sigef USING gin (codigo_imo gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_sigef_nome_area_trgm
  ON public.imoveis_sigef USING gin (nome_area gin_trgm_ops);

ANALYZE public.imoveis_car;
ANALYZE public.imoveis_sigef;
