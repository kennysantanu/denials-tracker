import { z } from 'zod';
import { isValidIsoDate, isValidYearMonth } from '$lib/authorization/dates';
import {
	AUTHORIZATION_SORT_COLUMNS,
	AUTHORIZATION_SORT_DIRECTIONS,
	AUTHORIZATION_STATUSES,
	CLOSED_FILTERS,
	RENEWAL_PROGRESSES,
	REQUEST_METHODS
} from '$lib/authorization/types';

const MAX_PG_INTEGER = 2147483647;

const positiveSafeInt = (label: string) =>
	z.preprocess(
		(val) => {
			if (typeof val === 'string') {
				const trimmed = val.trim();
				if (/^\d+$/.test(trimmed)) return Number(trimmed);
				return val;
			}
			return val;
		},
		z
			.number({ message: `${label} must be a positive whole number` })
			.int(`${label} must be a positive whole number`)
			.positive(`${label} must be greater than zero`)
			.refine((n) => Number.isSafeInteger(n), `${label} is out of safe range`)
	);

const optionalPositiveSafeInt = (label: string) =>
	z.preprocess(
		(val) => {
			if (val === undefined || val === null) return null;
			if (typeof val === 'string') {
				const trimmed = val.trim();
				if (trimmed === '') return null;
				if (/^\d+$/.test(trimmed)) return Number(trimmed);
				return val;
			}
			return val;
		},
		z
			.number({ message: `${label} must be a positive whole number` })
			.int(`${label} must be a positive whole number`)
			.positive(`${label} must be greater than zero`)
			.refine((n) => Number.isSafeInteger(n), `${label} is out of safe range`)
			.nullable()
	);

const optionalPositiveQty = z.preprocess(
	(val) => {
		if (val === undefined || val === null) return null;
		if (typeof val === 'string') {
			const trimmed = val.trim();
			if (trimmed === '') return null;
			if (/^\d+$/.test(trimmed)) return Number(trimmed);
			return val;
		}
		return val;
	},
	z
		.number({ message: 'Approved quantity must be a positive whole number' })
		.int('Approved quantity must be a positive whole number')
		.positive('Approved quantity must be greater than zero')
		.max(MAX_PG_INTEGER, 'Approved quantity exceeds maximum allowed value')
		.nullable()
);

const optionalTrimmedText = (label: string, maxLength: number) =>
	z.preprocess(
		(val) => {
			if (val === undefined || val === null) return null;
			if (typeof val === 'string') {
				const trimmed = val.trim();
				return trimmed.length === 0 ? null : trimmed;
			}
			return val;
		},
		z
			.string({ message: `${label} must be text` })
			.min(1, `${label} cannot be blank`)
			.max(maxLength, `${label} must be ${maxLength} characters or fewer`)
			.nullable()
	);

const requiredIsoDate = (label: string) =>
	z
		.string({ message: `${label} is required` })
		.trim()
		.refine((v) => isValidIsoDate(v), `${label} must be a valid YYYY-MM-DD calendar date`);

const optionalIsoDate = (label: string) =>
	z.preprocess(
		(val) => {
			if (val === undefined || val === null) return null;
			if (typeof val === 'string') {
				const trimmed = val.trim();
				return trimmed.length === 0 ? null : trimmed;
			}
			return val;
		},
		z
			.string({ message: `${label} must be a YYYY-MM-DD calendar date` })
			.refine((v) => isValidIsoDate(v), `${label} must be a valid YYYY-MM-DD calendar date`)
			.nullable()
	);

const optionalRequestMethod = z.preprocess(
	(val) => {
		if (val === undefined || val === null) return null;
		if (typeof val === 'string') {
			const trimmed = val.trim();
			return trimmed.length === 0 ? null : trimmed;
		}
		return val;
	},
	z
		.enum(REQUEST_METHODS, {
			message: 'Request method must be Online, Fax, or Paper'
		})
		.nullable()
);

/**
 * Preserves the exact database `updated_at` timestamp string without parsing
 * or reformatting through JavaScript `Date` (retains microsecond precision).
 */
export const opaqueUpdatedAtSchema = z
	.string({ message: 'Concurrency token is required' })
	.refine((v) => v.trim().length > 0, 'Concurrency token is required')
	.refine((v) => v.length <= 64, 'Invalid concurrency token');

const newPatientSchema = z
	.object({
		first_name: z
			.string({ message: 'First name is required' })
			.trim()
			.min(1, 'First name is required')
			.max(200, 'First name must be 200 characters or fewer'),
		last_name: z
			.string({ message: 'Last name is required' })
			.trim()
			.min(1, 'Last name is required')
			.max(200, 'Last name must be 200 characters or fewer'),
		date_of_birth: requiredIsoDate('Date of birth')
	})
	.strict();

const authorizationFieldsShape = {
	facility_id: positiveSafeInt('Facility'),
	insurance_id: positiveSafeInt('Insurance'),
	auth_number: optionalTrimmedText('Authorization number', 150),
	member_id: optionalTrimmedText('Member ID', 150),
	qty: optionalPositiveQty,
	start_date: optionalIsoDate('Start date'),
	end_date: optionalIsoDate('End date'),
	renew_on: optionalIsoDate('Renewal date'),
	request_method: optionalRequestMethod,
	notes: optionalTrimmedText('Notes', 5000)
};

function validatePairedDates(
	data: { start_date: string | null; end_date: string | null },
	ctx: z.RefinementCtx
): void {
	const hasStart = data.start_date !== null;
	const hasEnd = data.end_date !== null;

	if (hasStart !== hasEnd) {
		ctx.addIssue({
			code: 'custom',
			path: [hasStart ? 'end_date' : 'start_date'],
			message: 'Start date and end date must both be provided or both be empty'
		});
		return;
	}

	if (data.start_date !== null && data.end_date !== null && data.start_date > data.end_date) {
		ctx.addIssue({
			code: 'custom',
			path: ['end_date'],
			message: 'End date must be on or after start date'
		});
	}
}

export const authorizationFieldsSchema = z
	.object(authorizationFieldsShape)
	.strict()
	.superRefine(validatePairedDates);

export const createAuthorizationSchema = z
	.object({
		patient_mode: z.enum(['existing', 'new']),
		patient_id: optionalPositiveSafeInt('Patient'),
		new_patient: newPatientSchema.nullable().optional(),
		...authorizationFieldsShape
	})
	.strict()
	.superRefine((data, ctx) => {
		validatePairedDates(data, ctx);

		if (data.patient_mode === 'existing') {
			if (data.patient_id === null) {
				ctx.addIssue({
					code: 'custom',
					path: ['patient_id'],
					message: 'Select an existing patient'
				});
			}
			if (data.new_patient != null) {
				ctx.addIssue({
					code: 'custom',
					path: ['new_patient'],
					message: 'New patient details cannot be combined with an existing patient'
				});
			}
		} else {
			if (data.new_patient == null) {
				ctx.addIssue({
					code: 'custom',
					path: ['new_patient'],
					message: 'Enter new patient details'
				});
			}
			if (data.patient_id !== null) {
				ctx.addIssue({
					code: 'custom',
					path: ['patient_id'],
					message: 'Existing patient ID cannot be combined with inline patient creation'
				});
			}
		}
	});

export const updateAuthorizationSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema,
		...authorizationFieldsShape
	})
	.strict()
	.superRefine(validatePairedDates);

export const correctAuthorizationSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema,
		auth_number: optionalTrimmedText('Authorization number', 150),
		member_id: optionalTrimmedText('Member ID', 150),
		notes: optionalTrimmedText('Notes', 5000),
		confirm_correction: z.literal(true, {
			message: 'Confirm historical correction before saving'
		})
	})
	.strict();

export const setAuthorizationClosedSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema,
		closed: z.boolean()
	})
	.strict();

export const deleteAuthorizationSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema
	})
	.strict();

export const requestRenewalSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema
	})
	.strict();

export const undoRequestSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema
	})
	.strict();

export const receiveRenewalSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema,
		...authorizationFieldsShape
	})
	.strict()
	.superRefine(validatePairedDates);

export const undoReceiptSchema = z
	.object({
		id: positiveSafeInt('Authorization ID'),
		expected_updated_at: opaqueUpdatedAtSchema,
		successor_id: positiveSafeInt('Successor authorization ID'),
		successor_expected_updated_at: opaqueUpdatedAtSchema,
		confirm_undo: z.literal(true, {
			message: 'Confirm receipt reversal before continuing'
		})
	})
	.strict()
	.superRefine((data, ctx) => {
		if (data.id === data.successor_id) {
			ctx.addIssue({
				code: 'custom',
				path: ['successor_id'],
				message: 'Successor authorization must differ from predecessor'
			});
		}
	});

const optionalBooleanParam = z.preprocess((val) => {
	if (val === undefined || val === null || val === '') return undefined;
	if (typeof val === 'boolean') return val;
	if (val === 'true' || val === '1') return true;
	if (val === 'false' || val === '0') return false;
	return val;
}, z.boolean().optional());

const optionalPageParam = z.preprocess((val) => {
	if (val === undefined || val === null || val === '') return undefined;
	if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
	return val;
}, z.number().int().positive().max(100000).optional());

const optionalPageSizeParam = z.preprocess((val) => {
	if (val === undefined || val === null || val === '') return undefined;
	if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
	return val;
}, z.number().int().min(1).max(100).optional());

const optionalFilterEnum = <T extends readonly [string, ...string[]]>(values: T) =>
	z.preprocess((val) => {
		if (val === undefined || val === null) return null;
		if (typeof val === 'string') {
			const trimmed = val.trim();
			return trimmed.length === 0 ? null : trimmed;
		}
		return val;
	}, z.enum(values).nullable());

export const authorizationFiltersSchema = z
	.object({
		sort: z
			.enum(
				AUTHORIZATION_SORT_COLUMNS.map(({ key }) => key),
				{ message: 'Invalid sort column.' }
			)
			.nullable()
			.default(null),
		dir: z
			.enum(AUTHORIZATION_SORT_DIRECTIONS, { message: 'Invalid sort direction.' })
			.default('asc'),
		search: optionalTrimmedText('Search', 200),
		patientId: optionalPositiveSafeInt('Patient'),
		facilityId: optionalPositiveSafeInt('Facility'),
		insuranceId: optionalPositiveSafeInt('Insurance'),
		closed: optionalFilterEnum(CLOSED_FILTERS).transform((v) => v ?? 'open'),
		status: optionalFilterEnum(AUTHORIZATION_STATUSES),
		progress: optionalFilterEnum(RENEWAL_PROGRESSES),
		renewFrom: optionalIsoDate('Renew from'),
		renewBefore: optionalIsoDate('Renew before'),
		page: optionalPageParam.transform((v) => v ?? 1),
		pageSize: optionalPageSizeParam.transform((v) => v ?? 25)
	})
	.strict()
	.superRefine((data, ctx) => {
		if (
			data.renewFrom !== null &&
			data.renewBefore !== null &&
			data.renewFrom >= data.renewBefore
		) {
			ctx.addIssue({
				code: 'custom',
				path: ['renewBefore'],
				message: 'Renewal upper bound must be after lower bound'
			});
		}
	});

export const renewalMonthSchema = z
	.object({
		month: z
			.string({ message: 'Month is required' })
			.trim()
			.refine((v) => isValidYearMonth(v), 'Month must be a valid YYYY-MM calendar month'),
		facilityId: optionalPositiveSafeInt('Facility'),
		insuranceId: optionalPositiveSafeInt('Insurance'),
		progress: optionalFilterEnum(RENEWAL_PROGRESSES),
		status: optionalFilterEnum(AUTHORIZATION_STATUSES),
		includeEarlier: optionalBooleanParam.transform((v) => v ?? true),
		page: optionalPageParam.transform((v) => v ?? 1),
		pageSize: optionalPageSizeParam.transform((v) => v ?? 25)
	})
	.strict();

export const patientLookupSchema = z
	.object({
		first_name: optionalTrimmedText('First name', 200),
		last_name: optionalTrimmedText('Last name', 200),
		date_of_birth: optionalIsoDate('Date of birth')
	})
	.strict()
	.superRefine((data, ctx) => {
		const first = data.first_name ?? '';
		const last = data.last_name ?? '';
		const hasDob = data.date_of_birth !== null;
		const meaningful =
			hasDob || first.length >= 2 || last.length >= 2 || (first.length >= 1 && last.length >= 1);

		if (!meaningful) {
			ctx.addIssue({
				code: 'custom',
				path: ['last_name'],
				message: 'Enter at least 2 characters of a name or a date of birth to search.'
			});
		}
	});
