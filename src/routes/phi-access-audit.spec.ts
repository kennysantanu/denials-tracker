import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/authz', () => ({ requirePermission: vi.fn() }));
vi.mock('$lib/server/audit', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/audit')>()),
	logAudit: vi.fn()
}));
vi.mock('$lib/server/db/patients', () => ({ getPatientsPaginated: vi.fn() }));
vi.mock('$lib/server/db/denials', () => ({ getDenialsByPatient: vi.fn() }));
vi.mock('$lib/server/db/files', () => ({
	getFilesByDate: vi.fn(),
	getFileDateStatusesInMonth: vi.fn(),
	createSignedUrl: vi.fn()
}));

import { GET as patientsGET } from './api/v1/patients/+server';
import { GET as denialsGET } from './api/v1/patients/[patientId]/denials/+server';
import { GET as filesGET } from './api/v1/files/+server';
import { GET as previewGET } from './api/file-preview/+server';
import { requirePermission } from '$lib/server/authz';
import { logAudit } from '$lib/server/audit';
import { getPatientsPaginated } from '$lib/server/db/patients';
import { getDenialsByPatient } from '$lib/server/db/denials';
import { getFilesByDate, getFileDateStatusesInMonth, createSignedUrl } from '$lib/server/db/files';

const USER_ID = 'user-1';
const REQUEST_ID = 'req-123';
const CLIENT_IP = '203.0.113.9';

type Result = { data: unknown; error: unknown };

/** Chainable, awaitable stand-in for a PostgREST query builder. */
function queryBuilder(result: Result) {
	const builder: Record<string, unknown> = {};
	for (const method of ['select', 'eq', 'limit', 'ilike', 'order']) {
		builder[method] = vi.fn(() => builder);
	}
	builder.then = (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
		Promise.resolve(result).then(resolve, reject);
	return builder;
}

function makeEvent(
	path: string,
	{
		user = { id: USER_ID } as { id: string } | null,
		params = {} as Record<string, string>,
		queryResult = { data: [], error: null } as Result
	} = {}
) {
	const url = new URL(`http://localhost${path}`);
	const supabase = { from: vi.fn(() => queryBuilder(queryResult)) };
	return {
		url,
		params,
		request: new Request(url, {
			headers: { 'user-agent': 'Synthetic PHI Jane Doe 1990-01-01', 'x-forwarded-for': '10.0.0.1' }
		}),
		getClientAddress: () => CLIENT_IP,
		locals: {
			supabase,
			getUser: async () => user,
			requestId: REQUEST_ID,
			clientIp: CLIENT_IP
		}
	} as any;
}

async function status(promise: unknown): Promise<number> {
	try {
		const result = await promise;
		return (result as Response).status;
	} catch (thrown) {
		return (thrown as { status: number }).status;
	}
}

function expectAudit(
	_event: any,
	resourceType: string,
	resourceId: string | null,
	details: Record<string, unknown>
) {
	expect(logAudit).toHaveBeenCalledTimes(1);
	expect(logAudit).toHaveBeenCalledWith(
		{
			actorRef: USER_ID,
			requestId: REQUEST_ID,
			ipAddress: CLIENT_IP
		},
		'view',
		resourceType,
		resourceId,
		{ requestId: REQUEST_ID, ...details }
	);
}

function expectOrder(first: unknown, ...rest: unknown[]) {
	const order = [first, ...rest].map(
		(fn) => vi.mocked(fn as (...args: unknown[]) => unknown).mock.invocationCallOrder[0]
	);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	expect(order.every((n) => typeof n === 'number')).toBe(true);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(requirePermission).mockResolvedValue(undefined as never);
});

describe('/api/v1/patients', () => {
	it('logs one event for the q search branch, without the search term', async () => {
		vi.mocked(getPatientsPaginated).mockResolvedValue({
			data: { patients: [{ id: 1 }, { id: 2 }] },
			error: null
		} as never);
		const event = makeEvent('/api/v1/patients?q=Doe');
		const response = await patientsGET(event);
		expect(await response.json()).toEqual({ patients: [{ id: 1 }, { id: 2 }] });
		expectAudit(event, 'patients', null, { endpoint: '/api/v1/patients', resultCount: 2 });
		expectOrder(requirePermission, getPatientsPaginated, logAudit);
		expect(JSON.stringify(vi.mocked(logAudit).mock.calls)).not.toContain('Doe');
	});

	it('logs a successful empty q search', async () => {
		vi.mocked(getPatientsPaginated).mockResolvedValue({ data: null, error: null } as never);
		const event = makeEvent('/api/v1/patients?q=Nobody');
		expect(await (await patientsGET(event)).json()).toEqual({ patients: [] });
		expectAudit(event, 'patients', null, { endpoint: '/api/v1/patients', resultCount: 0 });
	});

	it('logs one event for the structured search branch, without names or DOB', async () => {
		const rows = [{ id: 3, first_name: 'Jane', last_name: 'Doe', date_of_birth: '1990-01-01' }];
		const event = makeEvent('/api/v1/patients?last_name=Doe&first_name=Jane&dob=1990-01-01', {
			queryResult: { data: rows, error: null }
		});
		expect(await (await patientsGET(event)).json()).toEqual({ patients: rows });
		expectAudit(event, 'patients', null, { endpoint: '/api/v1/patients', resultCount: 1 });
		expectOrder(requirePermission, event.locals.supabase.from, logAudit);
		const logged = JSON.stringify(vi.mocked(logAudit).mock.calls);
		for (const phi of ['Jane', 'Doe', '1990-01-01']) expect(logged).not.toContain(phi);
	});

	it('logs a successful empty structured search', async () => {
		const event = makeEvent('/api/v1/patients?last_name=Zz', {
			queryResult: { data: null, error: null }
		});
		expect(await (await patientsGET(event)).json()).toEqual({ patients: [] });
		expectAudit(event, 'patients', null, { endpoint: '/api/v1/patients', resultCount: 0 });
	});

	it('does not log the no-filter short circuit', async () => {
		const event = makeEvent('/api/v1/patients');
		expect(await (await patientsGET(event)).json()).toEqual({ patients: [] });
		expect(event.locals.supabase.from).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
	});

	it('does not log on 401', async () => {
		expect(await status(patientsGET(makeEvent('/api/v1/patients?q=Doe', { user: null })))).toBe(
			401
		);
		expect(requirePermission).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
	});

	it('does not log or query when permission is denied', async () => {
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });
		expect(await status(patientsGET(makeEvent('/api/v1/patients?q=Doe')))).toBe(403);
		expect(getPatientsPaginated).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
	});

	it('does not log on database failure in either branch', async () => {
		vi.mocked(getPatientsPaginated).mockResolvedValue({
			data: null,
			error: { message: 'boom' }
		} as never);
		expect(await status(patientsGET(makeEvent('/api/v1/patients?q=Doe')))).toBe(500);
		const structured = makeEvent('/api/v1/patients?last_name=Doe', {
			queryResult: { data: null, error: { message: 'boom' } }
		});
		expect(await status(patientsGET(structured))).toBe(500);
		expect(logAudit).not.toHaveBeenCalled();
	});
});

describe('/api/v1/patients/[patientId]/denials', () => {
	const path = '/api/v1/patients/42/denials';

	it('logs one patient view event and preserves the denial mapping', async () => {
		vi.mocked(getDenialsByPatient).mockResolvedValue({
			data: [
				{
					id: 7,
					service_start_date: '2026-01-01',
					service_end_date: '2026-01-02',
					is_closed: false,
					billed_amount: 100
				}
			],
			error: null
		} as never);
		const event = makeEvent(path, { params: { patientId: '42' } });
		expect(await (await denialsGET(event)).json()).toEqual({
			denials: [
				{
					id: 7,
					service_start_date: '2026-01-01',
					service_end_date: '2026-01-02',
					is_closed: false
				}
			]
		});
		expectAudit(event, 'patient', '42', {
			endpoint: '/api/v1/patients/[patientId]/denials',
			resultCount: 1
		});
		expectOrder(requirePermission, getDenialsByPatient, logAudit);
	});

	it('logs a successful empty result', async () => {
		vi.mocked(getDenialsByPatient).mockResolvedValue({ data: null, error: null } as never);
		const event = makeEvent(path, { params: { patientId: '42' } });
		expect(await (await denialsGET(event)).json()).toEqual({ denials: [] });
		expectAudit(event, 'patient', '42', {
			endpoint: '/api/v1/patients/[patientId]/denials',
			resultCount: 0
		});
	});

	it('does not log on 401, invalid ID, denied permission, or database failure', async () => {
		expect(
			await status(denialsGET(makeEvent(path, { user: null, params: { patientId: '42' } })))
		).toBe(401);
		expect(await status(denialsGET(makeEvent(path, { params: { patientId: 'abc' } })))).toBe(400);
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });
		expect(await status(denialsGET(makeEvent(path, { params: { patientId: '42' } })))).toBe(403);
		expect(getDenialsByPatient).not.toHaveBeenCalled();
		vi.mocked(getDenialsByPatient).mockResolvedValue({
			data: null,
			error: { message: 'boom' }
		} as never);
		expect(await status(denialsGET(makeEvent(path, { params: { patientId: '42' } })))).toBe(500);
		expect(logAudit).not.toHaveBeenCalled();
	});
});

describe('/api/v1/files', () => {
	const path = '/api/v1/files?date=2026-03-15';

	it('logs one event with the file count, not the date or file names', async () => {
		vi.mocked(getFilesByDate).mockResolvedValue({
			data: [{ name: 'Doe_Jane_1990-01-01.pdf' }],
			error: null
		} as never);
		vi.mocked(getFileDateStatusesInMonth).mockResolvedValue({
			data: [{ date: '2026-03-15', status: 'pending' }],
			error: null
		} as never);
		const event = makeEvent(path);
		const response = await filesGET(event);
		expect(await response.json()).toEqual({
			files: [{ name: 'Doe_Jane_1990-01-01.pdf' }],
			dateStatuses: { '2026-03-15': 'pending' }
		});
		expectAudit(event, 'file', null, { endpoint: '/api/v1/files', resultCount: 1 });
		expectOrder(requirePermission, getFilesByDate, logAudit);
		const logged = JSON.stringify(vi.mocked(logAudit).mock.calls);
		for (const phi of ['Doe_Jane', '2026-03-15']) expect(logged).not.toContain(phi);
	});

	it('still logs and responds when only the status query errors', async () => {
		vi.mocked(getFilesByDate).mockResolvedValue({ data: [], error: null } as never);
		vi.mocked(getFileDateStatusesInMonth).mockResolvedValue({
			data: [],
			error: { message: 'status failed' }
		} as never);
		const event = makeEvent(path);
		const response = await filesGET(event);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ files: [], dateStatuses: {} });
		expectAudit(event, 'file', null, { endpoint: '/api/v1/files', resultCount: 0 });
	});

	it('does not log on 401, denied permission, invalid date, or file query failure', async () => {
		expect(await status(filesGET(makeEvent(path, { user: null })))).toBe(401);
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });
		expect(await status(filesGET(makeEvent(path)))).toBe(403);
		expect(await status(filesGET(makeEvent('/api/v1/files?date=bad')))).toBe(400);
		expect(getFilesByDate).not.toHaveBeenCalled();
		vi.mocked(getFilesByDate).mockResolvedValue({
			data: null,
			error: { message: 'boom' }
		} as never);
		vi.mocked(getFileDateStatusesInMonth).mockResolvedValue({ data: [], error: null } as never);
		expect(await status(filesGET(makeEvent(path)))).toBe(500);
		expect(logAudit).not.toHaveBeenCalled();
	});
});

describe('/api/file-preview', () => {
	const name = 'synthetic-file.pdf';
	const path = `/api/file-preview?name=${name}`;
	const signedUrl = 'https://storage.test/object/sign/files/x?token=secret-token';

	it('logs the 120-second grant with the file name and no URL, token, or user agent', async () => {
		vi.mocked(createSignedUrl).mockResolvedValue({ data: { signedUrl }, error: null } as never);
		const event = makeEvent(path);
		expect(await (await previewGET(event)).json()).toEqual({ signedUrl });
		expect(createSignedUrl).toHaveBeenCalledWith(event.locals.supabase, name, 120);
		expectAudit(event, 'file', name, {
			endpoint: '/api/file-preview',
			signedUrlGranted: true,
			expiresIn: 120
		});
		expectOrder(requirePermission, createSignedUrl, logAudit);
		const logged = JSON.stringify(vi.mocked(logAudit).mock.calls);
		for (const secret of ['secret-token', 'storage.test', 'Synthetic PHI'])
			expect(logged).not.toContain(secret);
	});

	it('does not log on 401, denied permission, missing name, signing error, or missing URL', async () => {
		expect(await status(previewGET(makeEvent(path, { user: null })))).toBe(401);
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });
		expect(await status(previewGET(makeEvent(path)))).toBe(403);
		expect(await status(previewGET(makeEvent('/api/file-preview')))).toBe(400);
		expect(createSignedUrl).not.toHaveBeenCalled();
		vi.mocked(createSignedUrl).mockResolvedValueOnce({
			data: null,
			error: { message: 'boom' }
		} as never);
		expect(await status(previewGET(makeEvent(path)))).toBe(500);
		vi.mocked(createSignedUrl).mockResolvedValueOnce({
			data: { signedUrl: '' },
			error: null
		} as never);
		expect(await status(previewGET(makeEvent(path)))).toBe(500);
		expect(logAudit).not.toHaveBeenCalled();
	});
});
