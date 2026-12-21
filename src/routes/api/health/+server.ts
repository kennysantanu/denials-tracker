import { json } from '@sveltejs/kit';
import { getHealthCounters } from '$lib/server/auditHealth';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	return json(
		{
			status: 'ok',
			...getHealthCounters()
		},
		{
			headers: {
				'Cache-Control': 'no-store'
			}
		}
	);
};
