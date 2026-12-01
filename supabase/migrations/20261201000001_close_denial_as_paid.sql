-- Atomic close-as-paid workflow:
-- 1. Drop legacy 5-argument and 4-argument signatures if present.
-- 2. Seed a "Paid" label if no case-insensitive exact match exists.
-- 3. Grant `denial.close` to every role that currently holds `denial.update`.
-- 4. Define `public.close_denial_as_paid` (6-argument signature) to perform the
--    denial update, Paid label attachment, closure note insert, and minimized
--    audit row insert in a single database transaction.

-- Drop legacy 5-argument and 4-argument signatures. These exist only for dev
-- databases that ran an earlier unmerged build and are no-ops elsewhere.
DROP FUNCTION IF EXISTS public.close_denial_as_paid(bigint, bigint, numeric, text, uuid);
DROP FUNCTION IF EXISTS public.close_denial_as_paid(bigint, bigint, numeric, text);

INSERT INTO public.labels (label_name, bg_color, txt_color)
SELECT 'Paid', '#dcfce7', '#166534'
WHERE NOT EXISTS (
  SELECT 1
  FROM public.labels
  WHERE pg_catalog.lower(label_name::text) = 'paid'
);

INSERT INTO public.role_permissions (role_id, permission_key)
SELECT rp.role_id, 'denial.close'
FROM public.role_permissions rp
WHERE rp.permission_key = 'denial.update'
ON CONFLICT (role_id, permission_key) DO NOTHING;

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
