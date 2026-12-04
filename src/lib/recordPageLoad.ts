export const secondaryQueryNames = ['denials', 'notes', 'insurances', 'labels', 'files'] as const;
export type SecondaryQueryName = (typeof secondaryQueryNames)[number];

export function failedSecondaryQueries(
	errors: Partial<Record<SecondaryQueryName, unknown>>
): SecondaryQueryName[] {
	return secondaryQueryNames.filter((name) => errors[name] != null);
}
