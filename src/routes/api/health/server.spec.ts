import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	getHealthCounters,
	recordAppEventFailure,
	recordAuditFailure,
	recordLoginThrottleReadFailure
} from '$lib/server/auditHealth';
import { GET } from './+server';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('GET /api/health', () => {
	it('returns 200, Cache-Control: no-store, exact body shape, and reflects counter deltas', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});

		const beforeResponse = await GET({} as Parameters<typeof GET>[0]);
		expect(beforeResponse.status).toBe(200);
		expect(beforeResponse.headers.get('cache-control')).toBe('no-store');

		const beforeBody = (await beforeResponse.json()) as Record<string, unknown>;
		expect(Object.keys(beforeBody).sort()).toEqual([
			'appEventWriteFailures',
			'auditWriteFailures',
			'loginThrottleReadFailures',
			'status'
		]);
		expect(beforeBody.status).toBe('ok');
		expect(beforeBody).toEqual({
			status: 'ok',
			...getHealthCounters()
		});

		recordAuditFailure({ code: '22023', message: 'schema reject' });
		recordAppEventFailure(new TypeError('fetch failed'));
		recordLoginThrottleReadFailure(null, { reason: 'unusable_response' });

		const afterResponse = await GET({} as Parameters<typeof GET>[0]);
		expect(afterResponse.status).toBe(200);
		expect(afterResponse.headers.get('cache-control')).toBe('no-store');

		const afterBody = (await afterResponse.json()) as Record<string, number | string>;
		expect(Object.keys(afterBody).sort()).toEqual([
			'appEventWriteFailures',
			'auditWriteFailures',
			'loginThrottleReadFailures',
			'status'
		]);
		expect(afterBody.status).toBe('ok');
		expect(
			(afterBody.auditWriteFailures as number) - (beforeBody.auditWriteFailures as number)
		).toBe(1);
		expect(
			(afterBody.appEventWriteFailures as number) - (beforeBody.appEventWriteFailures as number)
		).toBe(1);
		expect(
			(afterBody.loginThrottleReadFailures as number) -
				(beforeBody.loginThrottleReadFailures as number)
		).toBe(1);
	});
});
