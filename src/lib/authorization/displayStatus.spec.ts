import { describe, expect, it } from 'vitest';
import { getAuthorizationDisplayStatus } from './displayStatus';

describe('getAuthorizationDisplayStatus', () => {
	it.each([
		['closed', 'Closed'],
		['expired', 'Expired'],
		['active', 'Active']
	] as const)('labels %s independently of renewal activity', (status, label) => {
		for (const progress of ['received', 'requested', 'not_requested']) {
			const row = { status, progress };
			expect(getAuthorizationDisplayStatus(row)).toEqual({
				key: status,
				label,
				futureStartText: null
			});
		}
	});

	it('annotates an active record whose start is in the future', () => {
		expect(
			getAuthorizationDisplayStatus({
				status: 'active',
				startsInFuture: true,
				startDate: '2027-01-15'
			})
		).toEqual({
			key: 'active',
			label: 'Active',
			futureStartText: 'Starts 01/15/2027'
		});

		expect(
			getAuthorizationDisplayStatus({
				status: 'active',
				startsInFuture: false,
				startDate: '2027-01-15'
			}).futureStartText
		).toBeNull();

		expect(
			getAuthorizationDisplayStatus({
				status: 'closed',
				startsInFuture: true,
				startDate: '2027-01-15'
			}).futureStartText
		).toBeNull();

		expect(
			getAuthorizationDisplayStatus({
				status: 'active',
				startsInFuture: true,
				startDate: null
			}).futureStartText
		).toBeNull();
	});
});
