import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRequirePermission, mockCreateRole, mockDeleteRole, mockLogAudit, mockLogAppEvent } =
	vi.hoisted(() => ({
		mockRequirePermission: vi.fn(),
		mockCreateRole: vi.fn(),
		mockDeleteRole: vi.fn(),
		mockLogAudit: vi.fn(),
		mockLogAppEvent: vi.fn()
	}));

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/db/roles', () => ({
	getRoles: vi.fn(),
	createRole: (...args: unknown[]) => mockCreateRole(...args),
	deleteRole: (...args: unknown[]) => mockDeleteRole(...args)
}));
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));
vi.mock('$lib/server/appEvents', () => ({
	logAppEvent: (...args: unknown[]) => mockLogAppEvent(...args)
}));

import { getHealthCounters } from '$lib/server/auditHealth';
import { actions } from './+page.server';

function makeFormRequest(fields: Record<string, string>) {
	return new Request('http://localhost/setting/admin/roles', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(fields)
	});
}

function makeSupabase(rpcError: Record<string, unknown> | null) {
	const from = vi.fn((table: string) => {
		if (table === 'permission_catalog') {
			return {
				select: vi.fn().mockReturnValue({
					eq: vi.fn().mockReturnValue({
						in: vi.fn().mockResolvedValue({ data: [{ key: 'patient.read' }], error: null })
					})
				})
			};
		}
		if (table === 'roles') {
			return {
				update: vi.fn().mockReturnValue({
					eq: vi.fn().mockResolvedValue({ error: null })
				})
			};
		}
		throw new Error(`Unexpected table ${table}`);
	});

	return {
		from,
		rpc: vi.fn().mockResolvedValue({ data: null, error: rpcError })
	};
}

beforeEach(() => {
	mockRequirePermission.mockReset().mockResolvedValue({ source: 'new' });
	mockCreateRole.mockReset().mockResolvedValue({ data: { id: 77 }, error: null });
	mockDeleteRole.mockReset().mockResolvedValue({ error: null });
	mockLogAudit.mockReset();
	mockLogAppEvent.mockReset();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('/setting/admin/roles tagged audit failure handling', () => {
	it('returns a sanitized 500 error in createRole and updateRole without forwarding database text', async () => {
		const taggedRpcError = {
			code: '22023',
			message: 'raw database audit_log failure secret-detail',
			details: 'internal',
			hint: 'audit_write_failed'
		};

		const beforeCreate = getHealthCounters();
		const createRes = await actions.createRole({
			request: makeFormRequest({ role_name: 'Auditor', keys: 'patient.read' }),
			locals: {
				getUser: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000001' }),
				supabase: makeSupabase(taggedRpcError),
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			}
		} as any);

		expect(createRes).toMatchObject({
			status: 500,
			data: {
				error: 'Unable to record the audit entry for this action. No changes were saved.'
			}
		});
		expect(JSON.stringify(createRes)).not.toContain('secret-detail');
		expect(JSON.stringify(createRes)).not.toContain('audit_log');
		expect(mockDeleteRole).toHaveBeenCalledTimes(1);
		expect(getHealthCounters().auditWriteFailures - beforeCreate.auditWriteFailures).toBe(1);

		const beforeUpdate = getHealthCounters();
		const updateRes = await actions.updateRole({
			request: makeFormRequest({ id: '77', role_name: 'Auditor', keys: 'patient.read' }),
			locals: {
				getUser: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000001' }),
				supabase: makeSupabase(taggedRpcError),
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			}
		} as any);

		expect(updateRes).toMatchObject({
			status: 500,
			data: {
				error: 'Unable to record the audit entry for this action. No changes were saved.'
			}
		});
		expect(JSON.stringify(updateRes)).not.toContain('secret-detail');
		expect(JSON.stringify(updateRes)).not.toContain('audit_log');
		expect(getHealthCounters().auditWriteFailures - beforeUpdate.auditWriteFailures).toBe(1);
	});
});
