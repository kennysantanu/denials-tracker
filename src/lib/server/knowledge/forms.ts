import { error, fail, isHttpError, isRedirect, redirect, type RequestEvent } from '@sveltejs/kit';
import { knowledgeDraftSchema } from '$lib/knowledge/contracts.mjs';
import { prepareKnowledgePageContent } from '$lib/knowledge/content.mjs';
import {
	extractKnowledgeLinkTitles,
	renderKnowledgeSections
} from '$lib/renderNoteMarkdown';
import { KnowledgeServiceError, type KnowledgeFieldError } from '$lib/server/db/knowledge';
import { resolveKnowledgeTitles } from '$lib/server/knowledge/service';

export interface KnowledgeEditorDraft {
	title: string;
	body_markdown: string;
	tags: string;
	expected_updated_at?: string;
}

export interface KnowledgePreviewResult {
	title: string;
	tags: string[];
	html: string;
	sectionCount: number;
}

export async function requireStaffUser(event: RequestEvent): Promise<string> {
	const user = await event.locals.getUser();
	if (!user) {
		const redirectTo = encodeURIComponent(event.url.pathname + event.url.search);
		redirect(303, `/signin?redirectTo=${redirectTo}`);
	}
	return user.id;
}

export function rethrowKnowledgeLoadError(err: unknown, url: URL): never {
	if (isRedirect(err) || isHttpError(err)) {
		throw err;
	}
	if (err instanceof KnowledgeServiceError) {
		if (err.status === 401) {
			const redirectTo = encodeURIComponent(url.pathname + url.search);
			redirect(303, `/signin?redirectTo=${redirectTo}`);
		}
		error(err.status, err.message);
	}
	error(500, 'An unexpected error occurred while loading the Knowledge Base.');
}

export function knowledgeActionFail(
	err: unknown,
	extra?: Record<string, unknown>
) {
	if (isRedirect(err) || isHttpError(err)) {
		throw err;
	}
	if (err instanceof KnowledgeServiceError) {
		if (err.status === 401) {
			redirect(303, '/signin');
		}
		if (err.status === 403) {
			error(403, err.message);
		}
		return fail(err.status, {
			code: err.code,
			error: err.message,
			fields: (err.fields ?? []) as KnowledgeFieldError[],
			current_updated_at: err.current_updated_at ?? null,
			canonical_path: err.canonical_path ?? null,
			ambiguousCommit: err.ambiguousCommit === true,
			...(extra ?? {})
		});
	}
	return fail(500, {
		code: 'internal_error',
		error: 'An unexpected error occurred.',
		fields: [] as KnowledgeFieldError[],
		current_updated_at: null,
		canonical_path: null,
		ambiguousCommit: false,
		...(extra ?? {})
	});
}

export function parseFormTags(formData: FormData): { rawText: string; tags: string[] } {
	const entries = formData
		.getAll('tags')
		.filter((v): v is string => typeof v === 'string');
	const rawText = entries.join(', ').trim();
	if (!rawText) {
		return { rawText: '', tags: [] };
	}
	const tags = rawText
		.split(/[,\n]+/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	return { rawText, tags };
}

export function readDraftFromFormData(
	formData: FormData,
	includeVersion = false
): {
	draft: KnowledgeEditorDraft;
	parsedTags: string[];
	expectedUpdatedAt: string;
} {
	const rawTitle = formData.get('title');
	const rawBody = formData.get('body_markdown');
	const rawExpected = formData.get('expected_updated_at');

	const title = typeof rawTitle === 'string' ? rawTitle : '';
	const body_markdown = typeof rawBody === 'string' ? rawBody : '';
	const expectedUpdatedAt = typeof rawExpected === 'string' ? rawExpected : '';
	const { rawText, tags } = parseFormTags(formData);

	const draft: KnowledgeEditorDraft = {
		title,
		body_markdown,
		tags: rawText,
		...(includeVersion ? { expected_updated_at: expectedUpdatedAt } : {})
	};

	return { draft, parsedTags: tags, expectedUpdatedAt };
}

/**
 * Validates, lints, resolves knowledge links, and renders a server-side preview
 * without mutating the database.
 */
export async function buildKnowledgePreview(
	event: RequestEvent,
	input: { title: string; body_markdown: string; tags: string[] }
): Promise<KnowledgePreviewResult> {
	const parsed = knowledgeDraftSchema.safeParse(input);
	if (!parsed.success) {
		const fields: KnowledgeFieldError[] = parsed.error.issues.map((issue) => ({
			field: issue.path.length > 0 ? issue.path.join('.') : 'body',
			code: 'invalid',
			message: issue.message
		}));
		throw new KnowledgeServiceError(
			400,
			'validation_error',
			parsed.error.issues[0]?.message ?? 'Invalid Knowledge Base draft.',
			{ fields }
		);
	}

	const prepared = prepareKnowledgePageContent({
		title: parsed.data.title,
		body_markdown: parsed.data.body_markdown,
		tags: parsed.data.tags
	});

	if (!prepared.lint.ok) {
		throw new KnowledgeServiceError(
			400,
			'phi_lint_failed',
			'Knowledge Base pages are for operational workflows only and cannot contain patient identifiers or record links.',
			{
				fields: prepared.lint.issues.map((issue) => ({
					field: issue.field,
					code: issue.rule
				}))
			}
		);
	}

	if (prepared.errors.length > 0) {
		throw new KnowledgeServiceError(400, 'validation_error', prepared.errors[0].message, {
			fields: prepared.errors.map((err) => ({
				field: err.field,
				code: 'invalid',
				message: err.message
			}))
		});
	}

	const keys = extractKnowledgeLinkTitles(prepared.body_markdown);
	const linkMap =
		keys.length > 0
			? await resolveKnowledgeTitles({ event, source: 'ui' }, keys)
			: Object.create(null);
	const html = renderKnowledgeSections(prepared.sections, linkMap, prepared.body_markdown);

	return {
		title: prepared.title,
		tags: prepared.tags,
		html,
		sectionCount: prepared.sections.length
	};
}
