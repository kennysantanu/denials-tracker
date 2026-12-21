-- Classify audit write failures in trusted event and transactional RPC functions:
-- 1. public.write_event: re-raise audit-stream exceptions with original SQLSTATE,
--    original message/detail, and HINT = 'audit_write_failed'. App-stream and
--    non-audit exceptions propagate unchanged.
-- 2. public.close_denial_as_paid: wrap only the direct public.audit_log insert
--    and re-raise with original SQLSTATE and HINT = 'audit_write_failed'.
-- 3. public.replace_role_permissions: wrap only the direct public.audit_log insert
--    and re-raise with original SQLSTATE and HINT = 'audit_write_failed'.
-- Preserves SECURITY DEFINER, per-function search_path ('' on close_denial_as_paid;
-- public, pg_temp on write_event and replace_role_permissions), transaction boundaries,
-- and privileges.

CREATE OR REPLACE FUNCTION public.write_event(
  p_stream     text,
  p_actor_ref  uuid,
  p_request_id uuid,
  p_ip         inet,
  p_user_agent text,
  p_payload    jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_profile_id         uuid;
  v_user_agent         text;
  -- audit stream fields
  v_action             text;
  v_resource_type      text;
  v_resource_id        text;
  v_details            jsonb;
  -- app stream fields
  v_event_name         text;
  v_feature_area       text;
  v_outcome            text;
  v_permission_key     text;
  v_permission_source  text := 'none';
  v_actor_role_ids     bigint[] := '{}'::bigint[];
  v_subject_patient_id bigint;
  v_subject_denial_id  bigint;
  v_session_id         text;
  v_duration_ms        integer;
  v_count              integer;
  v_metadata           jsonb := '{}'::jsonb;
  v_elem               jsonb;
  v_num                numeric;
  -- payload schema validation
  v_event_key          text;
  v_payload_obj        jsonb;
  v_allowed_keys       text[];
  v_required_keys      text[];
  v_allow_extra        boolean;
  v_allow_nested       boolean;
  v_key_count          integer;
  v_req_key            text;
  v_key                text;
  v_val                jsonb;
  v_val_type           text;
  -- exception diagnostics
  v_err_state          text;
  v_err_msg            text;
  v_err_detail         text;
BEGIN
  -- 1. Validate stream discriminator.
  IF p_stream IS NULL OR p_stream NOT IN ('audit', 'app') THEN
    RAISE EXCEPTION 'Invalid event stream: %', COALESCE(p_stream, '<null>')
      USING ERRCODE = '22023';
  END IF;

  -- 2. Validate payload envelope is a JSON object within 64 KiB.
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Event payload must be a JSON object'
      USING ERRCODE = '22023';
  END IF;

  IF octet_length(p_payload::text) > 65536 THEN
    RAISE EXCEPTION 'Event payload exceeds maximum size of 65536 bytes'
      USING ERRCODE = '22023';
  END IF;

  -- 3. Truncate user agent on write.
  v_user_agent := left(p_user_agent, 512);

  -- 4. Resolve profile id once (NULL when actor_ref is null or has no profile row).
  IF p_actor_ref IS NOT NULL THEN
    SELECT u.id
    INTO v_profile_id
    FROM public.users u
    WHERE u.id = p_actor_ref;
  END IF;

  IF p_stream = 'audit' THEN
    -- action: required string, trimmed, length 1..128.
    IF jsonb_typeof(p_payload->'action') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Audit action is required and must be a string'
        USING ERRCODE = '22023';
    END IF;
    v_action := btrim(p_payload->>'action');
    IF char_length(v_action) < 1 OR char_length(v_action) > 128 THEN
      RAISE EXCEPTION 'Audit action must be between 1 and 128 characters'
        USING ERRCODE = '22023';
    END IF;

    -- resource_type: required string, trimmed, length 1..64.
    IF jsonb_typeof(p_payload->'resource_type') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Audit resource_type is required and must be a string'
        USING ERRCODE = '22023';
    END IF;
    v_resource_type := btrim(p_payload->>'resource_type');
    IF char_length(v_resource_type) < 1 OR char_length(v_resource_type) > 64 THEN
      RAISE EXCEPTION 'Audit resource_type must be between 1 and 64 characters'
        USING ERRCODE = '22023';
    END IF;

    -- resource_id: optional string, max length 256.
    IF p_payload ? 'resource_id' AND jsonb_typeof(p_payload->'resource_id') <> 'null' THEN
      IF jsonb_typeof(p_payload->'resource_id') <> 'string' THEN
        RAISE EXCEPTION 'Audit resource_id must be a string or null'
          USING ERRCODE = '22023';
      END IF;
      v_resource_id := p_payload->>'resource_id';
      IF char_length(v_resource_id) > 256 THEN
        RAISE EXCEPTION 'Audit resource_id exceeds maximum length of 256'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- details: optional JSON object or null.
    IF p_payload ? 'details' AND jsonb_typeof(p_payload->'details') <> 'null' THEN
      IF jsonb_typeof(p_payload->'details') <> 'object' THEN
        RAISE EXCEPTION 'Audit details must be a JSON object or null'
          USING ERRCODE = '22023';
      END IF;
      v_details := p_payload->'details';
    END IF;

    v_event_key := v_action || '|' || v_resource_type;
    v_payload_obj := COALESCE(v_details, '{}'::jsonb);
  ELSE
    -- App stream.
    -- event_name: required string, trimmed, length 1..128.
    IF jsonb_typeof(p_payload->'event_name') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'App event_name is required and must be a string'
        USING ERRCODE = '22023';
    END IF;
    v_event_name := btrim(p_payload->>'event_name');
    IF char_length(v_event_name) < 1 OR char_length(v_event_name) > 128 THEN
      RAISE EXCEPTION 'App event_name must be between 1 and 128 characters'
        USING ERRCODE = '22023';
    END IF;

    -- feature_area: required string, trimmed, length 1..128.
    IF jsonb_typeof(p_payload->'feature_area') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'App feature_area is required and must be a string'
        USING ERRCODE = '22023';
    END IF;
    v_feature_area := btrim(p_payload->>'feature_area');
    IF char_length(v_feature_area) < 1 OR char_length(v_feature_area) > 128 THEN
      RAISE EXCEPTION 'App feature_area must be between 1 and 128 characters'
        USING ERRCODE = '22023';
    END IF;

    -- outcome: required, in ('success', 'denied', 'failed').
    IF jsonb_typeof(p_payload->'outcome') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'App outcome is required and must be a string'
        USING ERRCODE = '22023';
    END IF;
    v_outcome := p_payload->>'outcome';
    IF v_outcome NOT IN ('success', 'denied', 'failed') THEN
      RAISE EXCEPTION 'Invalid app event outcome: %', v_outcome
        USING ERRCODE = '22023';
    END IF;

    -- permission_source: optional (defaults to 'none'), in allowed set.
    IF p_payload ? 'permission_source' AND jsonb_typeof(p_payload->'permission_source') <> 'null' THEN
      IF jsonb_typeof(p_payload->'permission_source') <> 'string' THEN
        RAISE EXCEPTION 'App permission_source must be a string'
          USING ERRCODE = '22023';
      END IF;
      v_permission_source := p_payload->>'permission_source';
      IF v_permission_source NOT IN ('legacy', 'new', 'both', 'system', 'none') THEN
        RAISE EXCEPTION 'Invalid app event permission_source: %', v_permission_source
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- actor_role_ids: optional array of integers.
    IF p_payload ? 'actor_role_ids' AND jsonb_typeof(p_payload->'actor_role_ids') <> 'null' THEN
      IF jsonb_typeof(p_payload->'actor_role_ids') <> 'array' THEN
        RAISE EXCEPTION 'App actor_role_ids must be an array of integers'
          USING ERRCODE = '22023';
      END IF;
      FOR v_elem IN
        SELECT value FROM jsonb_array_elements(p_payload->'actor_role_ids')
      LOOP
        IF jsonb_typeof(v_elem) <> 'number' THEN
          RAISE EXCEPTION 'App actor_role_ids must contain only integers'
            USING ERRCODE = '22023';
        END IF;
        v_num := (v_elem #>> '{}')::numeric;
        IF v_num <> trunc(v_num)
           OR v_num < -9223372036854775808
           OR v_num > 9223372036854775807 THEN
          RAISE EXCEPTION 'App actor_role_ids must contain only valid integers'
            USING ERRCODE = '22023';
        END IF;
        v_actor_role_ids := array_append(v_actor_role_ids, v_num::bigint);
      END LOOP;
    END IF;

    -- permission_key: optional string.
    IF p_payload ? 'permission_key' AND jsonb_typeof(p_payload->'permission_key') <> 'null' THEN
      IF jsonb_typeof(p_payload->'permission_key') <> 'string' THEN
        RAISE EXCEPTION 'App permission_key must be a string or null'
          USING ERRCODE = '22023';
      END IF;
      v_permission_key := p_payload->>'permission_key';
      IF char_length(v_permission_key) > 128 THEN
        RAISE EXCEPTION 'App permission_key exceeds maximum length of 128'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- resource_type: optional string.
    IF p_payload ? 'resource_type' AND jsonb_typeof(p_payload->'resource_type') <> 'null' THEN
      IF jsonb_typeof(p_payload->'resource_type') <> 'string' THEN
        RAISE EXCEPTION 'App resource_type must be a string or null'
          USING ERRCODE = '22023';
      END IF;
      v_resource_type := p_payload->>'resource_type';
      IF char_length(v_resource_type) > 64 THEN
        RAISE EXCEPTION 'App resource_type exceeds maximum length of 64'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- resource_id: optional string.
    IF p_payload ? 'resource_id' AND jsonb_typeof(p_payload->'resource_id') <> 'null' THEN
      IF jsonb_typeof(p_payload->'resource_id') <> 'string' THEN
        RAISE EXCEPTION 'App resource_id must be a string or null'
          USING ERRCODE = '22023';
      END IF;
      v_resource_id := p_payload->>'resource_id';
      IF char_length(v_resource_id) > 256 THEN
        RAISE EXCEPTION 'App resource_id exceeds maximum length of 256'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- subject_patient_id: optional integer (bigint).
    IF p_payload ? 'subject_patient_id' AND jsonb_typeof(p_payload->'subject_patient_id') <> 'null' THEN
      IF jsonb_typeof(p_payload->'subject_patient_id') <> 'number' THEN
        RAISE EXCEPTION 'App subject_patient_id must be an integer'
          USING ERRCODE = '22023';
      END IF;
      v_num := (p_payload->'subject_patient_id' #>> '{}')::numeric;
      IF v_num <> trunc(v_num)
         OR v_num < -9223372036854775808
         OR v_num > 9223372036854775807 THEN
        RAISE EXCEPTION 'App subject_patient_id must be a valid integer'
          USING ERRCODE = '22023';
      END IF;
      v_subject_patient_id := v_num::bigint;
    END IF;

    -- subject_denial_id: optional integer (bigint).
    IF p_payload ? 'subject_denial_id' AND jsonb_typeof(p_payload->'subject_denial_id') <> 'null' THEN
      IF jsonb_typeof(p_payload->'subject_denial_id') <> 'number' THEN
        RAISE EXCEPTION 'App subject_denial_id must be an integer'
          USING ERRCODE = '22023';
      END IF;
      v_num := (p_payload->'subject_denial_id' #>> '{}')::numeric;
      IF v_num <> trunc(v_num)
         OR v_num < -9223372036854775808
         OR v_num > 9223372036854775807 THEN
        RAISE EXCEPTION 'App subject_denial_id must be a valid integer'
          USING ERRCODE = '22023';
      END IF;
      v_subject_denial_id := v_num::bigint;
    END IF;

    -- session_id: optional string.
    IF p_payload ? 'session_id' AND jsonb_typeof(p_payload->'session_id') <> 'null' THEN
      IF jsonb_typeof(p_payload->'session_id') <> 'string' THEN
        RAISE EXCEPTION 'App session_id must be a string or null'
          USING ERRCODE = '22023';
      END IF;
      v_session_id := p_payload->>'session_id';
      IF char_length(v_session_id) > 256 THEN
        RAISE EXCEPTION 'App session_id exceeds maximum length of 256'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- duration_ms: optional 32-bit integer.
    IF p_payload ? 'duration_ms' AND jsonb_typeof(p_payload->'duration_ms') <> 'null' THEN
      IF jsonb_typeof(p_payload->'duration_ms') <> 'number' THEN
        RAISE EXCEPTION 'App duration_ms must be an integer'
          USING ERRCODE = '22023';
      END IF;
      v_num := (p_payload->'duration_ms' #>> '{}')::numeric;
      IF v_num <> trunc(v_num)
         OR v_num < -2147483648
         OR v_num > 2147483647 THEN
        RAISE EXCEPTION 'App duration_ms must be a valid integer'
          USING ERRCODE = '22023';
      END IF;
      v_duration_ms := v_num::integer;
    END IF;

    -- count: optional 32-bit integer.
    IF p_payload ? 'count' AND jsonb_typeof(p_payload->'count') <> 'null' THEN
      IF jsonb_typeof(p_payload->'count') <> 'number' THEN
        RAISE EXCEPTION 'App count must be an integer'
          USING ERRCODE = '22023';
      END IF;
      v_num := (p_payload->'count' #>> '{}')::numeric;
      IF v_num <> trunc(v_num)
         OR v_num < -2147483648
         OR v_num > 2147483647 THEN
        RAISE EXCEPTION 'App count must be a valid integer'
          USING ERRCODE = '22023';
      END IF;
      v_count := v_num::integer;
    END IF;

    -- metadata: optional JSON object (defaults to '{}').
    IF p_payload ? 'metadata' AND jsonb_typeof(p_payload->'metadata') <> 'null' THEN
      IF jsonb_typeof(p_payload->'metadata') <> 'object' THEN
        RAISE EXCEPTION 'App metadata must be a JSON object'
          USING ERRCODE = '22023';
      END IF;
      v_metadata := p_payload->'metadata';
    END IF;

    v_event_key := v_event_name;
    v_payload_obj := COALESCE(v_metadata, '{}'::jsonb);
  END IF;

  -- 5. Validate per-event payload schema before insert.
  SELECT s.allowed_keys, s.required_keys, s.allow_extra, s.allow_nested
  INTO v_allowed_keys, v_required_keys, v_allow_extra, v_allow_nested
  FROM public.event_payload_schema s
  WHERE s.stream = p_stream
    AND s.event_key = v_event_key;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown event payload schema: %:%', p_stream, v_event_key
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*)
  INTO v_key_count
  FROM jsonb_object_keys(v_payload_obj);

  IF v_key_count > 64 THEN
    RAISE EXCEPTION 'Event payload exceeds maximum of 64 top-level keys for %:%', p_stream, v_event_key
      USING ERRCODE = '22023';
  END IF;

  FOREACH v_req_key IN ARRAY v_required_keys
  LOOP
    IF NOT (v_payload_obj ? v_req_key) THEN
      RAISE EXCEPTION 'Missing required payload key "%" for %:%', v_req_key, p_stream, v_event_key
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  FOR v_key, v_val IN
    SELECT e.key, e.value
    FROM jsonb_each(v_payload_obj) AS e(key, value)
  LOOP
    IF NOT v_allow_extra AND NOT COALESCE(v_key = ANY(v_allowed_keys), false) THEN
      RAISE EXCEPTION 'Unexpected payload key "%" for %:%', v_key, p_stream, v_event_key
        USING ERRCODE = '22023';
    END IF;

    IF NOT v_allow_nested THEN
      v_val_type := jsonb_typeof(v_val);
      IF v_val_type = 'object' THEN
        RAISE EXCEPTION 'Nested object not allowed for payload key "%" in %:%', v_key, p_stream, v_event_key
          USING ERRCODE = '22023';
      ELSIF v_val_type = 'array' THEN
        FOR v_elem IN
          SELECT value FROM jsonb_array_elements(v_val)
        LOOP
          IF jsonb_typeof(v_elem) IN ('object', 'array') THEN
            RAISE EXCEPTION 'Nested value in array not allowed for payload key "%" in %:%', v_key, p_stream, v_event_key
              USING ERRCODE = '22023';
          END IF;
        END LOOP;
      END IF;
    END IF;
  END LOOP;

  -- 6. Persist validated event row.
  IF p_stream = 'audit' THEN
    INSERT INTO public.audit_log (
      user_id,
      actor_ref,
      request_id,
      ip_address,
      user_agent,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      v_profile_id,
      p_actor_ref,
      p_request_id,
      p_ip,
      v_user_agent,
      v_action,
      v_resource_type,
      v_resource_id,
      v_details
    );
  ELSE
    INSERT INTO public.app_events (
      event_name,
      actor_user_id,
      actor_ref,
      actor_role_ids,
      permission_key,
      permission_source,
      outcome,
      feature_area,
      resource_type,
      resource_id,
      subject_patient_id,
      subject_denial_id,
      request_id,
      session_id,
      duration_ms,
      count,
      ip_address,
      metadata
    )
    VALUES (
      v_event_name,
      v_profile_id,
      p_actor_ref,
      v_actor_role_ids,
      v_permission_key,
      v_permission_source,
      v_outcome,
      v_feature_area,
      v_resource_type,
      v_resource_id,
      v_subject_patient_id,
      v_subject_denial_id,
      p_request_id::text,
      v_session_id,
      v_duration_ms,
      v_count,
      p_ip,
      v_metadata
    );
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    IF p_stream = 'audit' THEN
      GET STACKED DIAGNOSTICS
        v_err_state = RETURNED_SQLSTATE,
        v_err_msg = MESSAGE_TEXT,
        v_err_detail = PG_EXCEPTION_DETAIL;
      IF v_err_detail IS NOT NULL AND v_err_detail <> '' THEN
        RAISE EXCEPTION '%', v_err_msg
          USING ERRCODE = v_err_state,
                DETAIL = v_err_detail,
                HINT = 'audit_write_failed';
      ELSE
        RAISE EXCEPTION '%', v_err_msg
          USING ERRCODE = v_err_state,
                HINT = 'audit_write_failed';
      END IF;
    END IF;
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.write_event(text, uuid, uuid, inet, text, jsonb) FROM public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.write_event(text, uuid, uuid, inet, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.close_denial_as_paid(
  p_patient_id bigint,
  p_denial_id bigint,
  p_paid_amount numeric,
  p_note text DEFAULT NULL,
  p_ip_address text DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid;
  v_denial_id bigint;
  v_is_closed boolean;
  v_paid_amount numeric;
  v_paid_label_id bigint;
  v_paid_label_count integer := 0;
  v_label_row record;
  v_trimmed_note text;
  v_note_text text;
  v_note_id bigint;
  v_request_id uuid;
  v_headers_raw text;
  v_headers jsonb;
  v_ip_text text;
  v_ip_address inet;
  v_user_agent text;
  v_err_state text;
  v_err_msg text;
  v_err_detail text;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.current_user_has_permission('denial.close') THEN
    RAISE EXCEPTION 'Missing permission: denial.close' USING ERRCODE = '42501';
  END IF;

  IF NOT public.current_user_has_permission('denial.read') THEN
    RAISE EXCEPTION 'Missing permission: denial.read' USING ERRCODE = '42501';
  END IF;

  IF p_patient_id IS NULL OR p_patient_id <= 0 THEN
    RAISE EXCEPTION 'Invalid patient ID' USING ERRCODE = '22023';
  END IF;

  IF p_denial_id IS NULL OR p_denial_id <= 0 THEN
    RAISE EXCEPTION 'Invalid denial ID' USING ERRCODE = '22023';
  END IF;

  IF p_paid_amount IS NULL
    OR p_paid_amount = 'NaN'::numeric
    OR p_paid_amount = 'Infinity'::numeric
    OR p_paid_amount = '-Infinity'::numeric
  THEN
    RAISE EXCEPTION 'Enter a valid paid amount.' USING ERRCODE = '22023';
  END IF;

  IF p_paid_amount <= 0 THEN
    RAISE EXCEPTION 'Enter a paid amount greater than zero.' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.scale(p_paid_amount) > 2 OR p_paid_amount <> pg_catalog.round(p_paid_amount, 2) THEN
    RAISE EXCEPTION 'Paid amount cannot have more than two decimal places.' USING ERRCODE = '22023';
  END IF;

  v_paid_amount := pg_catalog.round(p_paid_amount, 2);

  SELECT d.id, d.is_closed
  INTO v_denial_id, v_is_closed
  FROM public.denials d
  WHERE d.id = p_denial_id
    AND d.patient_id = p_patient_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'denial_not_found');
  END IF;

  IF v_is_closed THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'already_closed');
  END IF;

  FOR v_label_row IN
    SELECT l.id
    FROM public.labels l
    WHERE pg_catalog.lower(l.label_name::text) = 'paid'
    ORDER BY l.id
    FOR KEY SHARE
  LOOP
    v_paid_label_count := v_paid_label_count + 1;
    IF v_paid_label_count = 1 THEN
      v_paid_label_id := v_label_row.id;
    END IF;
  END LOOP;

  IF v_paid_label_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'paid_label_missing');
  END IF;

  IF v_paid_label_count > 1 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'paid_label_ambiguous');
  END IF;

  v_trimmed_note := pg_catalog.btrim(COALESCE(p_note, ''));
  IF v_trimmed_note = '' THEN
    v_note_text := 'Denial closed as paid.';
  ELSE
    v_note_text := v_trimmed_note || E'\nPaid: $' || v_paid_amount::text;
  END IF;

  UPDATE public.denials
  SET is_closed = true,
      paid_amount = v_paid_amount,
      follow_up_date = NULL
  WHERE id = v_denial_id
    AND patient_id = p_patient_id;

  INSERT INTO public.denials_labels (denial_id, label_id)
  VALUES (v_denial_id, v_paid_label_id)
  ON CONFLICT (denial_id, label_id) DO NOTHING;

  INSERT INTO public.notes (denial_id, note, created_by)
  VALUES (v_denial_id, v_note_text, v_actor_id)
  RETURNING id INTO v_note_id;

  v_request_id := pg_catalog.gen_random_uuid();

  IF p_ip_address IS NULL AND p_user_agent IS NULL THEN
    v_headers_raw := pg_catalog.current_setting('request.headers', true);
    IF v_headers_raw IS NOT NULL AND pg_catalog.btrim(v_headers_raw) <> '' THEN
      BEGIN
        v_headers := v_headers_raw::jsonb;
      EXCEPTION WHEN data_exception THEN
        v_headers := NULL;
      END;
    END IF;
  END IF;

  IF p_ip_address IS NOT NULL THEN
    v_ip_text := NULLIF(pg_catalog.btrim(p_ip_address), '');
  ELSIF v_headers IS NOT NULL AND pg_catalog.jsonb_typeof(v_headers) = 'object' THEN
    v_ip_text := NULLIF(
      pg_catalog.btrim(pg_catalog.split_part(COALESCE(v_headers ->> 'x-forwarded-for', ''), ',', 1)),
      ''
    );
  END IF;

  IF v_ip_text IS NOT NULL AND pg_catalog.strpos(v_ip_text, '/') = 0 THEN
    BEGIN
      v_ip_address := v_ip_text::pg_catalog.inet;
      IF NOT (
        (pg_catalog.family(v_ip_address) = 4 AND pg_catalog.masklen(v_ip_address) = 32)
        OR (pg_catalog.family(v_ip_address) = 6 AND pg_catalog.masklen(v_ip_address) = 128)
      ) THEN
        v_ip_address := NULL;
      END IF;
    EXCEPTION WHEN data_exception THEN
      v_ip_address := NULL;
    END;
  END IF;

  IF p_user_agent IS NOT NULL THEN
    v_user_agent := pg_catalog.left(NULLIF(pg_catalog.btrim(p_user_agent), ''), 512);
  ELSIF v_headers IS NOT NULL AND pg_catalog.jsonb_typeof(v_headers) = 'object' THEN
    v_user_agent := pg_catalog.left(NULLIF(pg_catalog.btrim(v_headers ->> 'user-agent'), ''), 512);
  END IF;

  BEGIN
    INSERT INTO public.audit_log (
      user_id,
      action,
      resource_type,
      resource_id,
      ip_address,
      user_agent,
      details
    )
    VALUES (
      v_actor_id,
      'close_as_paid',
      'denial',
      v_denial_id::text,
      v_ip_address,
      v_user_agent,
      pg_catalog.jsonb_build_object(
        'requestId', v_request_id::text,
        'endpoint', '/record/[patientId]?/closeDenialAsPaid'
      )
    );
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        v_err_state = RETURNED_SQLSTATE,
        v_err_msg = MESSAGE_TEXT,
        v_err_detail = PG_EXCEPTION_DETAIL;
      IF v_err_detail IS NOT NULL AND v_err_detail <> '' THEN
        RAISE EXCEPTION '%', v_err_msg
          USING ERRCODE = v_err_state,
                DETAIL = v_err_detail,
                HINT = 'audit_write_failed';
      ELSE
        RAISE EXCEPTION '%', v_err_msg
          USING ERRCODE = v_err_state,
                HINT = 'audit_write_failed';
      END IF;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'denial_id', v_denial_id,
    'note_id', v_note_id,
    'paid_label_id', v_paid_label_id,
    'paid_amount', v_paid_amount,
    'request_id', v_request_id::text
  );
END;
$$;

REVOKE ALL ON FUNCTION public.close_denial_as_paid(bigint, bigint, numeric, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.close_denial_as_paid(bigint, bigint, numeric, text, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.close_denial_as_paid(bigint, bigint, numeric, text, text, text) FROM service_role;
GRANT EXECUTE ON FUNCTION public.close_denial_as_paid(bigint, bigint, numeric, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.replace_role_permissions(
  p_role_id       bigint,
  p_keys          text[],
  p_actor_user_id uuid DEFAULT NULL,
  p_operation     text DEFAULT 'update'
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor           uuid;
  v_role_created_by uuid;
  v_new_keys        text[];
  v_old_keys        text[];
  v_added_keys      text[];
  v_removed_keys    text[];
  v_offending_key   text;
  v_inserted_count  integer := 0;
  v_err_state       text;
  v_err_msg         text;
  v_err_detail      text;
BEGIN
  -- 1. Require authenticated caller.
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Reject mismatched caller-supplied actor ID.
  IF p_actor_user_id IS NOT NULL AND p_actor_user_id <> v_actor THEN
    RAISE EXCEPTION 'Actor user ID does not match authenticated user'
      USING ERRCODE = '42501';
  END IF;

  -- 3. Validate operation.
  IF p_operation IS NULL OR p_operation NOT IN ('create', 'update') THEN
    RAISE EXCEPTION 'Invalid operation: %', COALESCE(p_operation, '<null>')
      USING ERRCODE = '22023';
  END IF;

  -- 4. Authorize via canonical permission helper (handles break_glass.admin).
  IF NOT public.current_user_has_permission('role.' || p_operation) THEN
    RAISE EXCEPTION 'Missing permission: role.%', p_operation
      USING ERRCODE = '42501';
  END IF;

  -- 5. Require target role to exist and lock row to serialize concurrent updates.
  SELECT r.created_by
  INTO v_role_created_by
  FROM public.roles r
  WHERE r.id = p_role_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Role not found: %', COALESCE(p_role_id::text, '<null>')
      USING ERRCODE = 'P0002';
  END IF;

  -- 6. Normalize p_keys: treat NULL as empty, reject NULL elements, deduplicate.
  IF p_keys IS NOT NULL AND EXISTS (
    SELECT 1
    FROM unnest(p_keys) AS elem
    WHERE elem IS NULL
  ) THEN
    RAISE EXCEPTION 'Permission keys cannot contain NULL elements'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT k ORDER BY k), '{}'::text[])
  INTO v_new_keys
  FROM unnest(COALESCE(p_keys, '{}'::text[])) AS k;

  -- 7. Every key must exist in permission_catalog and be active.
  SELECT k
  INTO v_offending_key
  FROM unnest(v_new_keys) AS k
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.permission_catalog pc
    WHERE pc.key = k
      AND pc.is_active = true
  )
  ORDER BY k
  LIMIT 1;

  IF v_offending_key IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown or inactive permission key: %', v_offending_key
      USING ERRCODE = '22023';
  END IF;

  -- 8. Anti-escalation: caller must hold every key being granted.
  v_offending_key := NULL;
  SELECT k
  INTO v_offending_key
  FROM unnest(v_new_keys) AS k
  WHERE NOT public.current_user_has_permission(k)
  ORDER BY k
  LIMIT 1;

  IF v_offending_key IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot grant permission not held by caller: %', v_offending_key
      USING ERRCODE = '42501';
  END IF;

  -- 9. Capture previous grants before modifying anything.
  SELECT COALESCE(array_agg(rp.permission_key ORDER BY rp.permission_key), '{}'::text[])
  INTO v_old_keys
  FROM public.role_permissions rp
  WHERE rp.role_id = p_role_id;

  -- 10. Do not allow a role.create-only caller to rewrite an established role.
  IF p_operation = 'create'
     AND array_length(v_old_keys, 1) > 0
     AND NOT public.current_user_has_permission('role.update') THEN
    RAISE EXCEPTION 'Role already exists; role.update required'
      USING ERRCODE = '42501';
  END IF;

  -- 11. Bind the create operation to the role's creator.
  IF p_operation = 'create'
     AND v_role_created_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'Role was not created by the caller'
      USING ERRCODE = '42501';
  END IF;

  -- 12. Anti-escalation (removal): caller must hold every key being removed.
  v_offending_key := NULL;
  SELECT k
  INTO v_offending_key
  FROM (
    SELECT k FROM unnest(v_old_keys) AS k
    EXCEPT
    SELECT k FROM unnest(v_new_keys) AS k
  ) AS removed_check
  WHERE NOT public.current_user_has_permission(k)
  ORDER BY k
  LIMIT 1;

  IF v_offending_key IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot remove permission not held by caller: %', v_offending_key
      USING ERRCODE = '42501';
  END IF;

  -- 13. Replace grants atomically with created_by = v_actor.
  DELETE FROM public.role_permissions
  WHERE role_id = p_role_id;

  IF array_length(v_new_keys, 1) > 0 THEN
    INSERT INTO public.role_permissions (role_id, permission_key, created_by)
    SELECT p_role_id, k, v_actor
    FROM unnest(v_new_keys) AS k
    ON CONFLICT (role_id, permission_key) DO NOTHING;

    GET DIAGNOSTICS v_inserted_count = ROW_COUNT;
  END IF;

  -- 14. Compute sorted delta and write durable audit_log row in same transaction.
  SELECT COALESCE(array_agg(k ORDER BY k), '{}'::text[])
  INTO v_added_keys
  FROM (
    SELECT k FROM unnest(v_new_keys) AS k
    EXCEPT
    SELECT k FROM unnest(v_old_keys) AS k
  ) AS added;

  SELECT COALESCE(array_agg(k ORDER BY k), '{}'::text[])
  INTO v_removed_keys
  FROM (
    SELECT k FROM unnest(v_old_keys) AS k
    EXCEPT
    SELECT k FROM unnest(v_new_keys) AS k
  ) AS removed;

  BEGIN
    INSERT INTO public.audit_log (
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      v_actor,
      p_operation,
      'role',
      p_role_id::text,
      jsonb_build_object(
        'source', 'replace_role_permissions',
        'operation', p_operation,
        'added', to_jsonb(v_added_keys),
        'removed', to_jsonb(v_removed_keys)
      )
    );
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        v_err_state = RETURNED_SQLSTATE,
        v_err_msg = MESSAGE_TEXT,
        v_err_detail = PG_EXCEPTION_DETAIL;
      IF v_err_detail IS NOT NULL AND v_err_detail <> '' THEN
        RAISE EXCEPTION '%', v_err_msg
          USING ERRCODE = v_err_state,
                DETAIL = v_err_detail,
                HINT = 'audit_write_failed';
      ELSE
        RAISE EXCEPTION '%', v_err_msg
          USING ERRCODE = v_err_state,
                HINT = 'audit_write_failed';
      END IF;
  END;

  RETURN v_inserted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) FROM service_role;
GRANT EXECUTE ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) TO authenticated;
