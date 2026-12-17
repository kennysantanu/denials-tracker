-- Complete ordered JSON projection for printable DIALYSIS AUTH renewal lists.
-- SECURITY INVOKER with fixed search_path so joined-table RLS is preserved.

CREATE OR REPLACE FUNCTION public.print_authorization_renewals(
  p_month_start date,
  p_next_month_start date,
  p_facility_id bigint DEFAULT NULL,
  p_insurance_id bigint DEFAULT NULL,
  p_progress text DEFAULT NULL,
  p_status text DEFAULT NULL,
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
  v_progress text;
  v_status text;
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

  v_progress := NULLIF(pg_catalog.btrim(p_progress), '');
  IF v_progress IS NOT NULL AND v_progress NOT IN (
    'not_requested',
    'requested',
    'received'
  ) THEN
    RAISE EXCEPTION 'Invalid progress filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'progress';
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
      r.status,
      r.progress,
      r.is_overdue
    FROM authorization_internal.renewal_worklist_rows(
      p_month_start,
      p_next_month_start,
      p_facility_id,
      p_insurance_id,
      v_progress,
      v_status,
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
          'status', m.status,
          'progress', m.progress,
          'is_overdue', m.is_overdue
        )
        ORDER BY
          (
            CASE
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
          m.start_date ASC,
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

REVOKE ALL ON FUNCTION public.print_authorization_renewals(
  date, date, bigint, bigint, text, text, date, boolean
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.print_authorization_renewals(
  date, date, bigint, bigint, text, text, date, boolean
) TO authenticated;
