import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./eventWriter', () => ({
	writeAuditEvent: vi.fn(),
	writeAppEvent: vi.fn()
}));

import { logAppEvent } from './appEvents';
import { logAudit } from './audit';
import { getHealthCounters } from './auditHealth';
import type { EventContext } from './auditContext';
import { writeAppEvent, writeAuditEvent } from './eventWriter';

const CONTEXT: EventContext = {
	actorRef: 'user-1',
	requestId: 'req-1',
	ipAddress: '203.0.113.9'
};

const unhandled = vi.fn();

beforeEach(() => {
	vi.mocked(writeAuditEvent).mockReset();
	vi.mocked(writeAppEvent).mockReset();
	process.on('unhandledRejection', unhandled);
});

afterEach(() => {
	process.off('unhandledRejection', unhandled);
	vi.restoreAllMocks();
	unhandled.mockReset();
});

describe('logAppEvent', () => {
	it('leaves counters unchanged on a successful write', async () => {
		vi.mocked(writeAppEvent).mockResolvedValue(undefined);
		const before = getHealthCounters();

		logAppEvent(CONTEXT, {
			eventName: 'denial.updated',
			featureArea: 'denial',
			outcome: 'success'
		});

		await vi.waitFor(() => expect(writeAppEvent).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 0));

		const after = getHealthCounters();
		expect(after.appEventWriteFailures - before.appEventWriteFailures).toBe(0);
		expect(after.auditWriteFailures - before.auditWriteFailures).toBe(0);
		expect(unhandled).not.toHaveBeenCalled();
	});

	it('counts returned RPC, thrown, and writer setup failures only in appEventWriteFailures', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

		const failures = [
			{ code: '22023', message: 'invalid metadata for patient@clinic.test', details: '', hint: '' },
			new TypeError('fetch failed'),
			new Error(
				'Missing required environment variable SUPABASE_SERVICE_ROLE_KEY for trusted event writes'
			)
		];

		for (const failure of failures) {
			const before = getHealthCounters();
			vi.mocked(writeAppEvent).mockRejectedValueOnce(failure);

			logAppEvent(CONTEXT, {
				eventName: 'denial.updated',
				featureArea: 'denial',
				outcome: 'success'
			});

			await vi.waitFor(() =>
				expect(getHealthCounters().appEventWriteFailures - before.appEventWriteFailures).toBe(1)
			);
			expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
		}

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(consoleError).not.toHaveBeenCalled();
		expect(unhandled).not.toHaveBeenCalled();
	});

	it('reports audit and app-event failures independently when both fail for one request', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const before = getHealthCounters();

		vi.mocked(writeAuditEvent).mockRejectedValueOnce({
			code: '22023',
			message: 'audit schema failure',
			details: '',
			hint: 'audit_write_failed'
		});
		vi.mocked(writeAppEvent).mockRejectedValueOnce({
			code: '08006',
			message: 'app connection failure',
			details: '',
			hint: ''
		});

		logAudit(CONTEXT, 'update', 'denial', '42', {});
		logAppEvent(CONTEXT, {
			eventName: 'denial.updated',
			featureArea: 'denial',
			outcome: 'success'
		});

		await vi.waitFor(() => {
			const after = getHealthCounters();
			expect(after.auditWriteFailures - before.auditWriteFailures).toBe(1);
			expect(after.appEventWriteFailures - before.appEventWriteFailures).toBe(1);
		});
		expect(unhandled).not.toHaveBeenCalled();
	});
});
