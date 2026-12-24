-- Minimize successful login audit payloads by making email optional on audit:login|session.
-- Retain email in allowed_keys so older app versions remain compatible during rollout or rollback.
INSERT INTO public.event_payload_schema (
  stream,
  event_key,
  allowed_keys,
  required_keys,
  allow_extra,
  allow_nested
) VALUES (
  'audit',
  'login|session',
  ARRAY['email']::text[],
  ARRAY[]::text[],
  false,
  false
)
ON CONFLICT (stream, event_key) DO UPDATE SET
  allowed_keys = EXCLUDED.allowed_keys,
  required_keys = EXCLUDED.required_keys,
  allow_extra = EXCLUDED.allow_extra,
  allow_nested = EXCLUDED.allow_nested;
