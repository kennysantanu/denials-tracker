<script lang="ts">
	import { superForm } from 'sveltekit-superforms/client';

	let { data } = $props();

	// svelte-ignore state_referenced_locally
	const { form, errors, enhance, delayed } = superForm(data.form, {
		resetForm: false
	});

	let serverError = $derived((data as Record<string, unknown>).error as string | undefined);
</script>

<svelte:head>
	<title>Setup | Denials Tracker</title>
</svelte:head>

<div class="flex min-h-screen items-center justify-center bg-surface-50 px-4">
	<div class="w-full max-w-md space-y-6 rounded-xl bg-white p-8 shadow-lg">
		<div class="text-center">
			<h1 class="text-2xl font-bold text-surface-900">Denials Tracker</h1>
			<p class="mt-2 text-sm text-surface-500">Create your administrator account</p>
		</div>

		{#if serverError}
			<div class="rounded-md bg-error-50 p-4 text-sm text-error-700">
				{serverError}
			</div>
		{/if}

		<form method="POST" use:enhance class="space-y-4">
			<label class="block">
				<span id="setup-username-label" class="text-sm font-medium text-surface-700">Username</span>
				<input
					type="text"
					name="username"
					bind:value={$form.username}
					class="mt-1 block w-full rounded-md border border-surface-300 px-3 py-2 shadow-sm focus:border-primary-500 focus:ring-primary-500 sm:text-sm"
					placeholder="admin"
					autocomplete="username"
					aria-labelledby="setup-username-label"
					aria-invalid={$errors.username ? 'true' : undefined}
					aria-describedby={$errors.username ? 'setup-username-error' : undefined}
					required
				/>
				{#if $errors.username}
					<p id="setup-username-error" class="mt-1 text-sm text-error-500">{$errors.username}</p>
				{/if}
			</label>

			<label class="block">
				<span id="setup-email-label" class="text-sm font-medium text-surface-700">Email</span>
				<input
					type="email"
					name="email"
					bind:value={$form.email}
					class="mt-1 block w-full rounded-md border border-surface-300 px-3 py-2 shadow-sm focus:border-primary-500 focus:ring-primary-500 sm:text-sm"
					placeholder="admin@example.com"
					autocomplete="email"
					aria-labelledby="setup-email-label"
					aria-invalid={$errors.email ? 'true' : undefined}
					aria-describedby={$errors.email ? 'setup-email-error' : undefined}
					required
				/>
				{#if $errors.email}
					<p id="setup-email-error" class="mt-1 text-sm text-error-500">{$errors.email}</p>
				{/if}
			</label>

			<label class="block">
				<span id="setup-password-label" class="text-sm font-medium text-surface-700">Password</span>
				<input
					type="password"
					name="password"
					bind:value={$form.password}
					class="mt-1 block w-full rounded-md border border-surface-300 px-3 py-2 shadow-sm focus:border-primary-500 focus:ring-primary-500 sm:text-sm"
					placeholder="••••••••"
					autocomplete="new-password"
					aria-labelledby="setup-password-label"
					aria-invalid={$errors.password ? 'true' : undefined}
					aria-describedby={$errors.password ? 'setup-password-error' : undefined}
					required
				/>
				{#if $errors.password}
					<p id="setup-password-error" class="mt-1 text-sm text-error-500">{$errors.password}</p>
				{/if}
			</label>

			<label class="block">
				<span id="setup-confirm-password-label" class="text-sm font-medium text-surface-700"
					>Confirm Password</span
				>
				<input
					type="password"
					name="confirmPassword"
					bind:value={$form.confirmPassword}
					class="mt-1 block w-full rounded-md border border-surface-300 px-3 py-2 shadow-sm focus:border-primary-500 focus:ring-primary-500 sm:text-sm"
					placeholder="••••••••"
					autocomplete="new-password"
					aria-labelledby="setup-confirm-password-label"
					aria-invalid={$errors.confirmPassword ? 'true' : undefined}
					aria-describedby={$errors.confirmPassword ? 'setup-confirm-password-error' : undefined}
					required
				/>
				{#if $errors.confirmPassword}
					<p id="setup-confirm-password-error" class="mt-1 text-sm text-error-500">
						{$errors.confirmPassword}
					</p>
				{/if}
			</label>

			<button
				type="submit"
				disabled={$delayed}
				class="w-full rounded-md bg-primary-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-primary-700 focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:opacity-50"
			>
				{#if $delayed}
					Creating account…
				{:else}
					Create Admin Account
				{/if}
			</button>
		</form>
	</div>
</div>
