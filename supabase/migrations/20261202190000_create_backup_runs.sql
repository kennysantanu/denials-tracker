CREATE TABLE public.backup_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  status text NOT NULL,
  bytes bigint,
  archive_name text,
  error text,
  CONSTRAINT backup_runs_status_check CHECK (status IN ('running', 'success', 'failure')),
  CONSTRAINT backup_runs_running_check CHECK (
    status <> 'running'
    OR (
      finished_at IS NULL
      AND bytes IS NULL
      AND archive_name IS NULL
      AND error IS NULL
    )
  ),
  CONSTRAINT backup_runs_success_check CHECK (
    status <> 'success'
    OR (
      finished_at IS NOT NULL
      AND bytes IS NOT NULL
      AND bytes >= 0
      AND archive_name IS NOT NULL
      AND error IS NULL
    )
  ),
  CONSTRAINT backup_runs_failure_check CHECK (
    status <> 'failure'
    OR (
      finished_at IS NOT NULL
      AND error IS NOT NULL
      AND archive_name IS NULL
    )
  ),
  CONSTRAINT backup_runs_archive_name_check CHECK (
    archive_name IS NULL
    OR archive_name ~ '^backup-[0-9]{8}T[0-9]{6}Z\.age$'
  ),
  CONSTRAINT backup_runs_finished_check CHECK (
    finished_at IS NULL OR finished_at >= started_at
  )
);

CREATE INDEX backup_runs_started_at_idx ON public.backup_runs (started_at DESC);

ALTER TABLE public.backup_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.backup_runs FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.backup_runs FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.backup_runs FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON TABLE public.backup_runs FROM service_role;
    GRANT SELECT ON TABLE public.backup_runs TO service_role;
  END IF;
END
$$;
