import { z } from 'zod';
import { opaqueUpdatedAtSchema } from './authorization';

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

const ASCII_WHITESPACE_TRIM_RE = /^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g;

/**
 * Strips leading and trailing ASCII whitespace (` `, `\t`, `\n`, `\r`, `\f`, `\v`)
 * to match PostgreSQL `btrim(value, E' \t\n\r\f\x0b')` exactly.
 */
export function trimAsciiWhitespace(value: string): string {
	return value.replace(ASCII_WHITESPACE_TRIM_RE, '');
}

export const facilityNameSchema = z.preprocess(
	(val) => (typeof val === 'string' ? trimAsciiWhitespace(val) : val),
	z
		.string({ message: 'Facility name is required' })
		.min(1, 'Facility name is required')
		.max(200, 'Facility name must be 200 characters or fewer')
);

export const createFacilitySchema = z
	.object({
		name: facilityNameSchema
	})
	.strict();

export const renameFacilitySchema = z
	.object({
		id: positiveSafeInt('Facility ID'),
		expected_updated_at: opaqueUpdatedAtSchema,
		name: facilityNameSchema
	})
	.strict();

export type CreateFacilitySchemaInput = z.infer<typeof createFacilitySchema>;
export type RenameFacilitySchemaInput = z.infer<typeof renameFacilitySchema>;
