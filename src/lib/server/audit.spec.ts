import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('./eventWriter', () => ({
	writeAuditEvent: vi.fn()
}));

import { logAudit } from './audit';
import { getHealthCounters } from './auditHealth';
import { writeAuditEvent } from './eventWriter';
import type { EventContext } from './auditContext';

const CONTEXT: EventContext = {
	actorRef: 'user-1',
	requestId: 'req-1',
	ipAddress: '203.0.113.9'
};

const unhandled = vi.fn();

beforeEach(() => {
	vi.mocked(writeAuditEvent).mockReset();
	process.on('unhandledRejection', unhandled);
});

afterEach(() => {
	process.off('unhandledRejection', unhandled);
	vi.restoreAllMocks();
	unhandled.mockReset();
});

it('forwards context and payload to writeAuditEvent without incrementing failures', async () => {
	vi.mocked(writeAuditEvent).mockResolvedValue(undefined);
	const before = getHealthCounters();

	logAudit(CONTEXT, 'view', 'file', 'synthetic.pdf', {
		requestId: 'req-1',
		endpoint: '/api/file-preview'
	});
	await vi.waitFor(() => expect(writeAuditEvent).toHaveBeenCalledTimes(1));
	expect(writeAuditEvent).toHaveBeenCalledWith(CONTEXT, {
		action: 'view',
		resourceType: 'file',
		resourceId: 'synthetic.pdf',
		details: { requestId: 'req-1', endpoint: '/api/file-preview' }
	});
	expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
});

it('returns before a delayed write completes', async () => {
	let finish!: () => void;
	let settled = false;
	vi.mocked(writeAuditEvent).mockImplementation(
		() =>
			new Promise<void>((resolve) => {
				finish = () => {
					settled = true;
					resolve();
				};
			})
	);
	const returned = logAudit(CONTEXT, 'view', 'patients', null, {});
	expect(returned).toBeUndefined();
	await vi.waitFor(() => expect(writeAuditEvent).toHaveBeenCalled());
	expect(settled).toBe(false);
	finish();
	await vi.waitFor(() => expect(settled).toBe(true));
});

it('counts returned RPC, thrown, and writer setup failures once each without unhandled rejections or raw error logs', async () => {
	const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	const failures = [
		{
			code: '22023',
			message: 'sensitive@clinic.test payload error',
			details: '',
			hint: 'audit_write_failed'
		},
		new TypeError('fetch failed for 10.0.0.5'),
		new Error(
			'Missing required environment variable SUPABASE_SERVICE_ROLE_KEY for trusted event writes'
		)
	];

	for (const failure of failures) {
		const before = getHealthCounters();
		vi.mocked(writeAuditEvent).mockRejectedValueOnce(failure);
		logAudit(CONTEXT, 'view', 'file', null, {});
		await vi.waitFor(() =>
			expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1)
		);
		expect(getHealthCounters().appEventWriteFailures - before.appEventWriteFailures).toBe(0);
	}

	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(consoleError).not.toHaveBeenCalled();
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('sensitive@clinic.test');
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('10.0.0.5');
	expect(unhandled).not.toHaveBeenCalled();
});
