import { describe, it, expect, vi, beforeEach } from 'vitest';
import { error as kitError, type RequestEvent } from '@sveltejs/kit';
import type { PostgrestError } from '@supabase/supabase-js';

vi.mock('$lib/server/audit', () => ({
	logAudit: vi.fn()
}));

vi.mock('$lib/server/appEvents', () => ({
	logAppEvent: vi.fn()
}));

import { logAudit } from '$lib/server/audit';
import {
	KnowledgeServiceError,
	formatCanonicalUtcToken,
	mapKnowledgeRpcError,
	type KnowledgeDbClient
} from '$lib/server/db/knowledge';
import {
	canManageKnowledge,
	canWriteKnowledge,
	createKnowledgePage,
	deleteKnowledgePage,
	getKnowledgeAttribution,
	getKnowledgePage,
	getKnowledgeRecoveryPage,
	getKnowledgeRevision,
	getKnowledgeRevisionActors,
	getKnowledgeRevisionMetadata,
	listDeletedKnowledgePages,
	listKnowledgeHistory,
	listKnowledgePages,
	replaceKnowledgePage,
	resolveKnowledgeTitles,
	restoreKnowledgeRevision,
	runKnowledgeMutation,
	searchKnowledge,
	suggestKnowledge
} from './service';
import {
	assertJsonContentType,
	assertMatchingOriginIfSupplied,
	knowledgeErrorResponse,
	readBoundedJsonBody
} from './http';
import {
	AUDIT_WRITE_FAILED_HINT,
	getHealthCounters,
	resetAuditHealthForTest
} from '$lib/server/auditHealth';

function createMockSupabase(options: {
	permissions?: string[];
	rpcHandlers?: Record<string, (args: Record<string, unknown>) => unknown>;
	revisionRow?: Record<string, unknown> | null;
	revisionRows?: Record<string, unknown>[];
	pageRows?: Record<string, unknown>[];
	pageListError?: unknown;
	pageListStatus?: number;
	sectionRows?: Record<string, unknown>[];
	sectionError?: unknown;
	aliasRow?: Record<string, unknown> | null;
	onQuery?: (table: string, method: string, args: unknown[]) => void;
}) {
	const permissions = options.permissions ?? [];
	/** Chainable read that reports each call, for asserting projections and limits. */
	const recordedChain = (table: string, result: unknown) => {
		const chain: Record<string, unknown> = {};
		for (const method of ['select', 'eq', 'in', 'order']) {
			chain[method] = (...args: unknown[]) => {
				options.onQuery?.(table, method, args);
				return chain;
			};
		}
		for (const method of ['limit', 'maybeSingle']) {
			chain[method] = async (...args: unknown[]) => {
				options.onQuery?.(table, method, args);
				return result;
			};
		}
		return chain;
	};
	const rpcMock = vi.fn(async (fn: string, args: Record<string, unknown>) => {
		const handler = options.rpcHandlers?.[fn];
		if (!handler) return { data: null, error: null, status: 200 };
		return handler(args);
	});

	const fromMock = vi.fn((table: string) => {
		if (table === 'user_role_assignments') {
			return {
				select: () => ({
					eq: () => ({
						is: async () => ({ data: permissions.length > 0 ? [{ role_id: 1 }] : [], error: null })
					})
				})
			};
		}
		if (table === 'role_permissions') {
			return {
				select: () => ({
					in: (_col: string, _vals: unknown[]) => ({
						in: async (_col2: string, requested: string[]) => ({
							data: permissions
								.filter((key) => requested.includes(key))
								.map((permission_key) => ({ permission_key })),
							error: null
						})
					})
				})
			};
		}
		if (table === 'permission_catalog') {
			return {
				select: () => ({
					in: (_col: string, requested: string[]) => ({
						eq: () => ({
							is: async () => ({
								data: requested.map((key) => ({ key })),
								error: null
							})
						})
					})
				})
			};
		}
		if (table === 'knowledge_pages') {
			const chain = {
				is: () => chain,
				not: () => chain,
				contains: () => chain,
				or: () => chain,
				order: () => chain,
				limit: async () => {
					if (options.pageListError instanceof Error) {
						throw options.pageListError;
					}
					if (options.pageListError) {
						return {
							data: null,
							error: options.pageListError,
							status: options.pageListStatus ?? 500
						};
					}
					return { data: options.pageRows ?? [], error: null, status: 200 };
				}
			};
			return { select: () => chain };
		}
		if (table === 'knowledge_revisions') {
			const revChain = {
				eq: () => revChain,
				lt: () => revChain,
				order: () => revChain,
				limit: async () => ({ data: options.revisionRows ?? [], error: null, status: 200 }),
				maybeSingle: async () => ({ data: options.revisionRow ?? null, error: null, status: 200 })
			};
			return { select: () => revChain };
		}
		if (table === 'knowledge_sections') {
			return recordedChain(table, {
				data: options.sectionError ? null : (options.sectionRows ?? []),
				error: options.sectionError ?? null,
				status: options.sectionError ? 500 : 200
			});
		}
		if (table === 'knowledge_aliases') {
			return recordedChain(table, { data: options.aliasRow ?? null, error: null, status: 200 });
		}
		return {
			select: () => ({})
		};
	});

	return {
		from: fromMock,
		rpc: rpcMock
	} as unknown as KnowledgeDbClient & { rpc: typeof rpcMock; from: typeof fromMock };
}

function createMockEvent(
	options: { userId?: string | null } & Parameters<typeof createMockSupabase>[0]
) {
	const supabase = createMockSupabase(options);
	const userId =
		options.userId === undefined ? '11111111-1111-4111-8111-111111111111' : options.userId;
	return {
		locals: {
			supabase,
			getUser: vi.fn(async () => (userId ? { id: userId } : null)),
			session: null,
			requestId: '22222222-2222-4222-8222-222222222222',
			clientIp: '192.168.1.25'
		}
	} as unknown as RequestEvent;
}

describe('mapKnowledgeRpcError', () => {
	beforeEach(() => {
		resetAuditHealthForTest();
	});

	it('maps audit_write_failed and increments audit health counter', () => {
		const err = mapKnowledgeRpcError({
			name: 'PostgrestError',
			code: 'P0001',
			message: 'audit trigger blocked',
			details: '',
			hint: AUDIT_WRITE_FAILED_HINT
		} as PostgrestError);
		expect(err.status).toBe(500);
		expect(err.code).toBe('audit_write_failed');
		expect(getHealthCounters().auditWriteFailures).toBe(1);
	});

	it('maps title_reserved with generic message and version_conflict with token and canonical path', () => {
		const titleErr = mapKnowledgeRpcError({
			name: 'PostgrestError',
			code: 'P0001',
			message: 'reserved',
			details: JSON.stringify({ code: 'title_reserved' }),
			hint: 'conflict'
		} as PostgrestError);
		expect(titleErr.status).toBe(409);
		expect(titleErr.code).toBe('title_reserved');
		expect(titleErr.message).toBe(
			'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
		);

		const versionErr = mapKnowledgeRpcError({
			name: 'PostgrestError',
			code: 'P0001',
			message: 'stale',
			details: JSON.stringify({
				code: 'version_conflict',
				current_updated_at: '2026-12-30T15:00:00.123456Z',
				canonical_path: '/knowledge/aetna-appeals'
			}),
			hint: 'conflict'
		} as PostgrestError);
		expect(versionErr.status).toBe(409);
		expect(versionErr.code).toBe('version_conflict');
		expect(versionErr.current_updated_at).toBe('2026-12-30T15:00:00.123456Z');
		expect(versionErr.canonical_path).toBe('/knowledge/aetna-appeals');
	});

	it('maps confirmed lock_timeout, statement_timeout, and deadlock 40P01 to retryable 503 without ambiguousCommit', () => {
		for (const code of ['55P03', '57014']) {
			const mapped = mapKnowledgeRpcError({
				name: 'PostgrestError',
				code,
				message: 'canceling statement due to timeout',
				details: '',
				hint: ''
			} as PostgrestError);
			expect(mapped.status).toBe(503);
			expect(mapped.code).toBe('database_timeout');
			expect(mapped.ambiguousCommit).toBeUndefined();
		}

		const deadlock = mapKnowledgeRpcError({
			name: 'PostgrestError',
			code: '40P01',
			message: 'deadlock detected',
			details: '',
			hint: ''
		} as PostgrestError);
		expect(deadlock.status).toBe(503);
		expect(deadlock.code).toBe('service_unavailable');
		expect(deadlock.ambiguousCommit).toBeUndefined();
	});

	it('guards missing code on non-JSON gateway responses, marks 5xx writes as write_status_unknown, and maps read failures to 503', () => {
		const writeGateway = mapKnowledgeRpcError(
			{ message: '<html>502 Bad Gateway</html>' },
			{ httpStatus: 502, isWrite: true }
		);
		expect(writeGateway.status).toBe(503);
		expect(writeGateway.code).toBe('write_status_unknown');
		expect(writeGateway.ambiguousCommit).toBe(true);

		const readGateway = mapKnowledgeRpcError(
			{ message: '<html>504 Gateway Timeout</html>' },
			{ httpStatus: 504, isWrite: false }
		);
		expect(readGateway.status).toBe(503);
		expect(readGateway.code).toBe('service_unavailable');
		expect(readGateway.ambiguousCommit).toBeUndefined();

		const readFetchError = mapKnowledgeRpcError(
			{ message: 'TypeError: fetch failed', code: '' },
			{ httpStatus: 0, isWrite: false }
		);
		expect(readFetchError.status).toBe(503);
		expect(readFetchError.code).toBe('service_unavailable');
	});
});

describe('formatCanonicalUtcToken', () => {
	it('normalizes PostgREST timestamptz strings into canonical microsecond Z tokens', () => {
		expect(formatCanonicalUtcToken('2026-12-30T15:00:00.123456+00:00')).toBe(
			'2026-12-30T15:00:00.123456Z'
		);
		expect(formatCanonicalUtcToken('2026-12-30T15:00:00.12+00:00')).toBe(
			'2026-12-30T15:00:00.120000Z'
		);
		expect(formatCanonicalUtcToken('2026-12-30T15:00:00+00:00')).toBe(
			'2026-12-30T15:00:00.000000Z'
		);
		expect(formatCanonicalUtcToken('2026-12-30T07:00:00.000005-08:00')).toBe(
			'2026-12-30T15:00:00.000005Z'
		);
		expect(formatCanonicalUtcToken('2026-12-30T15:00:00.123456Z')).toBe(
			'2026-12-30T15:00:00.123456Z'
		);
	});
});

describe('knowledge service authorization, auditing, and mutations', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('blocks AI search and AI writes when permissions come only from break_glass.admin', async () => {
		const event = createMockEvent({ permissions: ['break_glass.admin'] });
		await expect(
			searchKnowledge({ event, source: 'ai' }, { q: 'Aetna appeals' })
		).rejects.toMatchObject({ status: 403, code: 'forbidden' });

		await expect(
			createKnowledgePage(
				{ event, source: 'ai' },
				{ title: 'Aetna Appeals', body_markdown: '# Aetna\n\nBody.', tags: [] }
			)
		).rejects.toMatchObject({ status: 403, code: 'forbidden' });
	});

	it('allows human create with break_glass.admin and binds verified actor from event.locals.getUser()', async () => {
		const event = createMockEvent({ permissions: ['break_glass.admin'] });
		const serviceClient = createMockSupabase({
			rpcHandlers: {
				create_knowledge_page: (args) => ({
					data: {
						replayed: false,
						operation: 'create',
						page_id: '33333333-3333-4333-8333-333333333333',
						revision_id: '44444444-4444-4444-8444-444444444444',
						revision_no: 1,
						title: args.p_title,
						slug: 'aetna-appeals',
						path: '/knowledge/aetna-appeals',
						tags: args.p_tags,
						created_at: '2026-12-30T15:00:00.000001Z',
						updated_at: '2026-12-30T15:00:00.000001Z'
					},
					error: null
				})
			}
		});

		const result = await createKnowledgePage(
			{ event, source: 'ui', serviceClient },
			{
				title: 'Aetna Appeals',
				body_markdown: '# Aetna\n\nSubmit within 180 days.',
				tags: ['Aetna']
			}
		);

		expect(result.slug).toBe('aetna-appeals');
		expect(serviceClient.rpc).toHaveBeenCalledWith(
			'create_knowledge_page',
			expect.objectContaining({
				p_actor_id: '11111111-1111-4111-8111-111111111111',
				p_source: 'ui',
				p_request_id: '22222222-2222-4222-8222-222222222222',
				p_ip_address: '192.168.1.25'
			})
		);
	});

	it('requires explicit knowledge.manage for recovery and requires no knowledge.write grant', async () => {
		const bgOnly = createMockEvent({ permissions: ['break_glass.admin'] });
		expect(await canManageKnowledge({ event: bgOnly, source: 'ui' })).toBe(false);

		const manageWithBg = createMockEvent({
			permissions: ['knowledge.manage', 'break_glass.admin']
		});
		expect(await canManageKnowledge({ event: manageWithBg, source: 'ui' })).toBe(true);

		const manageNoWrite = createMockEvent({
			permissions: ['knowledge.manage', 'knowledge.read', 'admin.read']
		});
		expect(await canManageKnowledge({ event: manageNoWrite, source: 'ui' })).toBe(true);

		const serviceClient = createMockSupabase({
			rpcHandlers: {
				delete_knowledge_page: () => ({
					data: {
						replayed: false,
						operation: 'delete',
						page_id: '33333333-3333-4333-8333-333333333333',
						revision_id: '55555555-5555-4555-8555-555555555555',
						revision_no: 2,
						title: 'Aetna Appeals',
						slug: 'aetna-appeals',
						path: '/knowledge/aetna-appeals',
						tags: [],
						created_at: '2026-12-30T15:00:00.000001Z',
						updated_at: '2026-12-30T15:00:01.000001Z'
					},
					error: null
				})
			}
		});

		const deleted = await deleteKnowledgePage(
			{ event: manageNoWrite, source: 'ui', serviceClient },
			'aetna-appeals',
			{ expected_updated_at: '2026-12-30T15:00:00.000001Z' }
		);
		expect(deleted.operation).toBe('delete');
	});

	describe('staff list enrichment, attribution, and recovery pre-checks', () => {
		const PAGE_ID = '33333333-3333-4333-8333-333333333333';
		const REVISION_ID = '44444444-4444-4444-8444-444444444444';
		const listRow = (id: string, title: string) => ({
			id,
			title,
			slug: title.toLowerCase(),
			tags: [],
			created_at: '2026-12-30T15:00:00+00:00',
			updated_at: '2026-12-30T15:00:00+00:00'
		});

		it('leaves the list shape unchanged unless enrichment is requested', async () => {
			const queried: string[] = [];
			const event = createMockEvent({
				permissions: ['knowledge.read'],
				pageRows: [listRow(PAGE_ID, 'Appeals')],
				onQuery: (table) => queried.push(table)
			});
			const result = await listKnowledgePages({ event, source: 'api' });
			expect(Object.keys(result).sort()).toEqual(['next_cursor', 'pages']);
			expect(queried).toEqual([]);
		});

		it('adds bounded excerpts and Recent with a single list audit', async () => {
			const queries: [string, string, unknown[]][] = [];
			const event = createMockEvent({
				permissions: ['knowledge.read'],
				pageRows: [listRow(PAGE_ID, 'Appeals')],
				sectionRows: [
					{ page_id: PAGE_ID, ordinal: 0, knowledge_excerpt_source: '## Heading only' },
					{ page_id: PAGE_ID, ordinal: 1, knowledge_excerpt_source: 'File within **180** days.' }
				],
				onQuery: (...call) => queries.push(call)
			});

			const result = await listKnowledgePages(
				{ event, source: 'ui' },
				{},
				{ excerpts: true, recent: true }
			);

			expect(result.excerpts?.get(PAGE_ID)).toBe('File within 180 days.');
			expect(result.recent).toHaveLength(1);
			const columns = queries.find(([, method]) => method === 'select')?.[2][0];
			expect(columns).toBe('page_id, ordinal, knowledge_excerpt_source');
			expect(queries).toContainEqual(['knowledge_sections', 'in', ['page_id', [PAGE_ID]]]);
			expect(queries).toContainEqual(['knowledge_sections', 'in', ['ordinal', [0, 1]]]);
			expect(queries).toContainEqual(['knowledge_sections', 'limit', [60]]);
			expect(logAudit).toHaveBeenCalledTimes(1);
			expect(vi.mocked(logAudit).mock.calls[0][1]).toBe('list');
		});

		it('omits Recent on filtered lists and keeps the list when excerpts fail', async () => {
			const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
			const event = createMockEvent({
				permissions: ['knowledge.read'],
				pageRows: [listRow(PAGE_ID, 'Appeals')],
				sectionError: { code: '42883', message: 'missing function' }
			});
			const result = await listKnowledgePages(
				{ event, source: 'ui' },
				{ tag: 'aetna' },
				{ excerpts: true, recent: true }
			);
			expect(result.recent).toBeUndefined();
			expect(result.pages).toHaveLength(1);
			expect(result.excerpts?.size).toBe(0);
			expect(consoleError).toHaveBeenCalledTimes(1);
			consoleError.mockRestore();
		});

		it('returns display labels without an audit and falls back when they are unavailable', async () => {
			const page = { id: PAGE_ID, created_by: 'user-a', updated_by: 'user-b' };
			const event = createMockEvent({
				permissions: ['knowledge.read'],
				rpcHandlers: {
					get_knowledge_actor_usernames: () => ({
						data: { author_username: 'ana', editor_username: null, revision_usernames: {} },
						error: null,
						status: 200
					})
				}
			});
			expect(await getKnowledgeAttribution({ event, source: 'ui' }, page)).toEqual({
				author: 'ana',
				editor: null,
				editorDiffers: true
			});

			const failing = createMockEvent({
				permissions: ['knowledge.read'],
				rpcHandlers: {
					get_knowledge_actor_usernames: () => ({
						data: null,
						error: { code: 'P0002', message: 'missing' },
						status: 404
					})
				}
			});
			expect(
				await getKnowledgeAttribution(
					{ event: failing, source: 'ui' },
					{ ...page, updated_by: 'user-a' }
				)
			).toEqual({ author: null, editor: null, editorDiffers: false });
			expect(logAudit).not.toHaveBeenCalled();
		});

		it('requires both read and write to offer editing', async () => {
			const can = (permissions: string[]) =>
				canWriteKnowledge({ event: createMockEvent({ permissions }), source: 'ui' });
			expect(await can(['knowledge.read', 'knowledge.write'])).toBe(true);
			expect(await can(['knowledge.read'])).toBe(false);
			expect(await can(['knowledge.write'])).toBe(false);
		});

		it('reads only recovery state, requires recovery access, and records no view audit', async () => {
			const queries: [string, string, unknown[]][] = [];
			const permissions = ['knowledge.manage', 'knowledge.read', 'admin.read'];
			const event = createMockEvent({
				permissions,
				aliasRow: {
					knowledge_pages: {
						id: PAGE_ID,
						title: 'Appeals',
						slug: 'appeals',
						updated_at: '2026-12-30T15:00:00.5+00:00',
						deleted_at: null
					}
				},
				revisionRow: {
					id: REVISION_ID,
					recorded_at: '2026-12-30T14:00:00+00:00',
					is_deleted: false
				},
				rpcHandlers: {
					get_knowledge_actor_usernames: () => ({
						data: {
							author_username: null,
							editor_username: null,
							revision_usernames: { [REVISION_ID]: 'ana' }
						},
						error: null,
						status: 200
					})
				},
				onQuery: (...call) => queries.push(call)
			});
			const reader = { event, source: 'ui' as const };

			expect(await getKnowledgeRecoveryPage(reader, 'old-appeals')).toEqual({
				id: PAGE_ID,
				title: 'Appeals',
				path: '/knowledge/appeals',
				updated_at: '2026-12-30T15:00:00.500000Z',
				deleted_at: null
			});
			const columns = queries.find(([, method]) => method === 'select')?.[2][0];
			expect(columns).not.toContain('body_markdown');
			expect(columns).not.toContain('_by');

			expect(await getKnowledgeRevisionMetadata(reader, PAGE_ID, REVISION_ID)).toEqual({
				id: REVISION_ID,
				recorded_at: '2026-12-30T14:00:00.000000Z',
				is_deleted: false
			});
			const actors = await getKnowledgeRevisionActors(reader, PAGE_ID, [REVISION_ID]);
			expect(actors.get(REVISION_ID)).toBe('ana');
			expect(logAudit).not.toHaveBeenCalled();

			const editor = {
				event: createMockEvent({ permissions: ['knowledge.read', 'knowledge.write'] }),
				source: 'ui' as const
			};
			await expect(getKnowledgeRecoveryPage(editor, 'appeals')).rejects.toMatchObject({
				status: 403
			});
			await expect(
				getKnowledgeRevisionMetadata(editor, PAGE_ID, REVISION_ID)
			).rejects.toMatchObject({ status: 403 });
			await expect(
				getKnowledgeRevisionActors(editor, PAGE_ID, [REVISION_ID])
			).rejects.toMatchObject({ status: 403 });
		});
	});

	it('refuses create and replace for a read-only user without dispatching any RPC', async () => {
		const readOnlyEvent = createMockEvent({ permissions: ['knowledge.read'] });
		const serviceClient = createMockSupabase({});

		await expect(
			createKnowledgePage(
				{ event: readOnlyEvent, source: 'ui', serviceClient },
				{ title: 'Read Only Attempt', body_markdown: 'Body.', tags: [] }
			)
		).rejects.toMatchObject({ status: 403 });
		expect(serviceClient.rpc).not.toHaveBeenCalled();

		await expect(
			replaceKnowledgePage(
				{ event: readOnlyEvent, source: 'api', serviceClient },
				'aetna-appeals',
				{
					title: 'Read Only Replace',
					body_markdown: 'Body.',
					tags: [],
					expected_updated_at: '2026-12-30T15:00:00.000001Z'
				}
			)
		).rejects.toMatchObject({ status: 403 });
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('rejects delete and restore when caller lacks explicit knowledge.manage without dispatching any RPC', async () => {
		const writerAndAdmin = createMockEvent({
			permissions: ['knowledge.read', 'knowledge.write', 'admin.read']
		});
		const breakGlassOnly = createMockEvent({
			permissions: ['break_glass.admin']
		});
		const serviceClient = createMockSupabase({});
		const pageId = '33333333-3333-4333-8333-333333333333';
		const revId = '44444444-4444-4444-8444-444444444444';

		for (const event of [writerAndAdmin, breakGlassOnly]) {
			await expect(
				deleteKnowledgePage({ event, source: 'ui', serviceClient }, 'aetna-appeals', {
					expected_updated_at: '2026-12-30T15:00:00.000001Z'
				})
			).rejects.toMatchObject({ status: 403, code: 'forbidden' });

			await expect(
				restoreKnowledgeRevision({ event, source: 'ui', serviceClient }, pageId, revId, {
					expected_updated_at: '2026-12-30T15:00:00.000001Z'
				})
			).rejects.toMatchObject({ status: 403, code: 'forbidden' });
		}

		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('rejects PHI content before dispatching to RPC and returns safe rule codes', async () => {
		const event = createMockEvent({ permissions: ['knowledge.read', 'knowledge.write'] });
		const serviceClient = createMockSupabase({});

		await expect(
			createKnowledgePage(
				{ event, source: 'api', serviceClient },
				{ title: 'Note', body_markdown: 'Patient SSN 123-45-6789', tags: [] }
			)
		).rejects.toMatchObject({
			status: 400,
			code: 'phi_lint_failed',
			fields: [{ field: 'body_markdown', code: 'ssn' }]
		});
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('rejects restoring a delete snapshot before calling the restore RPC', async () => {
		const event = createMockEvent({
			permissions: ['knowledge.manage', 'knowledge.read', 'admin.read'],
			revisionRow: {
				id: '44444444-4444-4444-8444-444444444444',
				page_id: '33333333-3333-4333-8333-333333333333',
				revision_no: 2,
				operation: 'delete',
				source: 'ui',
				actor_ref: '11111111-1111-4111-8111-111111111111',
				request_id: '22222222-2222-4222-8222-222222222222',
				operation_id: '66666666-6666-4666-8666-666666666666',
				recorded_at: '2026-12-30T15:00:01.000001Z',
				title: 'Aetna Appeals',
				slug: 'aetna-appeals',
				body_markdown: '# Aetna\n\nBody.',
				tags: [],
				is_deleted: true,
				section_manifest: [],
				restored_from_revision_id: null
			}
		});
		const serviceClient = createMockSupabase({});

		await expect(
			restoreKnowledgeRevision(
				{ event, source: 'ui', serviceClient },
				'33333333-3333-4333-8333-333333333333',
				'44444444-4444-4444-8444-444444444444',
				{ expected_updated_at: '2026-12-30T15:00:01.000001Z' }
			)
		).rejects.toMatchObject({ status: 400, code: 'validation_error' });
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('audits search/view reads but excludes suggestKnowledge and resolveKnowledgeTitles from audit logging', async () => {
		const event = createMockEvent({
			permissions: ['knowledge.read'],
			rpcHandlers: {
				suggest_knowledge_titles: () => ({
					data: [
						{ page_id: '33333333-3333-4333-8333-333333333333', title: 'Aetna', slug: 'aetna' }
					],
					error: null
				}),
				resolve_knowledge_titles: () => ({
					data: [
						{
							title_key: 'aetna',
							page_id: '33333333-3333-4333-8333-333333333333',
							title: 'Aetna',
							slug: 'aetna'
						}
					],
					error: null
				}),
				get_knowledge_page_by_slug: () => ({
					data: {
						id: '33333333-3333-4333-8333-333333333333',
						title: 'Aetna',
						title_key: 'aetna',
						slug: 'aetna',
						body_markdown: '# Aetna\n\nBody.',
						tags: [],
						created_at: '2026-12-30T15:00:00.000001Z',
						updated_at: '2026-12-30T15:00:00.000001Z',
						created_by: '11111111-1111-4111-8111-111111111111',
						updated_by: '11111111-1111-4111-8111-111111111111',
						deleted_at: null,
						deleted_by: null,
						is_historical_slug: false,
						sections: []
					},
					error: null
				})
			}
		});

		await suggestKnowledge({ event, source: 'api' }, { kind: 'title', prefix: 'aet' });
		await resolveKnowledgeTitles({ event, source: 'ui' }, ['Aetna']);
		expect(logAudit).not.toHaveBeenCalled();

		await getKnowledgePage({ event, source: 'api', endpoint: '/api/v1/knowledge/[slug]' }, 'aetna');
		expect(logAudit).toHaveBeenCalledTimes(1);
		expect(logAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: '11111111-1111-4111-8111-111111111111' }),
			'view',
			'knowledge_page',
			'33333333-3333-4333-8333-333333333333',
			{ source: 'api', endpoint: '/api/v1/knowledge/[slug]' }
		);
	});

	it('marks transport errors during write RPC dispatch as ambiguousCommit 503', async () => {
		const event = createMockEvent({ permissions: ['knowledge.read', 'knowledge.write'] });
		const serviceClient = createMockSupabase({
			rpcHandlers: {
				create_knowledge_page: () => {
					throw new TypeError('fetch failed');
				}
			}
		});

		await expect(
			runKnowledgeMutation(event, 'create', {
				operation: 'create',
				source: 'ui',
				serviceClient,
				title: 'Test',
				titleKey: 'test',
				slugBase: 'test',
				bodyMarkdown: 'Body',
				tags: [],
				sections: [
					{
						id: '77777777-7777-4777-8777-777777777777',
						ordinal: 0,
						heading: null,
						content_markdown: 'Body',
						title_search_text: 'test',
						heading_search_text: '',
						tag_search_text: '',
						body_search_text: 'body'
					}
				]
			})
		).rejects.toMatchObject({
			status: 503,
			code: 'write_status_unknown',
			ambiguousCommit: true
		});
	});

	it('maps code-less 502 write responses to write_status_unknown and read fetch/502 errors to 503 service_unavailable', async () => {
		const event = createMockEvent({
			permissions: ['knowledge.read', 'knowledge.write'],
			pageListError: new TypeError('fetch failed')
		});

		await expect(listKnowledgePages({ event, source: 'api' })).rejects.toMatchObject({
			status: 503,
			code: 'service_unavailable'
		});

		const read502Event = createMockEvent({
			permissions: ['knowledge.read'],
			pageListError: { message: '<html>502 Bad Gateway</html>' },
			pageListStatus: 502
		});
		await expect(listKnowledgePages({ event: read502Event, source: 'api' })).rejects.toMatchObject({
			status: 503,
			code: 'service_unavailable'
		});

		const write502Client = createMockSupabase({
			rpcHandlers: {
				create_knowledge_page: () => ({
					data: null,
					error: { message: '<html>504 Gateway Timeout</html>' },
					status: 504
				})
			}
		});
		await expect(
			createKnowledgePage(
				{ event, source: 'ui', serviceClient: write502Client },
				{ title: 'Gateway Test', body_markdown: '# Gateway\n\nBody.', tags: [] }
			)
		).rejects.toMatchObject({
			status: 503,
			code: 'write_status_unknown',
			ambiguousCommit: true
		});
	});

	it('generates pageId and page-<pageId> slug base when creating a page with a non-ASCII title', async () => {
		const event = createMockEvent({ permissions: ['knowledge.read', 'knowledge.write'] });
		let capturedArgs: Record<string, unknown> | null = null;
		const serviceClient = createMockSupabase({
			rpcHandlers: {
				create_knowledge_page: (args) => {
					capturedArgs = args;
					return {
						data: {
							replayed: false,
							operation: 'create',
							page_id: args.p_page_id,
							revision_id: '44444444-4444-4444-8444-444444444444',
							revision_no: 1,
							title: args.p_title,
							slug: args.p_slug_base,
							path: `/knowledge/${String(args.p_slug_base)}`,
							tags: args.p_tags,
							created_at: '2026-12-30T15:00:00.000001Z',
							updated_at: '2026-12-30T15:00:00.000001Z'
						},
						error: null,
						status: 200
					};
				}
			}
		});

		const result = await createKnowledgePage(
			{ event, source: 'ui', serviceClient },
			{ title: '日本語ガイド', body_markdown: '# 日本語\n\n手順書。', tags: [] }
		);

		expect(capturedArgs).not.toBeNull();
		const pageId = String(capturedArgs!.p_page_id);
		expect(pageId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
		expect(capturedArgs!.p_slug_base).toBe(`page-${pageId}`);
		expect(result.slug).toBe(`page-${pageId}`);
	});

	it('returns canonical Z concurrency tokens from active list, deleted list, and revision history reads', async () => {
		const event = createMockEvent({
			permissions: ['knowledge.manage', 'knowledge.read', 'admin.read'],
			pageRows: [
				{
					id: '33333333-3333-4333-8333-333333333333',
					title: 'Aetna Appeals',
					title_key: 'aetna appeals',
					slug: 'aetna-appeals',
					tags: ['aetna'],
					created_at: '2026-12-30T15:00:00+00:00',
					updated_at: '2026-12-30T15:00:01.12+00:00',
					deleted_at: '2026-12-30T15:00:02.123456+00:00'
				}
			],
			revisionRows: [
				{
					id: '44444444-4444-4444-8444-444444444444',
					page_id: '33333333-3333-4333-8333-333333333333',
					revision_no: 1,
					operation: 'create',
					source: 'ui',
					actor_ref: '11111111-1111-4111-8111-111111111111',
					request_id: '22222222-2222-4222-8222-222222222222',
					operation_id: '66666666-6666-4666-8666-666666666666',
					recorded_at: '2026-12-30T15:00:01.5+00:00',
					title: 'Aetna Appeals',
					slug: 'aetna-appeals',
					tags: ['aetna'],
					is_deleted: false,
					restored_from_revision_id: null
				}
			],
			revisionRow: {
				id: '44444444-4444-4444-8444-444444444444',
				page_id: '33333333-3333-4333-8333-333333333333',
				revision_no: 1,
				operation: 'create',
				source: 'ui',
				actor_ref: '11111111-1111-4111-8111-111111111111',
				request_id: '22222222-2222-4222-8222-222222222222',
				operation_id: '66666666-6666-4666-8666-666666666666',
				recorded_at: '2026-12-30T15:00:01.5+00:00',
				title: 'Aetna Appeals',
				slug: 'aetna-appeals',
				body_markdown: '# Aetna\n\nBody.',
				tags: ['aetna'],
				is_deleted: false,
				section_manifest: [],
				restored_from_revision_id: null
			},
			rpcHandlers: {
				get_knowledge_page_by_slug: () => ({
					data: {
						id: '33333333-3333-4333-8333-333333333333',
						title: 'Aetna Appeals',
						title_key: 'aetna appeals',
						slug: 'aetna-appeals',
						body_markdown: '# Aetna\n\nBody.',
						tags: ['aetna'],
						created_at: '2026-12-30T15:00:00.000000Z',
						updated_at: '2026-12-30T15:00:01.120000Z',
						created_by: '11111111-1111-4111-8111-111111111111',
						updated_by: '11111111-1111-4111-8111-111111111111',
						deleted_at: null,
						deleted_by: null,
						is_historical_slug: false,
						sections: []
					},
					error: null,
					status: 200
				})
			}
		});

		const activeList = await listKnowledgePages({ event, source: 'api' });
		expect(activeList.pages[0].created_at).toBe('2026-12-30T15:00:00.000000Z');
		expect(activeList.pages[0].updated_at).toBe('2026-12-30T15:00:01.120000Z');

		const deletedList = await listDeletedKnowledgePages({ event, source: 'api' });
		expect(deletedList.pages[0].updated_at).toBe('2026-12-30T15:00:01.120000Z');
		expect(deletedList.pages[0].deleted_at).toBe('2026-12-30T15:00:02.123456Z');

		const history = await listKnowledgeHistory({ event, source: 'api' }, 'aetna-appeals');
		expect(history.revisions[0].recorded_at).toBe('2026-12-30T15:00:01.500000Z');

		const rev = await getKnowledgeRevision(
			{ event, source: 'api' },
			'33333333-3333-4333-8333-333333333333',
			'44444444-4444-4444-8444-444444444444'
		);
		expect(rev.recorded_at).toBe('2026-12-30T15:00:01.500000Z');
	});

	it('returns a null-prototype link map from resolveKnowledgeTitles so Object.prototype keys do not collide', async () => {
		const event = createMockEvent({
			permissions: ['knowledge.read'],
			rpcHandlers: {
				resolve_knowledge_titles: () => ({
					data: [
						{
							title_key: 'aetna',
							page_id: '33333333-3333-4333-8333-333333333333',
							title: 'Aetna',
							slug: 'aetna'
						}
					],
					error: null,
					status: 200
				})
			}
		});

		const linkMap = await resolveKnowledgeTitles({ event, source: 'ui' }, ['Aetna', 'constructor']);
		expect(Object.getPrototypeOf(linkMap)).toBeNull();
		expect(linkMap['aetna']?.slug).toBe('aetna');
		expect(linkMap['constructor']).toBeUndefined();
		expect(linkMap['toString']).toBeUndefined();

		const emptyMap = await resolveKnowledgeTitles({ event, source: 'ui' }, []);
		expect(Object.getPrototypeOf(emptyMap)).toBeNull();
		expect(emptyMap['constructor']).toBeUndefined();
	});
});

describe('knowledge http helpers', () => {
	it('translates SvelteKit message-only 403 permission exceptions and KnowledgeServiceError into safe no-store JSON', async () => {
		let thrown: unknown;
		try {
			kitError(403, 'Forbidden: missing permission "knowledge.read"');
		} catch (err) {
			thrown = err;
		}
		const res403 = knowledgeErrorResponse(thrown);
		expect(res403.status).toBe(403);
		expect(res403.headers.get('cache-control')).toBe('private, no-store');
		expect(await res403.json()).toEqual({
			error: {
				code: 'forbidden',
				message: 'You do not have permission to perform this Knowledge Base action.'
			}
		});

		const res409 = knowledgeErrorResponse(
			new KnowledgeServiceError(409, 'version_conflict', 'Stale', {
				current_updated_at: '2026-12-30T15:00:00.000001Z',
				canonical_path: '/knowledge/aetna'
			})
		);
		expect(res409.status).toBe(409);
		expect(await res409.json()).toEqual({
			error: {
				code: 'version_conflict',
				message: 'Stale',
				current_updated_at: '2026-12-30T15:00:00.000001Z',
				canonical_path: '/knowledge/aetna'
			}
		});
	});

	it('enforces JSON content-type, bounded request bytes, and matching Origin when supplied', async () => {
		const badMime = new Request('http://localhost/api/v1/knowledge', {
			method: 'POST',
			headers: { 'content-type': 'text/plain' },
			body: '{}'
		});
		expect(() => assertJsonContentType(badMime)).toThrowError(KnowledgeServiceError);

		const badOrigin = new Request('http://localhost/api/v1/knowledge', {
			method: 'POST',
			headers: { origin: 'http://evil.example' }
		});
		expect(() => assertMatchingOriginIfSupplied(badOrigin, 'http://localhost')).toThrowError(
			KnowledgeServiceError
		);

		const noOrigin = new Request('http://localhost/api/v1/knowledge', { method: 'POST' });
		expect(() => assertMatchingOriginIfSupplied(noOrigin, 'http://localhost')).not.toThrow();

		const oversized = new Request('http://localhost/api/v1/knowledge', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ data: 'x'.repeat(200) })
		});
		await expect(readBoundedJsonBody(oversized, 64)).rejects.toMatchObject({
			status: 413,
			code: 'payload_too_large'
		});
	});
});
