<script lang="ts">
	let {
		active
	}: {
		active: 'all' | 'renewals';
	} = $props();
</script>

<nav
	aria-label="Authorization views"
	class="no-print flex items-center gap-1 border-b border-surface-200"
	data-testid="authorization-subnav"
>
	<a
		href="/authorizations"
		aria-current={active === 'all' ? 'page' : undefined}
		class="relative px-3 py-2 text-sm font-medium transition-colors {active === 'all'
			? 'border-b-2 border-primary-500 text-primary-700'
			: 'text-surface-600 hover:text-surface-900'}"
	>
		All authorizations
	</a>
	<a
		href="/authorizations/renewals"
		aria-current={active === 'renewals' ? 'page' : undefined}
		class="relative px-3 py-2 text-sm font-medium transition-colors {active === 'renewals'
			? 'border-b-2 border-primary-500 text-primary-700'
			: 'text-surface-600 hover:text-surface-900'}"
	>
		Renewals
	</a>
</nav>
