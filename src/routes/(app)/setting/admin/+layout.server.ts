import { error } from '@sveltejs/kit';
import { canManageFacilities } from '$lib/authorization/permissions';
import { loadEffectivePermissions } from '$lib/server/authz';
import type { LayoutServerLoad } from './$types';

const ADMIN_KEYS = ['admin.read', 'break_glass.admin'] as const;

export const load: LayoutServerLoad = async (event) => {
	const effective = await loadEffectivePermissions(event);
	const hasAdminAccess = ADMIN_KEYS.some((k) => effective[k] === true);
	const hasFacilitiesAccess =
		event.route.id === '/(app)/setting/admin/facilities' && canManageFacilities(effective);

	if (!hasAdminAccess && !hasFacilitiesAccess) {
		error(403, 'Forbidden: admin access required');
	}
};
