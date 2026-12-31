import { listDeletedKnowledgePages } from '$lib/server/knowledge/service';
import { requireStaffUser, rethrowKnowledgeLoadError } from '$lib/server/knowledge/forms';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	await requireStaffUser(event);

	const cursor = event.url.searchParams.get('cursor')?.trim() || null;

	try {
		const list = await listDeletedKnowledgePages(
			{ event, source: 'ui', endpoint: '/knowledge/history' },
			{ limit: 25, cursor }
		);

		return {
			pages: list.pages.map((page) => ({
				id: page.id,
				title: page.title,
				path: page.path,
				tags: page.tags,
				deleted_at: page.deleted_at ?? null
			})),
			next_cursor: list.next_cursor,
			cursor
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
