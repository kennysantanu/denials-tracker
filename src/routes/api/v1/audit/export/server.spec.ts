import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetAuditLogs, mockRequirePermission, mockLogAudit } = vi.hoisted(() => ({
	mockGetAuditLogs: vi.fn(),
	mockRequirePermission: vi.fn(),
	mockLogAudit: vi.fn()
}));

vi.mock('$lib/server/db/audit', () => ({
	getAuditLogs: (...args: unknown[]) => mockGetAuditLogs(...args)
}));
vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));

import { GET } from './+server';

const HEADER_LINE =
	'id,created_at,user_id,action,resource_type,resource_id,ip_address,user_agent,details';

function makeBaseRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: 1,
		created_at: '2026-12-14T00:00:00Z',
		user_id: 'user-1',
		action: 'view',
		resource_type: 'audit_log',
		resource_id: 'res-1',
		ip_address: '203.0.113.10',
		user_agent: 'Mozilla/5.0',
		details: null,
		...overrides
	};
}

async function exportAuditLogs(logs: Array<Record<string, unknown>>) {
	mockGetAuditLogs.mockResolvedValue({ data: logs, count: logs.length, error: null });

	const supabase = {} as unknown;
	const event = {
		url: new URL('http://localhost/api/v1/audit/export'),
		locals: {
			getUser: vi.fn().mockResolvedValue({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }),
			supabase,
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '203.0.113.10'
		}
	};

	const response = await GET(event as any);
	expect(response.status).toBe(200);
	return response;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockRequirePermission.mockResolvedValue(undefined);
	mockGetAuditLogs.mockResolvedValue({ data: [], count: 0, error: null });
});

describe('GET /api/v1/audit/export CSV serialization', () => {
	it.each([
		{ label: 'leading equals (=)', userAgent: '=cmd|/C calc!A0', expectedCell: "'=cmd|/C calc!A0" },
		{ label: 'leading plus (+)', userAgent: '+2+3', expectedCell: "'+2+3" },
		{ label: 'leading minus (-)', userAgent: '-2+3', expectedCell: "'-2+3" },
		{ label: 'leading at (@)', userAgent: '@SUM(A1:A2)', expectedCell: "'@SUM(A1:A2)" },
		{ label: 'leading tab (\\t)', userAgent: '\t=1+1', expectedCell: "'\t=1+1" },
		{ label: 'leading carriage return (\\r)', userAgent: '\r=1+1', expectedCell: `"'` + '\r=1+1"' }
	])('neutralizes formula trigger in user_agent: $label', async ({ userAgent, expectedCell }) => {
		const response = await exportAuditLogs([makeBaseRow({ user_agent: userAgent })]);
		const csv = await response.text();

		expect(csv).toBe(
			`${HEADER_LINE}\n1,2026-12-14T00:00:00Z,user-1,view,audit_log,res-1,203.0.113.10,${expectedCell},`
		);
	});

	it('wraps and doubles quotes for embedded quote, comma, LF, and CR in safe values', async () => {
		const response = await exportAuditLogs([
			makeBaseRow({
				action: 'update, "urgent"',
				resource_type: 'note,review',
				resource_id: 'line1\nline2',
				ip_address: 'part1\rpart2',
				user_agent: 'Mozilla "5.0"'
			})
		]);
		const csv = await response.text();

		expect(csv).toBe(
			`${HEADER_LINE}\n1,2026-12-14T00:00:00Z,user-1,"update, ""urgent""","note,review","line1\nline2","part1\rpart2","Mozilla ""5.0""",`
		);
	});

	it('neutralizes and quotes a trigger-leading value containing a comma and double quotes', async () => {
		const response = await exportAuditLogs([
			makeBaseRow({
				user_agent: '=HYPERLINK("https://example.test", "open")'
			})
		]);
		const csv = await response.text();

		expect(csv).toBe(
			`${HEADER_LINE}\n1,2026-12-14T00:00:00Z,user-1,view,audit_log,res-1,203.0.113.10,"'=HYPERLINK(""https://example.test"", ""open"")",`
		);
	});

	it('serializes details objects as JSON with CSV quote doubling and neutralizes string triggers', async () => {
		const response = await exportAuditLogs([
			makeBaseRow({
				id: 1,
				details: { email: 'person@example.test' }
			}),
			makeBaseRow({
				id: 2,
				details: '+SUM(A1:A2)'
			})
		]);
		const csv = await response.text();

		expect(csv).toBe(
			[
				HEADER_LINE,
				'1,2026-12-14T00:00:00Z,user-1,view,audit_log,res-1,203.0.113.10,Mozilla/5.0,"{""email"":""person@example.test""}"',
				"2,2026-12-14T00:00:00Z,user-1,view,audit_log,res-1,203.0.113.10,Mozilla/5.0,'+SUM(A1:A2)"
			].join('\n')
		);
	});

	it('pins multi-row output bytes, types, nulls, missing fields, LF separators, and negative numbers', async () => {
		const response = await exportAuditLogs([
			{
				id: 101,
				created_at: '2026-12-14T01:02:03Z',
				user_id: 'u-1',
				action: 'login',
				resource_type: 'session',
				resource_id: true,
				ip_address: '198.51.100.7',
				user_agent: 'Agent\t1.0',
				details: null
			},
			{
				id: -42,
				created_at: '2026-12-14T04:05:06Z',
				user_id: null,
				action: 'export',
				resource_type: 'audit_log',
				resource_id: false,
				ip_address: undefined,
				user_agent: 0
			}
		]);
		const csv = await response.text();
		const expected =
			'id,created_at,user_id,action,resource_type,resource_id,ip_address,user_agent,details\n' +
			'101,2026-12-14T01:02:03Z,u-1,login,session,true,198.51.100.7,Agent\t1.0,\n' +
			"'-42,2026-12-14T04:05:06Z,,export,audit_log,false,,0,";

		expect(csv).toBe(expected);
		expect(new TextEncoder().encode(csv)).toEqual(new TextEncoder().encode(expected));
		expect(csv.endsWith('\n')).toBe(false);
		expect(csv.includes('\r')).toBe(false);
		expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		expect(response.headers.get('Content-Disposition')).toMatch(
			/^attachment; filename="audit_log_\d{4}-\d{2}-\d{2}\.csv"$/
		);
		expect(mockRequirePermission).toHaveBeenCalledWith(expect.any(Object), 'audit.export', {
			resourceType: 'audit_log'
		});
		expect(mockLogAudit).toHaveBeenCalledWith(
			{
				actorRef: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
				requestId: '11111111-2222-4333-8444-555555555555',
				ipAddress: '203.0.113.10'
			},
			'export',
			'audit_log',
			null,
			{
				filters: {
					userId: undefined,
					action: undefined,
					resourceType: undefined,
					startDate: undefined,
					endDate: undefined
				},
				count: 2
			}
		);
	});
});
