-- =============================================================================
-- Migration 045: Políticas RLS Estritas por Perfil (AS RESTRICTIVE + Triggers)
-- =============================================================================
-- Utiliza políticas AS RESTRICTIVE (combinadas via AND com as políticas
-- permissivas existentes no PostgreSQL 17) e CREATE OR REPLACE TRIGGER,
-- garantindo proteção integral sem operações destrutivas (DROP).
-- =============================================================================

-- 1. Funções auxiliares SECURITY DEFINER
CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.role
  FROM public.perfis p
  WHERE auth.uid() IS NOT NULL
    AND (
      p.id = auth.uid()
      OR (
        COALESCE(auth.jwt() ->> 'email', '') <> ''
        AND lower(p.email) = lower(auth.jwt() ->> 'email')
      )
    )
    AND COALESCE(p.status, 'Ativo') <> 'Inativo'
  ORDER BY CASE WHEN p.id = auth.uid() THEN 0 ELSE 1 END
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND public.get_my_role() IS NOT NULL;
$$;

-- 2. Triggers de proteção de colunas privilegiadas
CREATE OR REPLACE FUNCTION public.trg_protect_perfis_sensitive_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
BEGIN
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_caller_role := public.get_my_role();
  IF v_caller_role = 'gestor' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_caller_role = 'tecnico' THEN
      NEW.role := 'produtor';
      NEW.status := COALESCE(NEW.status, 'Ativo');
    ELSE
      NEW.role := 'produtor';
      NEW.status := 'Ativo';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.role := OLD.role;
    NEW.status := OLD.status;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER protect_perfis_sensitive_fields
  BEFORE INSERT OR UPDATE ON public.perfis
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_protect_perfis_sensitive_fields();

CREATE OR REPLACE FUNCTION public.trg_protect_propriedades_privileged_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF public.get_my_role() = 'produtor' THEN
    NEW.etapa := OLD.etapa;
    NEW.tecnico_id := OLD.tecnico_id;
    NEW.produtor_id := OLD.produtor_id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER protect_propriedades_privileged_fields
  BEFORE UPDATE ON public.propriedades
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_protect_propriedades_privileged_fields();

-- 3. Políticas AS RESTRICTIVE (combinadas via AND com as permissivas existentes)
ALTER TABLE public.perfis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.propriedades ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auditorias ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.respostas_auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pendencias ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documentos_propriedade ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.perguntas_rtrs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imoveis_car ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imoveis_sigef ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  -- PERFIS
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perfis' AND policyname = 'rls_guard_perfis_sel') THEN
    CREATE POLICY "rls_guard_perfis_sel" ON public.perfis
      AS RESTRICTIVE FOR SELECT TO public
      USING (
        auth.uid() IS NOT NULL AND (
          public.get_my_role() IN ('gestor', 'tecnico')
          OR id = auth.uid()
          OR (
            COALESCE(auth.jwt() ->> 'email', '') <> ''
            AND lower(email) = lower(auth.jwt() ->> 'email')
          )
          OR (public.is_active_user() AND role = 'tecnico')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perfis' AND policyname = 'rls_guard_perfis_ins') THEN
    CREATE POLICY "rls_guard_perfis_ins" ON public.perfis
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (
        auth.uid() IS NOT NULL AND (
          public.get_my_role() IN ('gestor', 'tecnico')
          OR (
            id = auth.uid()
            AND role = 'produtor'
            AND COALESCE(status, 'Ativo') = 'Ativo'
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perfis' AND policyname = 'rls_guard_perfis_upd') THEN
    CREATE POLICY "rls_guard_perfis_upd" ON public.perfis
      AS RESTRICTIVE FOR UPDATE TO public
      USING (
        public.get_my_role() = 'gestor'
        OR (public.get_my_role() = 'tecnico' AND (id = auth.uid() OR role = 'produtor'))
        OR (public.is_active_user() AND id = auth.uid())
      )
      WITH CHECK (
        public.get_my_role() = 'gestor'
        OR (public.get_my_role() = 'tecnico' AND (id = auth.uid() OR role = 'produtor'))
        OR (public.is_active_user() AND id = auth.uid())
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perfis' AND policyname = 'rls_guard_perfis_rem') THEN
    CREATE POLICY "rls_guard_perfis_rem" ON public.perfis
      AS RESTRICTIVE FOR DELETE TO public
      USING (public.get_my_role() = 'gestor');
  END IF;

  -- PROPRIEDADES
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'propriedades' AND policyname = 'rls_guard_propriedades_sel') THEN
    CREATE POLICY "rls_guard_propriedades_sel" ON public.propriedades
      AS RESTRICTIVE FOR SELECT TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (public.get_my_role() = 'produtor' AND produtor_id = auth.uid())
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'propriedades' AND policyname = 'rls_guard_propriedades_ins') THEN
    CREATE POLICY "rls_guard_propriedades_ins" ON public.propriedades
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (public.get_my_role() = 'produtor' AND produtor_id = auth.uid())
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'propriedades' AND policyname = 'rls_guard_propriedades_upd') THEN
    CREATE POLICY "rls_guard_propriedades_upd" ON public.propriedades
      AS RESTRICTIVE FOR UPDATE TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (public.get_my_role() = 'produtor' AND produtor_id = auth.uid())
      )
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (public.get_my_role() = 'produtor' AND produtor_id = auth.uid())
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'propriedades' AND policyname = 'rls_guard_propriedades_rem') THEN
    CREATE POLICY "rls_guard_propriedades_rem" ON public.propriedades
      AS RESTRICTIVE FOR DELETE TO public
      USING (
        public.get_my_role() = 'gestor'
        OR (public.get_my_role() = 'tecnico' AND tecnico_id = auth.uid())
      );
  END IF;

  -- AUDITORIAS
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'auditorias' AND policyname = 'rls_guard_auditorias_sel') THEN
    CREATE POLICY "rls_guard_auditorias_sel" ON public.auditorias
      AS RESTRICTIVE FOR SELECT TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = auditorias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'auditorias' AND policyname = 'rls_guard_auditorias_ins') THEN
    CREATE POLICY "rls_guard_auditorias_ins" ON public.auditorias
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND tecnico_responsavel_id IS NULL
          AND status = 'Autoavaliação'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = auditorias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'auditorias' AND policyname = 'rls_guard_auditorias_upd') THEN
    CREATE POLICY "rls_guard_auditorias_upd" ON public.auditorias
      AS RESTRICTIVE FOR UPDATE TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND tecnico_responsavel_id IS NULL
          AND status IN ('Autoavaliação', 'Concluída')
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = auditorias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      )
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND tecnico_responsavel_id IS NULL
          AND status = 'Autoavaliação'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = auditorias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'auditorias' AND policyname = 'rls_guard_auditorias_rem') THEN
    CREATE POLICY "rls_guard_auditorias_rem" ON public.auditorias
      AS RESTRICTIVE FOR DELETE TO public
      USING (public.get_my_role() = 'gestor');
  END IF;

  -- RESPOSTAS_AUDITORIA
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'respostas_auditoria' AND policyname = 'rls_guard_respostas_sel') THEN
    CREATE POLICY "rls_guard_respostas_sel" ON public.respostas_auditoria
      AS RESTRICTIVE FOR SELECT TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1
            FROM public.auditorias a
            JOIN public.propriedades p ON p.id = a.propriedade_id
            WHERE a.id = respostas_auditoria.auditoria_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'respostas_auditoria' AND policyname = 'rls_guard_respostas_ins') THEN
    CREATE POLICY "rls_guard_respostas_ins" ON public.respostas_auditoria
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1
            FROM public.auditorias a
            JOIN public.propriedades p ON p.id = a.propriedade_id
            WHERE a.id = respostas_auditoria.auditoria_id
              AND p.produtor_id = auth.uid()
              AND a.tecnico_responsavel_id IS NULL
              AND a.status IN ('Autoavaliação', 'Concluída')
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'respostas_auditoria' AND policyname = 'rls_guard_respostas_upd') THEN
    CREATE POLICY "rls_guard_respostas_upd" ON public.respostas_auditoria
      AS RESTRICTIVE FOR UPDATE TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1
            FROM public.auditorias a
            JOIN public.propriedades p ON p.id = a.propriedade_id
            WHERE a.id = respostas_auditoria.auditoria_id
              AND p.produtor_id = auth.uid()
              AND a.tecnico_responsavel_id IS NULL
              AND a.status IN ('Autoavaliação', 'Concluída')
          )
        )
      )
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1
            FROM public.auditorias a
            JOIN public.propriedades p ON p.id = a.propriedade_id
            WHERE a.id = respostas_auditoria.auditoria_id
              AND p.produtor_id = auth.uid()
              AND a.tecnico_responsavel_id IS NULL
              AND a.status IN ('Autoavaliação', 'Concluída')
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'respostas_auditoria' AND policyname = 'rls_guard_respostas_rem') THEN
    CREATE POLICY "rls_guard_respostas_rem" ON public.respostas_auditoria
      AS RESTRICTIVE FOR DELETE TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1
            FROM public.auditorias a
            JOIN public.propriedades p ON p.id = a.propriedade_id
            WHERE a.id = respostas_auditoria.auditoria_id
              AND p.produtor_id = auth.uid()
              AND a.tecnico_responsavel_id IS NULL
              AND a.status IN ('Autoavaliação', 'Concluída')
          )
        )
      );
  END IF;

  -- PENDENCIAS
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'pendencias' AND policyname = 'rls_guard_pendencias_sel') THEN
    CREATE POLICY "rls_guard_pendencias_sel" ON public.pendencias
      AS RESTRICTIVE FOR SELECT TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = pendencias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'pendencias' AND policyname = 'rls_guard_pendencias_ins') THEN
    CREATE POLICY "rls_guard_pendencias_ins" ON public.pendencias
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND status = 'Pendente'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = pendencias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'pendencias' AND policyname = 'rls_guard_pendencias_upd') THEN
    CREATE POLICY "rls_guard_pendencias_upd" ON public.pendencias
      AS RESTRICTIVE FOR UPDATE TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = pendencias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      )
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND status IN ('Pendente', 'Em Análise')
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = pendencias.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'pendencias' AND policyname = 'rls_guard_pendencias_rem') THEN
    CREATE POLICY "rls_guard_pendencias_rem" ON public.pendencias
      AS RESTRICTIVE FOR DELETE TO public
      USING (public.get_my_role() IN ('gestor', 'tecnico'));
  END IF;

  -- DOCUMENTOS_PROPRIEDADE
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'documentos_propriedade' AND policyname = 'rls_guard_documentos_sel') THEN
    CREATE POLICY "rls_guard_documentos_sel" ON public.documentos_propriedade
      AS RESTRICTIVE FOR SELECT TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = documentos_propriedade.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'documentos_propriedade' AND policyname = 'rls_guard_documentos_ins') THEN
    CREATE POLICY "rls_guard_documentos_ins" ON public.documentos_propriedade
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = documentos_propriedade.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'documentos_propriedade' AND policyname = 'rls_guard_documentos_upd') THEN
    CREATE POLICY "rls_guard_documentos_upd" ON public.documentos_propriedade
      AS RESTRICTIVE FOR UPDATE TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = documentos_propriedade.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      )
      WITH CHECK (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = documentos_propriedade.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'documentos_propriedade' AND policyname = 'rls_guard_documentos_rem') THEN
    CREATE POLICY "rls_guard_documentos_rem" ON public.documentos_propriedade
      AS RESTRICTIVE FOR DELETE TO public
      USING (
        public.get_my_role() IN ('gestor', 'tecnico')
        OR (
          public.get_my_role() = 'produtor'
          AND EXISTS (
            SELECT 1 FROM public.propriedades p
            WHERE p.id = documentos_propriedade.propriedade_id
              AND p.produtor_id = auth.uid()
          )
        )
      );
  END IF;

  -- PERGUNTAS_RTRS (leitura pública, escrita apenas Gestor)
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perguntas_rtrs' AND policyname = 'rls_guard_perguntas_ins') THEN
    CREATE POLICY "rls_guard_perguntas_ins" ON public.perguntas_rtrs
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (public.get_my_role() = 'gestor');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perguntas_rtrs' AND policyname = 'rls_guard_perguntas_upd') THEN
    CREATE POLICY "rls_guard_perguntas_upd" ON public.perguntas_rtrs
      AS RESTRICTIVE FOR UPDATE TO public
      USING (public.get_my_role() = 'gestor')
      WITH CHECK (public.get_my_role() = 'gestor');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perguntas_rtrs' AND policyname = 'rls_guard_perguntas_rem') THEN
    CREATE POLICY "rls_guard_perguntas_rem" ON public.perguntas_rtrs
      AS RESTRICTIVE FOR DELETE TO public
      USING (public.get_my_role() = 'gestor');
  END IF;

  -- IMOVEIS_CAR (leitura pública, escrita apenas Gestor)
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'imoveis_car' AND policyname = 'rls_guard_car_ins') THEN
    CREATE POLICY "rls_guard_car_ins" ON public.imoveis_car
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (public.get_my_role() = 'gestor');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'imoveis_car' AND policyname = 'rls_guard_car_upd') THEN
    CREATE POLICY "rls_guard_car_upd" ON public.imoveis_car
      AS RESTRICTIVE FOR UPDATE TO public
      USING (public.get_my_role() = 'gestor')
      WITH CHECK (public.get_my_role() = 'gestor');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'imoveis_car' AND policyname = 'rls_guard_car_rem') THEN
    CREATE POLICY "rls_guard_car_rem" ON public.imoveis_car
      AS RESTRICTIVE FOR DELETE TO public
      USING (public.get_my_role() = 'gestor');
  END IF;

  -- IMOVEIS_SIGEF (leitura pública, escrita apenas Gestor)
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'imoveis_sigef' AND policyname = 'rls_guard_sigef_ins') THEN
    CREATE POLICY "rls_guard_sigef_ins" ON public.imoveis_sigef
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (public.get_my_role() = 'gestor');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'imoveis_sigef' AND policyname = 'rls_guard_sigef_upd') THEN
    CREATE POLICY "rls_guard_sigef_upd" ON public.imoveis_sigef
      AS RESTRICTIVE FOR UPDATE TO public
      USING (public.get_my_role() = 'gestor')
      WITH CHECK (public.get_my_role() = 'gestor');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'imoveis_sigef' AND policyname = 'rls_guard_sigef_rem') THEN
    CREATE POLICY "rls_guard_sigef_rem" ON public.imoveis_sigef
      AS RESTRICTIVE FOR DELETE TO public
      USING (public.get_my_role() = 'gestor');
  END IF;

  -- STORAGE.OBJECTS (bucket evidencias: leitura pública, escrita apenas usuário ativo autenticado)
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'rls_guard_storage_ins') THEN
    CREATE POLICY "rls_guard_storage_ins" ON storage.objects
      AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK (bucket_id <> 'evidencias' OR public.is_active_user());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'rls_guard_storage_upd') THEN
    CREATE POLICY "rls_guard_storage_upd" ON storage.objects
      AS RESTRICTIVE FOR UPDATE TO public
      USING (bucket_id <> 'evidencias' OR public.is_active_user())
      WITH CHECK (bucket_id <> 'evidencias' OR public.is_active_user());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'rls_guard_storage_rem') THEN
    CREATE POLICY "rls_guard_storage_rem" ON storage.objects
      AS RESTRICTIVE FOR DELETE TO public
      USING (bucket_id <> 'evidencias' OR public.is_active_user());
  END IF;
END $$;

UPDATE public.auditorias
SET status = 'Autoavaliação',
    updated_at = NOW()
WHERE status = 'Concluída'
  AND tecnico_responsavel_id IS NULL;
