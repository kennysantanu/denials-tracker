-- Replace the previous signature so PostgREST resolves one search RPC.
DROP FUNCTION public.search_authorizations(
  text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer
);

CREATE FUNCTION public.search_authorizations(
  p_search text DEFAULT NULL,
  p_patient_id bigint DEFAULT NULL,
  p_facility_id bigint DEFAULT NULL,
  p_insurance_id bigint DEFAULT NULL,
  p_closed text DEFAULT 'open',
  p_status text DEFAULT NULL,
  p_progress text DEFAULT NULL,
  p_renew_from date DEFAULT NULL,
  p_renew_before date DEFAULT NULL,
  p_today date DEFAULT NULL,
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0,
  p_sort text DEFAULT NULL,
  p_sort_dir text DEFAULT 'asc'
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
  v_offset integer;
  v_closed text;
  v_status text;
  v_progress text;
  v_search text;
  v_literal_pattern text;
  v_name_space_pattern text;
  v_name_comma_pattern text;
  v_rows jsonb;
  v_total bigint;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
  ) THEN
    RAISE EXCEPTION 'Missing tracker read permission'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_today IS NULL THEN
    RAISE EXCEPTION 'Clinic date (p_today) is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'today';
  END IF;

  IF p_patient_id IS NOT NULL AND p_patient_id <= 0 THEN
    RAISE EXCEPTION 'Invalid patient ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'patient_id';
  END IF;

  IF p_facility_id IS NOT NULL AND p_facility_id <= 0 THEN
    RAISE EXCEPTION 'Invalid facility ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'facility_id';
  END IF;

  IF p_insurance_id IS NOT NULL AND p_insurance_id <= 0 THEN
    RAISE EXCEPTION 'Invalid insurance ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'insurance_id';
  END IF;

  v_closed := NULLIF(pg_catalog.btrim(p_closed), '');
  IF v_closed IS NOT NULL AND v_closed NOT IN ('open', 'closed', 'all') THEN
    RAISE EXCEPTION 'Invalid closed filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'closed';
  END IF;

  v_status := NULLIF(pg_catalog.btrim(p_status), '');
  IF v_status IS NOT NULL AND v_status NOT IN (
    'pending_approval',
    'active',
    'expiring_soon',
    'renewal_due',
    'expired',
    'closed'
  ) THEN
    RAISE EXCEPTION 'Invalid status filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'status';
  END IF;

  v_progress := NULLIF(pg_catalog.btrim(p_progress), '');
  IF v_progress IS NOT NULL AND v_progress NOT IN (
    'not_requested',
    'requested',
    'received'
  ) THEN
    RAISE EXCEPTION 'Invalid progress filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'progress';
  END IF;

  IF p_sort IS NOT NULL AND p_sort NOT IN (
    'patient', 'facility', 'insurance', 'auth_number', 'qty', 'validity', 'renew_on', 'status'
  ) THEN
    RAISE EXCEPTION 'Invalid sort column'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'sort';
  END IF;

  IF p_sort_dir IS NULL OR p_sort_dir NOT IN ('asc', 'desc') THEN
    RAISE EXCEPTION 'Invalid sort direction'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'dir';
  END IF;

  v_limit := COALESCE(p_limit, 25);
  IF v_limit < 1 OR v_limit > 100 THEN
    RAISE EXCEPTION 'Page limit must be between 1 and 100'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'limit';
  END IF;

  v_offset := COALESCE(p_offset, 0);
  IF v_offset < 0 THEN
    RAISE EXCEPTION 'Page offset must be zero or greater'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'offset';
  END IF;

  v_search := NULLIF(pg_catalog.btrim(p_search), '');
  IF v_search IS NOT NULL THEN
    v_literal_pattern := '%' || authorization_internal.escape_ilike(v_search) || '%';
    v_name_space_pattern := '%' || authorization_internal.escape_ilike(
      pg_catalog.regexp_replace(v_search, '\s+', ' ', 'g')
    ) || '%';
    v_name_comma_pattern := '%' || authorization_internal.escape_ilike(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(v_search, '\s+', ' ', 'g'),
        '\s*,\s*',
        ', ',
        'g'
      )
    ) || '%';
  END IF;

  WITH filtered AS (
    SELECT r.*
    FROM authorization_internal.authorization_rows(p_today) r
    WHERE (p_patient_id IS NULL OR r.patient_id = p_patient_id)
      AND (p_facility_id IS NULL OR r.facility_id = p_facility_id)
      AND (p_insurance_id IS NULL OR r.insurance_id = p_insurance_id)
      AND (
        v_closed IS NULL
        OR v_closed = 'all'
        OR (v_closed = 'open' AND NOT r.is_closed)
        OR (v_closed = 'closed' AND r.is_closed)
      )
      AND (v_status IS NULL OR r.status = v_status)
      AND (v_progress IS NULL OR r.progress = v_progress)
      AND (p_renew_from IS NULL OR r.renew_on >= p_renew_from)
      AND (p_renew_before IS NULL OR r.renew_on < p_renew_before)
      AND (
        v_search IS NULL
        OR r.patient_first_name ILIKE v_name_space_pattern ESCAPE '\'
        OR r.patient_last_name ILIKE v_name_space_pattern ESCAPE '\'
        OR (r.patient_first_name || ' ' || r.patient_last_name) ILIKE v_name_space_pattern ESCAPE '\'
        OR (r.patient_last_name || ' ' || r.patient_first_name) ILIKE v_name_space_pattern ESCAPE '\'
        OR (r.patient_last_name || ', ' || r.patient_first_name) ILIKE v_name_comma_pattern ESCAPE '\'
        OR (r.auth_number IS NOT NULL AND r.auth_number ILIKE v_literal_pattern ESCAPE '\')
        OR (r.member_id IS NOT NULL AND r.member_id ILIKE v_literal_pattern ESCAPE '\')
      )
  ),
  counted AS (
    SELECT pg_catalog.count(*)::bigint AS total
    FROM filtered
  ),
  ranked AS (
    SELECT f.*, pg_catalog.row_number() OVER (
      ORDER BY
        CASE WHEN p_sort IS NULL AND p_patient_id IS NOT NULL THEN f.end_date END DESC NULLS FIRST,
        CASE WHEN p_sort IS NULL AND p_patient_id IS NOT NULL THEN f.id END DESC,
        CASE WHEN p_sort IS NULL AND p_patient_id IS NULL THEN f.renew_on END ASC NULLS LAST,
        CASE WHEN p_sort IS NULL AND p_patient_id IS NULL THEN pg_catalog.lower(f.patient_last_name) END ASC,
        CASE WHEN p_sort IS NULL AND p_patient_id IS NULL THEN pg_catalog.lower(f.patient_first_name) END ASC,
        CASE WHEN p_sort_dir = 'asc' THEN keys.name END ASC NULLS LAST,
        CASE WHEN p_sort_dir = 'desc' THEN keys.name END DESC NULLS LAST,
        CASE WHEN p_sort = 'patient' AND p_sort_dir = 'asc' THEN pg_catalog.lower(f.patient_first_name) END ASC NULLS LAST,
        CASE WHEN p_sort = 'patient' AND p_sort_dir = 'desc' THEN pg_catalog.lower(f.patient_first_name) END DESC NULLS LAST,
        CASE WHEN p_sort_dir = 'asc' THEN keys.number END ASC NULLS LAST,
        CASE WHEN p_sort_dir = 'desc' THEN keys.number END DESC NULLS LAST,
        CASE WHEN p_sort_dir = 'asc' THEN keys.date END ASC NULLS LAST,
        CASE WHEN p_sort_dir = 'desc' THEN keys.date END DESC NULLS LAST,
        CASE WHEN p_sort = 'validity' AND p_sort_dir = 'asc' THEN f.end_date END ASC NULLS LAST,
        CASE WHEN p_sort = 'validity' AND p_sort_dir = 'desc' THEN f.end_date END DESC NULLS LAST,
        f.id ASC
    ) AS sort_position
    FROM filtered f
    CROSS JOIN LATERAL (
      SELECT
        CASE p_sort
          WHEN 'patient' THEN pg_catalog.lower(f.patient_last_name)
          WHEN 'facility' THEN pg_catalog.lower(f.facility_name)
          WHEN 'insurance' THEN pg_catalog.lower(f.insurance_name)
          WHEN 'auth_number' THEN pg_catalog.lower(f.auth_number)
        END AS name,
        CASE p_sort
          WHEN 'qty' THEN f.qty
          -- Keep this priority in sync with getAuthorizationDisplayStatus.
          WHEN 'status' THEN CASE
            WHEN f.progress = 'received' THEN 1
            WHEN f.status = 'closed' THEN 2
            WHEN f.status = 'pending_approval' THEN 3
            WHEN f.status = 'expired' THEN 4
            WHEN f.progress = 'requested' THEN 5
            WHEN f.status = 'renewal_due' THEN 6
            WHEN f.status = 'expiring_soon' THEN 7
            ELSE 8
          END
        END AS number,
        CASE p_sort
          WHEN 'validity' THEN f.start_date
          WHEN 'renew_on' THEN f.renew_on
        END AS date
    ) keys
  )
  SELECT
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'patient_id', p.patient_id,
            'patient_first_name', p.patient_first_name,
            'patient_last_name', p.patient_last_name,
            'patient_is_active', p.patient_is_active,
            'facility_id', p.facility_id,
            'facility_name', p.facility_name,
            'insurance_id', p.insurance_id,
            'insurance_name', p.insurance_name,
            'auth_number', p.auth_number,
            'member_id', p.member_id,
            'qty', p.qty,
            'start_date', p.start_date,
            'end_date', p.end_date,
            'renew_on', p.renew_on,
            'request_method', p.request_method,
            'is_closed', p.is_closed,
            'renewal_requested_at', p.renewal_requested_at,
            'renewal_received_at', p.renewal_received_at,
            'renewed_from_id', p.renewed_from_id,
            'updated_at', p.updated_at,
            'status', p.status,
            'progress', p.progress,
            'starts_in_future', p.starts_in_future,
            'is_overdue', p.is_overdue
          )
          ORDER BY p.sort_position
        )
        FROM ranked p
        WHERE p.sort_position > v_offset
          AND p.sort_position <= v_offset::bigint + v_limit
      ),
      '[]'::jsonb
    ),
    c.total
  INTO v_rows, v_total
  FROM counted c;

  RETURN pg_catalog.jsonb_build_object(
    'rows', v_rows,
    'total', v_total
  );
END;
$$;

REVOKE ALL ON FUNCTION public.search_authorizations(
  text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_authorizations(
  text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text
) TO authenticated;
