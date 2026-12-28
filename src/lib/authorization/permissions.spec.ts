import { describe, expect, it } from 'vitest';
import {
	canCreateAuthorization,
	canCreatePatientInline,
	canDeleteAuthorization,
	canManageFacilities,
	canReceiveRenewal,
	canMarkRenewalRequested,
	canRecordRenewalApproval,
	canUpdateAuthorization,
	hasTrackerReadAccess
} from './permissions';

describe('authorization permission helpers', () => {
	it('requires all three read grants for tracker read access', () => {
		expect(hasTrackerReadAccess(null)).toBe(false);
		expect(hasTrackerReadAccess({})).toBe(false);
		expect(
			hasTrackerReadAccess({
				'authorization.read': true,
				'patient.read': true
			})
		).toBe(false);
		expect(
			hasTrackerReadAccess({
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			})
		).toBe(true);
	});

	it('honors break_glass.admin across all authorization helpers', () => {
		const bg = { 'break_glass.admin': true };
		expect(hasTrackerReadAccess(bg)).toBe(true);
		expect(canCreateAuthorization(bg)).toBe(true);
		expect(canUpdateAuthorization(bg)).toBe(true);
		expect(canDeleteAuthorization(bg)).toBe(true);
		expect(canReceiveRenewal(bg)).toBe(true);
		expect(canCreatePatientInline(bg)).toBe(true);
		expect(canManageFacilities(bg)).toBe(true);
	});

	it('enforces combined grants for create, inline patient create, update, delete, and renewal receipt', () => {
		const readOnly = {
			'authorization.read': true,
			'patient.read': true,
			'insurance.read': true
		};
		expect(canCreateAuthorization(readOnly)).toBe(false);
		expect(canUpdateAuthorization(readOnly)).toBe(false);
		expect(canDeleteAuthorization(readOnly)).toBe(false);
		expect(canReceiveRenewal(readOnly)).toBe(false);

		const updaterOnly = { ...readOnly, 'authorization.update': true };
		expect(canReceiveRenewal(updaterOnly)).toBe(false);
		expect(canReceiveRenewal({ ...updaterOnly, 'authorization.create': true })).toBe(true);

		const creator = { ...readOnly, 'authorization.create': true };
		expect(canCreateAuthorization(creator)).toBe(true);
		expect(canCreatePatientInline(creator)).toBe(false);
		expect(canCreatePatientInline({ ...creator, 'patient.create': true })).toBe(true);
	});

	it('grants facility management with facility.manage alone', () => {
		expect(canManageFacilities({ 'facility.manage': true })).toBe(true);
		expect(canManageFacilities({ 'admin.read': true })).toBe(false);
	});

	it('uses the same request eligibility for Auth timestamps and the worklist state', () => {
		const open = { is_closed: false, renewal_requested_at: null, renewal_received_at: null };
		expect(canMarkRenewalRequested(open)).toBe(true);
		expect(canMarkRenewalRequested({ ...open, is_closed: true })).toBe(false);
		expect(canMarkRenewalRequested({ ...open, renewal_requested_at: 'request-time' })).toBe(false);
		expect(canMarkRenewalRequested({ ...open, renewal_received_at: 'receipt-time' })).toBe(false);
		expect(canMarkRenewalRequested({ is_closed: false, renewal_status: 'not_requested' })).toBe(
			true
		);
		expect(canMarkRenewalRequested({ is_closed: false, renewal_status: 'requested' })).toBe(false);
		expect(canMarkRenewalRequested({ is_closed: false, renewal_status: 'renewed' })).toBe(false);
	});

	it('accepts open approvals with or without a request and requires an active patient', () => {
		const open = { is_closed: false, renewal_received_at: null, patient_is_active: true };
		expect(canRecordRenewalApproval(open)).toBe(true);
		expect(canRecordRenewalApproval({ ...open, is_closed: true })).toBe(false);
		expect(canRecordRenewalApproval({ ...open, patient_is_active: false })).toBe(false);
		expect(canRecordRenewalApproval({ ...open, renewal_received_at: 'receipt-time' })).toBe(false);
		expect(canRecordRenewalApproval({ ...open, renewal_status: 'not_requested' })).toBe(true);
		expect(canRecordRenewalApproval({ ...open, renewal_status: 'requested' })).toBe(true);
		expect(canRecordRenewalApproval({ ...open, renewal_status: 'renewed' })).toBe(false);
	});
});
