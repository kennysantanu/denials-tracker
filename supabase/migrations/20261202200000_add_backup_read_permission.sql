-- Let administrators view backup history and start a backup.

INSERT INTO public.permission_catalog (key, category, description, risk_level, is_kpi_relevant, legacy_keys)
VALUES
  ('backup.read', 'admin', 'View backup history and start a backup.', 'high', false, ARRAY[]::text[])
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, 'backup.read'
FROM public.roles r
WHERE r.role_name = 'Administrator'
ON CONFLICT DO NOTHING;
