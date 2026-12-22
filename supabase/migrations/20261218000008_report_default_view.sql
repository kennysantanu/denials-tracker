INSERT INTO public.preferences (name, data_type, value)
VALUES ('report_default_view', 'json', NULL)
ON CONFLICT (name) DO UPDATE
SET data_type = EXCLUDED.data_type;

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
    'view|report',
    ARRAY['dateMode', 'defaultSource', 'endDate', 'includeClosed', 'phase', 'startDate']::text[],
    ARRAY['dateMode', 'endDate', 'includeClosed', 'startDate']::text[],
    false,
    false
  ),
  (
    'audit',
    'update|preference',
    ARRAY['aiBaseUrl', 'aiModelName', 'cleared', 'dataType', 'enabled', 'maxAllowed', 'name', 'operation', 'value']::text[],
    ARRAY[]::text[],
    false,
    false
  ),
  (
    'audit',
    'delete|preference',
    ARRAY['name', 'operation']::text[],
    ARRAY[]::text[],
    false,
    false
  )
ON CONFLICT (stream, event_key) DO UPDATE SET
  allowed_keys = EXCLUDED.allowed_keys,
  required_keys = EXCLUDED.required_keys,
  allow_extra = EXCLUDED.allow_extra,
  allow_nested = EXCLUDED.allow_nested;
