LOCK TABLE public.authorizations IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_links bigint;
  v_open_receipts bigint;
  v_closed_receipts bigint;
  v_open_dated bigint;
  v_open_undated bigint;
BEGIN
  SELECT
    pg_catalog.count(*) FILTER (WHERE renewed_from_id IS NOT NULL),
    pg_catalog.count(*) FILTER (WHERE renewal_received_at IS NOT NULL AND NOT is_closed),
    pg_catalog.count(*) FILTER (WHERE renewal_received_at IS NOT NULL AND is_closed),
    pg_catalog.count(*) FILTER (WHERE deleted_at IS NULL AND NOT is_closed AND renew_on IS NOT NULL),
    pg_catalog.count(*) FILTER (WHERE deleted_at IS NULL AND NOT is_closed AND renew_on IS NULL)
  INTO v_links, v_open_receipts, v_closed_receipts, v_open_dated, v_open_undated
  FROM public.authorizations;

  RAISE NOTICE 'Authorization preflight: % linked, % open receipts, % closed receipts, % open dated, % open undated',
    v_links, v_open_receipts, v_closed_receipts, v_open_dated, v_open_undated;

  IF v_links > 1 THEN
    RAISE EXCEPTION 'Found % authorization links; review the link count before dropping renewed_from_id', v_links;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.list_authorization_renewals(
  date, date, bigint, bigint, text, text, date, boolean, integer, integer
)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.list_authorization_renewals(
  date, date, bigint, bigint, text, text, date, boolean, integer, integer
);

REVOKE ALL ON FUNCTION public.print_authorization_renewals(date, date, bigint, bigint, text, text, date, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.print_authorization_renewals(date, date, bigint, bigint, text, text, date, boolean);

REVOKE ALL ON FUNCTION authorization_internal.renewal_worklist_rows(date, date, bigint, bigint, text, text, date, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION authorization_internal.renewal_worklist_rows(date, date, bigint, bigint, text, text, date, boolean);

REVOKE ALL ON FUNCTION public.undo_authorization_receipt(bigint, timestamptz, bigint, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.undo_authorization_receipt(bigint, timestamptz, bigint, timestamptz, text, text);

REVOKE ALL ON FUNCTION public.search_authorizations(
  text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text
)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.search_authorizations(
  text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text
);

REVOKE ALL ON FUNCTION public.get_authorization_detail(bigint, date)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.get_authorization_detail(bigint, date);

REVOKE ALL ON FUNCTION authorization_internal.authorization_rows(date)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION authorization_internal.authorization_rows(date);

ALTER TABLE public.authorizations
  DROP CONSTRAINT authorizations_previous_same_patient,
  DROP CONSTRAINT authorizations_not_self_renewal;

DROP INDEX public.authorizations_one_successor;

ALTER TABLE public.authorizations
  DROP CONSTRAINT authorizations_patient_record_unique,
  DROP COLUMN renewed_from_id,
  DROP CONSTRAINT authorizations_receipt_valid,
  ADD CONSTRAINT authorizations_receipt_valid
    CHECK (
      renewal_received_at IS NULL
      OR (
        renewal_requested_at IS NOT NULL
        AND renewal_received_at >= renewal_requested_at
      )
    );

CREATE OR REPLACE FUNCTION authorization_internal.authorization_rows(p_today date)
RETURNS TABLE (
  id bigint,
  patient_id bigint,
  patient_first_name text,
  patient_last_name text,
  patient_is_active boolean,
  facility_id bigint,
  facility_name text,
  insurance_id bigint,
  insurance_name text,
  auth_number text,
  member_id text,
  qty integer,
  start_date date,
  end_date date,
  renew_on date,
  request_method text,
  notes text,
  is_closed boolean,
  renewal_requested_at timestamptz,
  renewal_received_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  status text,
  progress text,
  starts_in_future boolean,
  is_overdue boolean
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    a.id,
    a.patient_id,
    p.first_name::text AS patient_first_name,
    p.last_name::text AS patient_last_name,
    p.is_active AS patient_is_active,
    a.facility_id,
    f.name::text AS facility_name,
    a.insurance_id,
    i.name::text AS insurance_name,
    a.auth_number,
    a.member_id,
    a.qty,
    a.start_date,
    a.end_date,
    a.renew_on,
    a.request_method,
    a.notes,
    a.is_closed,
    a.renewal_requested_at,
    a.renewal_received_at,
    a.created_at,
    a.updated_at,
    CASE
      WHEN a.is_closed THEN 'closed'
      WHEN a.end_date < p_today THEN 'expired'
      ELSE 'active'
    END AS status,
    CASE
      WHEN a.renewal_received_at IS NOT NULL THEN 'received'
      WHEN a.renewal_requested_at IS NOT NULL THEN 'requested'
      ELSE 'not_requested'
    END AS progress,
    (
      NOT a.is_closed
      AND a.start_date IS NOT NULL
      AND a.start_date > p_today
    ) AS starts_in_future,
    (
      NOT a.is_closed
      AND a.renewal_received_at IS NULL
      AND a.auth_number IS NOT NULL
      AND a.start_date IS NOT NULL
      AND a.end_date IS NOT NULL
      AND a.renew_on IS NOT NULL
      AND a.renew_on < p_today
    ) AS is_overdue
  FROM public.authorizations a
  JOIN public.patients p ON p.id = a.patient_id
  JOIN public.facilities f ON f.id = a.facility_id
  JOIN public.insurances i ON i.id = a.insurance_id
  WHERE a.deleted_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION public.search_authorizations(
  p_search text DEFAULT NULL,
  p_patient_id bigint DEFAULT NULL,
  p_facility_id bigint DEFAULT NULL,
  p_insurance_id bigint DEFAULT NULL,
  p_closed text DEFAULT 'all',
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

  v_closed := COALESCE(NULLIF(pg_catalog.btrim(p_closed), ''), 'all');
  IF v_closed NOT IN ('open', 'closed', 'all') THEN
    RAISE EXCEPTION 'Invalid closed filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'closed';
  END IF;

  v_status := NULLIF(pg_catalog.btrim(p_status), '');
  IF v_status IS NOT NULL AND v_status NOT IN (
    'active',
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
        v_closed = 'all'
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
        CASE WHEN p_sort IS NULL THEN f.start_date END DESC NULLS LAST,
        CASE WHEN p_sort IS NULL THEN f.id END DESC,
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
          WHEN 'status' THEN CASE f.status
            WHEN 'closed' THEN 1
            WHEN 'expired' THEN 2
            ELSE 3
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

CREATE OR REPLACE FUNCTION public.get_authorization_detail(
  p_id bigint,
  p_today date
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_row record;
  v_history jsonb;
  v_history_total bigint;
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

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_today IS NULL THEN
    RAISE EXCEPTION 'Clinic date (p_today) is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'today';
  END IF;

  SELECT r.*
  INTO v_row
  FROM authorization_internal.authorization_rows(p_today) r
  WHERE r.id = p_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  WITH ordered_history AS (
    SELECT h.*
    FROM authorization_internal.authorization_rows(p_today) h
    WHERE h.patient_id = v_row.patient_id
      AND h.id <> p_id
    ORDER BY h.end_date DESC NULLS FIRST, h.id DESC
  )
  SELECT
    COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', h.id,
          'patient_id', h.patient_id,
          'patient_first_name', h.patient_first_name,
          'patient_last_name', h.patient_last_name,
          'patient_is_active', h.patient_is_active,
          'facility_id', h.facility_id,
          'facility_name', h.facility_name,
          'insurance_id', h.insurance_id,
          'insurance_name', h.insurance_name,
          'auth_number', h.auth_number,
          'member_id', h.member_id,
          'qty', h.qty,
          'start_date', h.start_date,
          'end_date', h.end_date,
          'renew_on', h.renew_on,
          'request_method', h.request_method,
          'is_closed', h.is_closed,
          'renewal_requested_at', h.renewal_requested_at,
          'renewal_received_at', h.renewal_received_at,
          'updated_at', h.updated_at,
          'status', h.status,
          'progress', h.progress,
          'starts_in_future', h.starts_in_future,
          'is_overdue', h.is_overdue
        )
        ORDER BY h.end_date DESC NULLS FIRST, h.id DESC
      ),
      '[]'::jsonb
    ),
    pg_catalog.count(*)::bigint
  INTO v_history, v_history_total
  FROM ordered_history h;

  RETURN pg_catalog.jsonb_build_object(
    'authorization', pg_catalog.jsonb_build_object(
      'id', v_row.id,
      'patient_id', v_row.patient_id,
      'patient_first_name', v_row.patient_first_name,
      'patient_last_name', v_row.patient_last_name,
      'patient_is_active', v_row.patient_is_active,
      'facility_id', v_row.facility_id,
      'facility_name', v_row.facility_name,
      'insurance_id', v_row.insurance_id,
      'insurance_name', v_row.insurance_name,
      'auth_number', v_row.auth_number,
      'member_id', v_row.member_id,
      'qty', v_row.qty,
      'start_date', v_row.start_date,
      'end_date', v_row.end_date,
      'renew_on', v_row.renew_on,
      'request_method', v_row.request_method,
      'notes', v_row.notes,
      'is_closed', v_row.is_closed,
      'renewal_requested_at', v_row.renewal_requested_at,
      'renewal_received_at', v_row.renewal_received_at,
      'created_at', v_row.created_at,
      'updated_at', v_row.updated_at,
      'status', v_row.status,
      'progress', v_row.progress,
      'starts_in_future', v_row.starts_in_future,
      'is_overdue', v_row.is_overdue
    ),
    'history', v_history,
    'history_total', v_history_total
  );
END;
$$;

CREATE FUNCTION authorization_internal.renewal_worklist_rows(
  p_month_start date,
  p_next_month_start date,
  p_facility_id bigint,
  p_insurance_id bigint,
  p_renewal_status text,
  p_today date,
  p_include_earlier boolean DEFAULT true
)
RETURNS TABLE (
  id bigint,
  patient_id bigint,
  patient_first_name text,
  patient_last_name text,
  patient_is_active boolean,
  facility_id bigint,
  facility_name text,
  insurance_id bigint,
  insurance_name text,
  auth_number text,
  member_id text,
  qty integer,
  start_date date,
  end_date date,
  renew_on date,
  request_method text,
  is_closed boolean,
  renewal_requested_at timestamptz,
  renewal_received_at timestamptz,
  updated_at timestamptz,
  renewal_status text,
  is_overdue boolean
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH renewal_rows AS (
    SELECT
      a.id,
      a.patient_id,
      p.first_name::text AS patient_first_name,
      p.last_name::text AS patient_last_name,
      p.is_active AS patient_is_active,
      a.facility_id,
      f.name::text AS facility_name,
      a.insurance_id,
      i.name::text AS insurance_name,
      a.auth_number,
      a.member_id,
      a.qty,
      a.start_date,
      a.end_date,
      a.renew_on,
      a.request_method,
      a.is_closed,
      a.renewal_requested_at,
      a.renewal_received_at,
      a.updated_at,
      CASE
        WHEN a.renewal_received_at IS NOT NULL THEN 'renewed'
        WHEN a.renewal_requested_at IS NOT NULL THEN 'requested'
        ELSE 'not_requested'
      END AS renewal_status,
      (
        NOT a.is_closed
        AND a.renewal_received_at IS NULL
        AND a.renew_on IS NOT NULL
        AND a.renew_on < p_today
      ) AS is_overdue
    FROM public.authorizations a
    JOIN public.patients p ON p.id = a.patient_id
    JOIN public.facilities f ON f.id = a.facility_id
    JOIN public.insurances i ON i.id = a.insurance_id
    WHERE a.deleted_at IS NULL
  )
  SELECT r.*
  FROM renewal_rows r
  WHERE NOT r.is_closed
    AND (
      r.renew_on IS NULL
      OR (r.renew_on >= p_month_start AND r.renew_on < p_next_month_start)
      OR (
        COALESCE(p_include_earlier, true)
        AND r.renew_on < p_month_start
        AND r.renewal_received_at IS NULL
      )
    )
    AND (p_facility_id IS NULL OR r.facility_id = p_facility_id)
    AND (p_insurance_id IS NULL OR r.insurance_id = p_insurance_id)
    AND (p_renewal_status IS NULL OR r.renewal_status = p_renewal_status);
$$;

CREATE FUNCTION public.list_authorization_renewals(
  p_month_start date,
  p_next_month_start date,
  p_facility_id bigint DEFAULT NULL,
  p_insurance_id bigint DEFAULT NULL,
  p_renewal_status text DEFAULT NULL,
  p_today date DEFAULT NULL,
  p_include_earlier boolean DEFAULT true,
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0,
  p_no_date_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_renewal_status text;
  v_limit integer;
  v_offset integer;
  v_no_date_offset integer;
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

  IF p_month_start IS NULL OR p_next_month_start IS NULL OR p_month_start >= p_next_month_start THEN
    RAISE EXCEPTION 'Invalid renewal month bounds'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'month';
  END IF;

  IF p_today IS NULL THEN
    RAISE EXCEPTION 'Clinic date (p_today) is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'today';
  END IF;

  IF p_facility_id IS NOT NULL AND p_facility_id <= 0 THEN
    RAISE EXCEPTION 'Invalid facility ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'facility_id';
  END IF;

  IF p_insurance_id IS NOT NULL AND p_insurance_id <= 0 THEN
    RAISE EXCEPTION 'Invalid insurance ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'insurance_id';
  END IF;

  v_renewal_status := NULLIF(pg_catalog.btrim(p_renewal_status), '');
  IF v_renewal_status IS NOT NULL AND v_renewal_status NOT IN (
    'not_requested',
    'requested',
    'renewed'
  ) THEN
    RAISE EXCEPTION 'Invalid renewal status filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'renewal_status';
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

  v_no_date_offset := COALESCE(p_no_date_offset, 0);
  IF v_no_date_offset < 0 THEN
    RAISE EXCEPTION 'Undated page offset must be zero or greater'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'no_date_offset';
  END IF;

  RETURN (
    WITH filtered AS (
      SELECT r.*
      FROM authorization_internal.renewal_worklist_rows(
        p_month_start,
        p_next_month_start,
        p_facility_id,
        p_insurance_id,
        v_renewal_status,
        p_today,
        p_include_earlier
      ) r
    ),
    counted AS (
      SELECT
        pg_catalog.count(*) FILTER (WHERE f.renew_on IS NOT NULL) AS dated_total,
        pg_catalog.count(*) FILTER (WHERE f.renew_on IS NULL) AS no_date_total
      FROM filtered f
    ),
    dated_page AS (
      SELECT f.*
      FROM filtered f
      WHERE f.renew_on IS NOT NULL
      ORDER BY f.renew_on, pg_catalog.lower(f.patient_last_name), pg_catalog.lower(f.patient_first_name), f.id
      LIMIT v_limit
      OFFSET v_offset
    ),
    no_date_page AS (
      SELECT f.*
      FROM filtered f
      WHERE f.renew_on IS NULL
      ORDER BY pg_catalog.lower(f.patient_last_name), pg_catalog.lower(f.patient_first_name), f.id
      LIMIT v_limit
      OFFSET v_no_date_offset
    )
    SELECT pg_catalog.jsonb_build_object(
      'datedRows', COALESCE((
        SELECT pg_catalog.jsonb_agg(
          d ORDER BY d.renew_on, pg_catalog.lower(d.patient_last_name), pg_catalog.lower(d.patient_first_name), d.id
        )
        FROM dated_page d
      ), '[]'::jsonb),
      'datedTotal', c.dated_total,
      'noRenewalDateRows', COALESCE((
        SELECT pg_catalog.jsonb_agg(
          n ORDER BY pg_catalog.lower(n.patient_last_name), pg_catalog.lower(n.patient_first_name), n.id
        )
        FROM no_date_page n
      ), '[]'::jsonb),
      'noRenewalDateTotal', c.no_date_total
    )
    FROM counted c
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.print_authorization_renewals(
  p_month_start date,
  p_next_month_start date,
  p_facility_id bigint DEFAULT NULL,
  p_insurance_id bigint DEFAULT NULL,
  p_renewal_status text DEFAULT NULL,
  p_today date DEFAULT NULL,
  p_include_earlier boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_renewal_status text;
  v_rows jsonb;
  v_count bigint;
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

  IF p_month_start IS NULL OR p_next_month_start IS NULL OR p_month_start >= p_next_month_start THEN
    RAISE EXCEPTION 'Invalid renewal month bounds'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'month';
  END IF;

  IF p_today IS NULL THEN
    RAISE EXCEPTION 'Clinic date (p_today) is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'today';
  END IF;

  IF p_facility_id IS NOT NULL AND p_facility_id <= 0 THEN
    RAISE EXCEPTION 'Invalid facility ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'facility_id';
  END IF;

  IF p_insurance_id IS NOT NULL AND p_insurance_id <= 0 THEN
    RAISE EXCEPTION 'Invalid insurance ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'insurance_id';
  END IF;

  v_renewal_status := NULLIF(pg_catalog.btrim(p_renewal_status), '');
  IF v_renewal_status IS NOT NULL AND v_renewal_status NOT IN (
    'not_requested',
    'requested',
    'renewed'
  ) THEN
    RAISE EXCEPTION 'Invalid renewal status filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'renewal_status';
  END IF;

  WITH matched AS (
    SELECT
      r.id,
      r.patient_id,
      r.patient_first_name,
      r.patient_last_name,
      r.facility_id,
      r.facility_name,
      r.insurance_id,
      r.insurance_name,
      r.start_date,
      r.end_date,
      r.qty,
      r.auth_number,
      r.renew_on,
      r.renewal_status,
      r.is_overdue
    FROM authorization_internal.renewal_worklist_rows(
      p_month_start,
      p_next_month_start,
      p_facility_id,
      p_insurance_id,
      v_renewal_status,
      p_today,
      COALESCE(p_include_earlier, true)
    ) r
  )
  SELECT
    COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', m.id,
          'patient_id', m.patient_id,
          'patient_first_name', m.patient_first_name,
          'patient_last_name', m.patient_last_name,
          'facility_id', m.facility_id,
          'facility_name', m.facility_name,
          'insurance_id', m.insurance_id,
          'insurance_name', m.insurance_name,
          'start_date', m.start_date,
          'end_date', m.end_date,
          'qty', m.qty,
          'auth_number', m.auth_number,
          'renew_on', m.renew_on,
          'renewal_status', m.renewal_status,
          'is_overdue', m.is_overdue
        )
        ORDER BY
          (
            CASE
              WHEN m.renew_on IS NULL THEN 3
              WHEN m.renew_on < p_month_start AND m.is_overdue THEN 0
              WHEN m.renew_on < p_month_start THEN 1
              ELSE 2
            END
          ) ASC,
          pg_catalog.lower(m.patient_last_name) ASC,
          pg_catalog.lower(m.patient_first_name) ASC,
          m.patient_id ASC,
          pg_catalog.lower(m.facility_name) ASC,
          m.facility_id ASC,
          pg_catalog.lower(m.insurance_name) ASC,
          m.insurance_id ASC,
          m.start_date ASC NULLS LAST,
          m.id ASC
      ),
      '[]'::jsonb
    ),
    pg_catalog.count(*)::bigint
  INTO v_rows, v_count
  FROM matched m;

  RETURN pg_catalog.jsonb_build_object(
    'rows', v_rows,
    'count', v_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION authorization_internal.parse_optional_trimmed_text(
  p_value jsonb,
  p_field_name text,
  p_max_length integer
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_trimmed text;
BEGIN
  IF p_value IS NULL OR pg_catalog.jsonb_typeof(p_value) = 'null' THEN
    RETURN NULL;
  END IF;

  IF pg_catalog.jsonb_typeof(p_value) <> 'string' THEN
    RAISE EXCEPTION 'Invalid %: must be text', p_field_name
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END IF;

  v_trimmed := NULLIF(pg_catalog.regexp_replace(p_value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  IF v_trimmed IS NULL THEN
    RETURN NULL;
  END IF;

  IF pg_catalog.char_length(v_trimmed) > p_max_length THEN
    RAISE EXCEPTION 'Invalid %: exceeds maximum length of %', p_field_name, p_max_length
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END IF;

  RETURN v_trimmed;
END;
$$;

CREATE OR REPLACE FUNCTION authorization_internal.parse_optional_iso_date(
  p_value jsonb,
  p_field_name text
)
RETURNS date
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_raw text;
  v_date date;
BEGIN
  IF p_value IS NULL OR pg_catalog.jsonb_typeof(p_value) = 'null' THEN
    RETURN NULL;
  END IF;

  IF pg_catalog.jsonb_typeof(p_value) <> 'string' THEN
    RAISE EXCEPTION 'Invalid %: must be a YYYY-MM-DD date string', p_field_name
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END IF;

  v_raw := NULLIF(pg_catalog.regexp_replace(p_value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  IF v_raw IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_raw !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RAISE EXCEPTION 'Invalid %: expected YYYY-MM-DD format', p_field_name
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END IF;

  BEGIN
    v_date := v_raw::date;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'Invalid %: not a valid calendar date', p_field_name
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END;

  IF pg_catalog.to_char(v_date, 'YYYY-MM-DD') <> v_raw THEN
    RAISE EXCEPTION 'Invalid %: not a valid calendar date', p_field_name
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END IF;

  RETURN v_date;
END;
$$;

CREATE OR REPLACE FUNCTION authorization_internal.parse_optional_positive_int(
  p_value jsonb,
  p_field_name text
)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_num numeric;
BEGIN
  IF p_value IS NULL OR pg_catalog.jsonb_typeof(p_value) = 'null' THEN
    RETURN NULL;
  END IF;

  IF pg_catalog.jsonb_typeof(p_value) = 'string' AND p_value #>> '{}' ~ '^[[:space:]]*$' THEN
    RETURN NULL;
  END IF;

  IF pg_catalog.jsonb_typeof(p_value) <> 'number' THEN
    RAISE EXCEPTION 'Invalid %: must be a positive whole number', p_field_name
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END IF;

  v_num := (p_value #>> '{}')::numeric;
  IF v_num <> pg_catalog.trunc(v_num) OR v_num < 1 OR v_num > 2147483647 THEN
    RAISE EXCEPTION 'Invalid %: must be a positive whole number', p_field_name
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = p_field_name;
  END IF;

  RETURN v_num::integer;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_authorization(
  p_patient_id bigint,
  p_new_patient jsonb,
  p_fields jsonb,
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
  v_patient_id bigint;
  v_patient_active boolean;
  v_created_patient boolean := false;
  v_first_name text;
  v_last_name text;
  v_dob date;
  v_facility_id bigint;
  v_insurance_id bigint;
  v_auth_number text;
  v_member_id text;
  v_qty integer;
  v_start_date date;
  v_end_date date;
  v_renew_on date;
  v_request_method text;
  v_notes text;
  v_auth_id bigint;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.create')
  ) THEN
    RAISE EXCEPTION 'Missing permission to create authorizations'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF (p_patient_id IS NULL AND p_new_patient IS NULL)
    OR (p_patient_id IS NOT NULL AND p_new_patient IS NOT NULL)
  THEN
    RAISE EXCEPTION 'Provide either an existing patient ID or new patient details'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'patient';
  END IF;

  IF p_new_patient IS NOT NULL THEN
    IF NOT public.current_user_has_permission('patient.create') THEN
      RAISE EXCEPTION 'Missing permission: patient.create'
        USING ERRCODE = '42501', HINT = 'forbidden';
    END IF;

    PERFORM authorization_internal.assert_allowed_keys(
      p_new_patient,
      ARRAY['first_name', 'last_name', 'date_of_birth']::text[],
      'p_new_patient'
    );

    v_first_name := authorization_internal.parse_optional_trimmed_text(
      p_new_patient -> 'first_name', 'first_name', 200
    );
    IF v_first_name IS NULL THEN
      RAISE EXCEPTION 'First name is required'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'first_name';
    END IF;

    v_last_name := authorization_internal.parse_optional_trimmed_text(
      p_new_patient -> 'last_name', 'last_name', 200
    );
    IF v_last_name IS NULL THEN
      RAISE EXCEPTION 'Last name is required'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'last_name';
    END IF;

    v_dob := authorization_internal.parse_optional_iso_date(
      p_new_patient -> 'date_of_birth', 'date_of_birth'
    );
    IF v_dob IS NULL THEN
      RAISE EXCEPTION 'Date of birth is required'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'date_of_birth';
    END IF;
  ELSIF p_patient_id <= 0 THEN
    RAISE EXCEPTION 'Invalid patient ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'patient_id';
  END IF;

  PERFORM authorization_internal.assert_allowed_keys(
    p_fields,
    ARRAY[
      'facility_id',
      'insurance_id',
      'auth_number',
      'member_id',
      'qty',
      'start_date',
      'end_date',
      'renew_on',
      'request_method',
      'notes'
    ]::text[],
    'p_fields'
  );

  v_facility_id := authorization_internal.parse_positive_bigint(
    p_fields -> 'facility_id', 'facility_id'
  );
  v_insurance_id := authorization_internal.parse_positive_bigint(
    p_fields -> 'insurance_id', 'insurance_id'
  );
  v_auth_number := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'auth_number', 'auth_number', 150
  );
  v_member_id := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'member_id', 'member_id', 150
  );
  v_qty := authorization_internal.parse_optional_positive_int(
    p_fields -> 'qty', 'qty'
  );
  v_start_date := authorization_internal.parse_optional_iso_date(
    p_fields -> 'start_date', 'start_date'
  );
  v_end_date := authorization_internal.parse_optional_iso_date(
    p_fields -> 'end_date', 'end_date'
  );
  v_renew_on := authorization_internal.parse_optional_iso_date(
    p_fields -> 'renew_on', 'renew_on'
  );
  v_request_method := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'request_method', 'request_method', 32
  );
  IF v_request_method IS NOT NULL AND v_request_method NOT IN ('Online', 'Fax', 'Paper') THEN
    RAISE EXCEPTION 'Invalid request method'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'request_method';
  END IF;
  v_notes := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'notes', 'notes', 5000
  );

  IF (v_start_date IS NULL) <> (v_end_date IS NULL) THEN
    RAISE EXCEPTION 'Start date and end date must both be provided or both be empty'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'end_date';
  END IF;

  IF v_start_date IS NOT NULL AND v_start_date > v_end_date THEN
    RAISE EXCEPTION 'End date must be on or after start date'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'end_date';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  PERFORM 1
  FROM public.facilities f
  WHERE f.id = v_facility_id
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected facility does not exist'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'facility_id';
  END IF;

  PERFORM 1
  FROM public.insurances i
  WHERE i.id = v_insurance_id
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected insurance does not exist'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'insurance_id';
  END IF;

  IF p_patient_id IS NOT NULL THEN
    SELECT p.id, p.is_active
    INTO v_patient_id, v_patient_active
    FROM public.patients p
    WHERE p.id = p_patient_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected patient does not exist'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'patient_id';
    END IF;

    IF NOT v_patient_active THEN
      RAISE EXCEPTION 'Cannot create an authorization for an archived patient'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'archived_patient';
    END IF;
  ELSE
    INSERT INTO public.patients (first_name, last_name, date_of_birth, is_active)
    VALUES (v_first_name, v_last_name, v_dob, true)
    RETURNING id INTO v_patient_id;
    v_created_patient := true;
  END IF;

  INSERT INTO public.authorizations (
    patient_id,
    facility_id,
    insurance_id,
    auth_number,
    member_id,
    qty,
    start_date,
    end_date,
    renew_on,
    request_method,
    notes,
    is_closed,
    renewal_requested_at,
    renewal_received_at,
    deleted_at
  )
  VALUES (
    v_patient_id,
    v_facility_id,
    v_insurance_id,
    v_auth_number,
    v_member_id,
    v_qty,
    v_start_date,
    v_end_date,
    v_renew_on,
    v_request_method,
    v_notes,
    false,
    NULL,
    NULL,
    NULL
  )
  RETURNING id INTO v_auth_id;

  v_request_id := pg_catalog.gen_random_uuid();

  IF v_created_patient THEN
    PERFORM public.write_event(
      'audit',
      v_actor_id,
      v_request_id,
      v_ip,
      v_ua,
      pg_catalog.jsonb_build_object(
        'action', 'create',
        'resource_type', 'patient',
        'resource_id', v_patient_id::text,
        'details', '{}'::jsonb
      )
    );
  END IF;

  PERFORM public.write_event(
    'audit',
    v_actor_id,
    v_request_id,
    v_ip,
    v_ua,
    pg_catalog.jsonb_build_object(
      'action', 'create',
      'resource_type', 'dialysis_authorization',
      'resource_id', v_auth_id::text,
      'details', '{}'::jsonb
    )
  );

  RETURN v_auth_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_authorization(
  p_id bigint,
  p_expected_updated_at timestamptz,
  p_fields jsonb,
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
  v_existing public.authorizations%ROWTYPE;
  v_facility_id bigint;
  v_insurance_id bigint;
  v_auth_number text;
  v_member_id text;
  v_qty integer;
  v_start_date date;
  v_end_date date;
  v_renew_on date;
  v_request_method text;
  v_notes text;
  v_operation text;
  v_key_count integer;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.update')
  ) THEN
    RAISE EXCEPTION 'Missing permission to update authorizations'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  IF p_fields IS NULL OR pg_catalog.jsonb_typeof(p_fields) <> 'object' THEN
    RAISE EXCEPTION 'Update fields must be a JSON object'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'p_fields';
  END IF;

  SELECT pg_catalog.count(*)::integer
  INTO v_key_count
  FROM pg_catalog.jsonb_object_keys(p_fields);
  IF v_key_count = 0 THEN
    RAISE EXCEPTION 'At least one field must be provided'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'p_fields';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT a.*
  INTO v_existing
  FROM public.authorizations a
  WHERE a.id = p_id
  FOR UPDATE;

  IF NOT FOUND OR v_existing.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authorization not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Authorization was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  IF v_existing.is_closed THEN
    PERFORM authorization_internal.assert_allowed_keys(
      p_fields,
      ARRAY['auth_number', 'member_id', 'notes']::text[],
      'p_fields'
    );

    v_auth_number := v_existing.auth_number;
    IF p_fields ? 'auth_number' THEN
      v_auth_number := authorization_internal.parse_optional_trimmed_text(
        p_fields -> 'auth_number', 'auth_number', 150
      );
    END IF;

    v_member_id := v_existing.member_id;
    IF p_fields ? 'member_id' THEN
      v_member_id := authorization_internal.parse_optional_trimmed_text(
        p_fields -> 'member_id', 'member_id', 150
      );
    END IF;

    v_notes := v_existing.notes;
    IF p_fields ? 'notes' THEN
      v_notes := authorization_internal.parse_optional_trimmed_text(
        p_fields -> 'notes', 'notes', 5000
      );
    END IF;

    UPDATE public.authorizations
    SET
      auth_number = v_auth_number,
      member_id = v_member_id,
      notes = v_notes
    WHERE id = p_id
      AND deleted_at IS NULL;

    v_operation := 'correct';
  ELSE
    PERFORM authorization_internal.assert_allowed_keys(
      p_fields,
      ARRAY[
        'facility_id',
        'insurance_id',
        'auth_number',
        'member_id',
        'qty',
        'start_date',
        'end_date',
        'renew_on',
        'request_method',
        'notes'
      ]::text[],
      'p_fields'
    );

    v_facility_id := v_existing.facility_id;
    IF p_fields ? 'facility_id' THEN
      v_facility_id := authorization_internal.parse_positive_bigint(
        p_fields -> 'facility_id', 'facility_id'
      );
    END IF;

    v_insurance_id := v_existing.insurance_id;
    IF p_fields ? 'insurance_id' THEN
      v_insurance_id := authorization_internal.parse_positive_bigint(
        p_fields -> 'insurance_id', 'insurance_id'
      );
    END IF;

    v_auth_number := v_existing.auth_number;
    IF p_fields ? 'auth_number' THEN
      v_auth_number := authorization_internal.parse_optional_trimmed_text(
        p_fields -> 'auth_number', 'auth_number', 150
      );
    END IF;

    v_member_id := v_existing.member_id;
    IF p_fields ? 'member_id' THEN
      v_member_id := authorization_internal.parse_optional_trimmed_text(
        p_fields -> 'member_id', 'member_id', 150
      );
    END IF;

    v_qty := v_existing.qty;
    IF p_fields ? 'qty' THEN
      v_qty := authorization_internal.parse_optional_positive_int(
        p_fields -> 'qty', 'qty'
      );
    END IF;

    v_start_date := v_existing.start_date;
    IF p_fields ? 'start_date' THEN
      v_start_date := authorization_internal.parse_optional_iso_date(
        p_fields -> 'start_date', 'start_date'
      );
    END IF;

    v_end_date := v_existing.end_date;
    IF p_fields ? 'end_date' THEN
      v_end_date := authorization_internal.parse_optional_iso_date(
        p_fields -> 'end_date', 'end_date'
      );
    END IF;

    v_renew_on := v_existing.renew_on;
    IF p_fields ? 'renew_on' THEN
      v_renew_on := authorization_internal.parse_optional_iso_date(
        p_fields -> 'renew_on', 'renew_on'
      );
    END IF;

    v_request_method := v_existing.request_method;
    IF p_fields ? 'request_method' THEN
      v_request_method := authorization_internal.parse_optional_trimmed_text(
        p_fields -> 'request_method', 'request_method', 32
      );
      IF v_request_method IS NOT NULL AND v_request_method NOT IN ('Online', 'Fax', 'Paper') THEN
        RAISE EXCEPTION 'Invalid request method'
          USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'request_method';
      END IF;
    END IF;

    v_notes := v_existing.notes;
    IF p_fields ? 'notes' THEN
      v_notes := authorization_internal.parse_optional_trimmed_text(
        p_fields -> 'notes', 'notes', 5000
      );
    END IF;

    IF (v_start_date IS NULL) <> (v_end_date IS NULL) THEN
      RAISE EXCEPTION 'Start date and end date must both be provided or both be empty'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'end_date';
    END IF;

    IF v_start_date IS NOT NULL AND v_start_date > v_end_date THEN
      RAISE EXCEPTION 'End date must be on or after start date'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'end_date';
    END IF;

    IF v_facility_id <> v_existing.facility_id THEN
      PERFORM 1
      FROM public.facilities f
      WHERE f.id = v_facility_id
      FOR KEY SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected facility does not exist'
          USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'facility_id';
      END IF;
    END IF;

    IF v_insurance_id <> v_existing.insurance_id THEN
      PERFORM 1
      FROM public.insurances i
      WHERE i.id = v_insurance_id
      FOR KEY SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected insurance does not exist'
          USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'insurance_id';
      END IF;
    END IF;

    UPDATE public.authorizations
    SET
      facility_id = v_facility_id,
      insurance_id = v_insurance_id,
      auth_number = v_auth_number,
      member_id = v_member_id,
      qty = v_qty,
      start_date = v_start_date,
      end_date = v_end_date,
      renew_on = v_renew_on,
      request_method = v_request_method,
      notes = v_notes
    WHERE id = p_id
      AND deleted_at IS NULL;

    v_operation := 'edit';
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
      'resource_type', 'dialysis_authorization',
      'resource_id', p_id::text,
      'details', pg_catalog.jsonb_build_object('operation', v_operation)
    )
  );

  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_authorization_closed(
  p_id bigint,
  p_expected_updated_at timestamptz,
  p_closed boolean,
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
  v_existing public.authorizations%ROWTYPE;
  v_operation text;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.update')
  ) THEN
    RAISE EXCEPTION 'Missing permission to update authorizations'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  IF p_closed IS NULL THEN
    RAISE EXCEPTION 'Closed state is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'closed';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT a.*
  INTO v_existing
  FROM public.authorizations a
  WHERE a.id = p_id
  FOR UPDATE;

  IF NOT FOUND OR v_existing.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authorization not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Authorization was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  IF p_closed THEN
    IF v_existing.is_closed THEN
      RAISE EXCEPTION 'Authorization is already closed'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'already_closed';
    END IF;

    UPDATE public.authorizations
    SET is_closed = true
    WHERE id = p_id
      AND deleted_at IS NULL;

    v_operation := 'close';
  ELSE
    IF NOT v_existing.is_closed THEN
      RAISE EXCEPTION 'Authorization is already open'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'already_open';
    END IF;

    UPDATE public.authorizations
    SET is_closed = false
    WHERE id = p_id
      AND deleted_at IS NULL;

    v_operation := 'reopen';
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
      'resource_type', 'dialysis_authorization',
      'resource_id', p_id::text,
      'details', pg_catalog.jsonb_build_object('operation', v_operation)
    )
  );

  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_authorization(
  p_id bigint,
  p_expected_updated_at timestamptz,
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
  v_existing public.authorizations%ROWTYPE;
  v_row_count integer;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.delete')
  ) THEN
    RAISE EXCEPTION 'Missing permission to delete authorizations'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT a.*
  INTO v_existing
  FROM public.authorizations a
  WHERE a.id = p_id
  FOR UPDATE;

  IF NOT FOUND OR v_existing.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authorization not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Authorization was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  IF v_existing.renewal_received_at IS NOT NULL THEN
    RAISE EXCEPTION 'Reset to Requested before deleting an authorization with a renewal receipt'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'renewal_receipt_exists';
  END IF;

  UPDATE public.authorizations
  SET deleted_at = pg_catalog.now()
  WHERE id = p_id
    AND deleted_at IS NULL;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  IF v_row_count <> 1 THEN
    RAISE EXCEPTION 'Authorization could not be deleted'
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
      'action', 'delete',
      'resource_type', 'dialysis_authorization',
      'resource_id', p_id::text,
      'details', pg_catalog.jsonb_build_object('operation', 'delete')
    )
  );

  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.request_authorization_renewal(
  p_id bigint,
  p_expected_updated_at timestamptz,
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
  v_existing public.authorizations%ROWTYPE;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.update')
  ) THEN
    RAISE EXCEPTION 'Missing permission to request renewal'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT a.*
  INTO v_existing
  FROM public.authorizations a
  WHERE a.id = p_id
  FOR UPDATE;

  IF NOT FOUND OR v_existing.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authorization not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Authorization was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  IF v_existing.is_closed
    OR v_existing.renewal_requested_at IS NOT NULL
    OR v_existing.renewal_received_at IS NOT NULL
  THEN
    RAISE EXCEPTION 'Authorization is not eligible to be marked requested'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'invalid_transition';
  END IF;

  UPDATE public.authorizations
  SET renewal_requested_at = pg_catalog.clock_timestamp()
  WHERE id = p_id
    AND deleted_at IS NULL;

  v_request_id := pg_catalog.gen_random_uuid();

  PERFORM public.write_event(
    'audit',
    v_actor_id,
    v_request_id,
    v_ip,
    v_ua,
    pg_catalog.jsonb_build_object(
      'action', 'update',
      'resource_type', 'dialysis_authorization',
      'resource_id', p_id::text,
      'details', pg_catalog.jsonb_build_object('operation', 'request')
    )
  );

  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.undo_authorization_request(
  p_id bigint,
  p_expected_updated_at timestamptz,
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
  v_existing public.authorizations%ROWTYPE;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.update')
  ) THEN
    RAISE EXCEPTION 'Missing permission to undo renewal request'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT a.*
  INTO v_existing
  FROM public.authorizations a
  WHERE a.id = p_id
  FOR UPDATE;

  IF NOT FOUND OR v_existing.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authorization not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Authorization was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  IF v_existing.is_closed
    OR v_existing.renewal_requested_at IS NULL
    OR v_existing.renewal_received_at IS NOT NULL
  THEN
    RAISE EXCEPTION 'Authorization request cannot be undone in its current state'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'invalid_transition';
  END IF;

  UPDATE public.authorizations
  SET renewal_requested_at = NULL
  WHERE id = p_id
    AND deleted_at IS NULL;

  v_request_id := pg_catalog.gen_random_uuid();

  PERFORM public.write_event(
    'audit',
    v_actor_id,
    v_request_id,
    v_ip,
    v_ua,
    pg_catalog.jsonb_build_object(
      'action', 'update',
      'resource_type', 'dialysis_authorization',
      'resource_id', p_id::text,
      'details', pg_catalog.jsonb_build_object('operation', 'undo_request')
    )
  );

  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.receive_authorization_renewal(
  p_id bigint,
  p_expected_updated_at timestamptz,
  p_fields jsonb,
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
  v_existing public.authorizations%ROWTYPE;
  v_patient_active boolean;
  v_facility_id bigint;
  v_insurance_id bigint;
  v_auth_number text;
  v_member_id text;
  v_qty integer;
  v_start_date date;
  v_end_date date;
  v_renew_on date;
  v_request_method text;
  v_notes text;
  v_received_at timestamptz;
  v_new_id bigint;
  v_row_count integer;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.update')
    AND public.current_user_has_permission('authorization.create')
  ) THEN
    RAISE EXCEPTION 'Missing permission to receive authorization renewal'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT a.*
  INTO v_existing
  FROM public.authorizations a
  WHERE a.id = p_id
  FOR UPDATE;

  IF NOT FOUND OR v_existing.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authorization not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Authorization was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  IF v_existing.renewal_received_at IS NOT NULL THEN
    RAISE EXCEPTION 'Renewal approval has already been recorded'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'already_received';
  END IF;

  IF v_existing.is_closed THEN
    RAISE EXCEPTION 'Authorization is closed'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'invalid_transition';
  END IF;

  SELECT p.is_active
  INTO v_patient_active
  FROM public.patients p
  WHERE p.id = v_existing.patient_id
  FOR SHARE;

  IF NOT COALESCE(v_patient_active, false) THEN
    RAISE EXCEPTION 'Cannot receive a renewal for an archived patient'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'archived_patient';
  END IF;

  PERFORM authorization_internal.assert_allowed_keys(
    p_fields,
    ARRAY[
      'facility_id',
      'insurance_id',
      'auth_number',
      'member_id',
      'qty',
      'start_date',
      'end_date',
      'renew_on',
      'request_method',
      'notes'
    ]::text[],
    'p_fields'
  );

  v_facility_id := authorization_internal.parse_positive_bigint(
    p_fields -> 'facility_id', 'facility_id'
  );
  v_insurance_id := authorization_internal.parse_positive_bigint(
    p_fields -> 'insurance_id', 'insurance_id'
  );
  v_auth_number := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'auth_number', 'auth_number', 150
  );
  v_member_id := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'member_id', 'member_id', 150
  );
  v_qty := authorization_internal.parse_optional_positive_int(
    p_fields -> 'qty', 'qty'
  );
  v_start_date := authorization_internal.parse_optional_iso_date(
    p_fields -> 'start_date', 'start_date'
  );
  v_end_date := authorization_internal.parse_optional_iso_date(
    p_fields -> 'end_date', 'end_date'
  );
  v_renew_on := authorization_internal.parse_optional_iso_date(
    p_fields -> 'renew_on', 'renew_on'
  );
  v_request_method := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'request_method', 'request_method', 32
  );
  IF v_request_method IS NOT NULL AND v_request_method NOT IN ('Online', 'Fax', 'Paper') THEN
    RAISE EXCEPTION 'Invalid request method'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'request_method';
  END IF;
  v_notes := authorization_internal.parse_optional_trimmed_text(
    p_fields -> 'notes', 'notes', 5000
  );

  IF (v_start_date IS NULL) <> (v_end_date IS NULL) THEN
    RAISE EXCEPTION 'Start date and end date must both be provided or both be empty'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'end_date';
  END IF;

  IF v_start_date IS NOT NULL AND v_start_date > v_end_date THEN
    RAISE EXCEPTION 'End date must be on or after start date'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'end_date';
  END IF;

  PERFORM 1
  FROM public.facilities f
  WHERE f.id = v_facility_id
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected facility does not exist'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'facility_id';
  END IF;

  PERFORM 1
  FROM public.insurances i
  WHERE i.id = v_insurance_id
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected insurance does not exist'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'insurance_id';
  END IF;

  v_received_at := GREATEST(pg_catalog.clock_timestamp(), v_existing.renewal_requested_at);

  INSERT INTO public.authorizations (
    patient_id,
    facility_id,
    insurance_id,
    auth_number,
    member_id,
    qty,
    start_date,
    end_date,
    renew_on,
    request_method,
    notes,
    is_closed,
    renewal_requested_at,
    renewal_received_at,
    deleted_at
  )
  VALUES (
    v_existing.patient_id,
    v_facility_id,
    v_insurance_id,
    v_auth_number,
    v_member_id,
    v_qty,
    v_start_date,
    v_end_date,
    v_renew_on,
    v_request_method,
    v_notes,
    false,
    NULL,
    NULL,
    NULL
  )
  RETURNING id INTO v_new_id;

  UPDATE public.authorizations
  SET
    renewal_requested_at = COALESCE(renewal_requested_at, v_received_at),
    renewal_received_at = v_received_at
  WHERE id = v_existing.id
    AND deleted_at IS NULL;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  IF v_row_count <> 1 THEN
    RAISE EXCEPTION 'Authorization receipt could not be recorded'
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
      'resource_type', 'dialysis_authorization',
      'resource_id', v_existing.id::text,
      'details', pg_catalog.jsonb_build_object('operation', 'receive')
    )
  );

  PERFORM public.write_event(
    'audit',
    v_actor_id,
    v_request_id,
    v_ip,
    v_ua,
    pg_catalog.jsonb_build_object(
      'action', 'create',
      'resource_type', 'dialysis_authorization',
      'resource_id', v_new_id::text,
      'details', '{}'::jsonb
    )
  );

  RETURN v_new_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reset_authorization_renewal_to_requested(
  p_id bigint,
  p_expected_updated_at timestamptz,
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
  v_existing public.authorizations%ROWTYPE;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT (
    public.current_user_has_permission('authorization.read')
    AND public.current_user_has_permission('patient.read')
    AND public.current_user_has_permission('insurance.read')
    AND public.current_user_has_permission('authorization.update')
  ) THEN
    RAISE EXCEPTION 'Missing permission to reset renewal to Requested'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_id IS NULL OR p_id <= 0 THEN
    RAISE EXCEPTION 'Invalid authorization ID'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'id';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Concurrency token is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  SELECT ctx.ip_address, ctx.user_agent
  INTO v_ip, v_ua
  FROM authorization_internal.resolve_audit_context(p_ip_address, p_user_agent) ctx;

  SELECT a.*
  INTO v_existing
  FROM public.authorizations a
  WHERE a.id = p_id
  FOR UPDATE;

  IF NOT FOUND OR v_existing.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authorization not found'
      USING ERRCODE = 'P0002', HINT = 'not_found', DETAIL = 'id';
  END IF;

  IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Authorization was modified by another user. Refresh and try again.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'stale_record';
  END IF;

  IF v_existing.renewal_received_at IS NULL THEN
    RAISE EXCEPTION 'Authorization does not have a renewal receipt'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = 'not_renewed';
  END IF;

  UPDATE public.authorizations
  SET renewal_received_at = NULL
  WHERE id = p_id
    AND deleted_at IS NULL;

  v_request_id := pg_catalog.gen_random_uuid();

  PERFORM public.write_event(
    'audit',
    v_actor_id,
    v_request_id,
    v_ip,
    v_ua,
    pg_catalog.jsonb_build_object(
      'action', 'update',
      'resource_type', 'dialysis_authorization',
      'resource_id', p_id::text,
      'details', pg_catalog.jsonb_build_object('operation', 'reset_to_requested')
    )
  );

  RETURN p_id;
END;
$$;

REVOKE ALL ON FUNCTION authorization_internal.parse_optional_trimmed_text(jsonb, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION authorization_internal.parse_optional_iso_date(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION authorization_internal.parse_optional_positive_int(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION authorization_internal.authorization_rows(date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authorization_internal.authorization_rows(date)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.search_authorizations(
  text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text
)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_authorizations(
  text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text
)
  TO authenticated;

REVOKE ALL ON FUNCTION public.get_authorization_detail(bigint, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_authorization_detail(bigint, date)
  TO authenticated;

REVOKE ALL ON FUNCTION authorization_internal.renewal_worklist_rows(date, date, bigint, bigint, text, date, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authorization_internal.renewal_worklist_rows(date, date, bigint, bigint, text, date, boolean)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_authorization_renewals(
  date, date, bigint, bigint, text, date, boolean, integer, integer, integer
)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_authorization_renewals(
  date, date, bigint, bigint, text, date, boolean, integer, integer, integer
)
  TO authenticated;

REVOKE ALL ON FUNCTION public.print_authorization_renewals(date, date, bigint, bigint, text, date, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.print_authorization_renewals(date, date, bigint, bigint, text, date, boolean)
  TO authenticated;

REVOKE ALL ON FUNCTION public.create_authorization(bigint, jsonb, jsonb, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_authorization(bigint, jsonb, jsonb, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.update_authorization(bigint, timestamptz, jsonb, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_authorization(bigint, timestamptz, jsonb, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.set_authorization_closed(bigint, timestamptz, boolean, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_authorization_closed(bigint, timestamptz, boolean, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.delete_authorization(bigint, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_authorization(bigint, timestamptz, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.request_authorization_renewal(bigint, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_authorization_renewal(bigint, timestamptz, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.undo_authorization_request(bigint, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.undo_authorization_request(bigint, timestamptz, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.receive_authorization_renewal(bigint, timestamptz, jsonb, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.receive_authorization_renewal(bigint, timestamptz, jsonb, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.reset_authorization_renewal_to_requested(bigint, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reset_authorization_renewal_to_requested(bigint, timestamptz, text, text)
  TO authenticated;

UPDATE public.permission_catalog
SET description = 'Remove dialysis authorizations.'
WHERE key = 'authorization.delete'
  AND description = 'Remove dialysis authorizations and reverse receipts.';

NOTIFY pgrst, 'reload schema';
