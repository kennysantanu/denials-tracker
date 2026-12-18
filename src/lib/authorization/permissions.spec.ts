import { describe, expect, it } from 'vitest';
import {
	canCreateAuthorization,
	canCreatePatientInline,
	canDeleteAuthorization,
	canManageFacilities,
	canReceiveRenewal,
	canUndoReceipt,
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
		expect(canUndoReceipt(bg)).toBe(true);
		expect(canCreatePatientInline(bg)).toBe(true);
		expect(canManageFacilities(bg)).toBe(true);
	});

	it('enforces combined grants for create, inline patient create, update, delete, renewal receipt, undo receipt, and facility management', () => {
		const readOnly = {
			'authorization.read': true,
			'patient.read': true,
			'insurance.read': true
		};
		expect(canCreateAuthorization(readOnly)).toBe(false);
		expect(canUpdateAuthorization(readOnly)).toBe(false);
		expect(canDeleteAuthorization(readOnly)).toBe(false);
		expect(canReceiveRenewal(readOnly)).toBe(false);
		expect(canUndoReceipt(readOnly)).toBe(false);

		const updaterOnly = { ...readOnly, 'authorization.update': true };
		expect(canReceiveRenewal(updaterOnly)).toBe(false);
		expect(canUndoReceipt(updaterOnly)).toBe(false);
		expect(canReceiveRenewal({ ...updaterOnly, 'authorization.create': true })).toBe(true);
		expect(canUndoReceipt({ ...updaterOnly, 'authorization.delete': true })).toBe(true);

		const creator = { ...readOnly, 'authorization.create': true };
		expect(canCreateAuthorization(creator)).toBe(true);
		expect(canCreatePatientInline(creator)).toBe(false);
		expect(canCreatePatientInline({ ...creator, 'patient.create': true })).toBe(true);

		expect(canManageFacilities({ 'facility.manage': true })).toBe(false);
		expect(canManageFacilities({ 'admin.read': true, 'facility.manage': true })).toBe(true);
	});
});
