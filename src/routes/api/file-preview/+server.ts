import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createSignedUrl } from '$lib/server/db/files';
import { requirePermission } from '$lib/server/authz';
import { logAudit, resolveClientIp } from '$lib/server/audit';

const EXPIRES_IN = 120;

export const GET: RequestHandler = async (event) => {
	const { locals, url } = event;
	const user = await locals.getUser();
	if (!user) {
		error(401, 'Unauthorized');
	}

	await requirePermission(event, 'file.read', { resourceType: 'file' });

	const name = url.searchParams.get('name');
	if (!name) {
		error(400, 'File name is required');
	}

	const result = await createSignedUrl(locals.supabase, name, EXPIRES_IN);

	if (result.error || !result.data?.signedUrl) {
		error(500, 'Could not generate file URL');
	}

	logAudit(
		locals.supabase,
		user.id,
		'view',
		'file',
		name,
		{
			requestId: locals.requestId,
			endpoint: '/api/file-preview',
			signedUrlGranted: true,
			expiresIn: EXPIRES_IN
		},
		undefined,
		resolveClientIp(event.request, event.getClientAddress)
	);

	return json({ signedUrl: result.data.signedUrl });
};
