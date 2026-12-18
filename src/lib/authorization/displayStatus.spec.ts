import { describe, expect, it } from 'vitest';
import { getAuthorizationDisplayStatus } from './displayStatus';

describe('getAuthorizationDisplayStatus', () => {
	it('prioritizes progress received above all statuses including closed and pending_approval', () => {
		expect(getAuthorizationDisplayStatus({ status: 'closed', progress: 'received' })).toEqual({
			key: 'received',
			label: 'Received',
			futureStartText: null
		});

		expect(
			getAuthorizationDisplayStatus({ status: 'pending_approval', progress: 'received' })
		).toEqual({
			key: 'received',
			label: 'Received',
			futureStartText: null
		});
	});

	it('prioritizes closed above pending_approval, expired, and progress requested', () => {
		expect(getAuthorizationDisplayStatus({ status: 'closed', progress: 'requested' })).toEqual({
			key: 'closed',
			label: 'Closed',
			futureStartText: null
		});

		expect(getAuthorizationDisplayStatus({ status: 'closed', progress: 'not_requested' })).toEqual({
			key: 'closed',
			label: 'Closed',
			futureStartText: null
		});
	});

	it('prioritizes pending_approval above progress requested', () => {
		expect(
			getAuthorizationDisplayStatus({ status: 'pending_approval', progress: 'requested' })
		).toEqual({
			key: 'pending_approval',
			label: 'Pending approval',
			futureStartText: null
		});
	});

	it('prioritizes expired above progress requested', () => {
		expect(getAuthorizationDisplayStatus({ status: 'expired', progress: 'requested' })).toEqual({
			key: 'expired',
			label: 'Expired',
			futureStartText: null
		});
	});

	it('prioritizes progress requested above renewal_due, expiring_soon, and active', () => {
		expect(getAuthorizationDisplayStatus({ status: 'renewal_due', progress: 'requested' })).toEqual(
			{
				key: 'requested',
				label: 'Requested',
				futureStartText: null
			}
		);

		expect(
			getAuthorizationDisplayStatus({ status: 'expiring_soon', progress: 'requested' })
		).toEqual({
			key: 'requested',
			label: 'Requested',
			futureStartText: null
		});

		expect(getAuthorizationDisplayStatus({ status: 'active', progress: 'requested' })).toEqual({
			key: 'requested',
			label: 'Requested',
			futureStartText: null
		});
	});

	it('returns Renewal due, Expiring soon, and Active when progress is not_requested or omitted', () => {
		expect(
			getAuthorizationDisplayStatus({ status: 'renewal_due', progress: 'not_requested' })
		).toEqual({
			key: 'renewal_due',
			label: 'Renewal due',
			futureStartText: null
		});

		expect(
			getAuthorizationDisplayStatus({ status: 'expiring_soon', progress: 'not_requested' })
		).toEqual({
			key: 'expiring_soon',
			label: 'Expiring soon',
			futureStartText: null
		});

		expect(getAuthorizationDisplayStatus({ status: 'active' })).toEqual({
			key: 'active',
			label: 'Active',
			futureStartText: null
		});
	});

	it('formats future-start secondary text as Starts MM/DD/YYYY only when startsInFuture is true and startDate is valid', () => {
		expect(
			getAuthorizationDisplayStatus({
				status: 'active',
				progress: 'not_requested',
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
				progress: 'not_requested',
				startsInFuture: false,
				startDate: '2027-01-15'
			})
		).toEqual({
			key: 'active',
			label: 'Active',
			futureStartText: null
		});

		expect(
			getAuthorizationDisplayStatus({
				status: 'active',
				progress: 'not_requested',
				startsInFuture: true,
				startDate: null
			})
		).toEqual({
			key: 'active',
			label: 'Active',
			futureStartText: null
		});
	});
});
