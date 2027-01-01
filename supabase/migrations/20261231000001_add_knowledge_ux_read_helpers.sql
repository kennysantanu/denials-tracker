-- Knowledge Base read helpers for the staff UI (additive only):
--   1. get_knowledge_actor_usernames: display labels for verified page/revision actors.
--   2. knowledge_excerpt_source: bounded Markdown prefix exposed as a computed field.
-- No table, policy, existing function, or existing grant is changed.

-- ---------------------------------------------------------------------------
-- Display attribution
-- ---------------------------------------------------------------------------

-- SECURITY DEFINER because ordinary staff cannot read coworkers in public.users.
-- The function accepts no user IDs, returns only usernames, and rechecks the same
-- visibility rules as the knowledge_pages and knowledge_revisions RLS policies.
CREATE OR REPLACE FUNCTION public.get_knowledge_actor_usernames(
  p_page_id uuid,
  p_revision_ids uuid[] DEFAULT '{}'::uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_can_recover boolean;
  v_created_by uuid;
  v_updated_by uuid;
  v_deleted_at timestamptz;
  v_author text;
  v_editor text;
  v_revisions jsonb := '{}'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT COALESCE(public.current_user_has_permission('knowledge.read'), false) THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_page_id IS NULL THEN
    RAISE EXCEPTION 'Page identifier is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'page_id';
  END IF;

  -- Bound the batch before touching any table: 25 history rows plus one selected revision.
  IF p_revision_ids IS NULL
    OR COALESCE(pg_catalog.array_ndims(p_revision_ids), 1) <> 1
    OR pg_catalog.cardinality(p_revision_ids) > 26
  THEN
    RAISE EXCEPTION 'Invalid revision identifiers'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'revision_id';
  END IF;

  IF pg_catalog.array_position(p_revision_ids, NULL::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid revision identifiers'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'revision_id';
  END IF;

  -- Same predicate as the deleted-page and revision recovery policies.
  -- Break-glass satisfies admin.read but never explicit knowledge.manage.
  v_can_recover :=
    COALESCE(knowledge_internal.current_user_has_explicit_knowledge_manage(), false)
    AND COALESCE(public.current_user_has_permission('admin.read'), false);

  SELECT p.created_by, p.updated_by, p.deleted_at
  INTO v_created_by, v_updated_by, v_deleted_at
  FROM public.knowledge_pages p
  WHERE p.id = p_page_id;

  IF NOT FOUND OR (v_deleted_at IS NOT NULL AND NOT v_can_recover) THEN
    RAISE EXCEPTION 'Knowledge page not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF pg_catalog.cardinality(p_revision_ids) > 0 AND NOT v_can_recover THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(u.username), '')
  INTO v_author
  FROM public.users u
  WHERE u.id = v_created_by;

  SELECT NULLIF(pg_catalog.btrim(u.username), '')
  INTO v_editor
  FROM public.users u
  WHERE u.id = v_updated_by;

  -- Revision IDs that belong to another page are omitted rather than resolved.
  IF pg_catalog.cardinality(p_revision_ids) > 0 THEN
    SELECT COALESCE(
      pg_catalog.jsonb_object_agg(r.id::text, NULLIF(pg_catalog.btrim(u.username), '')),
      '{}'::jsonb
    )
    INTO v_revisions
    FROM (SELECT DISTINCT q.id FROM pg_catalog.unnest(p_revision_ids) AS q(id)) AS requested
    JOIN public.knowledge_revisions r
      ON r.id = requested.id
      AND r.page_id = p_page_id
    LEFT JOIN public.users u ON u.id = r.actor_ref;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'author_username', v_author,
    'editor_username', v_editor,
    'revision_usernames', v_revisions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_knowledge_actor_usernames(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_knowledge_actor_usernames(uuid, uuid[])
  TO authenticated;

-- ---------------------------------------------------------------------------
-- Bounded excerpt source (PostgREST computed field)
-- ---------------------------------------------------------------------------

-- Runs with caller privileges, so existing knowledge_sections RLS and column
-- grants decide which rows can be read.
CREATE OR REPLACE FUNCTION public.knowledge_excerpt_source(
  p_section public.knowledge_sections
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.left((p_section).content_markdown, 1024);
$$;

REVOKE ALL ON FUNCTION public.knowledge_excerpt_source(public.knowledge_sections)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_excerpt_source(public.knowledge_sections)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
