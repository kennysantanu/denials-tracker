import { describe, expect, it } from 'vitest';
import {
	authorizationFieldsSchema,
	authorizationFiltersSchema,
	correctAuthorizationSchema,
	createAuthorizationSchema,
	receiveRenewalSchema,
	renewalMonthSchema,
	requestRenewalSchema,
	resetToRequestedSchema,
	undoRequestSchema,
	updateAuthorizationSchema
} from './authorization';

const BASE_FIELDS = {
	facility_id: 10,
	insurance_id: 20,
	auth_number: '  000123-A  ',
	member_id: '  MEM-456  ',
	qty: 36,
	start_date: '2026-12-01',
	end_date: '2027-02-28',
	renew_on: '2027-02-10',
	request_method: 'Online' as const,
	notes: '  Approved for 3x weekly  '
};

describe('authorizationFieldsSchema', () => {
	it('accepts full fields and trims text values', () => {
		const parsed = authorizationFieldsSchema.parse(BASE_FIELDS);
		expect(parsed).toEqual({
			facility_id: 10,
			insurance_id: 20,
			auth_number: '000123-A',
			member_id: 'MEM-456',
			qty: 36,
			start_date: '2026-12-01',
			end_date: '2027-02-28',
			renew_on: '2027-02-10',
			request_method: 'Online',
			notes: 'Approved for 3x weekly'
		});
	});

	it('allows pre-approval pending records with only facility and insurance', () => {
		const parsed = authorizationFieldsSchema.parse({
			facility_id: '10',
			insurance_id: '20',
			auth_number: '   ',
			member_id: '',
			qty: '',
			start_date: '',
			end_date: '',
			renew_on: '',
			request_method: '',
			notes: '   '
		});
		expect(parsed).toEqual({
			facility_id: 10,
			insurance_id: 20,
			auth_number: null,
			member_id: null,
			qty: null,
			start_date: null,
			end_date: null,
			renew_on: null,
			request_method: null,
			notes: null
		});
	});

	it('allows pending combinations: missing auth_number with dates, and auth_number without dates', () => {
		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: 1,
				insurance_id: 2,
				start_date: '2026-12-01',
				end_date: '2026-12-01'
			}).success
		).toBe(true);

		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: 1,
				insurance_id: 2,
				auth_number: '00999'
			}).success
		).toBe(true);
	});

	it('rejects one-sided dates, reversed dates, and invalid calendar dates', () => {
		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: 1,
				insurance_id: 2,
				start_date: '2026-12-01',
				end_date: null
			}).success
		).toBe(false);

		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: 1,
				insurance_id: 2,
				start_date: null,
				end_date: '2026-12-31'
			}).success
		).toBe(false);

		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: 1,
				insurance_id: 2,
				start_date: '2026-12-31',
				end_date: '2026-12-01'
			}).success
		).toBe(false);

		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: 1,
				insurance_id: 2,
				start_date: '2026-02-29',
				end_date: '2026-03-01'
			}).success
		).toBe(false);
	});

	it('rejects decimals, zero, negative, and out-of-range quantities and IDs', () => {
		for (const badQty of [0, -5, 12.5, '12.5', '0', '-1', 'abc', 2147483648]) {
			expect(
				authorizationFieldsSchema.safeParse({
					facility_id: 1,
					insurance_id: 2,
					qty: badQty
				}).success,
				`expected qty ${String(badQty)} to fail`
			).toBe(false);
		}

		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: 0,
				insurance_id: 2
			}).success
		).toBe(false);

		expect(
			authorizationFieldsSchema.safeParse({
				facility_id: Number.MAX_SAFE_INTEGER + 2,
				insurance_id: 2
			}).success
		).toBe(false);
	});

	it('rejects unknown fields such as lifecycle or patient reassignment columns', () => {
		expect(
			authorizationFieldsSchema.safeParse({
				...BASE_FIELDS,
				is_closed: true
			}).success
		).toBe(false);

		expect(
			authorizationFieldsSchema.safeParse({
				...BASE_FIELDS,
				patient_id: 99
			}).success
		).toBe(false);

		expect(
			authorizationFieldsSchema.safeParse({
				...BASE_FIELDS,
				renewed_from_id: 5
			}).success
		).toBe(false);
	});
});

describe('createAuthorizationSchema', () => {
	it('accepts existing patient mode and new inline patient mode', () => {
		const existing = createAuthorizationSchema.parse({
			patient_mode: 'existing',
			patient_id: 42,
			...BASE_FIELDS
		});
		expect(existing.patient_mode).toBe('existing');
		expect(existing.patient_id).toBe(42);

		const inline = createAuthorizationSchema.parse({
			patient_mode: 'new',
			new_patient: {
				first_name: ' Jane ',
				last_name: ' Doe ',
				date_of_birth: '1975-04-20'
			},
			facility_id: 10,
			insurance_id: 20
		});
		expect(inline.new_patient).toEqual({
			first_name: 'Jane',
			last_name: 'Doe',
			date_of_birth: '1975-04-20'
		});
	});

	it('rejects missing or combined patient selections and unknown inline patient keys', () => {
		expect(
			createAuthorizationSchema.safeParse({
				patient_mode: 'existing',
				facility_id: 10,
				insurance_id: 20
			}).success
		).toBe(false);

		expect(
			createAuthorizationSchema.safeParse({
				patient_mode: 'existing',
				patient_id: 42,
				new_patient: {
					first_name: 'Jane',
					last_name: 'Doe',
					date_of_birth: '1975-04-20'
				},
				facility_id: 10,
				insurance_id: 20
			}).success
		).toBe(false);

		expect(
			createAuthorizationSchema.safeParse({
				patient_mode: 'new',
				patient_id: 42,
				new_patient: {
					first_name: 'Jane',
					last_name: 'Doe',
					date_of_birth: '1975-04-20'
				},
				facility_id: 10,
				insurance_id: 20
			}).success
		).toBe(false);

		expect(
			createAuthorizationSchema.safeParse({
				patient_mode: 'new',
				new_patient: {
					first_name: 'Jane',
					last_name: 'Doe',
					date_of_birth: '1975-04-20',
					is_active: false
				},
				facility_id: 10,
				insurance_id: 20
			}).success
		).toBe(false);
	});
});

describe('versioned mutation schemas', () => {
	const TOKEN = '2026-12-16T21:40:12.123456+00:00';

	it('preserves exact microsecond updated_at tokens without Date conversion', () => {
		const updated = updateAuthorizationSchema.parse({
			id: 7,
			expected_updated_at: TOKEN,
			...BASE_FIELDS
		});
		expect(updated.expected_updated_at).toBe(TOKEN);

		const req = requestRenewalSchema.parse({ id: 7, expected_updated_at: TOKEN });
		expect(req.expected_updated_at).toBe(TOKEN);

		const undoReq = undoRequestSchema.parse({ id: 7, expected_updated_at: TOKEN });
		expect(undoReq.expected_updated_at).toBe(TOKEN);
	});

	it('enforces correction-only fields and explicit confirmation on correctAuthorizationSchema', () => {
		const ok = correctAuthorizationSchema.parse({
			id: 7,
			expected_updated_at: TOKEN,
			auth_number: ' 00123 ',
			member_id: ' M-9 ',
			notes: 'Corrected typo',
			confirm_correction: true
		});
		expect(ok.auth_number).toBe('00123');

		// Missing confirmation fails
		expect(
			correctAuthorizationSchema.safeParse({
				id: 7,
				expected_updated_at: TOKEN,
				auth_number: '00123',
				confirm_correction: false
			}).success
		).toBe(false);

		// Locked fields rejected
		expect(
			correctAuthorizationSchema.safeParse({
				id: 7,
				expected_updated_at: TOKEN,
				auth_number: '00123',
				qty: 12,
				confirm_correction: true
			}).success
		).toBe(false);
	});

	it('normalizes optional edit fields and retains omitted keys for SQL validation', () => {
		const version = { id: 7, expected_updated_at: TOKEN };
		expect(
			updateAuthorizationSchema.parse({
				...version,
				auth_number: '   ',
				qty: '',
				start_date: '',
				end_date: '',
				renew_on: ''
			})
		).toEqual({
			...version,
			auth_number: null,
			qty: null,
			start_date: null,
			end_date: null,
			renew_on: null
		});
		expect(updateAuthorizationSchema.parse({ ...version, start_date: '2026-12-01' })).toEqual({
			...version,
			start_date: '2026-12-01'
		});
		expect(
			updateAuthorizationSchema.safeParse({ ...version, start_date: '2026-12-01', end_date: '' })
				.success
		).toBe(false);
		expect(updateAuthorizationSchema.safeParse({ ...version, qty: '0' }).success).toBe(false);
	});

	it('enforces editable fields on receive and reset forms', () => {
		const version = { id: 7, expected_updated_at: TOKEN };
		const receive = { ...version, facility_id: 10, insurance_id: 20 };
		expect(receiveRenewalSchema.parse(receive)).toMatchObject({
			start_date: null,
			end_date: null,
			renew_on: null
		});
		for (const field of ['patient_id', 'is_closed', 'renewal_received_at', 'renewed_from_id']) {
			expect(receiveRenewalSchema.safeParse({ ...receive, [field]: 8 }).success).toBe(false);
		}
		expect(resetToRequestedSchema.parse(version)).toEqual(version);
		expect(resetToRequestedSchema.safeParse({ ...version, successor_id: 8 }).success).toBe(false);
		expect(resetToRequestedSchema.safeParse({ ...version, expected_updated_at: '' }).success).toBe(
			false
		);
	});
});

describe('authorizationFiltersSchema and renewalMonthSchema', () => {
	it('applies defaults and supports expired status and the existing renewal progress filter', () => {
		const defaults = authorizationFiltersSchema.parse({});
		expect(defaults).toEqual({
			sort: null,
			dir: 'asc',
			search: null,
			patientId: null,
			facilityId: null,
			insuranceId: null,
			closed: 'all',
			status: null,
			progress: null,
			renewFrom: null,
			renewBefore: null,
			page: 1,
			pageSize: 25
		});

		const expired = authorizationFiltersSchema.parse({
			status: 'expired',
			progress: 'received',
			page: '2',
			pageSize: '50'
		});
		expect(expired.status).toBe('expired');
		expect(expired.progress).toBe('received');
		expect(expired.page).toBe(2);
		expect(expired.pageSize).toBe(50);

		expect(authorizationFiltersSchema.safeParse({ pageSize: 101 }).success).toBe(false);
		expect(
			authorizationFiltersSchema.safeParse({
				renewFrom: '2026-12-15',
				renewBefore: '2026-12-15'
			}).success
		).toBe(false);
	});

	it('validates renewalMonthSchema month format and boolean includeEarlier', () => {
		const parsed = renewalMonthSchema.parse({
			month: '2026-12',
			includeEarlier: 'false',
			facilityId: '3'
		});
		expect(parsed).toEqual({
			month: '2026-12',
			facilityId: 3,
			insuranceId: null,
			renewalStatus: null,
			includeEarlier: false,
			page: 1,
			noDatePage: 1,
			pageSize: 25
		});

		expect(renewalMonthSchema.safeParse({ month: '2026-13' }).success).toBe(false);
		expect(renewalMonthSchema.safeParse({ month: '2026-12', status: 'active' }).success).toBe(
			false
		);
		expect(renewalMonthSchema.safeParse({ month: '2026-12', progress: 'received' }).success).toBe(
			false
		);
		expect(
			renewalMonthSchema.safeParse({ month: '2026-12', renewalStatus: 'renewed' }).success
		).toBe(true);
	});
});
