-- Trusted audit & app_events writer foundation (PR 2a).
--
-- 1. Add additive correlation/actor/IP columns and audit_log request_id index:
--    - public.audit_log:  actor_ref uuid, request_id uuid
--    - public.app_events: actor_ref uuid, ip_address inet
-- 2. Tighten authenticated INSERT policies on audit_log and app_events so
--    direct client inserts cannot forge actor_ref, request_id, or ip_address.
-- 3. Create public.event_payload_schema (RLS enabled, no policies, all role
--    privileges revoked) seeded with per-event allowed/required payload schemas.
-- 4. Create public.write_event(...) SECURITY DEFINER writer restricted to
--    service_role with DB-level shape and per-event payload schema validation
--    before any insert.
-- 5. Table INSERT grants are intentionally unchanged in PR 2a (revoked in PR 2c).

ALTER TABLE public.audit_log
  ADD COLUMN IF NOT EXISTS actor_ref uuid,
  ADD COLUMN IF NOT EXISTS request_id uuid;

CREATE INDEX IF NOT EXISTS idx_audit_log_request_id
  ON public.audit_log (request_id)
  WHERE request_id IS NOT NULL;

ALTER TABLE public.app_events
  ADD COLUMN IF NOT EXISTS actor_ref uuid,
  ADD COLUMN IF NOT EXISTS ip_address inet;

DROP POLICY IF EXISTS "Enable insert for authenticated users" ON public.audit_log;
CREATE POLICY "Enable insert for authenticated users"
  ON public.audit_log
  AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (
    (auth.uid() = user_id OR user_id IS NULL)
    AND actor_ref IS NULL
    AND request_id IS NULL
    AND ip_address IS NULL
  );

DROP POLICY IF EXISTS "app_events_insert_self" ON public.app_events;
CREATE POLICY "app_events_insert_self"
  ON public.app_events
  AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (
    (actor_user_id = auth.uid() OR actor_user_id IS NULL)
    AND actor_ref IS NULL
    AND request_id IS NULL
    AND ip_address IS NULL
  );

CREATE TABLE IF NOT EXISTS public.event_payload_schema (
  stream        text    NOT NULL CHECK (stream IN ('audit', 'app')),
  event_key     text    NOT NULL,
  allowed_keys  text[]  NOT NULL DEFAULT '{}',
  required_keys text[]  NOT NULL DEFAULT '{}',
  allow_extra   boolean NOT NULL DEFAULT false,
  allow_nested  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (stream, event_key)
);

ALTER TABLE public.event_payload_schema ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.event_payload_schema FROM public, anon, authenticated, service_role;

INSERT INTO public.event_payload_schema (
  stream,
  event_key,
  allowed_keys,
  required_keys,
  allow_extra,
  allow_nested
) VALUES
  ('audit','view|file',ARRAY['date','endpoint','expiresIn','requestId','resultCount','signedUrlGranted']::text[],ARRAY[]::text[],false,false),
  ('audit','file_upload|file',ARRAY['fileCount']::text[],ARRAY['fileCount']::text[],false,false),
  ('audit','update|file',ARRAY['note','status']::text[],ARRAY['note','status']::text[],false,false),
  ('audit','delete|file',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','view|patients',ARRAY['endpoint','requestId','resultCount']::text[],ARRAY[]::text[],false,false),
  ('audit','create|patient',ARRAY['first_name','last_name','date_of_birth','note']::text[],ARRAY[]::text[],false,false),
  ('audit','view|patient',ARRAY['endpoint','requestId','resultCount']::text[],ARRAY[]::text[],false,false),
  ('audit','create|denial',ARRAY['copied_from']::text[],ARRAY[]::text[],false,false),
  ('audit','update|denial',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','delete|denial',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','create|note',ARRAY['denialId']::text[],ARRAY['denialId']::text[],false,false),
  ('audit','delete|note',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','update|note',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','update|insurance',ARRAY['name','note']::text[],ARRAY[]::text[],false,false),
  ('audit','upload|patient_file',ARRAY['fileCount']::text[],ARRAY['fileCount']::text[],false,false),
  ('audit','delete|patient_file',ARRAY['fileName']::text[],ARRAY['fileName']::text[],false,false),
  ('audit','update|patient',ARRAY['field','first_name','last_name','date_of_birth','note']::text[],ARRAY[]::text[],false,false),
  ('audit','view|report',ARRAY['dateMode','endDate','includeClosed','startDate']::text[],ARRAY['dateMode','endDate','includeClosed','startDate']::text[],false,false),
  ('audit','view|kpi_report',ARRAY['days','scope']::text[],ARRAY['days','scope']::text[],false,false),
  ('audit','view|audit_log',ARRAY['filters','page']::text[],ARRAY['filters','page']::text[],false,true),
  ('audit','create|label',ARRAY['label_name','bg_color','txt_color','order']::text[],ARRAY[]::text[],false,false),
  ('audit','update|label',ARRAY['label_name','bg_color','txt_color','order']::text[],ARRAY[]::text[],false,false),
  ('audit','delete|label',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','update|preference',ARRAY['aiBaseUrl','aiModelName','cleared','dataType','enabled','maxAllowed','name','value']::text[],ARRAY[]::text[],false,false),
  ('audit','view|preference',ARRAY['configured','pageCount','readable','supported']::text[],ARRAY['configured','pageCount','readable','supported']::text[],false,false),
  ('audit','create|role',ARRAY['canonical_keys','role_name']::text[],ARRAY['canonical_keys','role_name']::text[],false,false),
  ('audit','update|role',ARRAY['canonical_keys','role_name']::text[],ARRAY['canonical_keys','role_name']::text[],false,false),
  ('audit','delete|role',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','create|user',ARRAY['email','role_id']::text[],ARRAY['email','role_id']::text[],false,false),
  ('audit','update|user',ARRAY['action','email','password_reset','role_id','username']::text[],ARRAY[]::text[],false,false),
  ('audit','delete|user',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','create|insurance',ARRAY['name','note']::text[],ARRAY[]::text[],false,false),
  ('audit','delete|insurance',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','archive|patient',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','logout|session',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('audit','ai_chat|ai_interaction',ARRAY['contextBytes','contextKeys','contextMeta','messageCount','toolCalls','contextPatientId']::text[],ARRAY[]::text[],false,true),
  ('audit','export|audit_log',ARRAY['count','filters']::text[],ARRAY['count','filters']::text[],false,true),
  ('audit','admin_setup|user',ARRAY['email','role_id']::text[],ARRAY['email','role_id']::text[],false,false),
  ('audit','login_failed|session',ARRAY['email']::text[],ARRAY['email']::text[],false,false),
  ('audit','login|session',ARRAY['email']::text[],ARRAY['email']::text[],false,false),
  ('app','ai.tool_call',ARRAY['citationIds','denialIds','patientIds','reason','resultChars','tool']::text[],ARRAY['citationIds','denialIds','patientIds','reason','resultChars','tool']::text[],false,false),
  ('app','authorization.denied',ARRAY['reason']::text[],ARRAY['reason']::text[],false,false),
  ('app','authorization.break_glass',ARRAY['override','reason']::text[],ARRAY['override','reason']::text[],false,false),
  ('app','denial.created',ARRAY['copied_from']::text[],ARRAY[]::text[],false,false),
  ('app','denial.deleted',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','denial.updated',ARRAY['is_closed']::text[],ARRAY['is_closed']::text[],false,false),
  ('app','denial.closed',ARRAY['is_closed','page_request_id','request_id','via']::text[],ARRAY['is_closed']::text[],false,false),
  ('app','note.created',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','note.deleted',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','note.updated',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','file.uploaded',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','file.deleted',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','patient.updated',ARRAY['field']::text[],ARRAY['field']::text[],false,false),
  ('app','role.create',ARRAY['canonical_keys','role_name']::text[],ARRAY['canonical_keys','role_name']::text[],false,false),
  ('app','role.update',ARRAY['canonical_keys','role_name']::text[],ARRAY['canonical_keys','role_name']::text[],false,false),
  ('app','role.delete',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','user.create',ARRAY['email','role_id']::text[],ARRAY['email','role_id']::text[],false,false),
  ('app','user.role_changed',ARRAY['from_role','to_role']::text[],ARRAY['from_role','to_role']::text[],false,false),
  ('app','user.delete',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','user.password_reset',ARRAY[]::text[],ARRAY[]::text[],false,false),
  ('app','user.email_changed',ARRAY['email']::text[],ARRAY['email']::text[],false,false),
  ('app','user.username_changed',ARRAY['username']::text[],ARRAY['username']::text[],false,false)
ON CONFLICT (stream, event_key) DO UPDATE SET
  allowed_keys = EXCLUDED.allowed_keys,
  required_keys = EXCLUDED.required_keys,
  allow_extra = EXCLUDED.allow_extra,
  allow_nested = EXCLUDED.allow_nested;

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
END;
$$;

REVOKE ALL ON FUNCTION public.write_event(text, uuid, uuid, inet, text, jsonb) FROM public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.write_event(text, uuid, uuid, inet, text, jsonb) TO service_role;
