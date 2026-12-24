-- Register event_payload_schema rows for password reset and password change outcomes.
-- Keep required_keys empty on app:user.password_reset so older app versions sending
-- empty metadata remain accepted during rollout or rollback.
INSERT INTO public.event_payload_schema (
  stream,
  event_key,
  allowed_keys,
  required_keys,
  allow_extra,
  allow_nested
) VALUES
  (
    'audit',
    'password_reset|user',
    ARRAY['result', 'permission_source']::text[],
    ARRAY['result', 'permission_source']::text[],
    false,
    false
  ),
  (
    'audit',
    'password_change|user',
    ARRAY['result', 'permission_source']::text[],
    ARRAY['result', 'permission_source']::text[],
    false,
    false
  ),
  (
    'app',
    'user.password_reset',
    ARRAY['result']::text[],
    ARRAY[]::text[],
    false,
    false
  ),
  (
    'app',
    'user.password_change',
    ARRAY['result']::text[],
    ARRAY['result']::text[],
    false,
    false
  )
ON CONFLICT (stream, event_key) DO UPDATE SET
  allowed_keys = EXCLUDED.allowed_keys,
  required_keys = EXCLUDED.required_keys,
  allow_extra = EXCLUDED.allow_extra,
  allow_nested = EXCLUDED.allow_nested;
