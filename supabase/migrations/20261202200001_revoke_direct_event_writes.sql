-- Revoke direct write privileges on public.audit_log and public.app_events (PR 2c).
--
-- The three SECURITY DEFINER RPCs (write_event, close_denial_as_paid,
-- replace_role_permissions) remain the only application event insert paths.
-- Keep authenticated/service_role SELECT and service_role DELETE on both tables.
-- Do not alter RLS read policies, function definitions, or function grants.

DROP POLICY IF EXISTS "Enable insert for authenticated users" ON public.audit_log;
DROP POLICY IF EXISTS "app_events_insert_self" ON public.app_events;

REVOKE INSERT, UPDATE, TRUNCATE, REFERENCES, TRIGGER
ON TABLE public.audit_log, public.app_events
FROM PUBLIC, anon, authenticated, service_role;

REVOKE DELETE
ON TABLE public.audit_log, public.app_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT
ON TABLE public.audit_log, public.app_events
TO authenticated, service_role;

GRANT DELETE
ON TABLE public.audit_log, public.app_events
TO service_role;

DO $$
DECLARE
  v_table text;
  v_role name;
  v_priv text;
  v_relid oid;
  v_pub_priv text;
  v_pub_col text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['public.audit_log', 'public.app_events'] LOOP
    v_relid := v_table::regclass;

    -- 1. Verify write privileges are revoked for anon, authenticated, and service_role.
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']::name[] LOOP
      FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'REFERENCES'] LOOP
        IF has_table_privilege(v_role, v_relid, v_priv)
           OR has_any_column_privilege(v_role, v_relid, v_priv) THEN
          RAISE EXCEPTION
            'Expected % privilege on % to be revoked for role %, but it remains granted',
            v_priv, v_table, v_role;
        END IF;
      END LOOP;

      FOREACH v_priv IN ARRAY ARRAY['TRUNCATE', 'TRIGGER'] LOOP
        IF has_table_privilege(v_role, v_relid, v_priv) THEN
          RAISE EXCEPTION
            'Expected % privilege on % to be revoked for role %, but it remains granted',
            v_priv, v_table, v_role;
        END IF;
      END LOOP;
    END LOOP;

    -- 2. Verify DELETE is revoked for anon and authenticated.
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated']::name[] LOOP
      IF has_table_privilege(v_role, v_relid, 'DELETE') THEN
        RAISE EXCEPTION
          'Expected DELETE privilege on % to be revoked for role %, but it remains granted',
          v_table, v_role;
      END IF;
    END LOOP;

    -- 3. Verify required SELECT grants remain for authenticated and service_role.
    FOREACH v_role IN ARRAY ARRAY['authenticated', 'service_role']::name[] LOOP
      IF NOT has_table_privilege(v_role, v_relid, 'SELECT') THEN
        RAISE EXCEPTION
          'Expected SELECT privilege on % for role %, but it is missing',
          v_table, v_role;
      END IF;
    END LOOP;

    -- 4. Verify required DELETE grant remains for service_role.
    IF NOT has_table_privilege('service_role'::name, v_relid, 'DELETE') THEN
      RAISE EXCEPTION
        'Expected DELETE privilege on % for role service_role, but it is missing',
        v_table;
    END IF;

    -- 5. Verify PUBLIC (grantee 0) holds no table-level write privileges.
    SELECT acl.privilege_type
    INTO v_pub_priv
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) AS acl
    WHERE c.oid = v_relid
      AND c.relacl IS NOT NULL
      AND acl.grantee = 0::oid
      AND acl.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION
        'Expected % table privilege on % to be revoked from PUBLIC, but it remains in pg_class.relacl',
        v_pub_priv, v_table;
    END IF;

    -- 6. Verify PUBLIC (grantee 0) holds no column-level write privileges.
    SELECT a.attname, acl.privilege_type
    INTO v_pub_col, v_pub_priv
    FROM pg_attribute a
    CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
    WHERE a.attrelid = v_relid
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attacl IS NOT NULL
      AND acl.grantee = 0::oid
      AND acl.privilege_type IN ('INSERT', 'UPDATE', 'REFERENCES')
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION
        'Expected % column privilege on %.% to be revoked from PUBLIC, but it remains in pg_attribute.attacl',
        v_pub_priv, v_table, v_pub_col;
    END IF;
  END LOOP;
END;
$$;
