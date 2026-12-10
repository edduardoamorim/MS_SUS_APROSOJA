-- Migration 049: RPCs seguras e aditivas para verificação de e-mail na recuperação de senha
-- Sem comandos destrutivos (DROP/DELETE/TRUNCATE)

CREATE OR REPLACE FUNCTION public.check_email_exists(p_email TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
BEGIN
  IF v_email = '' THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM auth.users WHERE LOWER(TRIM(email)) = v_email
  ) OR EXISTS (
    SELECT 1 FROM public.perfis WHERE LOWER(TRIM(email)) = v_email
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.check_recovery_eligibility(p_email TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_has_auth BOOLEAN := FALSE;
  v_status TEXT := NULL;
  v_has_profile BOOLEAN := FALSE;
BEGIN
  IF v_email = '' THEN
    RETURN jsonb_build_object(
      'exists', FALSE,
      'has_profile', FALSE,
      'active', FALSE
    );
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM auth.users WHERE LOWER(TRIM(email)) = v_email
  ) INTO v_has_auth;

  SELECT status
  INTO v_status
  FROM public.perfis
  WHERE LOWER(TRIM(email)) = v_email
  LIMIT 1;

  v_has_profile := FOUND;

  RETURN jsonb_build_object(
    'exists', v_has_auth,
    'has_profile', v_has_profile,
    'active', (COALESCE(v_status, 'Ativo') <> 'Inativo')
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_email_exists(TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_recovery_eligibility(TEXT) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
