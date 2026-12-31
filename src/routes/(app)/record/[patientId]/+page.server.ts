import { error, fail, redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import type { Database } from '$lib/supabase';
import { getPatientById, updatePatient, normalizeOfficeAllyPid } from '$lib/server/db/patients';
import {
	getDenialsByPatient,
	findExactDenialByServiceDates,
	createDenial,
	updateDenial,
	deleteDenial,
	closeDenialAsPaid,
	getDenialReopenClient,
	reopenClosedDenial
} from '$lib/server/db/denials';
import { parseReopenReason } from '$lib/denial/reopenReason';
import { createNote, deleteNote, updateNote } from '$lib/server/db/notes';
import { getInsurances, updateInsurance } from '$lib/server/db/insurances';
import { getLabels } from '$lib/server/db/labels';
import {
	getPatientFilePath,
	getPatientLinkedFileNames,
	uploadFile,
	getVersionedPath
} from '$lib/server/db/files';
import { logAudit } from '$lib/server/audit';
import { AUDIT_WRITE_FAILED_MESSAGE, isTaggedAuditWriteFailure } from '$lib/server/auditHealth';
import { buildEventContext } from '$lib/server/auditContext';
import { authorize, requirePermission } from '$lib/server/authz';
import { logAppEvent } from '$lib/server/appEvents';
import { failedSecondaryQueries, type SecondaryQueryName } from '$lib/recordPageLoad';
import {
	extractKnowledgeLinkTitlesFromMany,
	type NoteKnowledgeLinkMap
} from '$lib/renderNoteMarkdown';
import { resolveKnowledgeTitles } from '$lib/server/knowledge/service';

const MAX_PAID_AMOUNT = 999_999_999_999.99;

function parsePositiveInt(raw: FormDataEntryValue | string | null | undefined): number | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!/^[1-9]\d*$/.test(trimmed)) return null;
	const value = Number(trimmed);
	return Number.isSafeInteger(value) ? value : null;
}

function isValidIsoDate(value: string): boolean {
	const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
	);
}

function parseStrictPaidAmount(
	raw: FormDataEntryValue | null
): { ok: true; value: number } | { ok: false; error: string } {
	if (typeof raw !== 'string') {
		return { ok: false, error: 'Enter a valid paid amount.' };
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return { ok: false, error: 'Paid amount is required.' };
	}
	if (/^-(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
		return { ok: false, error: 'Enter a paid amount greater than zero.' };
	}
	if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
		return { ok: false, error: 'Enter a valid paid amount.' };
	}
	const dotIndex = trimmed.indexOf('.');
	if (dotIndex !== -1 && trimmed.length - dotIndex - 1 > 2) {
		return { ok: false, error: 'Paid amount cannot have more than two decimal places.' };
	}
	const value = Number(trimmed);
	if (!Number.isFinite(value) || value > MAX_PAID_AMOUNT) {
		return { ok: false, error: 'Enter a valid paid amount.' };
	}
	if (value <= 0) {
		return { ok: false, error: 'Enter a paid amount greater than zero.' };
	}
	return { ok: true, value };
}

export const load: PageServerLoad = async (event) => {
	const { locals, params } = event;
	const user = await locals.getUser();
	if (!user) {
		redirect(303, '/signin');
	}

	const patientId = parseInt(params.patientId, 10);
	if (isNaN(patientId)) {
		error(400, 'Invalid patient ID');
	}

	await requirePermission(event, 'patient.read', {
		resourceType: 'patient',
		resourceId: String(patientId),
		subjectPatientId: patientId
	});

	const supabase = locals.supabase;

	const [patientResult, denialsResult, insurancesResult, labelsResult, patientFilesResult] =
		await Promise.all([
			getPatientById(supabase, patientId),
			getDenialsByPatient(supabase, patientId),
			getInsurances(supabase),
			getLabels(supabase),
			supabase
				.from('patients_files')
				.select('file_name, created_at')
				.eq('patient_id', patientId)
				.order('created_at', { ascending: false })
		]);

	if (patientResult.error || !patientResult.data) {
		error(404, 'Patient not found');
	}

	const patient = patientResult.data;
	const denials = denialsResult.data ?? [];
	const allInsurances = insurancesResult.data ?? [];
	const allLabels = labelsResult.data ?? [];

	const queryErrors: Partial<Record<SecondaryQueryName, unknown>> = {
		denials: denialsResult.error,
		insurances: insurancesResult.error,
		labels: labelsResult.error,
		files: patientFilesResult.error
	};

	const pfRows = patientFilesResult.data ?? [];
	let patientFiles: {
		name: string;
		size: number | null;
		mimetype: string | null;
		created_at: string;
	}[] = [];
	if (pfRows.length > 0) {
		const fileNames = pfRows.map((pf) => pf.file_name);
		const { data: filesData, error: filesError } = await supabase
			.from('files')
			.select('name, size, mimetype, created_at')
			.in('name', fileNames);
		if (filesError != null) queryErrors.files = queryErrors.files ?? filesError;

		const filesMap = new Map((filesData ?? []).map((f) => [f.name, f]));
		patientFiles = pfRows.map((pf) => {
			const f = filesMap.get(pf.file_name);
			return {
				name: pf.file_name,
				size: f?.size ?? null,
				mimetype: f?.mimetype ?? null,
				created_at: pf.created_at
			};
		});
	}

	// Fetch junction data and notes for all denials at once
	const denialIds = denials.map((d) => d.id);

	let denialInsurances: { denial_id: number; insurance_id: number }[] = [];
	let denialLabels: { denial_id: number; label_id: number }[] = [];
	let allNotes: Database['public']['Tables']['notes']['Row'][] = [];

	if (denialIds.length > 0) {
		const [insResult, lblResult, notesResult] = await Promise.all([
			supabase
				.from('denials_insurances')
				.select('denial_id, insurance_id')
				.in('denial_id', denialIds),
			supabase.from('denials_labels').select('denial_id, label_id').in('denial_id', denialIds),
			supabase
				.from('notes')
				.select(
					'*, created_by_user:users!public_notes_created_by_fkey(username), notes_files(file_name, files!notes_files_file_name_fkey(name, size, mimetype, created_at))'
				)
				.in('denial_id', denialIds)
				.order('created_at', { ascending: false })
		]);

		denialInsurances = insResult.data ?? [];
		denialLabels = lblResult.data ?? [];
		allNotes = notesResult.data ?? [];
		if (insResult.error != null) queryErrors.insurances = queryErrors.insurances ?? insResult.error;
		if (lblResult.error != null) queryErrors.labels = queryErrors.labels ?? lblResult.error;
		queryErrors.notes = notesResult.error;
	}

	const notesByDenial = new Map<number, typeof allNotes>();
	for (const note of allNotes) {
		const list = notesByDenial.get(note.denial_id) ?? [];
		list.push(note);
		notesByDenial.set(note.denial_id, list);
	}

	// Merge relations onto each denial
	const denialsWithRelations = denials.map((denial) => {
		const insIds = denialInsurances
			.filter((di) => di.denial_id === denial.id)
			.map((di) => di.insurance_id);
		const lblIds = denialLabels.filter((dl) => dl.denial_id === denial.id).map((dl) => dl.label_id);

		return {
			...denial,
			insurances: allInsurances.filter((ins) => insIds.includes(ins.id)),
			labels: allLabels.filter((lbl) => lblIds.includes(lbl.id)),
			notes: notesByDenial.get(denial.id) ?? []
		};
	});

	// Resolve Knowledge Base [[Title]] links in denial notes after patient.read succeeds.
	let knowledgeLinks: NoteKnowledgeLinkMap = {};
	const linkKeys = extractKnowledgeLinkTitlesFromMany(allNotes.map((n) => n.note));
	if (linkKeys.length > 0) {
		const kbAuth = await authorize(event, 'knowledge.read');
		if (kbAuth.allowed) {
			try {
				const resolved = await resolveKnowledgeTitles({ event, source: 'ui' }, linkKeys);
				knowledgeLinks = Object.assign({}, resolved);
			} catch {
				knowledgeLinks = {};
			}
		}
	}

	logAudit(buildEventContext(locals, user.id), 'view', 'patient', String(patientId));

	return {
		patient,
		denials: denialsWithRelations,
		allInsurances,
		allLabels,
		patientFiles,
		knowledgeLinks,
		failedQueries: failedSecondaryQueries(queryErrors)
	};
};

export const actions: Actions = {
	createDenial: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parseInt(params.patientId, 10);
		if (isNaN(patientId)) return fail(400, { error: 'Invalid patient ID' });

		await requirePermission(event, 'denial.create', {
			resourceType: 'denial',
			subjectPatientId: patientId
		});

		const formData = await request.formData();
		const serviceStartDate = formData.get('service_start_date') as string;
		if (!serviceStartDate) {
			return fail(400, { error: 'Service start date is required' });
		}

		const serviceEndDate = (formData.get('service_end_date') as string) || null;
		const { data: existingDenial, error: duplicateCheckError } =
			await findExactDenialByServiceDates(
				locals.supabase,
				patientId,
				serviceStartDate,
				serviceEndDate
			);
		if (duplicateCheckError) {
			return fail(500, { error: 'Could not check for an existing denial' });
		}
		if (existingDenial) {
			return fail(409, {
				error: 'A denial with the same service start and end dates already exists'
			});
		}

		const billedAmount = formData.get('billed_amount')
			? parseFloat(formData.get('billed_amount') as string)
			: null;
		const paidAmount = formData.get('paid_amount')
			? parseFloat(formData.get('paid_amount') as string)
			: null;
		const followUpDate = (formData.get('follow_up_date') as string) || null;

		const insuranceIds = formData
			.getAll('insurance_ids')
			.map(Number)
			.filter((n) => !isNaN(n));
		const labelIds = formData
			.getAll('label_ids')
			.map(Number)
			.filter((n) => !isNaN(n));
		const initialNote = (formData.get('initial_note') as string)?.trim();
		if (!initialNote) {
			return fail(400, { error: 'Note is required' });
		}

		const files = formData.getAll('files') as File[];
		const existingFileNames = formData.getAll('existing_files').map(String).filter(Boolean);
		const patientLinkedFilesResult = await getPatientLinkedFileNames(
			locals.supabase,
			existingFileNames
		);

		if (patientLinkedFilesResult.error) {
			return fail(400, { error: patientLinkedFilesResult.error.message });
		}

		if (patientLinkedFilesResult.data.length > 0) {
			return fail(400, {
				error: 'Patient attachments can only be managed from the patient record header.'
			});
		}

		const { data: denial, error: createError } = await createDenial(
			locals.supabase,
			{
				patient_id: patientId,
				service_start_date: serviceStartDate,
				service_end_date: serviceEndDate,
				billed_amount: billedAmount,
				paid_amount: paidAmount,
				follow_up_date: followUpDate
			},
			insuranceIds.length ? insuranceIds : undefined,
			labelIds.length ? labelIds : undefined
		);

		if (createError || !denial) {
			return fail(400, { error: createError?.message ?? 'Failed to create denial' });
		}
		const supabase = locals.supabase;
		const uploadedFilePaths: string[] = [];

		try {
			// Upload new files to storage
			for (const file of files) {
				if (!file.size || !file.name) continue;

				const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
				const now = new Date();
				const dateFolder = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;
				const storagePath = await getVersionedPath(supabase, dateFolder, safeName);

				const { error: uploadError } = await uploadFile(supabase, storagePath, file, {
					contentType: file.type
				});

				if (uploadError) {
					throw new Error(`Failed to upload ${file.name}: ${uploadError.message}`);
				}

				uploadedFilePaths.push(storagePath);

				const { error: fileDbError } = await supabase.from('files').insert({
					name: storagePath,
					size: file.size,
					mimetype: file.type || null
				});

				if (fileDbError) {
					throw new Error(`Failed to save file record: ${fileDbError.message}`);
				}
			}

			// Create the initial note
			const { data: note, error: noteError } = await createNote(supabase, {
				denial_id: denial.id,
				note: initialNote,
				created_by: user.id
			});

			if (noteError || !note) {
				throw new Error(noteError?.message ?? 'Failed to create note');
			}

			// Link uploaded files to note
			for (const filePath of uploadedFilePaths) {
				await supabase.from('notes_files').insert({
					note_id: note.id,
					file_name: filePath
				});
			}

			// Link existing files to note
			for (const fileName of existingFileNames) {
				const { data: existingFile } = await supabase
					.from('files')
					.select('name')
					.eq('name', fileName)
					.single();
				if (existingFile) {
					await supabase.from('notes_files').insert({
						note_id: note.id,
						file_name: fileName
					});
				}
			}
		} catch (err) {
			// Clean up uploaded files on failure
			if (uploadedFilePaths.length > 0) {
				await supabase.storage.from('files').remove(uploadedFilePaths);
				for (const fp of uploadedFilePaths) {
					await supabase.from('files').delete().eq('name', fp);
				}
			}
			const message = err instanceof Error ? err.message : 'Failed to save attachments';
			return fail(400, { error: message });
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'create', 'denial', String(denial.id));
		logAppEvent(eventContext, {
			eventName: 'denial.created',
			featureArea: 'denial',
			outcome: 'success',
			permissionKey: 'denial.create',
			resourceType: 'denial',
			resourceId: String(denial.id),
			subjectPatientId: patientId,
			subjectDenialId: denial.id
		});

		return { success: true };
	},

	updateDenial: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const formData = await request.formData();
		const denialId = parseInt(formData.get('id') as string, 10);
		if (isNaN(denialId)) return fail(400, { error: 'Invalid denial ID' });

		await requirePermission(event, 'denial.update', {
			resourceType: 'denial',
			resourceId: String(denialId),
			subjectDenialId: denialId
		});

		const serviceStartDate = formData.get('service_start_date') as string;
		if (!serviceStartDate) {
			return fail(400, { error: 'Service start date is required' });
		}

		const serviceEndDate = (formData.get('service_end_date') as string) || null;
		const billedAmount = formData.get('billed_amount')
			? parseFloat(formData.get('billed_amount') as string)
			: null;
		const paidAmount = formData.get('paid_amount')
			? parseFloat(formData.get('paid_amount') as string)
			: null;
		const followUpDate = (formData.get('follow_up_date') as string) || null;

		const insuranceIds = formData
			.getAll('insurance_ids')
			.map(Number)
			.filter((n) => !isNaN(n));
		const labelIds = formData
			.getAll('label_ids')
			.map(Number)
			.filter((n) => !isNaN(n));

		const { data: denial, error: updateError } = await updateDenial(
			locals.supabase,
			denialId,
			{
				service_start_date: serviceStartDate,
				service_end_date: serviceEndDate,
				billed_amount: billedAmount,
				paid_amount: paidAmount,
				follow_up_date: followUpDate
			},
			insuranceIds,
			labelIds
		);

		if (updateError || !denial) {
			return fail(400, { error: updateError?.message ?? 'Failed to update denial' });
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'update', 'denial', String(denialId));
		logAppEvent(eventContext, {
			eventName: 'denial.updated',
			featureArea: 'denial',
			outcome: 'success',
			permissionKey: 'denial.update',
			resourceType: 'denial',
			resourceId: String(denialId),
			subjectDenialId: denialId,
			metadata: { is_closed: denial.is_closed }
		});

		return { success: true };
	},

	deleteDenial: async (event) => {
		const { locals, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const formData = await request.formData();
		const denialId = parseInt(formData.get('id') as string, 10);
		if (isNaN(denialId)) return fail(400, { error: 'Invalid denial ID' });

		await requirePermission(event, 'denial.delete', {
			resourceType: 'denial',
			resourceId: String(denialId),
			subjectDenialId: denialId
		});

		const { data: subject, error: subjectError } = await locals.supabase
			.from('denials')
			.select('patient_id')
			.eq('id', denialId)
			.single();
		if (subjectError) return fail(400, { error: subjectError.message });
		const { error: deleteError } = await deleteDenial(locals.supabase, denialId);

		if (deleteError) {
			return fail(400, { error: deleteError.message });
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'delete', 'denial', String(denialId));
		logAppEvent(eventContext, {
			eventName: 'denial.deleted',
			featureArea: 'denial',
			outcome: 'success',
			permissionKey: 'denial.delete',
			resourceType: 'denial',
			resourceId: String(denialId),
			// The record is gone; retain its ID in resourceId without an invalid FK.
			subjectDenialId: null,
			subjectPatientId: subject.patient_id
		});

		return { success: true };
	},

	closeDenialAsPaid: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parsePositiveInt(params.patientId);
		if (!patientId) {
			return fail(400, { code: 'invalid_patient_id', error: 'Invalid patient ID.' });
		}

		const formData = await request.formData();
		const denialId = parsePositiveInt(formData.get('id'));

		const authzContext = {
			resourceType: 'denial',
			resourceId: denialId ? String(denialId) : undefined,
			subjectPatientId: patientId,
			subjectDenialId: denialId ?? undefined
		};

		const authzResult = await requirePermission(event, 'denial.close', authzContext);
		await requirePermission(event, 'denial.read', authzContext);

		if (!denialId) {
			return fail(400, { code: 'invalid_denial_id', error: 'Invalid denial ID.' });
		}

		const parsedAmount = parseStrictPaidAmount(formData.get('paid_amount'));
		if (!parsedAmount.ok) {
			return fail(400, { code: 'invalid_paid_amount', error: parsedAmount.error });
		}

		const rawNote = formData.get('note');
		if (rawNote !== null && typeof rawNote !== 'string') {
			return fail(400, { code: 'invalid_note', error: 'Invalid note.' });
		}
		const note = typeof rawNote === 'string' ? rawNote.trim() : '';

		const eventContext = buildEventContext(locals, user.id);
		const ipAddress = eventContext.ipAddress;
		const userAgent = request.headers.get('user-agent');

		const { data: rpcResult, error: rpcError } = await closeDenialAsPaid(locals.supabase, {
			patientId,
			denialId,
			paidAmount: parsedAmount.value,
			note: note || null,
			ipAddress,
			userAgent
		});

		if (rpcError) {
			if (isTaggedAuditWriteFailure(rpcError)) {
				return fail(500, {
					code: 'audit_write_failed',
					error: AUDIT_WRITE_FAILED_MESSAGE
				});
			}
			if (rpcError.code === '42501') {
				return fail(403, {
					code: 'forbidden',
					error: 'You do not have permission to close this denial.'
				});
			}
			console.error('[denial] close_denial_as_paid failed:', rpcError.code ?? 'unknown');
			return fail(500, {
				code: 'close_failed',
				error: 'Could not close denial. Please try again.'
			});
		}

		if (!rpcResult) {
			return fail(500, {
				code: 'close_failed',
				error: 'Could not close denial. Please try again.'
			});
		}

		if (!rpcResult.ok) {
			switch (rpcResult.code) {
				case 'already_closed':
					return fail(409, {
						code: 'already_closed',
						error: 'This denial is already closed'
					});
				case 'paid_label_missing':
					return fail(422, {
						code: 'paid_label_missing',
						error: 'The Paid label is missing. Ask an administrator to restore it.'
					});
				case 'paid_label_ambiguous':
					return fail(422, {
						code: 'paid_label_ambiguous',
						error:
							'Multiple Paid labels exist. Ask an administrator to resolve duplicate Paid labels.'
					});
				case 'denial_not_found':
					return fail(404, {
						code: 'denial_not_found',
						error: 'Denial not found for this patient.'
					});
				default:
					return fail(500, {
						code: 'close_failed',
						error: 'Could not close denial. Please try again.'
					});
			}
		}

		logAppEvent(
			{
				...eventContext,
				requestId: rpcResult.request_id ?? eventContext.requestId
			},
			{
				eventName: 'denial.closed',
				featureArea: 'denial',
				outcome: 'success',
				actorRoleIds: authzResult?.roleIds,
				permissionKey: 'denial.close',
				permissionSource: authzResult?.permissionSource,
				resourceType: 'denial',
				resourceId: String(denialId),
				subjectPatientId: patientId,
				subjectDenialId: denialId,
				metadata: {
					is_closed: true,
					via: 'close_as_paid',
					request_id: rpcResult.request_id,
					page_request_id: locals.requestId ?? null
				}
			}
		);

		return { success: true, denialId };
	},

	reopenDenial: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parsePositiveInt(params.patientId);
		if (!patientId) {
			return fail(400, { code: 'invalid_patient_id', error: 'Invalid patient ID.' });
		}

		const formData = await request.formData();
		const denialId = parsePositiveInt(formData.get('id'));

		const authzResult = await requirePermission(event, 'denial.reopen', {
			resourceType: 'denial',
			resourceId: denialId ? String(denialId) : undefined,
			subjectPatientId: patientId,
			subjectDenialId: denialId ?? undefined
		});

		if (!denialId) {
			return fail(400, { code: 'invalid_denial_id', error: 'Invalid denial ID.' });
		}

		const parsedReason = parseReopenReason(formData.get('reason'));
		if (!parsedReason.ok) {
			return fail(400, { code: 'invalid_reason', error: parsedReason.error });
		}
		const reason = parsedReason.reason;

		let serviceClient: ReturnType<typeof getDenialReopenClient>;
		try {
			serviceClient = getDenialReopenClient();
		} catch (caught) {
			console.error(
				'[denial] reopen client unavailable:',
				caught instanceof Error ? caught.message : 'unknown'
			);
			return fail(500, { error: 'Could not reopen denial. Please try again.' });
		}

		const { data: reopened, error: reopenError } = await reopenClosedDenial(serviceClient, {
			patientId,
			denialId
		});

		if (reopenError) {
			console.error('[denial] reopen failed:', reopenError.code ?? 'unknown');
			return fail(500, { error: 'Could not reopen denial. Please try again.' });
		}

		if (!reopened) {
			const { data: existing, error: lookupError } = await serviceClient
				.from('denials')
				.select('id, is_closed')
				.eq('id', denialId)
				.eq('patient_id', patientId)
				.maybeSingle();

			if (lookupError) {
				console.error('[denial] reopen lookup failed:', lookupError.code ?? 'unknown');
				return fail(500, { error: 'Could not reopen denial. Please try again.' });
			}

			if (!existing) {
				return fail(404, {
					code: 'denial_not_found',
					error: 'Denial not found for this patient.'
				});
			}

			if (!existing.is_closed) {
				return fail(409, {
					code: 'already_open',
					error: 'This denial is already open'
				});
			}

			return fail(500, { error: 'Could not reopen denial. Please try again.' });
		}

		const { error: noteError } = await createNote(serviceClient, {
			denial_id: denialId,
			note: reason,
			created_by: user.id
		});

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'reopen', 'denial', String(denialId), {
			endpoint: '/record/[patientId]?/reopenDenial'
		});
		logAppEvent(eventContext, {
			eventName: 'denial.reopened',
			featureArea: 'denial',
			outcome: 'success',
			actorRoleIds: authzResult.roleIds,
			permissionKey: 'denial.reopen',
			permissionSource: authzResult.permissionSource,
			resourceType: 'denial',
			resourceId: String(denialId),
			subjectPatientId: patientId,
			subjectDenialId: denialId,
			metadata: { reason }
		});

		if (noteError) {
			console.error('[denial] reopen note insert failed:', noteError);
			return fail(500, {
				code: 'note_failed',
				error: 'Denial was reopened but the reason could not be saved.'
			});
		}

		return { success: true, denialId };
	},

	createNote: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parseInt(params.patientId, 10);
		if (isNaN(patientId)) return fail(400, { error: 'Invalid patient ID' });

		const formData = await request.formData();
		const noteText = (formData.get('note') as string)?.trim();
		const denialId = parseInt(formData.get('denial_id') as string, 10);
		const files = formData.getAll('files') as File[];
		const existingFileNames = formData.getAll('existing_files').map(String).filter(Boolean);

		if (!noteText) return fail(400, { error: 'Note text is required' });
		if (isNaN(denialId)) return fail(400, { error: 'Invalid denial ID' });

		const supabase = locals.supabase;
		await requirePermission(event, 'note.create', {
			resourceType: 'note',
			subjectPatientId: patientId,
			subjectDenialId: denialId
		});

		const { data: patientDenial, error: patientDenialError } = await supabase
			.from('denials')
			.select('id')
			.eq('id', denialId)
			.eq('patient_id', patientId)
			.maybeSingle();

		if (patientDenialError) {
			return fail(500, { error: 'Could not validate the selected denial' });
		}
		if (!patientDenial) {
			return fail(400, { error: 'The selected denial does not belong to this patient' });
		}

		const patientLinkedFilesResult = await getPatientLinkedFileNames(supabase, existingFileNames);

		if (patientLinkedFilesResult.error) {
			return fail(400, { error: patientLinkedFilesResult.error.message });
		}

		if (patientLinkedFilesResult.data.length > 0) {
			return fail(400, {
				error: 'Patient attachments can only be managed from the patient record header.'
			});
		}

		const uploadedFilePaths: string[] = [];

		try {
			// Upload files to storage
			for (const file of files) {
				if (!file.size || !file.name) continue;

				const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
				const now = new Date();
				const dateFolder = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;
				const storagePath = await getVersionedPath(supabase, dateFolder, safeName);

				const { error: uploadError } = await uploadFile(supabase, storagePath, file, {
					contentType: file.type
				});

				if (uploadError) {
					throw new Error(`Failed to upload ${file.name}: ${uploadError.message}`);
				}

				uploadedFilePaths.push(storagePath);

				// Insert into files table
				const { error: fileDbError } = await supabase.from('files').insert({
					name: storagePath,
					size: file.size,
					mimetype: file.type || null
				});

				if (fileDbError) {
					throw new Error(`Failed to save file record: ${fileDbError.message}`);
				}
			}

			// Create the note
			const { data: note, error: noteError } = await createNote(supabase, {
				note: noteText,
				denial_id: denialId,
				created_by: user.id
			});

			if (noteError || !note) {
				throw new Error(noteError?.message ?? 'Failed to create note');
			}

			// Link uploaded files to note via notes_files junction
			for (const filePath of uploadedFilePaths) {
				await supabase.from('notes_files').insert({
					note_id: note.id,
					file_name: filePath
				});
			}

			// Link existing files to note via notes_files junction
			for (const fileName of existingFileNames) {
				// Verify the file exists before linking
				const { data: existingFile } = await supabase
					.from('files')
					.select('name')
					.eq('name', fileName)
					.single();
				if (existingFile) {
					await supabase.from('notes_files').insert({
						note_id: note.id,
						file_name: fileName
					});
				}
			}

			const eventContext = buildEventContext(locals, user.id);
			logAudit(eventContext, 'create', 'note', String(note.id), { denialId });
			logAppEvent(eventContext, {
				eventName: 'note.created',
				featureArea: 'note',
				outcome: 'success',
				permissionKey: 'note.create',
				resourceType: 'note',
				resourceId: String(note.id),
				subjectPatientId: patientId,
				subjectDenialId: denialId
			});

			return { success: true };
		} catch (err) {
			// Clean up uploaded files on failure
			if (uploadedFilePaths.length > 0) {
				await supabase.storage.from('files').remove(uploadedFilePaths);
				for (const fp of uploadedFilePaths) {
					await supabase.from('files').delete().eq('name', fp);
				}
			}

			const message = err instanceof Error ? err.message : 'Failed to create note';
			return fail(400, { error: message });
		}
	},

	deleteNote: async (event) => {
		const { locals, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const formData = await request.formData();
		const noteId = parseInt(formData.get('id') as string, 10);
		if (isNaN(noteId)) return fail(400, { error: 'Invalid note ID' });

		await requirePermission(event, 'note.delete', {
			resourceType: 'note',
			resourceId: String(noteId)
		});

		const { error: deleteError } = await deleteNote(locals.supabase, noteId);

		if (deleteError) {
			return fail(400, { error: deleteError.message });
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'delete', 'note', String(noteId));
		logAppEvent(eventContext, {
			eventName: 'note.deleted',
			featureArea: 'note',
			outcome: 'success',
			permissionKey: 'note.delete',
			resourceType: 'note',
			resourceId: String(noteId)
		});

		return { success: true };
	},

	updateNote: async (event) => {
		const { locals, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const formData = await request.formData();
		const noteId = parseInt(formData.get('id') as string, 10);

		await requirePermission(event, 'note.update', {
			resourceType: 'note',
			resourceId: String(noteId)
		});
		const patientId = parseInt(formData.get('patient_id') as string, 10);
		const noteText = (formData.get('note') as string)?.trim();
		const newFiles = formData.getAll('files') as File[];
		const addFiles = formData
			.getAll('add_files')
			.map((v) => v.toString())
			.filter(Boolean);
		const existingFiles = formData
			.getAll('existing_files')
			.map((v) => v.toString())
			.filter(Boolean);
		const removeFiles = formData
			.getAll('remove_files')
			.map((v) => v.toString())
			.filter(Boolean);
		const filesToAssociate = [...addFiles, ...existingFiles];
		const patientLinkedFilesResult = await getPatientLinkedFileNames(
			locals.supabase,
			filesToAssociate
		);

		if (patientLinkedFilesResult.error) {
			return fail(400, { error: patientLinkedFilesResult.error.message });
		}

		if (patientLinkedFilesResult.data.length > 0) {
			return fail(400, {
				error: 'Patient attachments can only be managed from the patient record header.'
			});
		}

		if (isNaN(noteId)) return fail(400, { error: 'Invalid note ID' });
		if (!noteText) return fail(400, { error: 'Note text is required' });

		const supabase = locals.supabase;
		const uploadedFilePaths: string[] = [];

		try {
			const { error: updateError } = await updateNote(supabase, noteId, {
				note: noteText,
				modified_by: user.id
			});

			if (updateError) {
				return fail(400, { error: updateError.message });
			}

			// Upload new files to storage
			for (const file of newFiles) {
				if (!file.size || !file.name) continue;

				const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
				const now = new Date();
				const dateFolder = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;
				const storagePath = await getVersionedPath(supabase, dateFolder, safeName);

				const { error: uploadError } = await uploadFile(supabase, storagePath, file, {
					contentType: file.type
				});

				if (uploadError) {
					throw new Error(`Failed to upload ${file.name}: ${uploadError.message}`);
				}

				uploadedFilePaths.push(storagePath);

				const { error: fileDbError } = await supabase.from('files').insert({
					name: storagePath,
					size: file.size,
					mimetype: file.type || null
				});

				if (fileDbError) {
					throw new Error(`Failed to save file record: ${fileDbError.message}`);
				}

				await supabase.from('notes_files').insert({
					note_id: noteId,
					file_name: storagePath
				});
			}

			// Remove file associations
			if (removeFiles.length > 0) {
				for (const fileName of removeFiles) {
					await supabase
						.from('notes_files')
						.delete()
						.eq('note_id', noteId)
						.eq('file_name', fileName);
				}
			}

			// Associate existing files (add_files from edit mode, existing_files from notes with no prior attachments)
			if (filesToAssociate.length > 0) {
				const rows = filesToAssociate.map((fileName) => ({ note_id: noteId, file_name: fileName }));
				await supabase.from('notes_files').upsert(rows, { onConflict: 'note_id,file_name' });
			}

			const eventContext = buildEventContext(locals, user.id);
			logAudit(eventContext, 'update', 'note', String(noteId));
			logAppEvent(eventContext, {
				eventName: 'note.updated',
				featureArea: 'note',
				outcome: 'success',
				permissionKey: 'note.update',
				resourceType: 'note',
				resourceId: String(noteId),
				subjectPatientId: isNaN(patientId) ? null : patientId
			});

			return { success: true };
		} catch (err) {
			// Clean up uploaded files on failure
			if (uploadedFilePaths.length > 0) {
				await supabase.storage.from('files').remove(uploadedFilePaths);
				for (const fp of uploadedFilePaths) {
					await supabase.from('files').delete().eq('name', fp);
				}
			}

			const message = err instanceof Error ? err.message : 'Failed to update note';
			return fail(400, { error: message });
		}
	},

	updateInsuranceNote: async (event) => {
		const { locals, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const formData = await request.formData();
		const insuranceId = parseInt(formData.get('id') as string, 10);
		const noteText = (formData.get('note') as string)?.trim() || null;

		if (isNaN(insuranceId)) return fail(400, { error: 'Invalid insurance ID' });

		await requirePermission(event, 'insurance.update', {
			resourceType: 'insurance',
			resourceId: String(insuranceId)
		});

		const { error: updateError } = await updateInsurance(locals.supabase, insuranceId, {
			note: noteText
		});

		if (updateError) {
			return fail(400, { error: updateError.message });
		}

		logAudit(buildEventContext(locals, user.id), 'update', 'insurance', String(insuranceId));

		return { success: true };
	},

	uploadPatientFile: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parseInt(params.patientId, 10);
		if (isNaN(patientId)) return fail(400, { error: 'Invalid patient ID' });

		await requirePermission(event, 'file.upload', {
			resourceType: 'patient_file',
			subjectPatientId: patientId
		});

		const formData = await request.formData();
		const files = formData.getAll('files') as File[];

		if (!files.length || !files[0].size) {
			return fail(400, { error: 'No files selected' });
		}

		const supabase = locals.supabase;
		const uploadedFilePaths: string[] = [];

		try {
			for (const file of files) {
				if (!file.size || !file.name) continue;

				const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
				const storagePath = await getPatientFilePath(supabase, patientId, safeName);

				const { error: uploadError } = await uploadFile(supabase, storagePath, file, {
					contentType: file.type
				});

				if (uploadError) {
					throw new Error(`Failed to upload ${file.name}: ${uploadError.message}`);
				}

				uploadedFilePaths.push(storagePath);

				const { error: fileDbError } = await supabase.from('files').insert({
					name: storagePath,
					size: file.size,
					mimetype: file.type || null
				});

				if (fileDbError) {
					throw new Error(`Failed to save file record: ${fileDbError.message}`);
				}

				await supabase.from('patients_files').insert({
					patient_id: patientId,
					file_name: storagePath
				});
			}

			const eventContext = buildEventContext(locals, user.id);
			logAudit(eventContext, 'upload', 'patient_file', String(patientId), {
				fileCount: uploadedFilePaths.length
			});
			logAppEvent(eventContext, {
				eventName: 'file.uploaded',
				featureArea: 'file',
				outcome: 'success',
				permissionKey: 'file.upload',
				resourceType: 'patient_file',
				resourceId: String(patientId),
				subjectPatientId: patientId,
				count: uploadedFilePaths.length
			});

			return { success: true };
		} catch (err) {
			// Clean up on failure
			if (uploadedFilePaths.length > 0) {
				await supabase.storage.from('files').remove(uploadedFilePaths);
				for (const fp of uploadedFilePaths) {
					await supabase.from('files').delete().eq('name', fp);
					await supabase.from('patients_files').delete().eq('file_name', fp);
				}
			}
			const message = err instanceof Error ? err.message : 'Failed to upload files';
			return fail(400, { error: message });
		}
	},

	removePatientFile: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parseInt(params.patientId, 10);
		if (isNaN(patientId)) return fail(400, { error: 'Invalid patient ID' });

		await requirePermission(event, 'file.delete', {
			resourceType: 'patient_file',
			subjectPatientId: patientId
		});

		const formData = await request.formData();
		const fileName = formData.get('file_name') as string;
		if (!fileName) return fail(400, { error: 'File name is required' });

		const supabase = locals.supabase;
		const { data: patientFile, error: patientFileError } = await supabase
			.from('patients_files')
			.select('file_name')
			.eq('patient_id', patientId)
			.eq('file_name', fileName)
			.maybeSingle();

		if (patientFileError) {
			return fail(400, { error: patientFileError.message });
		}

		if (!patientFile) {
			return fail(404, { error: 'Patient file not found' });
		}

		const { error: storageDeleteError } = await supabase.storage.from('files').remove([fileName]);

		if (storageDeleteError) {
			return fail(400, { error: storageDeleteError.message });
		}

		// Remove the patient-file link
		const { error: unlinkError } = await supabase
			.from('patients_files')
			.delete()
			.eq('patient_id', patientId)
			.eq('file_name', fileName);

		if (unlinkError) {
			return fail(400, { error: unlinkError.message });
		}

		const { error: fileDeleteError } = await supabase.from('files').delete().eq('name', fileName);

		if (fileDeleteError) {
			return fail(400, { error: fileDeleteError.message });
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'delete', 'patient_file', String(patientId), { fileName });
		logAppEvent(eventContext, {
			eventName: 'file.deleted',
			featureArea: 'file',
			outcome: 'success',
			permissionKey: 'file.delete',
			resourceType: 'patient_file',
			resourceId: String(patientId),
			subjectPatientId: patientId
		});

		return { success: true };
	},

	updatePatient: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parsePositiveInt(params.patientId);
		if (!patientId) return fail(400, { error: 'Invalid patient ID' });

		await requirePermission(event, 'patient.update', {
			resourceType: 'patient',
			resourceId: String(patientId),
			subjectPatientId: patientId
		});

		const formData = await request.formData();
		const rawFirstName = formData.get('first_name');
		const rawLastName = formData.get('last_name');
		const rawDateOfBirth = formData.get('date_of_birth');
		const rawOaPid = formData.get('oa_pid');
		const rawNote = formData.get('note');

		const first_name = typeof rawFirstName === 'string' ? rawFirstName.trim() : '';
		const last_name = typeof rawLastName === 'string' ? rawLastName.trim() : '';
		const date_of_birth = typeof rawDateOfBirth === 'string' ? rawDateOfBirth.trim() : '';
		const oa_pid = normalizeOfficeAllyPid(typeof rawOaPid === 'string' ? rawOaPid : null);
		const note = typeof rawNote === 'string' ? rawNote.trim() || null : null;

		const filesToRemove = formData
			.getAll('remove_files')
			.filter((value): value is string => typeof value === 'string')
			.map((value) => value.trim())
			.filter(Boolean);
		const newFiles = formData
			.getAll('files')
			.filter(
				(value): value is File => value instanceof File && value.size > 0 && Boolean(value.name)
			);

		if (newFiles.length > 0) {
			await requirePermission(event, 'file.upload', {
				resourceType: 'patient_file',
				resourceId: String(patientId),
				subjectPatientId: patientId
			});
		}

		if (filesToRemove.length > 0) {
			await requirePermission(event, 'file.delete', {
				resourceType: 'patient_file',
				resourceId: String(patientId),
				subjectPatientId: patientId
			});
		}

		if (!first_name) return fail(400, { error: 'First name is required' });
		if (!last_name) return fail(400, { error: 'Last name is required' });
		if (!isValidIsoDate(date_of_birth)) {
			return fail(400, { error: 'A valid date of birth is required' });
		}

		const supabase = locals.supabase;

		const { error: updateError } = await updatePatient(supabase, patientId, {
			first_name,
			last_name,
			date_of_birth,
			note,
			oa_pid
		});
		if (updateError) {
			return fail(500, { error: 'Failed to update patient' });
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'update', 'patient', String(patientId), { field: 'patient' });
		logAppEvent(eventContext, {
			eventName: 'patient.updated',
			featureArea: 'patient',
			outcome: 'success',
			permissionKey: 'patient.update',
			resourceType: 'patient',
			resourceId: String(patientId),
			subjectPatientId: patientId,
			metadata: { field: 'patient' }
		});

		const uploadedFilePaths: string[] = [];
		try {
			// Remove files marked for deletion (verify they belong to this patient first)
			for (const fileName of filesToRemove) {
				const { data: pf, error: ownershipError } = await supabase
					.from('patients_files')
					.select('file_name')
					.eq('patient_id', patientId)
					.eq('file_name', fileName)
					.maybeSingle();
				if (ownershipError) {
					throw new Error(`Failed to verify ${fileName}: ${ownershipError.message}`);
				}
				if (!pf) continue;

				const { error: storageDeleteError } = await supabase.storage
					.from('files')
					.remove([fileName]);
				if (storageDeleteError) {
					throw new Error(`Failed to remove ${fileName}: ${storageDeleteError.message}`);
				}

				const { error: unlinkError } = await supabase
					.from('patients_files')
					.delete()
					.eq('patient_id', patientId)
					.eq('file_name', fileName);
				if (unlinkError) {
					throw new Error(`Failed to unlink ${fileName}: ${unlinkError.message}`);
				}

				const { error: fileDeleteError } = await supabase
					.from('files')
					.delete()
					.eq('name', fileName);
				if (fileDeleteError) {
					throw new Error(
						`Failed to delete file record for ${fileName}: ${fileDeleteError.message}`
					);
				}
			}

			// Upload new files and link them to this patient
			for (const file of newFiles) {
				const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
				const storagePath = await getPatientFilePath(supabase, patientId, safeName);

				const { error: uploadError } = await uploadFile(supabase, storagePath, file, {
					contentType: file.type
				});
				if (uploadError) {
					throw new Error(`Failed to upload ${file.name}: ${uploadError.message}`);
				}

				uploadedFilePaths.push(storagePath);

				const { error: fileDbError } = await supabase
					.from('files')
					.insert({ name: storagePath, size: file.size, mimetype: file.type || null });
				if (fileDbError) {
					throw new Error(`Failed to save file record for ${file.name}: ${fileDbError.message}`);
				}

				const { error: linkError } = await supabase
					.from('patients_files')
					.insert({ patient_id: patientId, file_name: storagePath });
				if (linkError) {
					throw new Error(`Failed to link ${file.name}: ${linkError.message}`);
				}
			}
		} catch (err) {
			if (uploadedFilePaths.length > 0) {
				await supabase.storage.from('files').remove(uploadedFilePaths);
				for (const fp of uploadedFilePaths) {
					await supabase.from('patients_files').delete().eq('file_name', fp);
					await supabase.from('files').delete().eq('name', fp);
				}
			}
			const detail = err instanceof Error ? err.message : 'Failed to save files';
			return fail(400, {
				patientSaved: true,
				error: `Patient details were saved, but file changes failed: ${detail}`
			});
		}

		return { success: true };
	},

	copyDenial: async (event) => {
		const { locals, params, request } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const patientId = parseInt(params.patientId, 10);
		if (isNaN(patientId)) return fail(400, { error: 'Invalid patient ID' });

		await requirePermission(event, 'denial.create', {
			resourceType: 'denial',
			subjectPatientId: patientId
		});

		const formData = await request.formData();

		const sourceDenialId = parseInt(formData.get('source_denial_id') as string, 10);
		if (isNaN(sourceDenialId)) return fail(400, { error: 'Invalid source denial ID' });

		const serviceStartDate = formData.get('service_start_date') as string;
		if (!serviceStartDate) return fail(400, { error: 'Service start date is required' });

		const serviceEndDate = (formData.get('service_end_date') as string) || null;
		const billedAmount = formData.get('billed_amount')
			? parseFloat(formData.get('billed_amount') as string)
			: null;
		const paidAmount = formData.get('paid_amount')
			? parseFloat(formData.get('paid_amount') as string)
			: null;
		const followUpDate = (formData.get('follow_up_date') as string) || null;

		const insuranceIds = formData
			.getAll('insurance_ids')
			.map(Number)
			.filter((n) => !isNaN(n));
		const labelIds = formData
			.getAll('label_ids')
			.map(Number)
			.filter((n) => !isNaN(n));
		const copyNoteIds = formData
			.getAll('copy_note_ids')
			.map(Number)
			.filter((n) => !isNaN(n));

		const supabase = locals.supabase;

		// Create the new denial
		const { data: newDenial, error: createError } = await createDenial(
			supabase,
			{
				patient_id: patientId,
				service_start_date: serviceStartDate,
				service_end_date: serviceEndDate,
				billed_amount: billedAmount,
				paid_amount: paidAmount,
				follow_up_date: followUpDate,
				is_closed: false
			},
			insuranceIds.length ? insuranceIds : undefined,
			labelIds.length ? labelIds : undefined
		);

		if (createError || !newDenial) {
			return fail(400, { error: createError?.message ?? 'Failed to create denial' });
		}

		// Copy selected notes (re-fetched server-side to prevent client tampering)
		if (copyNoteIds.length > 0) {
			const { data: sourceNotes } = await supabase
				.from('notes')
				.select('id, note, notes_files(file_name)')
				.eq('denial_id', sourceDenialId)
				.in('id', copyNoteIds);

			if (sourceNotes?.length) {
				for (const sourceNote of sourceNotes) {
					const { data: newNote } = await createNote(supabase, {
						denial_id: newDenial.id,
						note: sourceNote.note,
						created_by: user.id
					});

					if (newNote && sourceNote.notes_files?.length) {
						await supabase.from('notes_files').insert(
							sourceNote.notes_files.map((nf) => ({
								note_id: newNote.id,
								file_name: nf.file_name
							}))
						);
					}
				}
			}
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'create', 'denial', String(newDenial.id), {
			copied_from: sourceDenialId
		});
		logAppEvent(eventContext, {
			eventName: 'denial.created',
			featureArea: 'denial',
			outcome: 'success',
			permissionKey: 'denial.create',
			resourceType: 'denial',
			resourceId: String(newDenial.id),
			subjectPatientId: patientId,
			subjectDenialId: newDenial.id,
			metadata: { copied_from: sourceDenialId }
		});

		return { success: true };
	}
};
