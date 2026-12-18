-- Dialysis facility creation and rename RPCs with permission checks,
-- optimistic concurrency, case-insensitive duplicate protection,
-- ASCII whitespace normalization across constraints/indexes/audit context,
-- audit-context enforcement, and explicit function execution privileges.

ALTER TABLE public.facilities
  DROP CONSTRAINT IF EXISTS facilities_name_valid;

ALTER TABLE public.facilities
  ADD CONSTRAINT facilities_name_valid
  CHECK (
    name = pg_catalog.btrim(name, E' \t\n\r\f\x0b')
    AND pg_catalog.char_length(name) BETWEEN 1 AND 200
  );

DROP INDEX IF EXISTS public.facilities_name_unique;

CREATE UNIQUE INDEX facilities_name_unique
  ON public.facilities (pg_catalog.lower(pg_catalog.btrim(name, E' \t\n\r\f\x0b')));

CREATE OR REPLACE FUNCTION authorization_internal.resolve_audit_context(
  p_ip_address text,
  p_user_agent text
)
RETURNS TABLE (
  ip_address inet,
  user_agent text
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_ip inet;
  v_ua text;
  v_headers_raw text;
  v_headers jsonb;
  v_xff_first text;
BEGIN
  v_ip := authorization_internal.parse_single_host_ip(p_ip_address);
  v_ua := pg_catalog.left(NULLIF(pg_catalog.btrim(p_user_agent, E' \t\n\r\f\x0b'), ''), 512);

  IF v_ip IS NULL OR v_ua IS NULL THEN
    v_headers_raw := pg_catalog.current_setting('request.headers', true);
    IF v_headers_raw IS NOT NULL AND pg_catalog.btrim(v_headers_raw, E' \t\n\r\f\x0b') <> '' THEN
      BEGIN
        v_headers := v_headers_raw::jsonb;
      EXCEPTION WHEN data_exception THEN
        v_headers := NULL;
      END;
    END IF;

    IF v_headers IS NOT NULL AND pg_catalog.jsonb_typeof(v_headers) = 'object' THEN
      IF v_ip IS NULL THEN
        v_xff_first := NULLIF(
          pg_catalog.btrim(
            pg_catalog.split_part(COALESCE(v_headers ->> 'x-forwarded-for', ''), ',', 1),
            E' \t\n\r\f\x0b'
          ),
          ''
        );
        v_ip := authorization_internal.parse_single_host_ip(v_xff_first);
      END IF;

      IF v_ua IS NULL THEN
        v_ua := pg_catalog.left(
          NULLIF(pg_catalog.btrim(v_headers ->> 'user-agent', E' \t\n\r\f\x0b'), ''),
          512
        );
      END IF;
    END IF;
  END IF;

  IF v_ip IS NULL AND v_ua IS NULL THEN
    RAISE EXCEPTION 'Audit context is unavailable'
      USING ERRCODE = 'P0001', HINT = 'audit_context', DETAIL = 'audit_context_missing';
  END IF;

  RETURN QUERY SELECT v_ip, v_ua;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_facility(
  p_name text,
  p_ip_address text DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid;
  v_ip inet;
  v_ua text;
  v_request_id uuid;
  v_name text;
  v_facility_id bigint;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('admin.read')
    AND public.current_user_has_permission('facility.manage')
  ) THEN
    RAISE EXCEPTION 'Missing permission to manage facilities'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  v_name := NULLIF(pg_catalog.btrim(p_name, E' \t\n\r\f\x0b'), '');
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'Facility name is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'name';
  END IF;

  IF pg_catalog.char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'Facility name must be 200 characters or fewer'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'name';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  BEGIN
    INSERT INTO public.facilities (name)
    VALUES (v_name)
    RETURNING id INTO v_facility_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A facility with this name already exists'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'duplicate_name';
  END;

  v_request_id := pg_catalog.gen_random_uuid();

  PERFORM public.write_event(
    'audit',
    v_actor_id,
    v_request_id,
    v_ip,
    v_ua,
    pg_catalog.jsonb_build_object(
      'action', 'create',
      'resource_type', 'facility',
      'resource_id', v_facility_id::text,
      'details', '{}'::jsonb
    )
  );

  RETURN v_facility_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.rename_facility(
  p_id bigint,
  p_expected_updated_at timestamptz,
  p_name text,
  p_ip_address text DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid;
  v_ip inet;
  v_ua text;
  v_request_id uuid;
  v_name text;
  v_facility public.facilities%ROWTYPE;
  v_row_count integer;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('admin.read')
    AND public.current_user_has_permission('facility.manage')
  ) THEN
    RAISE EXCEPTION 'Missing permission to manage facilities'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid facility ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  v_name := NULLIF(pg_catalog.btrim(p_name, E' \t\n\r\f\x0b'), '');
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'Facility name is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'name';
  END IF;

  IF pg_catalog.char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'Facility name must be 200 characters or fewer'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'name';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT f.*
  INTO v_facility
  FROM public.facilities f
  WHERE f.id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Facility not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_facility.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Facility was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  BEGIN
    UPDATE public.facilities
    SET name = v_name
    WHERE id = v_facility.id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A facility with this name already exists'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'duplicate_name';
  END;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  IF v_row_count <> 1 THEN
    RAISE EXCEPTION 'Failed to rename facility'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  v_request_id := pg_catalog.gen_random_uuid();

  PERFORM public.write_event(
    'audit',
    v_actor_id,
    v_request_id,
    v_ip,
    v_ua,
    pg_catalog.jsonb_build_object(
      'action', 'update',
      'resource_type', 'facility',
      'resource_id', v_facility.id::text,
      'details', '{}'::jsonb
    )
  );

  RETURN v_facility.id;
END;
$$;

-- ---------------------------------------------------------------------------
-- Explicit execution privileges
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION authorization_internal.resolve_audit_context(text, text)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_facility(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_facility(text, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.rename_facility(bigint, timestamptz, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rename_facility(bigint, timestamptz, text, text, text)
  TO authenticated;
