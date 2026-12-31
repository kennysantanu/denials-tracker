<script lang="ts">
	import { page } from '$app/state';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import { canCreatePatientInline, canManageFacilities } from '$lib/authorization/permissions';
	import AuthorizationForm, {
		type AuthorizationFormErrors
	} from '$lib/components/authorization/AuthorizationForm.svelte';

	let { data, form } = $props();

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canCreatePatient = $derived(canCreatePatientInline(effectivePermissions));
	let canManageFacs = $derived(canManageFacilities(effectivePermissions));
	let canReadKnowledge = $derived(
		effectivePermissions['knowledge.read'] === true ||
			effectivePermissions['break_glass.admin'] === true ||
			!('knowledge.read' in effectivePermissions)
	);

	let serverErrors = $derived(
		((form as { form?: { errors?: AuthorizationFormErrors } } | null)?.form?.errors ??
			{}) as AuthorizationFormErrors
	);
	let serverFormError = $derived(
		typeof (form as { error?: unknown } | null)?.error === 'string'
			? (form as { error: string }).error
			: null
	);
</script>

<svelte:head>
	<title>New Authorization | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-4xl space-y-5">
	<div class="space-y-2">
		<a
			href={data.returnTo}
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>Back to Authorizations</span>
		</a>
		<h1 class="text-2xl font-bold tracking-tight text-surface-900">New authorization</h1>
		<p class="text-sm text-surface-500">
			Create a new dialysis authorization record. Leave approval details blank to track as Pending
			approval.
		</p>
	</div>

	{#if data.loadError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			{data.loadError}
		</div>
	{/if}

	<AuthorizationForm
		mode="create"
		action="?/create"
		facilities={data.facilities}
		insurances={data.insurances}
		facilitiesLoadFailed={data.facilitiesLoadFailed}
		insurancesLoadFailed={data.insurancesLoadFailed}
		{canCreatePatient}
		canManageFacilities={canManageFacs}
		enableKnowledgeLinks={canReadKnowledge}
		errors={serverErrors}
		formError={serverFormError}
		cancelHref={data.returnTo}
	/>
</div>
