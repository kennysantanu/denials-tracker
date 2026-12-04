INSERT INTO public.event_payload_schema (
  stream,
  event_key,
  allowed_keys,
  required_keys,
  allow_extra,
  allow_nested
) VALUES
  ('app', 'denial.reopened', ARRAY['reason']::text[], ARRAY['reason']::text[], false, false),
  ('audit', 'reopen|denial', ARRAY['endpoint']::text[], ARRAY[]::text[], false, false)
ON CONFLICT (stream, event_key) DO UPDATE SET
  allowed_keys = EXCLUDED.allowed_keys,
  required_keys = EXCLUDED.required_keys,
  allow_extra = EXCLUDED.allow_extra,
  allow_nested = EXCLUDED.allow_nested;
