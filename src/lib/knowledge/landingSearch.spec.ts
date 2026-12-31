import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	buildKnowledgeHref,
	createLandingSearch,
	type LandingResults,
	type LandingState
} from './landingSearch';

interface PendingRequest {
	url: string;
	signal: AbortSignal;
	respond: (body: unknown, status?: number) => Promise<void>;
	fail: (error: Error) => Promise<void>;
}

const row = (id: string) => ({
	id,
	title: id,
	path: `/knowledge/${id}`,
	tags: [],
	updated_at: '2026-12-30T12:00:00.000000Z',
	excerpt: null
});
const section = (id: string) => ({
	citation_id: id,
	title: id,
	heading: null,
	content: `About ${id}.`,
	updated: '2026-12-30T12:00:00.000000Z',
	path: `/knowledge/${id}#kb-1`
});

function results(patch: Partial<LandingResults> = {}): LandingResults {
	return {
		mode: 'list',
		query: '',
		activeTag: null,
		cursor: null,
		pages: [row('first')],
		next_cursor: null,
		recent: [],
		sections: [],
		sectionCount: 0,
		queryError: null,
		...patch
	};
}

let requests: PendingRequest[];
let state: LandingState;
let urls: string[];

function start(initial = results()) {
	urls = [];
	return createLandingSearch(initial, {
		onChange: (next) => (state = next),
		onUrl: (url) => urls.push(url)
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	requests = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			return new Promise<Response>((resolve, reject) => {
				const settle = () => vi.advanceTimersByTimeAsync(0).then(() => undefined);
				requests.push({
					url,
					signal: init.signal as AbortSignal,
					respond: (body, status = 200) => {
						resolve(
							new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
						);
						return settle();
					},
					fail: (error) => {
						reject(error);
						return settle();
					}
				});
			});
		})
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('buildKnowledgeHref', () => {
	it('includes only the parts that are set', () => {
		expect(buildKnowledgeHref({})).toBe('/knowledge');
		expect(buildKnowledgeHref({ q: 'a b', tag: 'x', cursor: null })).toBe('/knowledge?q=a+b&tag=x');
	});
});

describe('createLandingSearch', () => {
	it('waits for typing to pause, then sends one request and updates the URL', async () => {
		const search = start(results({ activeTag: 'aetna', cursor: 'page-2' }));
		search.input('ap');
		vi.advanceTimersByTime(200);
		search.input('appeal');
		vi.advanceTimersByTime(299);
		expect(requests).toHaveLength(0);
		vi.advanceTimersByTime(1);
		expect(requests.map(({ url }) => url)).toEqual([
			'/api/v1/knowledge?q=appeal&tag=aetna&limit=20'
		]);
		expect(state.pending).toBe(true);

		await requests[0].respond({ sections: [section('a')], count: 1 });
		expect(state).toMatchObject({ mode: 'search', sectionCount: 1, cursor: null, pending: false });
		expect(state.sections[0].excerpt).toBe('About a.');
		expect(urls).toEqual(['/knowledge?q=appeal&tag=aetna']);
	});

	it('ignores repeated and blank input that changes nothing', async () => {
		const search = start();
		search.input('   ');
		search.input('appeal');
		vi.advanceTimersByTime(300);
		search.input('appeal ');
		vi.advanceTimersByTime(300);
		expect(requests).toHaveLength(1);
		await requests[0].respond({ sections: [] });
		search.input(' appeal');
		vi.advanceTimersByTime(300);
		expect(requests).toHaveLength(1);
	});

	it('never lets an older response replace newer results, errors, or the URL', async () => {
		const search = start();
		search.input('first');
		vi.advanceTimersByTime(300);
		search.input('second');
		expect(requests[0].signal.aborted).toBe(true);
		vi.advanceTimersByTime(300);
		await requests[1].respond({ sections: [section('new')] });
		await requests[0].respond({ sections: [section('old')] });
		expect(state.sections.map(({ title }) => title)).toEqual(['new']);
		expect(urls).toEqual(['/knowledge?q=second']);
	});

	it('returns to results already on screen without a new request', async () => {
		const search = start();
		search.input('appeal');
		vi.advanceTimersByTime(300);
		await requests[0].respond({ sections: [section('a')] });
		search.input('appeals');
		vi.advanceTimersByTime(300);
		search.input('appeal');
		vi.advanceTimersByTime(300);
		expect(requests).toHaveLength(2);
		expect(requests[1].signal.aborted).toBe(true);
		expect(state).toMatchObject({ pending: false, query: 'appeal', sectionCount: 1 });
	});

	it('clears stale hits for one character without a request', async () => {
		const search = start(
			results({ mode: 'search', query: 'appeal', pages: [], sections: [], sectionCount: 3 })
		);
		search.input('a');
		vi.advanceTimersByTime(300);
		expect(requests).toHaveLength(0);
		expect(state).toMatchObject({ sectionCount: 0, canRetry: false });
		expect(state.queryError).toContain('at least 2 characters');
	});

	it('restores the browse list immediately when a search is cleared', async () => {
		const search = start(results({ mode: 'search', query: 'appeal', activeTag: 'aetna' }));
		search.input('');
		expect(requests.map(({ url }) => url)).toEqual(['/knowledge/_browse?tag=aetna']);
		await requests[0].respond({ pages: [row('b')], next_cursor: 'n', recent: [row('r')] });
		expect(state).toMatchObject({ mode: 'list', query: '', next_cursor: 'n' });
		expect(state.recent).toHaveLength(1);
		expect(urls).toEqual(['/knowledge?tag=aetna']);
	});

	it.each([
		['a network failure', (r: PendingRequest) => r.fail(new TypeError('offline')), 'connection'],
		['a non-JSON response', (r: PendingRequest) => r.respond('<html>'), 'connection'],
		['an unexpected shape', (r: PendingRequest) => r.respond({ nope: 1 }), 'connection'],
		['an expired session', (r: PendingRequest) => r.respond({}, 401), 'session'],
		['a rejected query', (r: PendingRequest) => r.respond({ error: 'raw' }, 400), 'Check it']
	])('reports %s safely and can retry the same query', async (_name, settle, message) => {
		const search = start();
		search.input('appeal');
		vi.advanceTimersByTime(300);
		await settle(requests[0]);
		expect(state).toMatchObject({ canRetry: true, pending: false, query: 'appeal' });
		expect(state.queryError).toContain(message);
		expect(state.queryError).not.toContain('raw');
		expect(urls).toEqual([]);

		search.retry();
		await requests[1].respond({ sections: [section('a')] });
		expect(state).toMatchObject({ queryError: null, canRetry: false, sectionCount: 1 });
	});

	it('drops pending work on navigation and adopts the new page data', async () => {
		const search = start();
		search.input('appeal');
		vi.advanceTimersByTime(300);
		search.sync(results({ activeTag: 'aetna', pages: [row('tagged')] }));
		await requests[0].respond({ sections: [section('late')] });
		expect(state).toMatchObject({ mode: 'list', activeTag: 'aetna', pending: false });
		expect(urls).toEqual([]);

		search.input('waiting');
		search.cancel();
		vi.advanceTimersByTime(300);
		expect(requests).toHaveLength(1);
	});

	it('runs a query from history without the typing delay', () => {
		start().run('appeal');
		expect(requests).toHaveLength(1);
	});
});
