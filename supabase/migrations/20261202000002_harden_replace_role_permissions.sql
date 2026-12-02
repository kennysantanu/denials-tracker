-- Harden public.replace_role_permissions:
-- 1. Drop the legacy 3-argument overload so only the hardened 4-argument
--    signature exists.
-- 2. Enforce authentication, actor matching, operation validation, RBAC via
--    public.current_user_has_permission('role.' || p_operation) (plus
--    role.update when p_operation = 'create' targets an established role with
--    existing grants, and creator ownership when p_operation = 'create'), role
--    existence, key normalization/catalog validation, and anti-escalation
--    (caller must hold every key being granted or removed).
-- 3. Atomically replace role_permissions with created_by = v_actor and write
--    a durable audit_log delta row in the same transaction.
-- 4. Restrict EXECUTE strictly to authenticated (not public, anon, or
--    service_role).

DROP FUNCTION IF EXISTS public.replace_role_permissions(bigint, text[], uuid);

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

  RETURN v_inserted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) FROM service_role;
GRANT EXECUTE ON FUNCTION public.replace_role_permissions(bigint, text[], uuid, text) TO authenticated;
