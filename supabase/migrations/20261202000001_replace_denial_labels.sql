-- Atomic denial label replace under a denial row lock.
-- Closes the close-as-paid / updateDenial composition race: a multi-statement
-- delete-then-insert could clear Paid after close_denial_as_paid attached it.
-- When the locked denial is closed with a positive paid_amount, Paid is kept
-- even if the caller omitted it from p_label_ids.

CREATE OR REPLACE FUNCTION public.replace_denial_labels(
  p_denial_id bigint,
  p_label_ids bigint[] DEFAULT '{}'::bigint[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_closed boolean;
  v_paid_amount numeric;
  v_paid_label_id bigint;
  v_paid_label_count integer := 0;
  v_label_row record;
  v_ids bigint[];
BEGIN
  -- SECURITY DEFINER so Paid catalog lookup is not blocked by label.read RLS
  -- (same pattern as close_denial_as_paid). Callers still need denial.update.
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.current_user_has_permission('denial.update') THEN
    RAISE EXCEPTION 'Missing permission: denial.update' USING ERRCODE = '42501';
  END IF;

  IF p_denial_id IS NULL OR p_denial_id <= 0 THEN
    RAISE EXCEPTION 'Invalid denial ID' USING ERRCODE = '22023';
  END IF;

  SELECT d.is_closed, d.paid_amount
  INTO v_is_closed, v_paid_amount
  FROM public.denials d
  WHERE d.id = p_denial_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Denial not found' USING ERRCODE = 'P0002';
  END IF;

  v_ids := COALESCE(p_label_ids, '{}'::bigint[]);

  DELETE FROM public.denials_labels
  WHERE denial_id = p_denial_id;

  IF pg_catalog.array_length(v_ids, 1) IS NOT NULL THEN
    INSERT INTO public.denials_labels (denial_id, label_id)
    SELECT p_denial_id, distinct_ids.label_id
    FROM (
      SELECT DISTINCT unnested.label_id
      FROM unnest(v_ids) AS unnested(label_id)
      WHERE unnested.label_id IS NOT NULL
    ) AS distinct_ids;
  END IF;

  IF v_is_closed AND v_paid_amount IS NOT NULL AND v_paid_amount > 0 THEN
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
      RAISE EXCEPTION 'Paid label missing' USING ERRCODE = 'P0001';
    END IF;

    IF v_paid_label_count > 1 THEN
      RAISE EXCEPTION 'Paid label ambiguous' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.denials_labels (denial_id, label_id)
    VALUES (p_denial_id, v_paid_label_id)
    ON CONFLICT (denial_id, label_id) DO NOTHING;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_denial_labels(bigint, bigint[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.replace_denial_labels(bigint, bigint[]) FROM anon;
REVOKE ALL ON FUNCTION public.replace_denial_labels(bigint, bigint[]) FROM service_role;
GRANT EXECUTE ON FUNCTION public.replace_denial_labels(bigint, bigint[]) TO authenticated;
