import { describe, expect, it } from 'vitest';
import { superValidate } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { createFacilitySchema, facilityNameSchema, renameFacilitySchema } from './facility';

describe('facility schemas', () => {
	it('trims valid facility names using ASCII whitespace parity and accepts lengths from 1 to 200 characters', () => {
		expect(facilityNameSchema.parse('  Northside Dialysis  ')).toBe('Northside Dialysis');
		expect(facilityNameSchema.parse('\t\n\r\f\v Northside Dialysis \v\f\r\n\t')).toBe(
			'Northside Dialysis'
		);
		// Non-ASCII whitespace (e.g. NBSP) is not stripped so validation matches SQL btrim(..., E' \t\n\r\f\x0b')
		expect(facilityNameSchema.parse('\u00A0Northside\u00A0')).toBe('\u00A0Northside\u00A0');
		expect(facilityNameSchema.parse('A')).toBe('A');
		const maxName = 'X'.repeat(200);
		expect(facilityNameSchema.parse(maxName)).toBe(maxName);
	});

	it('rejects blank, ASCII whitespace-only, and overlong facility names', () => {
		expect(createFacilitySchema.safeParse({ name: '' }).success).toBe(false);
		expect(createFacilitySchema.safeParse({ name: '   \t\n\r\f\v  ' }).success).toBe(false);
		expect(createFacilitySchema.safeParse({ name: '\t\n' }).success).toBe(false);
		expect(createFacilitySchema.safeParse({ name: 'X'.repeat(201) }).success).toBe(false);
	});

	it('rejects unknown fields on create and rename schemas', () => {
		expect(createFacilitySchema.safeParse({ name: 'Valid Clinic', extra: 'nope' }).success).toBe(
			false
		);

		expect(
			renameFacilitySchema.safeParse({
				id: 10,
				expected_updated_at: '2026-12-16T21:40:12.123456+00:00',
				name: 'Renamed Clinic',
				ip_address: '1.2.3.4'
			}).success
		).toBe(false);
	});

	it('validates rename inputs while preserving opaque microsecond timestamps', () => {
		const token = '2026-12-16T21:40:12.123456+00:00';
		const parsed = renameFacilitySchema.parse({
			id: '42',
			expected_updated_at: token,
			name: '  South Dialysis  '
		});
		expect(parsed).toEqual({
			id: 42,
			expected_updated_at: token,
			name: 'South Dialysis'
		});

		expect(
			renameFacilitySchema.safeParse({
				id: 0,
				expected_updated_at: token,
				name: 'Valid'
			}).success
		).toBe(false);
		expect(
			renameFacilitySchema.safeParse({
				id: -5,
				expected_updated_at: token,
				name: 'Valid'
			}).success
		).toBe(false);
		expect(
			renameFacilitySchema.safeParse({
				id: 1.5,
				expected_updated_at: token,
				name: 'Valid'
			}).success
		).toBe(false);
		expect(
			renameFacilitySchema.safeParse({
				id: 'abc',
				expected_updated_at: token,
				name: 'Valid'
			}).success
		).toBe(false);
		expect(
			renameFacilitySchema.safeParse({
				id: 10,
				expected_updated_at: '   ',
				name: 'Valid'
			}).success
		).toBe(false);
		expect(
			renameFacilitySchema.safeParse({
				id: 10,
				expected_updated_at: 'x'.repeat(65),
				name: 'Valid'
			}).success
		).toBe(false);
	});

	it('works with sveltekit-superforms zod4 adapter for initial and FormData validation', async () => {
		const initialCreate = await superValidate(zod(createFacilitySchema));
		expect(initialCreate.data).toBeDefined();

		const initialRename = await superValidate(zod(renameFacilitySchema));
		expect(initialRename.data).toBeDefined();

		const token = '2026-12-16T21:40:12.654321+00:00';
		const formData = new FormData();
		formData.set('id', '17');
		formData.set('expected_updated_at', token);
		formData.set('name', '  East Valley Dialysis  ');

		const validated = await superValidate(formData, zod(renameFacilitySchema));
		expect(validated.valid).toBe(true);
		expect(validated.data).toEqual({
			id: 17,
			expected_updated_at: token,
			name: 'East Valley Dialysis'
		});
	});
});
