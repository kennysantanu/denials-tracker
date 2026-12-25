import { describe, expect, it, vi } from 'vitest';
import { loadEffectivePermissions } from '$lib/server/authz';
import { load } from './+layout.server';

vi.mock('$lib/server/authz', () => ({
	loadEffectivePermissions: vi.fn()
}));

const facilitiesRoute = '/(app)/setting/admin/facilities';
const otherRoutes = [
	'/(app)/setting/admin/users',
	'/(app)/setting/admin/roles',
	'/(app)/setting/admin/labels',
	'/(app)/setting/admin/preferences',
	'/(app)/setting/admin/audit',
	'/(app)/setting/admin/backups',
	null
] as const;

function makeEvent(id: string | null) {
	return { route: { id } } as Parameters<typeof load>[0];
}

describe('admin settings layout', () => {
	it('admits facility.manage on Facilities', async () => {
		vi.mocked(loadEffectivePermissions).mockResolvedValue({ 'facility.manage': true });

		await expect(load(makeEvent(facilitiesRoute))).resolves.toBeUndefined();
	});

	it.each(otherRoutes)('denies facility.manage on %s', async (id) => {
		vi.mocked(loadEffectivePermissions).mockResolvedValue({ 'facility.manage': true });

		await expect(load(makeEvent(id))).rejects.toMatchObject({ status: 403 });
	});

	it.each(['admin.read', 'break_glass.admin'])('admits %s across admin settings', async (key) => {
		vi.mocked(loadEffectivePermissions).mockResolvedValue({ [key]: true });

		for (const id of [facilitiesRoute, ...otherRoutes]) {
			await expect(load(makeEvent(id)), String(id)).resolves.toBeUndefined();
		}
	});
});
