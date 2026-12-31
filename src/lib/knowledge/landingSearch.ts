import { KNOWLEDGE_QUERY_MIN_LENGTH } from './contracts.mjs';
import {
	KNOWLEDGE_LANDING_SEARCH_LIMIT,
	toKnowledgeSearchRow,
	type KnowledgeBrowseResult,
	type KnowledgeListRow,
	type KnowledgeSearchRow
} from './presentation';

export interface LandingResults {
	mode: 'list' | 'search';
	query: string;
	activeTag: string | null;
	cursor: string | null;
	pages: KnowledgeListRow[];
	next_cursor: string | null;
	recent: KnowledgeListRow[];
	sections: KnowledgeSearchRow[];
	sectionCount: number;
	queryError: string | null;
}

export interface LandingState extends LandingResults {
	pending: boolean;
	canRetry: boolean;
}

export interface LandingSearchOptions {
	onChange: (state: LandingState) => void;
	/** Called with the shareable URL once a query or clear has completed. */
	onUrl: (url: string) => void;
	debounceMs?: number;
}

export interface LandingSearch {
	input: (value: string) => void;
	/** Runs a query without waiting for the typing delay. */
	run: (value: string) => void;
	retry: () => void;
	cancel: () => void;
	/** Adopts results from a real page navigation. */
	sync: (results: LandingResults) => void;
}

export function buildKnowledgeHref(parts: {
	q?: string | null;
	tag?: string | null;
	cursor?: string | null;
}): string {
	const params = new URLSearchParams();
	if (parts.q) params.set('q', parts.q);
	if (parts.tag) params.set('tag', parts.tag);
	if (parts.cursor) params.set('cursor', parts.cursor);
	const query = params.toString();
	return query ? `/knowledge?${query}` : '/knowledge';
}

export function toLandingState(results: LandingResults): LandingState {
	return { ...results, pending: false, canRetry: false };
}

function failureMessage(status: number | null): string {
	if (status === 401) return 'Your session has ended. Sign in again to keep searching.';
	if (status === 403) return 'You do not have permission to search the Knowledge Base.';
	if (status === 400) return 'This search could not be run. Check it and try again.';
	return 'The Knowledge Base could not be reached. Check your connection and try again.';
}

class LandingRequestError extends Error {
	constructor(readonly status: number | null) {
		super('Knowledge Base request failed');
	}
}

async function requestJson(url: string, signal: AbortSignal): Promise<Record<string, unknown>> {
	const response = await fetch(url, { signal, headers: { accept: 'application/json' } });
	if (!response.ok) throw new LandingRequestError(response.status);
	const body: unknown = await response.json();
	if (!body || typeof body !== 'object') throw new LandingRequestError(null);
	return body as Record<string, unknown>;
}

/**
 * Runs landing searches as the reader types. Only the newest request may change
 * the results, the message, or the URL.
 */
export function createLandingSearch(
	initial: LandingResults,
	{ onChange, onUrl, debounceMs = 300 }: LandingSearchOptions
): LandingSearch {
	let state = toLandingState(initial);
	let timer: ReturnType<typeof setTimeout> | null = null;
	let controller: AbortController | null = null;
	let generation = 0;
	/** Query whose results are on screen, or null when none are. */
	let shown: string | null = null;
	/** Query waiting for the typing delay or for its response. */
	let requested: string | null = null;

	const adopt = (results: LandingResults) => {
		state = toLandingState(results);
		shown = results.queryError ? null : results.query;
	};
	adopt(initial);

	const update = (patch: Partial<LandingState>) => {
		state = { ...state, ...patch };
		onChange(state);
	};

	const stop = () => {
		if (timer !== null) clearTimeout(timer);
		timer = null;
		controller?.abort();
		controller = null;
		generation++;
		requested = null;
	};

	const emptyResults = (query: string) => ({
		mode: query ? ('search' as const) : ('list' as const),
		query,
		cursor: null,
		pages: [],
		next_cursor: null,
		recent: [],
		sections: [],
		sectionCount: 0
	});

	const request = async (query: string) => {
		stop();
		requested = query;
		const current = generation;
		const active = new AbortController();
		controller = active;
		const tag = state.activeTag;
		update({ pending: true, queryError: null, canRetry: false });

		try {
			const params = new URLSearchParams();
			if (query) params.set('q', query);
			if (tag) params.set('tag', tag);
			let patch: Partial<LandingState>;

			if (query) {
				params.set('limit', String(KNOWLEDGE_LANDING_SEARCH_LIMIT));
				const body = await requestJson(`/api/v1/knowledge?${params}`, active.signal);
				if (!Array.isArray(body.sections)) throw new LandingRequestError(null);
				const sections = body.sections.map(toKnowledgeSearchRow);
				patch = { sections, sectionCount: sections.length };
			} else {
				const suffix = params.size > 0 ? `?${params}` : '';
				const body = await requestJson(`/knowledge/_browse${suffix}`, active.signal);
				if (!Array.isArray(body.pages)) throw new LandingRequestError(null);
				const browse = body as unknown as KnowledgeBrowseResult;
				patch = {
					pages: browse.pages,
					next_cursor: browse.next_cursor ?? null,
					recent: browse.recent ?? []
				};
			}

			if (current !== generation) return;
			requested = null;
			shown = query;
			update({ ...emptyResults(query), ...patch, pending: false });
			onUrl(buildKnowledgeHref({ q: query, tag }));
		} catch (err) {
			if (current !== generation) return;
			requested = null;
			shown = null;
			update({
				...emptyResults(query),
				pending: false,
				canRetry: true,
				queryError: failureMessage(err instanceof LandingRequestError ? err.status : null)
			});
		}
	};

	const settle = (query: string): boolean => {
		if (query === requested) return true;
		if (query === shown) {
			// Typing returned to the results already on screen.
			stop();
			if (state.pending) update({ pending: false });
			return true;
		}
		if (query.length > 0 && query.length < KNOWLEDGE_QUERY_MIN_LENGTH) {
			stop();
			shown = null;
			update({
				...emptyResults(query),
				pending: false,
				canRetry: false,
				queryError: `Search query must be at least ${KNOWLEDGE_QUERY_MIN_LENGTH} characters.`
			});
			return true;
		}
		return false;
	};

	return {
		input(value) {
			const query = value.trim();
			if (settle(query)) return;
			if (!query) {
				void request('');
				return;
			}
			stop();
			requested = query;
			if (state.pending) update({ pending: false });
			timer = setTimeout(() => void request(query), debounceMs);
		},
		run(value) {
			const query = value.trim();
			if (!settle(query)) void request(query);
		},
		retry() {
			void request(state.query);
		},
		cancel() {
			stop();
			if (state.pending) update({ pending: false });
		},
		sync(results) {
			stop();
			adopt(results);
			onChange(state);
		}
	};
}
