import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/authz', () => ({ requirePermission: vi.fn() }));
vi.mock('$lib/server/audit', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/audit')>('$lib/server/audit');
	return {
		...actual,
		logAudit: vi.fn()
	};
});
vi.mock('$lib/server/appEvents', () => ({ logAppEvent: vi.fn() }));
vi.mock('$lib/server/db/patients', async () => {
	const actual =
		await vi.importActual<typeof import('$lib/server/db/patients')>('$lib/server/db/patients');
	return {
		...actual,
		getPatients: vi.fn(),
		getPatientsPaginated: vi.fn(),
		getPatientById: vi.fn(),
		createPatient: vi.fn(),
		updatePatient: vi.fn()
	};
});
vi.mock('$lib/server/db/files', () => ({
	getPatientFilePath: vi.fn(),
	getPatientLinkedFileNames: vi.fn(),
	uploadFile: vi.fn(),
	getVersionedPath: vi.fn()
}));
vi.mock('$lib/server/retention', () => ({
	archivePatient: vi.fn()
}));

import { actions as recordListActions } from './+page.server';
import { actions as recordDetailActions } from './[patientId]/+page.server';
import { actions as settingsPatientActions } from '../setting/manage/patients/+page.server';
import { requirePermission } from '$lib/server/authz';
import { logAudit } from '$lib/server/audit';
import { logAppEvent } from '$lib/server/appEvents';
import { createPatient, updatePatient } from '$lib/server/db/patients';
import { getPatientFilePath, uploadFile } from '$lib/server/db/files';

const USER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const REQUEST_ID = '11111111-2222-4333-8444-555555555555';
const SYNTHETIC_PID = 'SYNTH-OA-PID-987654';

type PatientFileLink = {
	patient_id: number;
	file_name: string;
};

type SupabaseMockConfig = {
	patientFiles?: PatientFileLink[];
	ownershipError?: { message: string } | null;
	storageRemoveError?: { message: string } | null;
	unlinkError?: { message: string } | null;
	fileDeleteError?: { message: string } | null;
	fileInsertError?: { message: string } | null;
	linkInsertError?: { message: string } | null;
};

function createSupabaseMock(config: SupabaseMockConfig = {}) {
	const patientFiles = config.patientFiles ?? [];
	const calls = {
		storageRemove: [] as string[][],
		patientsFilesDelete: [] as Record<string, unknown>[],
		filesDelete: [] as Record<string, unknown>[],
		filesInsert: [] as Record<string, unknown>[],
		patientsFilesInsert: [] as Record<string, unknown>[]
	};

	const storageRemove = vi.fn(async (paths: string[]) => {
		calls.storageRemove.push(paths);
		return { data: null, error: config.storageRemoveError ?? null };
	});

	const from = vi.fn((table: string) => {
		if (table === 'patients_files') {
			return {
				select: vi.fn(() => {
					const filters: Record<string, unknown> = {};
					const chain: any = {
						eq: vi.fn((col: string, val: unknown) => {
							filters[col] = val;
							return chain;
						}),
						maybeSingle: vi.fn(async () => {
							if (config.ownershipError) {
								return { data: null, error: config.ownershipError };
							}
							const matches = patientFiles.filter((row) =>
								Object.entries(filters).every(
									([col, val]) => row[col as keyof PatientFileLink] === val
								)
							);
							if (matches.length > 1) {
								return {
									data: null,
									error: { message: 'JSON object requested, multiple rows returned' }
								};
							}
							if (matches.length === 1) {
								return { data: { file_name: matches[0].file_name }, error: null };
							}
							return { data: null, error: null };
						})
					};
					return chain;
				}),
				delete: vi.fn(() => {
					const filters: Record<string, unknown> = {};
					let resolved = false;
					const resolveResult = () => {
						if (!resolved) {
							resolved = true;
							calls.patientsFilesDelete.push({ ...filters });
						}
						return Promise.resolve({ data: null, error: config.unlinkError ?? null });
					};
					const chain: any = {
						eq: vi.fn((col: string, val: unknown) => {
							filters[col] = val;
							return chain;
						}),
						then: (onFulfilled: any, onRejected: any) =>
							resolveResult().then(onFulfilled, onRejected)
					};
					return chain;
				}),
				insert: vi.fn(async (payload: Record<string, unknown>) => {
					calls.patientsFilesInsert.push(payload);
					return { data: null, error: config.linkInsertError ?? null };
				})
			};
		}

		if (table === 'files') {
			return {
				delete: vi.fn(() => {
					const filters: Record<string, unknown> = {};
					const chain: any = {
						eq: vi.fn(async (col: string, val: unknown) => {
							filters[col] = val;
							calls.filesDelete.push({ ...filters });
							return { data: null, error: config.fileDeleteError ?? null };
						})
					};
					return chain;
				}),
				insert: vi.fn(async (payload: Record<string, unknown>) => {
					calls.filesInsert.push(payload);
					return { data: null, error: config.fileInsertError ?? null };
				})
			};
		}

		throw new Error(`Unexpected table: ${table}`);
	});

	return {
		client: {
			from,
			storage: {
				from: vi.fn(() => ({ remove: storageRemove }))
			}
		},
		calls,
		storageRemove
	};
}

function makeFormRequest(url: string, fields: Record<string, string | File | (string | File)[]>) {
	const formData = new FormData();
	for (const [key, value] of Object.entries(fields)) {
		if (Array.isArray(value)) {
			for (const item of value) {
				formData.append(key, item);
			}
		} else {
			formData.append(key, value);
		}
	}
	return new Request(url, {
		method: 'POST',
		body: formData
	});
}

function makeEvent({
	url = 'http://localhost/record/17?/updatePatient',
	fields = {} as Record<string, string | File | (string | File)[]>,
	patientId = '17',
	user = { id: USER_ID } as { id: string } | null,
	supabase = createSupabaseMock().client
} = {}) {
	return {
		locals: {
			supabase,
			getUser: async () => user,
			requestId: REQUEST_ID,
			clientIp: null
		},
		params: { patientId },
		request: makeFormRequest(url, fields)
	} as any;
}

function assertNoPidInLogs(pid: string, ...extraValues: unknown[]) {
	const serialized = JSON.stringify([
		vi.mocked(logAudit).mock.calls,
		vi.mocked(logAppEvent).mock.calls,
		...extraValues
	]);
	expect(serialized).not.toContain(pid);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(requirePermission).mockResolvedValue({
		allowed: true,
		permissionKey: 'patient.update',
		permissionSource: 'new',
		roleIds: [1]
	});
	vi.mocked(createPatient).mockResolvedValue({
		data: { id: 42 } as any,
		error: null
	});
	vi.mocked(updatePatient).mockResolvedValue({
		data: { id: 17 } as any,
		error: null
	});
	vi.mocked(getPatientFilePath).mockImplementation(
		async (_sb, patientId, safeName) => `patients/${patientId}/1700000000_${safeName}`
	);
	vi.mocked(uploadFile).mockResolvedValue({ data: { path: '' }, error: null } as any);
});

describe('/record ?/createPatient', () => {
	it('normalizes trimmed, blank, and omitted oa_pid and omits oa_pid from audit details', async () => {
		await expect(
			recordListActions.createPatient(
				makeEvent({
					url: 'http://localhost/record?/createPatient',
					fields: {
						first_name: 'Ada',
						last_name: 'Lovelace',
						date_of_birth: '1990-01-01',
						note: 'Initial note',
						oa_pid: `  ${SYNTHETIC_PID}  `
					}
				})
			)
		).rejects.toMatchObject({ status: 303, location: '/record/42' });

		expect(createPatient).toHaveBeenCalledWith(expect.anything(), {
			first_name: 'Ada',
			last_name: 'Lovelace',
			date_of_birth: '1990-01-01',
			note: 'Initial note',
			oa_pid: SYNTHETIC_PID
		});
		expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'create', 'patient', '42', {
			first_name: 'Ada',
			last_name: 'Lovelace',
			date_of_birth: '1990-01-01',
			note: 'Initial note'
		});
		assertNoPidInLogs(SYNTHETIC_PID);

		vi.mocked(createPatient).mockClear();
		await expect(
			recordListActions.createPatient(
				makeEvent({
					url: 'http://localhost/record?/createPatient',
					fields: {
						first_name: 'Ada',
						last_name: 'Lovelace',
						date_of_birth: '1990-01-01',
						oa_pid: '   '
					}
				})
			)
		).rejects.toMatchObject({ status: 303, location: '/record/42' });
		expect(createPatient).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ oa_pid: null })
		);

		vi.mocked(createPatient).mockClear();
		await expect(
			recordListActions.createPatient(
				makeEvent({
					url: 'http://localhost/record?/createPatient',
					fields: {
						first_name: 'Ada',
						last_name: 'Lovelace',
						date_of_birth: '1990-01-01'
					}
				})
			)
		).rejects.toMatchObject({ status: 303, location: '/record/42' });
		expect(createPatient).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ oa_pid: null })
		);
	});

	it('blocks creation before DB write when patient.create is denied', async () => {
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });

		await expect(
			recordListActions.createPatient(
				makeEvent({
					url: 'http://localhost/record?/createPatient',
					fields: {
						first_name: 'Ada',
						last_name: 'Lovelace',
						date_of_birth: '1990-01-01',
						oa_pid: SYNTHETIC_PID
					}
				})
			)
		).rejects.toMatchObject({ status: 403 });

		expect(createPatient).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
	});

	it('returns a generic error without echoing oa_pid on DB failure', async () => {
		vi.mocked(createPatient).mockResolvedValueOnce({
			data: null,
			error: { message: `duplicate key value violates constraint ${SYNTHETIC_PID}` } as any
		});

		const failed: any = await recordListActions.createPatient(
			makeEvent({
				url: 'http://localhost/record?/createPatient',
				fields: {
					first_name: 'Ada',
					last_name: 'Lovelace',
					date_of_birth: '1990-01-01',
					oa_pid: SYNTHETIC_PID
				}
			})
		);

		expect(failed.status).toBe(500);
		expect(failed.data).toEqual({ error: 'Failed to create patient' });
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
		assertNoPidInLogs(SYNTHETIC_PID, failed);
	});
});

describe('/setting/manage/patients ?/createPatient and ?/updatePatient', () => {
	it('normalizes oa_pid on create, audits without oa_pid, and returns generic failure without echoing input', async () => {
		const res = await settingsPatientActions.createPatient(
			makeEvent({
				url: 'http://localhost/setting/manage/patients?/createPatient',
				fields: {
					first_name: 'Grace',
					last_name: 'Hopper',
					date_of_birth: '1985-06-15',
					note: 'VIP',
					oa_pid: `  ${SYNTHETIC_PID}  `
				}
			})
		);

		expect(res).toBeDefined();
		expect(createPatient).toHaveBeenCalledWith(expect.anything(), {
			first_name: 'Grace',
			last_name: 'Hopper',
			date_of_birth: '1985-06-15',
			note: 'VIP',
			oa_pid: SYNTHETIC_PID
		});
		expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'create', 'patient', '42', {
			first_name: 'Grace',
			last_name: 'Hopper',
			date_of_birth: '1985-06-15',
			note: 'VIP'
		});
		assertNoPidInLogs(SYNTHETIC_PID);

		vi.mocked(createPatient).mockResolvedValueOnce({
			data: null,
			error: { message: `duplicate key ${SYNTHETIC_PID}` } as any
		});
		const failed: any = await settingsPatientActions.createPatient(
			makeEvent({
				url: 'http://localhost/setting/manage/patients?/createPatient',
				fields: {
					first_name: 'Grace',
					last_name: 'Hopper',
					date_of_birth: '1985-06-15',
					oa_pid: SYNTHETIC_PID
				}
			})
		);
		expect(failed.status).toBe(500);
		expect(failed.data).toEqual({ error: 'Failed to create patient' });
		assertNoPidInLogs(SYNTHETIC_PID, failed);
	});

	it('normalizes trimmed/blank/omitted oa_pid on update, audits without oa_pid, and avoids echoing input on persistence failure', async () => {
		await settingsPatientActions.updatePatient(
			makeEvent({
				url: 'http://localhost/setting/manage/patients?/updatePatient',
				fields: {
					id: '17',
					first_name: 'Grace',
					last_name: 'Hopper',
					date_of_birth: '1985-06-15',
					note: 'Updated',
					oa_pid: `  ${SYNTHETIC_PID}  `
				}
			})
		);

		expect(updatePatient).toHaveBeenCalledWith(expect.anything(), 17, {
			first_name: 'Grace',
			last_name: 'Hopper',
			date_of_birth: '1985-06-15',
			note: 'Updated',
			oa_pid: SYNTHETIC_PID
		});
		expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'update', 'patient', '17', {
			first_name: 'Grace',
			last_name: 'Hopper',
			date_of_birth: '1985-06-15',
			note: 'Updated'
		});
		assertNoPidInLogs(SYNTHETIC_PID);

		vi.mocked(updatePatient).mockClear();
		await settingsPatientActions.updatePatient(
			makeEvent({
				url: 'http://localhost/setting/manage/patients?/updatePatient',
				fields: {
					id: '17',
					first_name: 'Grace',
					last_name: 'Hopper',
					date_of_birth: '1985-06-15',
					oa_pid: '   '
				}
			})
		);
		expect(updatePatient).toHaveBeenCalledWith(
			expect.anything(),
			17,
			expect.objectContaining({ oa_pid: null })
		);

		vi.mocked(updatePatient).mockResolvedValueOnce({
			data: null,
			error: { message: `constraint failed for ${SYNTHETIC_PID}` } as any
		});
		const failed: any = await settingsPatientActions.updatePatient(
			makeEvent({
				url: 'http://localhost/setting/manage/patients?/updatePatient',
				fields: {
					id: '17',
					first_name: 'Grace',
					last_name: 'Hopper',
					date_of_birth: '1985-06-15',
					oa_pid: SYNTHETIC_PID
				}
			})
		);
		expect(failed.status).toBe(500);
		expect(failed.data).toEqual({ error: 'Failed to update patient' });
		assertNoPidInLogs(SYNTHETIC_PID, failed);
	});

	it('rejects invalid settings update fields before persistence', async () => {
		const failed: any = await settingsPatientActions.updatePatient(
			makeEvent({
				url: 'http://localhost/setting/manage/patients?/updatePatient',
				fields: {
					id: '17',
					first_name: '   ',
					last_name: 'Hopper',
					date_of_birth: '1985-06-15',
					oa_pid: SYNTHETIC_PID
				}
			})
		);
		expect(failed.status).toBe(400);
		expect(updatePatient).not.toHaveBeenCalled();
		assertNoPidInLogs(SYNTHETIC_PID, failed);
	});

	it('blocks creation before DB write when patient.create is denied', async () => {
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });

		await expect(
			settingsPatientActions.createPatient(
				makeEvent({
					url: 'http://localhost/setting/manage/patients?/createPatient',
					fields: {
						first_name: 'Grace',
						last_name: 'Hopper',
						date_of_birth: '1985-06-15',
						oa_pid: SYNTHETIC_PID
					}
				})
			)
		).rejects.toMatchObject({ status: 403 });

		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'patient.create', {
			resourceType: 'patient'
		});
		expect(createPatient).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('blocks update before DB write when patient.update is denied', async () => {
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });

		await expect(
			settingsPatientActions.updatePatient(
				makeEvent({
					url: 'http://localhost/setting/manage/patients?/updatePatient',
					fields: {
						id: '17',
						first_name: 'Grace',
						last_name: 'Hopper',
						date_of_birth: '1985-06-15',
						oa_pid: SYNTHETIC_PID
					}
				})
			)
		).rejects.toMatchObject({ status: 403 });

		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'patient.update', {
			resourceType: 'patient'
		});
		expect(updatePatient).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});
});

describe('/record/[patientId] ?/updatePatient', () => {
	it('updates all five fields in one DB call, emits exact audit/app event, and never logs oa_pid', async () => {
		const res = await recordDetailActions.updatePatient(
			makeEvent({
				fields: {
					first_name: '  Ada  ',
					last_name: '  Lovelace  ',
					date_of_birth: '1990-01-01',
					oa_pid: `  ${SYNTHETIC_PID}  `,
					note: '  Updated note  ',
					// Empty browser file input must not trigger file.upload permission check
					files: new File([], '', { type: 'application/octet-stream' })
				}
			})
		);

		expect(res).toEqual({ success: true });
		expect(requirePermission).toHaveBeenCalledTimes(1);
		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'patient.update', {
			resourceType: 'patient',
			resourceId: '17',
			subjectPatientId: 17
		});
		expect(updatePatient).toHaveBeenCalledTimes(1);
		expect(updatePatient).toHaveBeenCalledWith(expect.anything(), 17, {
			first_name: 'Ada',
			last_name: 'Lovelace',
			date_of_birth: '1990-01-01',
			note: 'Updated note',
			oa_pid: SYNTHETIC_PID
		});
		expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'update', 'patient', '17', {
			field: 'patient'
		});
		expect(logAppEvent).toHaveBeenCalledWith(expect.anything(), {
			eventName: 'patient.updated',
			featureArea: 'patient',
			outcome: 'success',
			permissionKey: 'patient.update',
			resourceType: 'patient',
			resourceId: '17',
			subjectPatientId: 17,
			metadata: { field: 'patient' }
		});
		assertNoPidInLogs(SYNTHETIC_PID);
	});

	it('normalizes blank/omitted oa_pid and blank note to null', async () => {
		const res = await recordDetailActions.updatePatient(
			makeEvent({
				fields: {
					first_name: 'Ada',
					last_name: 'Lovelace',
					date_of_birth: '1990-01-01',
					oa_pid: '   ',
					note: '   '
				}
			})
		);

		expect(res).toEqual({ success: true });
		expect(updatePatient).toHaveBeenCalledWith(expect.anything(), 17, {
			first_name: 'Ada',
			last_name: 'Lovelace',
			date_of_birth: '1990-01-01',
			note: null,
			oa_pid: null
		});
	});

	it.each([
		['blank first name', { first_name: '  ', last_name: 'Doe', date_of_birth: '1990-01-01' }],
		['blank last name', { first_name: 'Jane', last_name: '', date_of_birth: '1990-01-01' }],
		[
			'invalid calendar date',
			{ first_name: 'Jane', last_name: 'Doe', date_of_birth: '2023-02-29' }
		],
		['non-ISO date', { first_name: 'Jane', last_name: 'Doe', date_of_birth: '01/01/1990' }]
	])('rejects %s before updating the database', async (_label, fields) => {
		const res: any = await recordDetailActions.updatePatient(
			makeEvent({ fields: { ...fields, oa_pid: SYNTHETIC_PID } })
		);

		expect(res.status).toBe(400);
		expect(updatePatient).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
		assertNoPidInLogs(SYNTHETIC_PID, res);
	});

	it('denies patient.update, file.upload, and file.delete before any mutation', async () => {
		// patient.update denied
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });
		await expect(
			recordDetailActions.updatePatient(
				makeEvent({
					fields: {
						first_name: 'Ada',
						last_name: 'Lovelace',
						date_of_birth: '1990-01-01',
						oa_pid: SYNTHETIC_PID
					}
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(updatePatient).not.toHaveBeenCalled();

		// file.upload denied for actual upload
		vi.mocked(requirePermission).mockImplementation(async (_e, key) => {
			if (key === 'file.upload') throw { status: 403 };
			return { allowed: true, permissionKey: key, permissionSource: 'new', roleIds: [1] };
		});
		await expect(
			recordDetailActions.updatePatient(
				makeEvent({
					fields: {
						first_name: 'Ada',
						last_name: 'Lovelace',
						date_of_birth: '1990-01-01',
						files: new File(['hello'], 'card.pdf', { type: 'application/pdf' })
					}
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(updatePatient).not.toHaveBeenCalled();
		expect(uploadFile).not.toHaveBeenCalled();

		// file.delete denied for removals
		vi.mocked(requirePermission).mockImplementation(async (_e, key) => {
			if (key === 'file.delete') throw { status: 403 };
			return { allowed: true, permissionKey: key, permissionSource: 'new', roleIds: [1] };
		});
		const sb = createSupabaseMock({
			patientFiles: [{ patient_id: 17, file_name: 'patients/17/1_a.pdf' }]
		});
		await expect(
			recordDetailActions.updatePatient(
				makeEvent({
					supabase: sb.client,
					fields: {
						first_name: 'Ada',
						last_name: 'Lovelace',
						date_of_birth: '1990-01-01',
						remove_files: 'patients/17/1_a.pdf'
					}
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(updatePatient).not.toHaveBeenCalled();
		expect(sb.storageRemove).not.toHaveBeenCalled();
	});

	it('enforces patient-scoped file removals and uploads/links new files', async () => {
		const sb = createSupabaseMock({
			patientFiles: [
				{ patient_id: 17, file_name: 'patients/17/1_owned.pdf' },
				{ patient_id: 99, file_name: 'patients/99/foreign.pdf' }
			]
		});
		const uploadPayload = new File(['pdf-bytes'], 'id card.pdf', { type: 'application/pdf' });

		const res = await recordDetailActions.updatePatient(
			makeEvent({
				supabase: sb.client,
				fields: {
					first_name: 'Ada',
					last_name: 'Lovelace',
					date_of_birth: '1990-01-01',
					oa_pid: SYNTHETIC_PID,
					remove_files: ['patients/17/1_owned.pdf', 'patients/99/foreign.pdf'],
					files: uploadPayload
				}
			})
		);

		expect(res).toEqual({ success: true });
		// Only owned file removed; foreign file ignored
		expect(sb.calls.storageRemove).toEqual([['patients/17/1_owned.pdf']]);
		expect(sb.calls.patientsFilesDelete).toEqual([
			{ patient_id: 17, file_name: 'patients/17/1_owned.pdf' }
		]);
		expect(sb.calls.filesDelete).toEqual([{ name: 'patients/17/1_owned.pdf' }]);

		// Upload sanitized, versioned, inserted into files and patients_files
		expect(getPatientFilePath).toHaveBeenCalledWith(sb.client, 17, 'id_card.pdf');
		expect(uploadFile).toHaveBeenCalledWith(
			sb.client,
			'patients/17/1700000000_id_card.pdf',
			expect.any(File),
			{ contentType: 'application/pdf' }
		);
		expect(sb.calls.filesInsert).toEqual([
			{
				name: 'patients/17/1700000000_id_card.pdf',
				size: uploadPayload.size,
				mimetype: 'application/pdf'
			}
		]);
		expect(sb.calls.patientsFilesInsert).toEqual([
			{
				patient_id: 17,
				file_name: 'patients/17/1700000000_id_card.pdf'
			}
		]);
		assertNoPidInLogs(SYNTHETIC_PID);
	});

	it('cleans up uploaded files, emits row audit/event before attachments, and reports patientSaved on attachment failure', async () => {
		const sb = createSupabaseMock({
			linkInsertError: { message: 'junction insert failed' }
		});
		const callOrder: string[] = [];
		vi.mocked(logAudit).mockImplementation(() => {
			callOrder.push('logAudit');
		});
		vi.mocked(logAppEvent).mockImplementation(() => {
			callOrder.push('logAppEvent');
		});
		vi.mocked(uploadFile).mockImplementation(async () => {
			callOrder.push('uploadFile');
			return { data: { path: '' }, error: null } as any;
		});

		const res: any = await recordDetailActions.updatePatient(
			makeEvent({
				supabase: sb.client,
				fields: {
					first_name: 'Ada',
					last_name: 'Lovelace',
					date_of_birth: '1990-01-01',
					oa_pid: SYNTHETIC_PID,
					files: new File(['pdf-bytes'], 'scan.pdf', { type: 'application/pdf' })
				}
			})
		);

		expect(callOrder).toEqual(['logAudit', 'logAppEvent', 'uploadFile']);
		expect(res.status).toBe(400);
		expect(res.data.patientSaved).toBe(true);
		expect(res.data.error).toContain('Patient details were saved');
		expect(res.data.error).toContain('junction insert failed');

		// Cleanup removed uploaded storage object and metadata rows
		expect(sb.calls.storageRemove).toEqual([['patients/17/1700000000_scan.pdf']]);
		expect(sb.calls.patientsFilesDelete).toEqual([
			{ file_name: 'patients/17/1700000000_scan.pdf' }
		]);
		expect(sb.calls.filesDelete).toEqual([{ name: 'patients/17/1700000000_scan.pdf' }]);
		assertNoPidInLogs(SYNTHETIC_PID, res);
	});

	it('reports patientSaved when storage removal fails instead of reporting success', async () => {
		const sb = createSupabaseMock({
			patientFiles: [{ patient_id: 17, file_name: 'patients/17/1_owned.pdf' }],
			storageRemoveError: { message: 'storage offline' }
		});

		const res: any = await recordDetailActions.updatePatient(
			makeEvent({
				supabase: sb.client,
				fields: {
					first_name: 'Ada',
					last_name: 'Lovelace',
					date_of_birth: '1990-01-01',
					oa_pid: SYNTHETIC_PID,
					remove_files: 'patients/17/1_owned.pdf'
				}
			})
		);

		expect(res.status).toBe(400);
		expect(res.data.patientSaved).toBe(true);
		expect(res.data.error).toContain('Patient details were saved');
		expect(res.data.error).toContain('storage offline');
		expect(sb.calls.patientsFilesDelete).toHaveLength(0);
		expect(sb.calls.filesDelete).toHaveLength(0);
		expect(logAudit).toHaveBeenCalledTimes(1);
		expect(logAppEvent).toHaveBeenCalledTimes(1);
		assertNoPidInLogs(SYNTHETIC_PID, res);
	});
});
