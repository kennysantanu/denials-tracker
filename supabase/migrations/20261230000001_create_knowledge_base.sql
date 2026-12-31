-- Knowledge Base foundation: tables, constraints, indexes, permissions,
-- RLS policies, read RPCs, actor-bound transactional mutation RPCs,
-- audit payload allowlists, and ai_interactions CHECK extension.

CREATE SCHEMA IF NOT EXISTS knowledge_internal;

REVOKE ALL ON SCHEMA knowledge_internal
  FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA knowledge_internal
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Pure validation and formatting helpers (non-PostgREST schema)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION knowledge_internal.tags_are_valid(p_tags text[])
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_len integer;
  v_idx integer;
  v_tag text;
  v_prev text;
BEGIN
  IF p_tags IS NULL THEN
    RETURN false;
  END IF;

  IF pg_catalog.array_ndims(p_tags) IS NOT NULL AND pg_catalog.array_ndims(p_tags) <> 1 THEN
    RETURN false;
  END IF;

  v_len := pg_catalog.cardinality(p_tags);
  IF v_len > 12 THEN
    RETURN false;
  END IF;

  v_prev := NULL;
  FOR v_idx IN 1..v_len LOOP
    v_tag := p_tags[v_idx];
    IF v_tag IS NULL
      OR pg_catalog.char_length(v_tag) < 1
      OR pg_catalog.char_length(v_tag) > 40
      OR v_tag !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    THEN
      RETURN false;
    END IF;

    -- Strictly ascending bytewise order guarantees sorted and deduplicated tags.
    IF v_prev IS NOT NULL AND NOT (v_prev COLLATE "C" < v_tag COLLATE "C") THEN
      RETURN false;
    END IF;

    v_prev := v_tag;
  END LOOP;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION knowledge_internal.format_utc_token(p_ts timestamptz)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
  SELECT pg_catalog.to_char(p_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;

CREATE OR REPLACE FUNCTION knowledge_internal.validate_expected_updated_at(p_token text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_parsed timestamptz;
BEGIN
  IF p_token IS NULL
    OR pg_catalog.btrim(p_token) = ''
    OR pg_catalog.char_length(p_token) > 64
    OR p_token !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
  THEN
    RAISE EXCEPTION 'Invalid concurrency token'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;

  BEGIN
    v_parsed := p_token::timestamptz;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'Invalid concurrency token'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END;

  IF v_parsed IS NULL THEN
    RAISE EXCEPTION 'Invalid concurrency token'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'expected_updated_at';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION knowledge_internal.escape_like(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
  SELECT pg_catalog.replace(
    pg_catalog.replace(
      pg_catalog.replace(p_value, E'\\', E'\\\\'),
      '%', E'\\%'
    ),
    '_', E'\\_'
  );
$$;

CREATE OR REPLACE FUNCTION knowledge_internal.parse_single_host_ip(p_raw text)
RETURNS inet
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_text text;
  v_ip inet;
BEGIN
  IF p_raw IS NULL THEN
    RETURN NULL;
  END IF;

  v_text := NULLIF(pg_catalog.btrim(p_raw), '');
  IF v_text IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_text ~ '[,\s\[\]/]' THEN
    RETURN NULL;
  END IF;

  IF v_text ~* '^::ffff:\d+\.\d+\.\d+\.\d+$' THEN
    v_text := pg_catalog.substr(v_text, 8);
  END IF;

  BEGIN
    v_ip := v_text::pg_catalog.inet;
  EXCEPTION WHEN data_exception THEN
    RETURN NULL;
  END;

  IF (pg_catalog.family(v_ip) = 4 AND pg_catalog.masklen(v_ip) = 32)
    OR (pg_catalog.family(v_ip) = 6 AND pg_catalog.masklen(v_ip) = 128)
  THEN
    RETURN v_ip;
  END IF;

  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- Core tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.knowledge_pages (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  title text NOT NULL,
  title_key text COLLATE "C" NOT NULL,
  slug text NOT NULL,
  body_markdown text NOT NULL,
  tags text[] NOT NULL DEFAULT '{}'::text[],
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,

  CONSTRAINT knowledge_pages_title_valid
    CHECK (
      title = pg_catalog.btrim(title)
      AND pg_catalog.char_length(title) BETWEEN 1 AND 120
      AND title !~ E'[\x01-\x1F\x7F\u0080-\u009F\u2028\u2029]'
      AND title !~ '(\[\[|\]\]|^\[|\]$)'
    ),

  CONSTRAINT knowledge_pages_title_key_valid
    CHECK (
      title_key = pg_catalog.btrim(title_key)
      AND pg_catalog.char_length(title_key) BETWEEN 1 AND 240
    ),

  CONSTRAINT knowledge_pages_slug_valid
    CHECK (
      pg_catalog.char_length(slug) BETWEEN 1 AND 100
      AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
      AND slug NOT IN ('new', 'tags', 'history')
    ),

  CONSTRAINT knowledge_pages_body_valid
    CHECK (
      pg_catalog.btrim(body_markdown) <> ''
      AND pg_catalog.octet_length(body_markdown) <= 262144
      AND pg_catalog.strpos(body_markdown, E'\r') = 0
    ),

  CONSTRAINT knowledge_pages_tags_valid
    CHECK (knowledge_internal.tags_are_valid(tags)),

  CONSTRAINT knowledge_pages_deleted_pair
    CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),

  CONSTRAINT knowledge_pages_title_key_unique
    UNIQUE (title_key),

  CONSTRAINT knowledge_pages_slug_unique
    UNIQUE (slug)
);

CREATE INDEX IF NOT EXISTS knowledge_pages_active_title_key_idx
  ON public.knowledge_pages (title_key, id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS knowledge_pages_deleted_at_idx
  ON public.knowledge_pages (deleted_at DESC, id)
  WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.knowledge_revisions (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  page_id uuid NOT NULL
    REFERENCES public.knowledge_pages(id) ON DELETE RESTRICT,
  revision_no integer NOT NULL,
  operation text NOT NULL,
  source text NOT NULL,
  actor_ref uuid NOT NULL,
  request_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL,
  title text NOT NULL,
  slug text NOT NULL,
  body_markdown text NOT NULL,
  tags text[] NOT NULL DEFAULT '{}'::text[],
  is_deleted boolean NOT NULL,
  section_manifest jsonb NOT NULL,
  restored_from_revision_id uuid,

  CONSTRAINT knowledge_revisions_revision_no_positive
    CHECK (revision_no > 0),

  CONSTRAINT knowledge_revisions_operation_valid
    CHECK (operation IN ('create', 'update', 'delete', 'restore', 'import')),

  CONSTRAINT knowledge_revisions_source_valid
    CHECK (source IN ('ui', 'api', 'ai', 'import')),

  CONSTRAINT knowledge_revisions_title_valid
    CHECK (
      title = pg_catalog.btrim(title)
      AND pg_catalog.char_length(title) BETWEEN 1 AND 120
    ),

  CONSTRAINT knowledge_revisions_slug_valid
    CHECK (
      pg_catalog.char_length(slug) BETWEEN 1 AND 100
      AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    ),

  CONSTRAINT knowledge_revisions_body_valid
    CHECK (
      pg_catalog.btrim(body_markdown) <> ''
      AND pg_catalog.octet_length(body_markdown) <= 262144
    ),

  CONSTRAINT knowledge_revisions_tags_valid
    CHECK (knowledge_internal.tags_are_valid(tags)),

  CONSTRAINT knowledge_revisions_manifest_array
    CHECK (pg_catalog.jsonb_typeof(section_manifest) = 'array'),

  CONSTRAINT knowledge_revisions_deleted_matches_op
    CHECK (is_deleted = (operation = 'delete')),

  CONSTRAINT knowledge_revisions_restore_ref_matches_op
    CHECK ((operation = 'restore') = (restored_from_revision_id IS NOT NULL)),

  CONSTRAINT knowledge_revisions_not_self_restore
    CHECK (restored_from_revision_id IS DISTINCT FROM id),

  CONSTRAINT knowledge_revisions_page_revno_unique
    UNIQUE (page_id, revision_no),

  CONSTRAINT knowledge_revisions_page_id_unique
    UNIQUE (page_id, id),

  CONSTRAINT knowledge_revisions_operation_id_unique
    UNIQUE (operation_id),

  CONSTRAINT knowledge_revisions_restore_same_page_fkey
    FOREIGN KEY (page_id, restored_from_revision_id)
    REFERENCES public.knowledge_revisions(page_id, id)
    ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION knowledge_internal.enforce_live_restore_source()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_source_is_deleted boolean;
BEGIN
  IF NEW.restored_from_revision_id IS NOT NULL THEN
    SELECT r.is_deleted
    INTO v_source_is_deleted
    FROM public.knowledge_revisions r
    WHERE r.page_id = NEW.page_id
      AND r.id = NEW.restored_from_revision_id;

    IF NOT FOUND OR v_source_is_deleted THEN
      RAISE EXCEPTION 'Restore requires a live source revision'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'revision_id';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS knowledge_revisions_live_restore_source
  ON public.knowledge_revisions;

CREATE TRIGGER knowledge_revisions_live_restore_source
  BEFORE INSERT ON public.knowledge_revisions
  FOR EACH ROW
  EXECUTE FUNCTION knowledge_internal.enforce_live_restore_source();

CREATE TABLE IF NOT EXISTS public.knowledge_aliases (
  kind text NOT NULL,
  key text COLLATE "C" NOT NULL,
  page_id uuid NOT NULL
    REFERENCES public.knowledge_pages(id) ON DELETE RESTRICT,
  is_current boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),

  PRIMARY KEY (kind, key),

  CONSTRAINT knowledge_aliases_kind_valid
    CHECK (kind IN ('title', 'slug')),

  CONSTRAINT knowledge_aliases_key_valid
    CHECK (
      key = pg_catalog.btrim(key)
      AND pg_catalog.char_length(key) BETWEEN 1 AND 240
    ),

  CONSTRAINT knowledge_aliases_slug_format
    CHECK (
      kind <> 'slug'
      OR (
        pg_catalog.char_length(key) <= 100
        AND key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
        AND key NOT IN ('new', 'tags', 'history')
      )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS knowledge_aliases_current_unique
  ON public.knowledge_aliases (page_id, kind)
  WHERE is_current;

CREATE INDEX IF NOT EXISTS knowledge_aliases_page_kind_key_idx
  ON public.knowledge_aliases (page_id, kind, key);

CREATE TABLE IF NOT EXISTS public.knowledge_sections (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  page_id uuid NOT NULL
    REFERENCES public.knowledge_pages(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL,
  heading text,
  content_markdown text NOT NULL,
  title_search_text text NOT NULL,
  heading_search_text text NOT NULL,
  tag_search_text text NOT NULL,
  body_search_text text NOT NULL,
  search_english tsvector GENERATED ALWAYS AS (
    pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.english', title_search_text), 'A')
    || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.english', heading_search_text), 'B')
    || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.english', tag_search_text), 'C')
    || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.english', body_search_text), 'D')
  ) STORED,
  search_simple tsvector GENERATED ALWAYS AS (
    pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.simple', title_search_text), 'A')
    || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.simple', heading_search_text), 'B')
    || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.simple', tag_search_text), 'C')
    || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.simple', body_search_text), 'D')
  ) STORED,

  CONSTRAINT knowledge_sections_ordinal_valid
    CHECK (ordinal >= 0 AND ordinal < 250),

  CONSTRAINT knowledge_sections_content_nonblank
    CHECK (
      pg_catalog.btrim(content_markdown) <> ''
      AND pg_catalog.octet_length(content_markdown) <= 262144
    ),

  CONSTRAINT knowledge_sections_search_bounds
    CHECK (
      pg_catalog.octet_length(title_search_text) <= 1024
      AND pg_catalog.octet_length(heading_search_text) <= 2048
      AND pg_catalog.octet_length(tag_search_text) <= 2048
      AND pg_catalog.octet_length(body_search_text) <= 262144
    ),

  CONSTRAINT knowledge_sections_page_ordinal_unique
    UNIQUE (page_id, ordinal)
);

CREATE TABLE IF NOT EXISTS public.knowledge_import_sources (
  source_key text COLLATE "C" PRIMARY KEY,
  page_id uuid NOT NULL UNIQUE
    REFERENCES public.knowledge_pages(id) ON DELETE RESTRICT,
  source_sha256 text NOT NULL,
  source_updated_on date,
  imported_at timestamptz NOT NULL DEFAULT pg_catalog.now(),

  CONSTRAINT knowledge_import_sources_key_valid
    CHECK (
      source_key = pg_catalog.btrim(source_key)
      AND pg_catalog.char_length(source_key) BETWEEN 1 AND 512
    ),

  CONSTRAINT knowledge_import_sources_sha256_valid
    CHECK (source_sha256 ~ '^[0-9a-f]{64}$')
);

-- ---------------------------------------------------------------------------
-- Permission catalog, legacy grant copy, and Administrator seed
-- ---------------------------------------------------------------------------

INSERT INTO public.permission_catalog (
  key,
  category,
  description,
  risk_level,
  is_kpi_relevant,
  legacy_keys
)
VALUES
  (
    'knowledge.read',
    'workflow',
    'Read and search the Knowledge Base.',
    'low',
    false,
    ARRAY[]::text[]
  ),
  (
    'knowledge.write',
    'workflow',
    'Create and edit Knowledge Base pages.',
    'medium',
    false,
    ARRAY[]::text[]
  ),
  (
    'knowledge.manage',
    'admin',
    'Delete pages and inspect or restore Knowledge Base revision history.',
    'high',
    false,
    ARRAY[]::text[]
  )
ON CONFLICT (key) DO NOTHING;

-- Copy every existing wiki.read role grant to knowledge.read during the compatibility window.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT rp.role_id, 'knowledge.read'
FROM public.role_permissions rp
WHERE rp.permission_key = 'wiki.read'
ON CONFLICT DO NOTHING;

-- Seed all three knowledge keys to the existing system Administrator role when present.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, c.key
FROM public.roles r
CROSS JOIN public.permission_catalog c
WHERE r.role_name = 'Administrator'
  AND r.is_system = true
  AND c.key IN ('knowledge.read', 'knowledge.write', 'knowledge.manage')
  AND c.is_active
  AND c.deprecated_at IS NULL
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Extend ai_interactions CHECK preserving historical values
-- ---------------------------------------------------------------------------

ALTER TABLE public.ai_interactions
  DROP CONSTRAINT IF EXISTS ai_interactions_interaction_type_check;

ALTER TABLE public.ai_interactions
  ADD CONSTRAINT ai_interactions_interaction_type_check
  CHECK (interaction_type IN (
    'chat',
    'summary_tool',
    'appeal_tool',
    'query_tool',
    'patient_search_tool',
    'denial_search_tool',
    'wiki_search_tool',
    'knowledge_search_tool',
    'knowledge_write_tool'
  ));

-- ---------------------------------------------------------------------------
-- Audit payload allowlists
-- ---------------------------------------------------------------------------

INSERT INTO public.event_payload_schema (
  stream,
  event_key,
  allowed_keys,
  required_keys,
  allow_extra,
  allow_nested
)
VALUES
  (
    'audit',
    'create|knowledge_page',
    ARRAY['source', 'revisionId']::text[],
    ARRAY['source', 'revisionId']::text[],
    false,
    false
  ),
  (
    'audit',
    'update|knowledge_page',
    ARRAY['source', 'revisionId']::text[],
    ARRAY['source', 'revisionId']::text[],
    false,
    false
  ),
  (
    'audit',
    'delete|knowledge_page',
    ARRAY['source', 'revisionId']::text[],
    ARRAY['source', 'revisionId']::text[],
    false,
    false
  ),
  (
    'audit',
    'restore|knowledge_page',
    ARRAY['source', 'revisionId', 'restoredFromRevisionId']::text[],
    ARRAY['source', 'revisionId', 'restoredFromRevisionId']::text[],
    false,
    false
  ),
  (
    'audit',
    'import|knowledge_page',
    ARRAY['source', 'revisionId']::text[],
    ARRAY['source', 'revisionId']::text[],
    false,
    false
  ),
  (
    'audit',
    'view|knowledge_page',
    ARRAY['source', 'endpoint']::text[],
    ARRAY['source']::text[],
    false,
    false
  ),
  (
    'audit',
    'view|knowledge_history',
    ARRAY['source', 'endpoint', 'revisionId', 'resultCount']::text[],
    ARRAY['source']::text[],
    false,
    false
  ),
  (
    'audit',
    'search|knowledge_page',
    ARRAY['source', 'endpoint', 'resultCount']::text[],
    ARRAY['source', 'resultCount']::text[],
    false,
    false
  ),
  (
    'audit',
    'list|knowledge_page',
    ARRAY['source', 'endpoint', 'resultCount']::text[],
    ARRAY['source', 'resultCount']::text[],
    false,
    false
  )
ON CONFLICT (stream, event_key) DO UPDATE SET
  allowed_keys = EXCLUDED.allowed_keys,
  required_keys = EXCLUDED.required_keys,
  allow_extra = EXCLUDED.allow_extra,
  allow_nested = EXCLUDED.allow_nested;

-- ---------------------------------------------------------------------------
-- Private authorization helpers
-- ---------------------------------------------------------------------------

-- Checks canonical active role assignments and grants for an explicit actor UUID.
-- Kept in knowledge_internal and restricted to service_role (unavailable as caller RPC).
CREATE OR REPLACE FUNCTION knowledge_internal.knowledge_actor_has_permission(
  p_actor_id uuid,
  p_permission_key text,
  p_allow_break_glass boolean DEFAULT false
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_actor_id IS NOT NULL
    AND p_permission_key IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.user_role_assignments ura
      JOIN public.role_permissions rp ON rp.role_id = ura.role_id
      JOIN public.permission_catalog pc ON pc.key = rp.permission_key
      WHERE ura.user_id = p_actor_id
        AND ura.revoked_at IS NULL
        AND pc.is_active = true
        AND pc.deprecated_at IS NULL
        AND (
          rp.permission_key = p_permission_key
          OR (
            COALESCE(p_allow_break_glass, false)
            AND p_permission_key <> 'break_glass.admin'
            AND rp.permission_key = 'break_glass.admin'
          )
        )
    );
$$;

REVOKE ALL ON FUNCTION knowledge_internal.knowledge_actor_has_permission(uuid, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION knowledge_internal.knowledge_actor_has_permission(uuid, text, boolean)
  TO service_role;

-- Narrow explicit-grant predicate bound internally to auth.uid() for knowledge.manage.
-- Never satisfied by break_glass.admin.
CREATE OR REPLACE FUNCTION knowledge_internal.current_user_has_explicit_knowledge_manage()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.user_role_assignments ura
      JOIN public.role_permissions rp ON rp.role_id = ura.role_id
      JOIN public.permission_catalog pc ON pc.key = rp.permission_key
      WHERE ura.user_id = auth.uid()
        AND ura.revoked_at IS NULL
        AND rp.permission_key = 'knowledge.manage'
        AND pc.is_active = true
        AND pc.deprecated_at IS NULL
    );
$$;

REVOKE ALL ON FUNCTION knowledge_internal.current_user_has_explicit_knowledge_manage()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION knowledge_internal.current_user_has_explicit_knowledge_manage()
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Row-level security and explicit column grants
-- ---------------------------------------------------------------------------

ALTER TABLE public.knowledge_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_import_sources ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.knowledge_pages,
  public.knowledge_revisions,
  public.knowledge_aliases,
  public.knowledge_sections,
  public.knowledge_import_sources
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON
  public.knowledge_pages,
  public.knowledge_revisions,
  public.knowledge_aliases,
  public.knowledge_sections,
  public.knowledge_import_sources
  TO service_role;

GRANT SELECT (
  id,
  title,
  title_key,
  slug,
  body_markdown,
  tags,
  created_at,
  updated_at,
  created_by,
  updated_by,
  deleted_at,
  deleted_by
) ON public.knowledge_pages TO authenticated;

GRANT SELECT (
  id,
  page_id,
  revision_no,
  operation,
  source,
  actor_ref,
  request_id,
  operation_id,
  recorded_at,
  title,
  slug,
  body_markdown,
  tags,
  is_deleted,
  section_manifest,
  restored_from_revision_id
) ON public.knowledge_revisions TO authenticated;

GRANT SELECT (
  kind,
  key,
  page_id,
  is_current,
  created_at
) ON public.knowledge_aliases TO authenticated;

GRANT SELECT (
  id,
  page_id,
  ordinal,
  heading,
  content_markdown,
  title_search_text,
  heading_search_text,
  tag_search_text,
  body_search_text,
  search_english,
  search_simple
) ON public.knowledge_sections TO authenticated;

-- knowledge_pages policies
DROP POLICY IF EXISTS knowledge_pages_select_active ON public.knowledge_pages;
CREATE POLICY knowledge_pages_select_active
  ON public.knowledge_pages
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (SELECT public.current_user_has_permission('knowledge.read'))
  );

DROP POLICY IF EXISTS knowledge_pages_select_deleted_recovery ON public.knowledge_pages;
CREATE POLICY knowledge_pages_select_deleted_recovery
  ON public.knowledge_pages
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NOT NULL
    AND (SELECT knowledge_internal.current_user_has_explicit_knowledge_manage())
    AND (SELECT public.current_user_has_permission('knowledge.read'))
    AND (SELECT public.current_user_has_permission('admin.read'))
  );

-- knowledge_sections policies (active pages only; deleted pages never appear in search)
DROP POLICY IF EXISTS knowledge_sections_select_active ON public.knowledge_sections;
CREATE POLICY knowledge_sections_select_active
  ON public.knowledge_sections
  FOR SELECT TO authenticated
  USING (
    (SELECT public.current_user_has_permission('knowledge.read'))
    AND EXISTS (
      SELECT 1
      FROM public.knowledge_pages p
      WHERE p.id = knowledge_sections.page_id
        AND p.deleted_at IS NULL
    )
  );

-- knowledge_aliases policies
DROP POLICY IF EXISTS knowledge_aliases_select_active ON public.knowledge_aliases;
CREATE POLICY knowledge_aliases_select_active
  ON public.knowledge_aliases
  FOR SELECT TO authenticated
  USING (
    (SELECT public.current_user_has_permission('knowledge.read'))
    AND EXISTS (
      SELECT 1
      FROM public.knowledge_pages p
      WHERE p.id = knowledge_aliases.page_id
        AND p.deleted_at IS NULL
    )
  );

DROP POLICY IF EXISTS knowledge_aliases_select_deleted_recovery ON public.knowledge_aliases;
CREATE POLICY knowledge_aliases_select_deleted_recovery
  ON public.knowledge_aliases
  FOR SELECT TO authenticated
  USING (
    (SELECT knowledge_internal.current_user_has_explicit_knowledge_manage())
    AND (SELECT public.current_user_has_permission('knowledge.read'))
    AND (SELECT public.current_user_has_permission('admin.read'))
    AND EXISTS (
      SELECT 1
      FROM public.knowledge_pages p
      WHERE p.id = knowledge_aliases.page_id
        AND p.deleted_at IS NOT NULL
    )
  );

-- knowledge_revisions policies (recovery only)
DROP POLICY IF EXISTS knowledge_revisions_select_recovery ON public.knowledge_revisions;
CREATE POLICY knowledge_revisions_select_recovery
  ON public.knowledge_revisions
  FOR SELECT TO authenticated
  USING (
    (SELECT knowledge_internal.current_user_has_explicit_knowledge_manage())
    AND (SELECT public.current_user_has_permission('knowledge.read'))
    AND (SELECT public.current_user_has_permission('admin.read'))
  );

-- ---------------------------------------------------------------------------
-- Internal mutation helpers (service_role only)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION knowledge_internal.allocate_slug(
  p_slug_base text,
  p_owner_page_id uuid DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_base text;
  v_candidate text;
  v_suffix integer;
  v_suffix_text text;
  v_max_stem integer;
  v_stem text;
  v_existing_owner uuid;
BEGIN
  v_base := pg_catalog.btrim(COALESCE(p_slug_base, ''));
  IF v_base = ''
    OR pg_catalog.char_length(v_base) > 100
    OR v_base !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  THEN
    RAISE EXCEPTION 'Invalid slug base'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'title';
  END IF;

  -- Try bare base first if not reserved.
  IF v_base NOT IN ('new', 'tags', 'history') THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('knowledge_slug:' || v_base, 0)
    );

    SELECT a.page_id
    INTO v_existing_owner
    FROM public.knowledge_aliases a
    WHERE a.kind = 'slug'
      AND a.key = v_base;

    IF NOT FOUND OR (p_owner_page_id IS NOT NULL AND v_existing_owner = p_owner_page_id) THEN
      RETURN v_base;
    END IF;
  END IF;

  FOR v_suffix IN 2..100000 LOOP
    v_suffix_text := '-' || v_suffix::text;
    v_max_stem := 100 - pg_catalog.char_length(v_suffix_text);
    v_stem := pg_catalog.regexp_replace(pg_catalog.left(v_base, v_max_stem), '-+$', '');
    IF v_stem = '' THEN
      v_stem := 'page';
    END IF;
    v_candidate := v_stem || v_suffix_text;

    IF v_candidate IN ('new', 'tags', 'history') THEN
      CONTINUE;
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('knowledge_slug:' || v_candidate, 0)
    );

    SELECT a.page_id
    INTO v_existing_owner
    FROM public.knowledge_aliases a
    WHERE a.kind = 'slug'
      AND a.key = v_candidate;

    IF NOT FOUND OR (p_owner_page_id IS NOT NULL AND v_existing_owner = p_owner_page_id) THEN
      RETURN v_candidate;
    END IF;
  END LOOP;

  RAISE EXCEPTION 'Unable to allocate unique slug'
    USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"slug_exhausted"}';
END;
$$;

REVOKE ALL ON FUNCTION knowledge_internal.allocate_slug(text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION knowledge_internal.allocate_slug(text, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION knowledge_internal.replace_page_sections(
  p_page_id uuid,
  p_sections jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
  v_idx integer;
  v_item jsonb;
  v_sec_id uuid;
  v_ordinal integer;
  v_heading text;
  v_content text;
  v_title_search text;
  v_heading_search text;
  v_tag_search text;
  v_body_search text;
  v_manifest jsonb := '[]'::jsonb;
BEGIN
  IF p_sections IS NULL OR pg_catalog.jsonb_typeof(p_sections) <> 'array' THEN
    RAISE EXCEPTION 'Prepared sections must be an array'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'body_markdown';
  END IF;

  v_count := pg_catalog.jsonb_array_length(p_sections);
  IF v_count < 1 OR v_count > 250 THEN
    RAISE EXCEPTION 'Page must contain between 1 and 250 sections'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'body_markdown';
  END IF;

  DELETE FROM public.knowledge_sections
  WHERE page_id = p_page_id;

  FOR v_idx IN 0..(v_count - 1) LOOP
    v_item := p_sections -> v_idx;
    IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Section entry must be an object'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'body_markdown';
    END IF;

    BEGIN
      v_sec_id := (v_item ->> 'id')::uuid;
      v_ordinal := (v_item ->> 'ordinal')::integer;
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'Invalid section metadata'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'body_markdown';
    END;

    IF v_sec_id IS NULL OR v_ordinal IS DISTINCT FROM v_idx THEN
      RAISE EXCEPTION 'Section ordinals must be sequential starting at 0'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'body_markdown';
    END IF;

    v_heading := CASE
      WHEN pg_catalog.jsonb_typeof(v_item -> 'heading') = 'string' THEN v_item ->> 'heading'
      ELSE NULL
    END;
    v_content := v_item ->> 'content_markdown';
    v_title_search := COALESCE(v_item ->> 'title_search_text', '');
    v_heading_search := COALESCE(v_item ->> 'heading_search_text', '');
    v_tag_search := COALESCE(v_item ->> 'tag_search_text', '');
    v_body_search := COALESCE(v_item ->> 'body_search_text', '');

    IF v_content IS NULL OR pg_catalog.btrim(v_content) = '' THEN
      RAISE EXCEPTION 'Section content cannot be blank'
        USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'body_markdown';
    END IF;

    INSERT INTO public.knowledge_sections (
      id,
      page_id,
      ordinal,
      heading,
      content_markdown,
      title_search_text,
      heading_search_text,
      tag_search_text,
      body_search_text
    )
    VALUES (
      v_sec_id,
      p_page_id,
      v_ordinal,
      v_heading,
      v_content,
      v_title_search,
      v_heading_search,
      v_tag_search,
      v_body_search
    );

    v_manifest := v_manifest || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'id', v_sec_id::text,
        'ordinal', v_ordinal,
        'heading', v_heading
      )
    );
  END LOOP;

  RETURN v_manifest;
END;
$$;

REVOKE ALL ON FUNCTION knowledge_internal.replace_page_sections(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION knowledge_internal.replace_page_sections(uuid, jsonb)
  TO service_role;

-- ---------------------------------------------------------------------------
-- Bounded caller-invoker read RPCs (authenticated)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.search_knowledge_sections(
  p_normalized_query text,
  p_terms text[],
  p_code_phrases text[] DEFAULT '{}'::text[],
  p_tag text DEFAULT NULL,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  section_id uuid,
  page_id uuid,
  ordinal integer,
  title text,
  title_key text,
  slug text,
  heading text,
  content_markdown text,
  tags text[],
  updated_at text,
  exact_title_match boolean,
  exact_heading_match boolean,
  code_phrase_match boolean,
  matched_term_count integer,
  exact_term_count integer,
  rank_score double precision
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
  v_norm_query text;
  v_tag text;
  v_raw_term text;
  v_term text;
  v_lexemes text[];
  v_lex text;
  v_quoted_lex text;
  v_seen_lex text[] := '{}'::text[];
  v_eng_q tsquery;
  v_simple_exact_q tsquery;
  v_simple_prefix_q tsquery;
  v_eng_terms tsquery[] := '{}'::tsquery[];
  v_simple_exact_terms tsquery[] := '{}'::tsquery[];
  v_simple_prefix_terms tsquery[] := '{}'::tsquery[];
  v_combined_eng tsquery := NULL;
  v_combined_simple tsquery := NULL;
  v_raw_phrase text;
  v_phrase text;
  v_phrase_q tsquery;
  v_code_phrase_qs tsquery[] := '{}'::tsquery[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT public.current_user_has_permission('knowledge.read') THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
  v_norm_query := pg_catalog.btrim(COALESCE(p_normalized_query, ''));
  v_tag := NULLIF(pg_catalog.btrim(COALESCE(p_tag, '')), '');

  IF v_tag IS NOT NULL AND (
    pg_catalog.char_length(v_tag) > 40
    OR v_tag !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ) THEN
    RAISE EXCEPTION 'Invalid tag filter'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'tag';
  END IF;

  IF p_terms IS NULL OR pg_catalog.cardinality(p_terms) = 0 THEN
    RETURN;
  END IF;

  -- Build per-term English and simple queries, skipping English stopwords and
  -- capping at 16 distinct searchable terms.
  FOREACH v_raw_term IN ARRAY p_terms LOOP
    EXIT WHEN pg_catalog.cardinality(v_simple_exact_terms) >= 16;

    v_term := pg_catalog.btrim(COALESCE(v_raw_term, ''));
    IF v_term = '' OR pg_catalog.char_length(v_term) > 64 THEN
      CONTINUE;
    END IF;

    -- Skip terms classified as ordinary English stopwords or unindexable tokens.
    IF pg_catalog.to_tsvector('pg_catalog.english', v_term) = ''::tsvector THEN
      CONTINUE;
    END IF;

    v_eng_q := pg_catalog.plainto_tsquery('pg_catalog.english', v_term);
    IF v_eng_q = ''::tsquery THEN
      CONTINUE;
    END IF;

    v_lexemes := pg_catalog.tsvector_to_array(pg_catalog.to_tsvector('pg_catalog.simple', v_term));
    IF v_lexemes IS NULL OR pg_catalog.cardinality(v_lexemes) = 0 THEN
      CONTINUE;
    END IF;

    IF pg_catalog.cardinality(v_lexemes) = 1 THEN
      v_lex := v_lexemes[1];
      IF v_lex = ANY(v_seen_lex) THEN
        CONTINUE;
      END IF;
      v_seen_lex := pg_catalog.array_append(v_seen_lex, v_lex);

      v_quoted_lex := ''''
        || pg_catalog.replace(pg_catalog.replace(v_lex, E'\\', E'\\\\'), '''', '''''')
        || '''';
      v_simple_exact_q := pg_catalog.to_tsquery('pg_catalog.simple', v_quoted_lex);

      -- Prefix matching only for non-all-digit terms of 2 to 5 characters.
      IF pg_catalog.char_length(v_term) BETWEEN 2 AND 5 AND v_term !~ '^[0-9]+$' THEN
        v_simple_prefix_q := pg_catalog.to_tsquery('pg_catalog.simple', v_quoted_lex || ':*');
      ELSE
        v_simple_prefix_q := NULL;
      END IF;
    ELSE
      IF v_term = ANY(v_seen_lex) THEN
        CONTINUE;
      END IF;
      v_seen_lex := pg_catalog.array_append(v_seen_lex, v_term);
      v_simple_exact_q := pg_catalog.plainto_tsquery('pg_catalog.simple', v_term);
      v_simple_prefix_q := NULL;
    END IF;

    v_eng_terms := pg_catalog.array_append(v_eng_terms, v_eng_q);
    v_simple_exact_terms := pg_catalog.array_append(v_simple_exact_terms, v_simple_exact_q);
    v_simple_prefix_terms := pg_catalog.array_append(v_simple_prefix_terms, v_simple_prefix_q);

    IF v_combined_eng IS NULL THEN
      v_combined_eng := v_eng_q;
    ELSE
      v_combined_eng := v_combined_eng || v_eng_q;
    END IF;

    IF v_combined_simple IS NULL THEN
      v_combined_simple := v_simple_exact_q;
    ELSE
      v_combined_simple := v_combined_simple || v_simple_exact_q;
    END IF;

    IF v_simple_prefix_q IS NOT NULL THEN
      v_combined_simple := v_combined_simple || v_simple_prefix_q;
    END IF;
  END LOOP;

  IF pg_catalog.cardinality(v_simple_exact_terms) = 0 THEN
    RETURN;
  END IF;

  -- Build safe adjacent phrase queries for consecutive code tokens.
  IF p_code_phrases IS NOT NULL AND pg_catalog.cardinality(p_code_phrases) > 0 THEN
    FOREACH v_raw_phrase IN ARRAY p_code_phrases LOOP
      EXIT WHEN pg_catalog.cardinality(v_code_phrase_qs) >= 8;
      v_phrase := pg_catalog.btrim(COALESCE(v_raw_phrase, ''));
      IF v_phrase = '' OR pg_catalog.char_length(v_phrase) > 128 THEN
        CONTINUE;
      END IF;
      IF pg_catalog.to_tsvector('pg_catalog.simple', v_phrase) = ''::tsvector THEN
        CONTINUE;
      END IF;
      v_phrase_q := pg_catalog.phraseto_tsquery('pg_catalog.simple', v_phrase);
      IF v_phrase_q <> ''::tsquery THEN
        v_code_phrase_qs := pg_catalog.array_append(v_code_phrase_qs, v_phrase_q);
      END IF;
    END LOOP;
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT
      s.id AS section_id,
      s.page_id,
      s.ordinal,
      p.title,
      p.title_key,
      p.slug,
      s.heading,
      s.content_markdown,
      p.tags,
      p.updated_at,
      s.title_search_text,
      s.heading_search_text,
      s.search_english,
      s.search_simple
    FROM public.knowledge_sections s
    JOIN public.knowledge_pages p ON p.id = s.page_id
    WHERE p.deleted_at IS NULL
      AND (v_tag IS NULL OR p.tags @> ARRAY[v_tag]::text[])
      AND (
        (v_combined_eng IS NOT NULL AND s.search_english @@ v_combined_eng)
        OR (v_combined_simple IS NOT NULL AND s.search_simple @@ v_combined_simple)
      )
  ),
  scored AS (
    SELECT
      c.section_id,
      c.page_id,
      c.ordinal,
      c.title,
      c.title_key,
      c.slug,
      c.heading,
      c.content_markdown,
      c.tags,
      knowledge_internal.format_utc_token(c.updated_at) AS updated_at,
      (v_norm_query <> '' AND c.title_search_text = v_norm_query) AS exact_title_match,
      (
        v_norm_query <> ''
        AND c.heading_search_text <> ''
        AND c.heading_search_text = v_norm_query
      ) AS exact_heading_match,
      CASE
        WHEN pg_catalog.cardinality(v_code_phrase_qs) = 0 THEN 0
        ELSE (
          SELECT pg_catalog.count(*)::integer
          FROM pg_catalog.unnest(v_code_phrase_qs) AS pq(q)
          WHERE c.search_simple @@ pq.q
        )
      END AS code_phrase_hits,
      (
        SELECT pg_catalog.count(*)::integer
        FROM pg_catalog.generate_subscripts(v_simple_exact_terms, 1) AS i
        WHERE (v_eng_terms[i] IS NOT NULL AND c.search_english @@ v_eng_terms[i])
           OR (c.search_simple @@ v_simple_exact_terms[i])
           OR (v_simple_prefix_terms[i] IS NOT NULL AND c.search_simple @@ v_simple_prefix_terms[i])
      ) AS matched_term_count,
      (
        SELECT pg_catalog.count(*)::integer
        FROM pg_catalog.generate_subscripts(v_simple_exact_terms, 1) AS i
        WHERE (v_eng_terms[i] IS NOT NULL AND c.search_english @@ v_eng_terms[i])
           OR (c.search_simple @@ v_simple_exact_terms[i])
      ) AS exact_term_count,
      (
        CASE
          WHEN v_combined_eng IS NOT NULL
            THEN pg_catalog.ts_rank_cd(
              ARRAY[0.1, 0.2, 0.4, 1.0]::real[],
              c.search_english,
              v_combined_eng
            )::double precision
          ELSE 0::double precision
        END
        + CASE
          WHEN v_combined_simple IS NOT NULL
            THEN pg_catalog.ts_rank_cd(
              ARRAY[0.1, 0.2, 0.4, 1.0]::real[],
              c.search_simple,
              v_combined_simple
            )::double precision
          ELSE 0::double precision
        END
      ) AS rank_score
    FROM candidates c
  )
  SELECT
    sc.section_id,
    sc.page_id,
    sc.ordinal,
    sc.title,
    sc.title_key,
    sc.slug,
    sc.heading,
    sc.content_markdown,
    sc.tags,
    sc.updated_at,
    sc.exact_title_match,
    sc.exact_heading_match,
    (sc.code_phrase_hits > 0) AS code_phrase_match,
    sc.matched_term_count,
    sc.exact_term_count,
    sc.rank_score
  FROM scored sc
  ORDER BY
    sc.exact_title_match DESC,
    sc.exact_heading_match DESC,
    sc.code_phrase_hits DESC,
    sc.matched_term_count DESC,
    sc.exact_term_count DESC,
    sc.rank_score DESC,
    sc.title_key ASC,
    sc.ordinal ASC,
    sc.section_id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.search_knowledge_sections(text, text[], text[], text, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_knowledge_sections(text, text[], text[], text, integer)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_knowledge_page_by_slug(
  p_slug text,
  p_include_deleted boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_slug text;
  v_page public.knowledge_pages%ROWTYPE;
  v_is_current boolean;
  v_sections jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT public.current_user_has_permission('knowledge.read') THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  v_slug := pg_catalog.btrim(COALESCE(p_slug, ''));
  IF v_slug = '' OR pg_catalog.char_length(v_slug) > 100 THEN
    RETURN NULL;
  END IF;

  SELECT p.*
  INTO v_page
  FROM public.knowledge_aliases a
  JOIN public.knowledge_pages p ON p.id = a.page_id
  WHERE a.kind = 'slug'
    AND a.key = v_slug
    AND (COALESCE(p_include_deleted, false) OR p.deleted_at IS NULL);

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT a.is_current
  INTO v_is_current
  FROM public.knowledge_aliases a
  WHERE a.kind = 'slug'
    AND a.key = v_slug
    AND a.page_id = v_page.id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', s.id::text,
        'ordinal', s.ordinal,
        'heading', s.heading,
        'heading_search_text', s.heading_search_text,
        'content_markdown', s.content_markdown
      )
      ORDER BY s.ordinal ASC
    ),
    '[]'::jsonb
  )
  INTO v_sections
  FROM public.knowledge_sections s
  WHERE s.page_id = v_page.id;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_page.id::text,
    'title', v_page.title,
    'title_key', v_page.title_key,
    'slug', v_page.slug,
    'body_markdown', v_page.body_markdown,
    'tags', pg_catalog.to_jsonb(v_page.tags),
    'created_at', knowledge_internal.format_utc_token(v_page.created_at),
    'updated_at', knowledge_internal.format_utc_token(v_page.updated_at),
    'created_by', v_page.created_by::text,
    'updated_by', v_page.updated_by::text,
    'deleted_at', CASE
      WHEN v_page.deleted_at IS NULL THEN NULL
      ELSE knowledge_internal.format_utc_token(v_page.deleted_at)
    END,
    'deleted_by', CASE
      WHEN v_page.deleted_by IS NULL THEN NULL
      ELSE v_page.deleted_by::text
    END,
    'is_historical_slug', (NOT v_is_current),
    'sections', v_sections
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_knowledge_page_by_slug(text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_knowledge_page_by_slug(text, boolean)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_knowledge_tags(p_limit integer DEFAULT 200)
RETURNS TABLE (
  tag text,
  page_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT public.current_user_has_permission('knowledge.read') THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);

  RETURN QUERY
  SELECT
    t.tag,
    pg_catalog.count(*)::bigint AS page_count
  FROM public.knowledge_pages p
  CROSS JOIN LATERAL pg_catalog.unnest(p.tags) AS t(tag)
  WHERE p.deleted_at IS NULL
  GROUP BY t.tag
  ORDER BY t.tag COLLATE "C" ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_knowledge_tags(integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_knowledge_tags(integer)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.suggest_knowledge_tags(
  p_prefix text DEFAULT '',
  p_limit integer DEFAULT 10
)
RETURNS TABLE (
  tag text,
  page_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
  v_prefix text;
  v_pattern text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT public.current_user_has_permission('knowledge.read') THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 10);
  v_prefix := pg_catalog.btrim(COALESCE(p_prefix, ''));
  IF pg_catalog.char_length(v_prefix) > 40 THEN
    RAISE EXCEPTION 'Tag prefix too long'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'prefix';
  END IF;

  v_pattern := knowledge_internal.escape_like(v_prefix) || '%';

  RETURN QUERY
  SELECT
    t.tag,
    pg_catalog.count(*)::bigint AS page_count
  FROM public.knowledge_pages p
  CROSS JOIN LATERAL pg_catalog.unnest(p.tags) AS t(tag)
  WHERE p.deleted_at IS NULL
    AND (v_prefix = '' OR t.tag COLLATE "C" LIKE v_pattern ESCAPE E'\\')
  GROUP BY t.tag
  ORDER BY page_count DESC, t.tag COLLATE "C" ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.suggest_knowledge_tags(text, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_knowledge_tags(text, integer)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.suggest_knowledge_titles(
  p_prefix text DEFAULT '',
  p_limit integer DEFAULT 10
)
RETURNS TABLE (
  page_id uuid,
  title text,
  slug text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
  v_prefix text;
  v_pattern text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT public.current_user_has_permission('knowledge.read') THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 10);
  v_prefix := pg_catalog.btrim(COALESCE(p_prefix, ''));
  IF pg_catalog.char_length(v_prefix) > 240 THEN
    RAISE EXCEPTION 'Title prefix too long'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'prefix';
  END IF;

  IF v_prefix = '' THEN
    RETURN QUERY
    SELECT p.id, p.title, p.slug
    FROM public.knowledge_pages p
    WHERE p.deleted_at IS NULL
    ORDER BY p.title_key ASC, p.id ASC
    LIMIT v_limit;
    RETURN;
  END IF;

  v_pattern := knowledge_internal.escape_like(v_prefix) || '%';

  RETURN QUERY
  WITH matched AS (
    SELECT
      p.id,
      p.title,
      p.title_key,
      p.slug,
      pg_catalog.bool_or(a.is_current) AS matched_current
    FROM public.knowledge_aliases a
    JOIN public.knowledge_pages p ON p.id = a.page_id
    WHERE a.kind = 'title'
      AND a.key LIKE v_pattern ESCAPE E'\\'
      AND p.deleted_at IS NULL
    GROUP BY p.id, p.title, p.title_key, p.slug
  )
  SELECT m.id, m.title, m.slug
  FROM matched m
  ORDER BY m.matched_current DESC, m.title_key ASC, m.id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.suggest_knowledge_titles(text, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_knowledge_titles(text, integer)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.resolve_knowledge_titles(p_title_keys text[])
RETURNS TABLE (
  title_key text,
  page_id uuid,
  title text,
  slug text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_keys text[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT public.current_user_has_permission('knowledge.read') THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_title_keys IS NULL OR pg_catalog.cardinality(p_title_keys) = 0 THEN
    RETURN;
  END IF;

  IF pg_catalog.cardinality(p_title_keys) > 100 THEN
    RAISE EXCEPTION 'At most 100 titles can be resolved per request'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'keys';
  END IF;

  v_keys := p_title_keys;

  RETURN QUERY
  SELECT
    a.key::text AS title_key,
    p.id AS page_id,
    p.title,
    p.slug
  FROM public.knowledge_aliases a
  JOIN public.knowledge_pages p ON p.id = a.page_id
  WHERE a.kind = 'title'
    AND a.key = ANY(v_keys)
    AND p.deleted_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_knowledge_titles(text[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_knowledge_titles(text[])
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Trusted actor-bound mutation RPCs (SECURITY DEFINER, service_role only)
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.create_knowledge_page(
  uuid, text, uuid, uuid, text, text, text, text, text[], jsonb, text
);

CREATE OR REPLACE FUNCTION public.create_knowledge_page(
  p_actor_id uuid,
  p_source text,
  p_operation_id uuid,
  p_request_id uuid,
  p_title text,
  p_title_key text,
  p_slug_base text,
  p_body_markdown text,
  p_tags text[],
  p_sections jsonb,
  p_ip_address text DEFAULT NULL,
  p_page_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
SET statement_timeout = '6s'
AS $$
DECLARE
  v_allow_break_glass boolean;
  v_existing_rev public.knowledge_revisions%ROWTYPE;
  v_existing_page public.knowledge_pages%ROWTYPE;
  v_page_id uuid;
  v_slug_base text;
  v_slug text;
  v_now timestamptz;
  v_revision_id uuid;
  v_manifest jsonb;
  v_ip inet;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF p_source IS NULL OR p_source NOT IN ('ui', 'api', 'ai') THEN
    RAISE EXCEPTION 'Invalid mutation source'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'source';
  END IF;

  IF p_operation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Operation and request identifiers are required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'operation_id';
  END IF;

  -- Recheck actor grants on every call, including deduplicated replays.
  IF p_source = 'ai' THEN
    IF NOT (
      knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'ai.chat', false)
      AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.read', false)
      AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.write', false)
    ) THEN
      RAISE EXCEPTION 'Forbidden'
        USING ERRCODE = '42501', HINT = 'forbidden';
    END IF;
  ELSE
    v_allow_break_glass := true;
    IF NOT (
      knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.read', v_allow_break_glass)
      AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.write', v_allow_break_glass)
    ) THEN
      RAISE EXCEPTION 'Forbidden'
        USING ERRCODE = '42501', HINT = 'forbidden';
    END IF;
  END IF;

  -- Serialize duplicate operation_id attempts.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_op:' || p_operation_id::text, 0)
  );

  SELECT r.*
  INTO v_existing_rev
  FROM public.knowledge_revisions r
  WHERE r.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_existing_rev.actor_ref <> p_actor_id
      OR v_existing_rev.operation <> 'create'
      OR v_existing_rev.source <> p_source
      OR v_existing_rev.title <> p_title
      OR v_existing_rev.body_markdown <> p_body_markdown
      OR v_existing_rev.tags IS DISTINCT FROM COALESCE(p_tags, '{}'::text[])
    THEN
      RAISE EXCEPTION 'Operation ID already used for a different operation'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"operation_id_mismatch"}';
    END IF;

    SELECT p.*
    INTO v_existing_page
    FROM public.knowledge_pages p
    WHERE p.id = v_existing_rev.page_id;

    RETURN pg_catalog.jsonb_build_object(
      'replayed', true,
      'operation', 'create',
      'page_id', v_existing_rev.page_id::text,
      'revision_id', v_existing_rev.id::text,
      'revision_no', v_existing_rev.revision_no,
      'title', v_existing_rev.title,
      'slug', v_existing_rev.slug,
      'path', '/knowledge/' || v_existing_rev.slug,
      'tags', pg_catalog.to_jsonb(v_existing_rev.tags),
      'created_at', knowledge_internal.format_utc_token(v_existing_page.created_at),
      'updated_at', knowledge_internal.format_utc_token(v_existing_rev.recorded_at)
    );
  END IF;

  IF p_title_key IS NULL OR pg_catalog.btrim(p_title_key) = '' THEN
    RAISE EXCEPTION 'Title key is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'title';
  END IF;

  -- Serialize claims on this normalized title.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_title:' || p_title_key, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.knowledge_aliases a
    WHERE a.kind = 'title'
      AND a.key = p_title_key
  ) THEN
    RAISE EXCEPTION 'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"title_reserved"}';
  END IF;

  v_page_id := COALESCE(p_page_id, pg_catalog.gen_random_uuid());
  IF p_page_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.knowledge_pages p WHERE p.id = v_page_id
  ) THEN
    RAISE EXCEPTION 'Planned page ID already exists'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"page_id_conflict"}';
  END IF;

  v_slug_base := pg_catalog.btrim(COALESCE(p_slug_base, ''));
  IF v_slug_base = '' THEN
    v_slug_base := 'page-' || v_page_id::text;
  END IF;

  v_slug := knowledge_internal.allocate_slug(v_slug_base, NULL);
  v_now := pg_catalog.clock_timestamp();

  INSERT INTO public.knowledge_pages (
    id,
    title,
    title_key,
    slug,
    body_markdown,
    tags,
    created_at,
    updated_at,
    created_by,
    updated_by,
    deleted_at,
    deleted_by
  )
  VALUES (
    v_page_id,
    p_title,
    p_title_key,
    v_slug,
    p_body_markdown,
    COALESCE(p_tags, '{}'::text[]),
    v_now,
    v_now,
    p_actor_id,
    p_actor_id,
    NULL,
    NULL
  );

  INSERT INTO public.knowledge_aliases (kind, key, page_id, is_current, created_at)
  VALUES
    ('title', p_title_key, v_page_id, true, v_now),
    ('slug', v_slug, v_page_id, true, v_now);

  v_manifest := knowledge_internal.replace_page_sections(v_page_id, p_sections);

  v_revision_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.knowledge_revisions (
    id,
    page_id,
    revision_no,
    operation,
    source,
    actor_ref,
    request_id,
    operation_id,
    recorded_at,
    title,
    slug,
    body_markdown,
    tags,
    is_deleted,
    section_manifest,
    restored_from_revision_id
  )
  VALUES (
    v_revision_id,
    v_page_id,
    1,
    'create',
    p_source,
    p_actor_id,
    p_request_id,
    p_operation_id,
    v_now,
    p_title,
    v_slug,
    p_body_markdown,
    COALESCE(p_tags, '{}'::text[]),
    false,
    v_manifest,
    NULL
  );

  v_ip := knowledge_internal.parse_single_host_ip(p_ip_address);

  PERFORM public.write_event(
    'audit',
    p_actor_id,
    p_request_id,
    v_ip,
    NULL,
    pg_catalog.jsonb_build_object(
      'action', 'create',
      'resource_type', 'knowledge_page',
      'resource_id', v_page_id::text,
      'details', pg_catalog.jsonb_build_object(
        'source', p_source,
        'revisionId', v_revision_id::text
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'replayed', false,
    'operation', 'create',
    'page_id', v_page_id::text,
    'revision_id', v_revision_id::text,
    'revision_no', 1,
    'title', p_title,
    'slug', v_slug,
    'path', '/knowledge/' || v_slug,
    'tags', pg_catalog.to_jsonb(COALESCE(p_tags, '{}'::text[])),
    'created_at', knowledge_internal.format_utc_token(v_now),
    'updated_at', knowledge_internal.format_utc_token(v_now)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_knowledge_page(
  uuid, text, uuid, uuid, text, text, text, text, text[], jsonb, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_knowledge_page(
  uuid, text, uuid, uuid, text, text, text, text, text[], jsonb, text, uuid
) TO service_role;

CREATE OR REPLACE FUNCTION public.replace_knowledge_page(
  p_actor_id uuid,
  p_source text,
  p_operation_id uuid,
  p_request_id uuid,
  p_slug text,
  p_expected_updated_at text,
  p_title text,
  p_title_key text,
  p_slug_base text,
  p_body_markdown text,
  p_tags text[],
  p_sections jsonb,
  p_ip_address text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
SET statement_timeout = '6s'
AS $$
DECLARE
  v_existing_rev public.knowledge_revisions%ROWTYPE;
  v_page public.knowledge_pages%ROWTYPE;
  v_page_id uuid;
  v_current_token text;
  v_title_owner uuid;
  v_new_slug text;
  v_now timestamptz;
  v_next_rev_no integer;
  v_revision_id uuid;
  v_manifest jsonb;
  v_ip inet;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF p_source IS NULL OR p_source NOT IN ('ui', 'api', 'ai') THEN
    RAISE EXCEPTION 'Invalid mutation source'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'source';
  END IF;

  IF p_operation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Operation and request identifiers are required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'operation_id';
  END IF;

  IF p_source = 'ai' THEN
    IF NOT (
      knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'ai.chat', false)
      AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.read', false)
      AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.write', false)
    ) THEN
      RAISE EXCEPTION 'Forbidden'
        USING ERRCODE = '42501', HINT = 'forbidden';
    END IF;
  ELSE
    IF NOT (
      knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.read', true)
      AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.write', true)
    ) THEN
      RAISE EXCEPTION 'Forbidden'
        USING ERRCODE = '42501', HINT = 'forbidden';
    END IF;
  END IF;

  PERFORM knowledge_internal.validate_expected_updated_at(p_expected_updated_at);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_op:' || p_operation_id::text, 0)
  );

  SELECT a.page_id
  INTO v_page_id
  FROM public.knowledge_aliases a
  WHERE a.kind = 'slug'
    AND a.key = pg_catalog.btrim(COALESCE(p_slug, ''));

  SELECT r.*
  INTO v_existing_rev
  FROM public.knowledge_revisions r
  WHERE r.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_existing_rev.actor_ref <> p_actor_id
      OR v_existing_rev.operation <> 'update'
      OR v_existing_rev.source <> p_source
      OR (v_page_id IS NOT NULL AND v_existing_rev.page_id <> v_page_id)
      OR v_existing_rev.title <> p_title
      OR v_existing_rev.body_markdown <> p_body_markdown
      OR v_existing_rev.tags IS DISTINCT FROM COALESCE(p_tags, '{}'::text[])
    THEN
      RAISE EXCEPTION 'Operation ID already used for a different operation'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"operation_id_mismatch"}';
    END IF;

    SELECT p.*
    INTO v_page
    FROM public.knowledge_pages p
    WHERE p.id = v_existing_rev.page_id;

    RETURN pg_catalog.jsonb_build_object(
      'replayed', true,
      'operation', 'update',
      'page_id', v_existing_rev.page_id::text,
      'revision_id', v_existing_rev.id::text,
      'revision_no', v_existing_rev.revision_no,
      'title', v_existing_rev.title,
      'slug', v_existing_rev.slug,
      'path', '/knowledge/' || v_existing_rev.slug,
      'tags', pg_catalog.to_jsonb(v_existing_rev.tags),
      'created_at', knowledge_internal.format_utc_token(v_page.created_at),
      'updated_at', knowledge_internal.format_utc_token(v_existing_rev.recorded_at)
    );
  END IF;

  IF v_page_id IS NULL THEN
    RAISE EXCEPTION 'Knowledge page not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Lock page row before comparing expected_updated_at.
  SELECT p.*
  INTO v_page
  FROM public.knowledge_pages p
  WHERE p.id = v_page_id
  FOR UPDATE;

  IF NOT FOUND OR v_page.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Knowledge page not found'
      USING ERRCODE = 'P0002';
  END IF;

  v_current_token := knowledge_internal.format_utc_token(v_page.updated_at);
  IF p_expected_updated_at <> v_current_token THEN
    RAISE EXCEPTION 'This page changed since you loaded it. Reload and review before saving.'
      USING ERRCODE = 'P0001',
        HINT = 'conflict',
        DETAIL = pg_catalog.jsonb_build_object(
          'code', 'version_conflict',
          'current_updated_at', v_current_token,
          'canonical_path', '/knowledge/' || v_page.slug
        )::text;
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_page.updated_at + interval '1 microsecond'
  );
  v_new_slug := v_page.slug;

  IF p_title_key <> v_page.title_key THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('knowledge_title:' || p_title_key, 0)
    );

    v_title_owner := NULL;
    SELECT a.page_id
    INTO v_title_owner
    FROM public.knowledge_aliases a
    WHERE a.kind = 'title'
      AND a.key = p_title_key;

    IF v_title_owner IS NOT NULL AND v_title_owner <> v_page.id THEN
      RAISE EXCEPTION 'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"title_reserved"}';
    END IF;

    UPDATE public.knowledge_aliases
    SET is_current = false
    WHERE page_id = v_page.id
      AND kind = 'title'
      AND is_current = true;

    IF v_title_owner = v_page.id THEN
      UPDATE public.knowledge_aliases
      SET is_current = true
      WHERE kind = 'title'
        AND key = p_title_key;
    ELSE
      INSERT INTO public.knowledge_aliases (kind, key, page_id, is_current, created_at)
      VALUES ('title', p_title_key, v_page.id, true, v_now);
    END IF;

    v_new_slug := knowledge_internal.allocate_slug(p_slug_base, v_page.id);
    IF v_new_slug <> v_page.slug THEN
      UPDATE public.knowledge_aliases
      SET is_current = false
      WHERE page_id = v_page.id
        AND kind = 'slug'
        AND is_current = true;

      IF EXISTS (
        SELECT 1
        FROM public.knowledge_aliases a
        WHERE a.kind = 'slug'
          AND a.key = v_new_slug
          AND a.page_id = v_page.id
      ) THEN
        UPDATE public.knowledge_aliases
        SET is_current = true
        WHERE kind = 'slug'
          AND key = v_new_slug;
      ELSE
        INSERT INTO public.knowledge_aliases (kind, key, page_id, is_current, created_at)
        VALUES ('slug', v_new_slug, v_page.id, true, v_now);
      END IF;
    END IF;
  END IF;

  UPDATE public.knowledge_pages
  SET
    title = p_title,
    title_key = p_title_key,
    slug = v_new_slug,
    body_markdown = p_body_markdown,
    tags = COALESCE(p_tags, '{}'::text[]),
    updated_at = v_now,
    updated_by = p_actor_id
  WHERE id = v_page.id;

  v_manifest := knowledge_internal.replace_page_sections(v_page.id, p_sections);

  SELECT COALESCE(pg_catalog.max(r.revision_no), 0) + 1
  INTO v_next_rev_no
  FROM public.knowledge_revisions r
  WHERE r.page_id = v_page.id;

  v_revision_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.knowledge_revisions (
    id,
    page_id,
    revision_no,
    operation,
    source,
    actor_ref,
    request_id,
    operation_id,
    recorded_at,
    title,
    slug,
    body_markdown,
    tags,
    is_deleted,
    section_manifest,
    restored_from_revision_id
  )
  VALUES (
    v_revision_id,
    v_page.id,
    v_next_rev_no,
    'update',
    p_source,
    p_actor_id,
    p_request_id,
    p_operation_id,
    v_now,
    p_title,
    v_new_slug,
    p_body_markdown,
    COALESCE(p_tags, '{}'::text[]),
    false,
    v_manifest,
    NULL
  );

  v_ip := knowledge_internal.parse_single_host_ip(p_ip_address);

  PERFORM public.write_event(
    'audit',
    p_actor_id,
    p_request_id,
    v_ip,
    NULL,
    pg_catalog.jsonb_build_object(
      'action', 'update',
      'resource_type', 'knowledge_page',
      'resource_id', v_page.id::text,
      'details', pg_catalog.jsonb_build_object(
        'source', p_source,
        'revisionId', v_revision_id::text
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'replayed', false,
    'operation', 'update',
    'page_id', v_page.id::text,
    'revision_id', v_revision_id::text,
    'revision_no', v_next_rev_no,
    'title', p_title,
    'slug', v_new_slug,
    'path', '/knowledge/' || v_new_slug,
    'tags', pg_catalog.to_jsonb(COALESCE(p_tags, '{}'::text[])),
    'created_at', knowledge_internal.format_utc_token(v_page.created_at),
    'updated_at', knowledge_internal.format_utc_token(v_now)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.replace_knowledge_page(
  uuid, text, uuid, uuid, text, text, text, text, text, text, text[], jsonb, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_knowledge_page(
  uuid, text, uuid, uuid, text, text, text, text, text, text, text[], jsonb, text
) TO service_role;

CREATE OR REPLACE FUNCTION public.delete_knowledge_page(
  p_actor_id uuid,
  p_source text,
  p_operation_id uuid,
  p_request_id uuid,
  p_slug text,
  p_expected_updated_at text,
  p_ip_address text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
SET statement_timeout = '6s'
AS $$
DECLARE
  v_existing_rev public.knowledge_revisions%ROWTYPE;
  v_page public.knowledge_pages%ROWTYPE;
  v_page_id uuid;
  v_current_token text;
  v_now timestamptz;
  v_next_rev_no integer;
  v_revision_id uuid;
  v_ip inet;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF p_source IS NULL OR p_source NOT IN ('ui', 'api') THEN
    RAISE EXCEPTION 'Invalid mutation source'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'source';
  END IF;

  IF p_operation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Operation and request identifiers are required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'operation_id';
  END IF;

  -- Recovery delete requires explicit knowledge.manage plus normal knowledge.read and admin.read.
  IF NOT (
    knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.manage', false)
    AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.read', true)
    AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'admin.read', true)
  ) THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  PERFORM knowledge_internal.validate_expected_updated_at(p_expected_updated_at);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_op:' || p_operation_id::text, 0)
  );

  SELECT a.page_id
  INTO v_page_id
  FROM public.knowledge_aliases a
  WHERE a.kind = 'slug'
    AND a.key = pg_catalog.btrim(COALESCE(p_slug, ''));

  SELECT r.*
  INTO v_existing_rev
  FROM public.knowledge_revisions r
  WHERE r.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_existing_rev.actor_ref <> p_actor_id
      OR v_existing_rev.operation <> 'delete'
      OR v_existing_rev.source <> p_source
      OR (v_page_id IS NOT NULL AND v_existing_rev.page_id <> v_page_id)
    THEN
      RAISE EXCEPTION 'Operation ID already used for a different operation'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"operation_id_mismatch"}';
    END IF;

    SELECT p.*
    INTO v_page
    FROM public.knowledge_pages p
    WHERE p.id = v_existing_rev.page_id;

    RETURN pg_catalog.jsonb_build_object(
      'replayed', true,
      'operation', 'delete',
      'page_id', v_existing_rev.page_id::text,
      'revision_id', v_existing_rev.id::text,
      'revision_no', v_existing_rev.revision_no,
      'title', v_existing_rev.title,
      'slug', v_existing_rev.slug,
      'path', '/knowledge/' || v_existing_rev.slug,
      'tags', pg_catalog.to_jsonb(v_existing_rev.tags),
      'created_at', knowledge_internal.format_utc_token(v_page.created_at),
      'updated_at', knowledge_internal.format_utc_token(v_existing_rev.recorded_at)
    );
  END IF;

  IF v_page_id IS NULL THEN
    RAISE EXCEPTION 'Knowledge page not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT p.*
  INTO v_page
  FROM public.knowledge_pages p
  WHERE p.id = v_page_id
  FOR UPDATE;

  IF NOT FOUND OR v_page.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Knowledge page not found'
      USING ERRCODE = 'P0002';
  END IF;

  v_current_token := knowledge_internal.format_utc_token(v_page.updated_at);
  IF p_expected_updated_at <> v_current_token THEN
    RAISE EXCEPTION 'This page changed since you loaded it. Reload and review before deleting.'
      USING ERRCODE = 'P0001',
        HINT = 'conflict',
        DETAIL = pg_catalog.jsonb_build_object(
          'code', 'version_conflict',
          'current_updated_at', v_current_token,
          'canonical_path', '/knowledge/' || v_page.slug
        )::text;
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_page.updated_at + interval '1 microsecond'
  );

  UPDATE public.knowledge_pages
  SET
    deleted_at = v_now,
    deleted_by = p_actor_id,
    updated_at = v_now,
    updated_by = p_actor_id
  WHERE id = v_page.id;

  -- Remove derived search rows while preserving aliases and revision snapshots.
  DELETE FROM public.knowledge_sections
  WHERE page_id = v_page.id;

  SELECT COALESCE(pg_catalog.max(r.revision_no), 0) + 1
  INTO v_next_rev_no
  FROM public.knowledge_revisions r
  WHERE r.page_id = v_page.id;

  v_revision_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.knowledge_revisions (
    id,
    page_id,
    revision_no,
    operation,
    source,
    actor_ref,
    request_id,
    operation_id,
    recorded_at,
    title,
    slug,
    body_markdown,
    tags,
    is_deleted,
    section_manifest,
    restored_from_revision_id
  )
  VALUES (
    v_revision_id,
    v_page.id,
    v_next_rev_no,
    'delete',
    p_source,
    p_actor_id,
    p_request_id,
    p_operation_id,
    v_now,
    v_page.title,
    v_page.slug,
    v_page.body_markdown,
    v_page.tags,
    true,
    '[]'::jsonb,
    NULL
  );

  v_ip := knowledge_internal.parse_single_host_ip(p_ip_address);

  PERFORM public.write_event(
    'audit',
    p_actor_id,
    p_request_id,
    v_ip,
    NULL,
    pg_catalog.jsonb_build_object(
      'action', 'delete',
      'resource_type', 'knowledge_page',
      'resource_id', v_page.id::text,
      'details', pg_catalog.jsonb_build_object(
        'source', p_source,
        'revisionId', v_revision_id::text
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'replayed', false,
    'operation', 'delete',
    'page_id', v_page.id::text,
    'revision_id', v_revision_id::text,
    'revision_no', v_next_rev_no,
    'title', v_page.title,
    'slug', v_page.slug,
    'path', '/knowledge/' || v_page.slug,
    'tags', pg_catalog.to_jsonb(v_page.tags),
    'created_at', knowledge_internal.format_utc_token(v_page.created_at),
    'updated_at', knowledge_internal.format_utc_token(v_now)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_knowledge_page(
  uuid, text, uuid, uuid, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_knowledge_page(
  uuid, text, uuid, uuid, text, text, text
) TO service_role;

CREATE OR REPLACE FUNCTION public.restore_knowledge_revision(
  p_actor_id uuid,
  p_source text,
  p_operation_id uuid,
  p_request_id uuid,
  p_page_id uuid,
  p_revision_id uuid,
  p_expected_updated_at text,
  p_title_key text,
  p_snapshot_title text,
  p_snapshot_slug text,
  p_snapshot_body_markdown text,
  p_snapshot_tags text[],
  p_sections jsonb,
  p_ip_address text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
SET statement_timeout = '6s'
AS $$
DECLARE
  v_existing_rev public.knowledge_revisions%ROWTYPE;
  v_page public.knowledge_pages%ROWTYPE;
  v_target_rev public.knowledge_revisions%ROWTYPE;
  v_current_token text;
  v_now timestamptz;
  v_next_rev_no integer;
  v_new_revision_id uuid;
  v_manifest jsonb;
  v_expected_ids text[];
  v_prepared_ids text[];
  v_owner uuid;
  v_ip inet;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF p_source IS NULL OR p_source NOT IN ('ui', 'api') THEN
    RAISE EXCEPTION 'Invalid mutation source'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'source';
  END IF;

  IF p_operation_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Operation and request identifiers are required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'operation_id';
  END IF;

  IF NOT (
    knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.manage', false)
    AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.read', true)
    AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'admin.read', true)
  ) THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  PERFORM knowledge_internal.validate_expected_updated_at(p_expected_updated_at);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_op:' || p_operation_id::text, 0)
  );

  SELECT r.*
  INTO v_existing_rev
  FROM public.knowledge_revisions r
  WHERE r.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_existing_rev.actor_ref <> p_actor_id
      OR v_existing_rev.operation <> 'restore'
      OR v_existing_rev.source <> p_source
      OR v_existing_rev.page_id <> p_page_id
      OR v_existing_rev.restored_from_revision_id IS DISTINCT FROM p_revision_id
    THEN
      RAISE EXCEPTION 'Operation ID already used for a different operation'
        USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"operation_id_mismatch"}';
    END IF;

    SELECT p.*
    INTO v_page
    FROM public.knowledge_pages p
    WHERE p.id = v_existing_rev.page_id;

    RETURN pg_catalog.jsonb_build_object(
      'replayed', true,
      'operation', 'restore',
      'page_id', v_existing_rev.page_id::text,
      'revision_id', v_existing_rev.id::text,
      'revision_no', v_existing_rev.revision_no,
      'restored_from_revision_id', v_existing_rev.restored_from_revision_id::text,
      'title', v_existing_rev.title,
      'slug', v_existing_rev.slug,
      'path', '/knowledge/' || v_existing_rev.slug,
      'tags', pg_catalog.to_jsonb(v_existing_rev.tags),
      'created_at', knowledge_internal.format_utc_token(v_page.created_at),
      'updated_at', knowledge_internal.format_utc_token(v_existing_rev.recorded_at)
    );
  END IF;

  SELECT p.*
  INTO v_page
  FROM public.knowledge_pages p
  WHERE p.id = p_page_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Knowledge page not found'
      USING ERRCODE = 'P0002';
  END IF;

  v_current_token := knowledge_internal.format_utc_token(v_page.updated_at);
  IF p_expected_updated_at <> v_current_token THEN
    RAISE EXCEPTION 'This page changed since you loaded it. Reload and review before restoring.'
      USING ERRCODE = 'P0001',
        HINT = 'conflict',
        DETAIL = pg_catalog.jsonb_build_object(
          'code', 'version_conflict',
          'current_updated_at', v_current_token,
          'canonical_path', '/knowledge/' || v_page.slug
        )::text;
  END IF;

  SELECT r.*
  INTO v_target_rev
  FROM public.knowledge_revisions r
  WHERE r.id = p_revision_id
    AND r.page_id = p_page_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Knowledge revision not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target_rev.is_deleted THEN
    RAISE EXCEPTION 'Delete snapshots cannot be restored'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'revision_id';
  END IF;

  -- Verify the prepared payload matches the exact target revision snapshot.
  IF p_snapshot_title IS DISTINCT FROM v_target_rev.title
    OR p_snapshot_slug IS DISTINCT FROM v_target_rev.slug
    OR p_snapshot_body_markdown IS DISTINCT FROM v_target_rev.body_markdown
    OR p_snapshot_tags IS DISTINCT FROM v_target_rev.tags
  THEN
    RAISE EXCEPTION 'Prepared restore payload does not match target revision snapshot'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'revision_id';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(e ->> 'id' ORDER BY (e ->> 'ordinal')::integer), '{}'::text[])
  INTO v_expected_ids
  FROM pg_catalog.jsonb_array_elements(v_target_rev.section_manifest) AS e;

  SELECT COALESCE(pg_catalog.array_agg(e ->> 'id' ORDER BY (e ->> 'ordinal')::integer), '{}'::text[])
  INTO v_prepared_ids
  FROM pg_catalog.jsonb_array_elements(p_sections) AS e;

  IF v_expected_ids IS DISTINCT FROM v_prepared_ids THEN
    RAISE EXCEPTION 'Prepared restore section anchors do not match target revision snapshot'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'revision_id';
  END IF;

  -- Verify ownership of the restored title and slug aliases (same page always owns its historical claims).
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_title:' || p_title_key, 0)
  );

  SELECT a.page_id
  INTO v_owner
  FROM public.knowledge_aliases a
  WHERE a.kind = 'title'
    AND a.key = p_title_key;

  IF FOUND AND v_owner <> v_page.id THEN
    RAISE EXCEPTION 'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"title_reserved"}';
  END IF;

  SELECT a.page_id
  INTO v_owner
  FROM public.knowledge_aliases a
  WHERE a.kind = 'slug'
    AND a.key = v_target_rev.slug;

  IF FOUND AND v_owner <> v_page.id THEN
    RAISE EXCEPTION 'Target revision slug is owned by another page'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"slug_reserved"}';
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_page.updated_at + interval '1 microsecond'
  );

  -- Flip current aliases to the restored snapshot's title and slug.
  IF p_title_key <> v_page.title_key THEN
    UPDATE public.knowledge_aliases
    SET is_current = false
    WHERE page_id = v_page.id
      AND kind = 'title'
      AND is_current = true;

    IF EXISTS (
      SELECT 1 FROM public.knowledge_aliases a
      WHERE a.kind = 'title' AND a.key = p_title_key AND a.page_id = v_page.id
    ) THEN
      UPDATE public.knowledge_aliases
      SET is_current = true
      WHERE kind = 'title' AND key = p_title_key;
    ELSE
      INSERT INTO public.knowledge_aliases (kind, key, page_id, is_current, created_at)
      VALUES ('title', p_title_key, v_page.id, true, v_now);
    END IF;
  END IF;

  IF v_target_rev.slug <> v_page.slug THEN
    UPDATE public.knowledge_aliases
    SET is_current = false
    WHERE page_id = v_page.id
      AND kind = 'slug'
      AND is_current = true;

    IF EXISTS (
      SELECT 1 FROM public.knowledge_aliases a
      WHERE a.kind = 'slug' AND a.key = v_target_rev.slug AND a.page_id = v_page.id
    ) THEN
      UPDATE public.knowledge_aliases
      SET is_current = true
      WHERE kind = 'slug' AND key = v_target_rev.slug;
    ELSE
      INSERT INTO public.knowledge_aliases (kind, key, page_id, is_current, created_at)
      VALUES ('slug', v_target_rev.slug, v_page.id, true, v_now);
    END IF;
  END IF;

  UPDATE public.knowledge_pages
  SET
    title = v_target_rev.title,
    title_key = p_title_key,
    slug = v_target_rev.slug,
    body_markdown = v_target_rev.body_markdown,
    tags = v_target_rev.tags,
    deleted_at = NULL,
    deleted_by = NULL,
    updated_at = v_now,
    updated_by = p_actor_id
  WHERE id = v_page.id;

  v_manifest := knowledge_internal.replace_page_sections(v_page.id, p_sections);

  SELECT COALESCE(pg_catalog.max(r.revision_no), 0) + 1
  INTO v_next_rev_no
  FROM public.knowledge_revisions r
  WHERE r.page_id = v_page.id;

  v_new_revision_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.knowledge_revisions (
    id,
    page_id,
    revision_no,
    operation,
    source,
    actor_ref,
    request_id,
    operation_id,
    recorded_at,
    title,
    slug,
    body_markdown,
    tags,
    is_deleted,
    section_manifest,
    restored_from_revision_id
  )
  VALUES (
    v_new_revision_id,
    v_page.id,
    v_next_rev_no,
    'restore',
    p_source,
    p_actor_id,
    p_request_id,
    p_operation_id,
    v_now,
    v_target_rev.title,
    v_target_rev.slug,
    v_target_rev.body_markdown,
    v_target_rev.tags,
    false,
    v_manifest,
    v_target_rev.id
  );

  v_ip := knowledge_internal.parse_single_host_ip(p_ip_address);

  PERFORM public.write_event(
    'audit',
    p_actor_id,
    p_request_id,
    v_ip,
    NULL,
    pg_catalog.jsonb_build_object(
      'action', 'restore',
      'resource_type', 'knowledge_page',
      'resource_id', v_page.id::text,
      'details', pg_catalog.jsonb_build_object(
        'source', p_source,
        'revisionId', v_new_revision_id::text,
        'restoredFromRevisionId', v_target_rev.id::text
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'replayed', false,
    'operation', 'restore',
    'page_id', v_page.id::text,
    'revision_id', v_new_revision_id::text,
    'revision_no', v_next_rev_no,
    'restored_from_revision_id', v_target_rev.id::text,
    'title', v_target_rev.title,
    'slug', v_target_rev.slug,
    'path', '/knowledge/' || v_target_rev.slug,
    'tags', pg_catalog.to_jsonb(v_target_rev.tags),
    'created_at', knowledge_internal.format_utc_token(v_page.created_at),
    'updated_at', knowledge_internal.format_utc_token(v_now)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_knowledge_revision(
  uuid, text, uuid, uuid, uuid, uuid, text, text, text, text, text, text[], jsonb, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_knowledge_revision(
  uuid, text, uuid, uuid, uuid, uuid, text, text, text, text, text, text[], jsonb, text
) TO service_role;

-- ---------------------------------------------------------------------------
-- Trusted operator import RPCs (SECURITY DEFINER, service_role only)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.verify_knowledge_import_actor(p_actor_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN false;
  END IF;

  RETURN (
    knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.manage', false)
    AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.read', false)
    AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'knowledge.write', false)
    AND knowledge_internal.knowledge_actor_has_permission(p_actor_id, 'admin.read', false)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_knowledge_import_actor(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_knowledge_import_actor(uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.import_knowledge_page(
  p_actor_id uuid,
  p_operation_id uuid,
  p_request_id uuid,
  p_source_key text,
  p_source_sha256 text,
  p_source_updated_on date,
  p_page_id uuid,
  p_title text,
  p_title_key text,
  p_slug text,
  p_body_markdown text,
  p_tags text[],
  p_sections jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
SET statement_timeout = '6s'
AS $$
DECLARE
  v_existing_source public.knowledge_import_sources%ROWTYPE;
  v_moved_source public.knowledge_import_sources%ROWTYPE;
  v_existing_page public.knowledge_pages%ROWTYPE;
  v_existing_rev public.knowledge_revisions%ROWTYPE;
  v_now timestamptz;
  v_revision_id uuid;
  v_manifest jsonb;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501', HINT = 'unauthenticated';
  END IF;

  IF NOT public.verify_knowledge_import_actor(p_actor_id) THEN
    RAISE EXCEPTION 'Forbidden'
      USING ERRCODE = '42501', HINT = 'forbidden';
  END IF;

  IF p_operation_id IS NULL OR p_request_id IS NULL OR p_page_id IS NULL THEN
    RAISE EXCEPTION 'Operation, request, and page identifiers are required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'operation_id';
  END IF;

  IF p_source_key IS NULL OR pg_catalog.btrim(p_source_key) = '' THEN
    RAISE EXCEPTION 'Source key is required'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'source_key';
  END IF;

  IF p_source_sha256 IS NULL OR p_source_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Source digest must be 64 lowercase hex characters'
      USING ERRCODE = '22023', HINT = 'validation_error', DETAIL = 'source_sha256';
  END IF;

  -- Serialize on source_key, operation_id, title_key, and slug.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_import_source:' || p_source_key, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_op:' || p_operation_id::text, 0)
  );

  SELECT s.*
  INTO v_existing_source
  FROM public.knowledge_import_sources s
  WHERE s.source_key = p_source_key;

  IF FOUND THEN
    IF v_existing_source.source_sha256 = p_source_sha256 THEN
      -- Identical rerun skips without creating a new revision or mutation audit, even after staff edits.
      SELECT p.*
      INTO v_existing_page
      FROM public.knowledge_pages p
      WHERE p.id = v_existing_source.page_id;

      RETURN pg_catalog.jsonb_build_object(
        'status', 'skipped_existing',
        'page_id', v_existing_source.page_id::text,
        'revision_id', NULL,
        'slug', v_existing_page.slug,
        'path', '/knowledge/' || v_existing_page.slug,
        'updated_at', knowledge_internal.format_utc_token(v_existing_page.updated_at)
      );
    END IF;

    RAISE EXCEPTION 'Source digest changed for previously imported path'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"import_digest_conflict"}';
  END IF;

  -- Detect probable moves by digest.
  SELECT s.*
  INTO v_moved_source
  FROM public.knowledge_import_sources s
  WHERE s.source_sha256 = p_source_sha256
    AND s.source_key <> p_source_key
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Source digest matches an already imported document at a different path'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"import_moved_source"}';
  END IF;

  -- Check operation_id replay.
  SELECT r.*
  INTO v_existing_rev
  FROM public.knowledge_revisions r
  WHERE r.operation_id = p_operation_id;

  IF FOUND THEN
    RAISE EXCEPTION 'Operation ID already used for a different operation'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"operation_id_mismatch"}';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_title:' || p_title_key, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('knowledge_slug:' || p_slug, 0)
  );

  IF EXISTS (
    SELECT 1 FROM public.knowledge_pages p WHERE p.id = p_page_id
  ) THEN
    RAISE EXCEPTION 'Planned page ID already exists'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"page_id_conflict"}';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.knowledge_aliases a WHERE a.kind = 'title' AND a.key = p_title_key
  ) THEN
    RAISE EXCEPTION 'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"title_reserved"}';
  END IF;

  IF p_slug IN ('new', 'tags', 'history') OR EXISTS (
    SELECT 1 FROM public.knowledge_aliases a WHERE a.kind = 'slug' AND a.key = p_slug
  ) THEN
    RAISE EXCEPTION 'Planned slug is already reserved'
      USING ERRCODE = 'P0001', HINT = 'conflict', DETAIL = '{"code":"slug_reserved"}';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO public.knowledge_pages (
    id,
    title,
    title_key,
    slug,
    body_markdown,
    tags,
    created_at,
    updated_at,
    created_by,
    updated_by,
    deleted_at,
    deleted_by
  )
  VALUES (
    p_page_id,
    p_title,
    p_title_key,
    p_slug,
    p_body_markdown,
    COALESCE(p_tags, '{}'::text[]),
    v_now,
    v_now,
    p_actor_id,
    p_actor_id,
    NULL,
    NULL
  );

  INSERT INTO public.knowledge_aliases (kind, key, page_id, is_current, created_at)
  VALUES
    ('title', p_title_key, p_page_id, true, v_now),
    ('slug', p_slug, p_page_id, true, v_now);

  v_manifest := knowledge_internal.replace_page_sections(p_page_id, p_sections);

  v_revision_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.knowledge_revisions (
    id,
    page_id,
    revision_no,
    operation,
    source,
    actor_ref,
    request_id,
    operation_id,
    recorded_at,
    title,
    slug,
    body_markdown,
    tags,
    is_deleted,
    section_manifest,
    restored_from_revision_id
  )
  VALUES (
    v_revision_id,
    p_page_id,
    1,
    'import',
    'import',
    p_actor_id,
    p_request_id,
    p_operation_id,
    v_now,
    p_title,
    p_slug,
    p_body_markdown,
    COALESCE(p_tags, '{}'::text[]),
    false,
    v_manifest,
    NULL
  );

  INSERT INTO public.knowledge_import_sources (
    source_key,
    page_id,
    source_sha256,
    source_updated_on,
    imported_at
  )
  VALUES (
    p_source_key,
    p_page_id,
    p_source_sha256,
    p_source_updated_on,
    v_now
  );

  PERFORM public.write_event(
    'audit',
    p_actor_id,
    p_request_id,
    NULL,
    NULL,
    pg_catalog.jsonb_build_object(
      'action', 'import',
      'resource_type', 'knowledge_page',
      'resource_id', p_page_id::text,
      'details', pg_catalog.jsonb_build_object(
        'source', 'import',
        'revisionId', v_revision_id::text
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'status', 'imported',
    'page_id', p_page_id::text,
    'revision_id', v_revision_id::text,
    'revision_no', 1,
    'slug', p_slug,
    'path', '/knowledge/' || p_slug,
    'updated_at', knowledge_internal.format_utc_token(v_now)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.import_knowledge_page(
  uuid, uuid, uuid, text, text, date, uuid, text, text, text, text, text[], jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_knowledge_page(
  uuid, uuid, uuid, text, text, date, uuid, text, text, text, text, text[], jsonb
) TO service_role;
