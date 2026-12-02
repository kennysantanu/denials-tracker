import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('./eventWriter', () => ({
	writeAuditEvent: vi.fn()
}));

import { logAudit } from './audit';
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

it('forwards context and payload to writeAuditEvent', async () => {
	vi.mocked(writeAuditEvent).mockResolvedValue(undefined);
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

it('reports a rejected write without an unhandled rejection', async () => {
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	const failure = new Error('network down');
	vi.mocked(writeAuditEvent).mockRejectedValue(failure);
	logAudit(CONTEXT, 'view', 'file', null, {});
	await vi.waitFor(() =>
		expect(consoleError).toHaveBeenCalledWith('[audit] Failed to write audit log entry:', failure)
	);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(unhandled).not.toHaveBeenCalled();
});
