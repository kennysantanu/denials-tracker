-- Register payload schema for the manual backup trigger audit event
-- (POST /api/v1/backups/run -> action 'trigger', resource_type 'backup').
-- Details always include 'outcome' and optionally 'bytes' (success) or 'error' (failure).
INSERT INTO public.event_payload_schema (
  stream,
  event_key,
  allowed_keys,
  required_keys,
  allow_extra,
  allow_nested
) VALUES (
  'audit',
  'trigger|backup',
  ARRAY['outcome', 'bytes', 'error']::text[],
  ARRAY['outcome']::text[],
  false,
  false
)
ON CONFLICT (stream, event_key) DO UPDATE SET
  allowed_keys = EXCLUDED.allowed_keys,
  required_keys = EXCLUDED.required_keys,
  allow_extra = EXCLUDED.allow_extra,
  allow_nested = EXCLUDED.allow_nested;
