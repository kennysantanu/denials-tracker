<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import { onMount } from 'svelte';
	import IdleTimeoutWarning from '$lib/components/IdleTimeoutWarning.svelte';
	import AIChatDrawer from '$lib/components/ai/AIChatDrawer.svelte';
	import { Tabs } from '@skeletonlabs/skeleton-svelte';
	import Menu from '@lucide/svelte/icons/menu';
	import LogOut from '@lucide/svelte/icons/log-out';
	import X from '@lucide/svelte/icons/x';
	import { hasTrackerReadAccess } from '$lib/authorization/permissions';
	import {
		isChatDrawerOpen,
		toggleChatDrawer,
		updateChatContext
	} from '$lib/stores/chatContext.svelte';

	let { data, children } = $props();

	let drawerOpen = $state(false);
	let closeButtonRef = $state<HTMLButtonElement>();
	let userMenuOpen = $state(false);

	type TopNavHref =
		| '/record'
		| '/report'
		| '/file'
		| '/authorizations'
		| '/knowledge'
		| '/setting';
	interface TopNavItem {
		href: TopNavHref;
		label: string;
		visible?: (permissions: Record<string, boolean>) => boolean;
	}

	const allNavItems: readonly TopNavItem[] = [
		{ href: '/record', label: 'Record' },
		{ href: '/report', label: 'Report' },
		{ href: '/file', label: 'Files' },
		{
			href: '/authorizations',
			label: 'Auths',
			visible: (permissions) => hasTrackerReadAccess(permissions)
		},
		{
			href: '/knowledge',
			label: 'Knowledge',
			visible: (permissions) =>
				permissions['knowledge.read'] === true || permissions['break_glass.admin'] === true
		},
		{ href: '/setting', label: 'Settings' }
	];

	let navItems = $derived(
		allNavItems.filter((item) => !item.visible || item.visible(data.effectivePermissions ?? {}))
	);

	let currentPath = $derived(page.url.pathname);
	let userInitial = $derived((data.user?.email?.[0] ?? '?').toUpperCase());

	function isActive(href: string): boolean {
		return currentPath === href || currentPath.startsWith(href + '/');
	}

	let tabValue = $derived(navItems.find((item) => isActive(item.href))?.href ?? null);

	// AI chat button: visible on all (app) pages when AI is enabled and user has ai.chat permission
	let showAiButton = $derived(data.aiEnabled && data.effectivePermissions['ai.chat'] === true);

	// Clear page-specific context on route change before page effects set it.
	// $effect.pre runs in the pre-DOM phase, so it always precedes the page's
	// $effect (post-DOM) — the page's context wins the final state.
	$effect.pre(() => {
		updateChatContext({
			route: currentPath,
			patientId: undefined,
			pageData: undefined
		});
	});

	function handleDrawerKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			drawerOpen = false;
		}
	}

	function handleUserMenuKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			userMenuOpen = false;
		}
	}

	$effect(() => {
		if (drawerOpen) {
			closeButtonRef?.focus();
		}
	});

	onMount(() => {
		const {
			data: { subscription }
		} = data.supabase.auth.onAuthStateChange((event: string, _session: unknown) => {
			// TOKEN_REFRESHED is handled server-side via cookies; invalidating here would
			// trigger 3+ unnecessary DB round-trips on every silent token refresh, causing
			// the UI to freeze briefly during navigation.
			if (event !== 'TOKEN_REFRESHED') {
				invalidate('supabase:auth');
			}
		});

		return () => subscription.unsubscribe();
	});
</script>

<div class="flex h-screen flex-col overflow-hidden bg-surface-50">
	<!-- Top navbar -->
	<header class="shrink-0 border-b border-surface-200 bg-white">
		<div class="flex h-16 items-center justify-between gap-4 px-4 lg:px-8">
			<!-- Left: Hamburger (mobile) + Logo -->
			<div class="flex shrink-0 items-center gap-3">
				<button
					class="btn p-2 hover:preset-tonal lg:hidden"
					onclick={() => (drawerOpen = true)}
					aria-label="Open navigation"
				>
					<Menu class="h-6 w-6" />
				</button>
				<h1 class="text-xl font-bold whitespace-nowrap text-primary-500 xl:text-2xl">
					Denials Tracker
				</h1>
			</div>

			<!-- Center: Desktop nav -->
			<nav
				class="desktop-nav hidden h-full flex-1 items-start justify-center pt-4 lg:flex"
				aria-label="Main navigation"
			>
				<Tabs value={tabValue} navigate={() => {}}>
					<Tabs.List class="justify-center gap-6 border-b-0 xl:gap-10">
						{#each navItems as item (item.href)}
							<Tabs.Trigger value={item.href} class="text-sm whitespace-nowrap">
								{#snippet element(attrs)}
									<!-- eslint-disable-next-line @typescript-eslint/no-explicit-any -->
									<a
										href={resolve(item.href)}
										data-sveltekit-preload-data={item.href === '/report' ? 'off' : undefined}
										{...attrs as any}>{item.label}</a
									>
								{/snippet}
							</Tabs.Trigger>
						{/each}
					</Tabs.List>
				</Tabs>
			</nav>

			<!-- Right: User actions -->
			<div class="flex shrink-0 items-center gap-2">
				{#if showAiButton}
					<!-- Desktop-only AI Chat button -->
					<button
						type="button"
						onclick={toggleChatDrawer}
						class="btn hidden btn-sm lg:block {isChatDrawerOpen()
							? 'preset-tonal-primary'
							: 'hover:preset-tonal'}"
						title="AI Assistant"
					>
						<span class="text-sm font-medium">AI Chat</span>
					</button>
				{/if}

				<!-- Desktop: avatar + email + divider + sign out -->
				<div class="hidden items-center gap-2 lg:flex">
					<div class="flex items-center gap-2">
						<div
							class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-100 text-sm font-semibold text-primary-700"
							aria-hidden="true"
						>
							{userInitial}
						</div>
						<span
							class="max-w-44 truncate text-sm text-surface-600 xl:max-w-xs"
							aria-label="Signed in as {data.user?.email ?? ''}"
						>
							{data.user?.email ?? ''}
						</span>
					</div>
					<div class="h-5 w-px bg-surface-200" aria-hidden="true"></div>
					<form method="POST" action="/signout" use:enhance>
						<button type="submit" class="btn btn-sm hover:preset-tonal"> Sign Out </button>
					</form>
				</div>

				<!-- Mobile: avatar circle → dropdown -->
				<div class="relative lg:hidden">
					<button
						type="button"
						onclick={() => (userMenuOpen = !userMenuOpen)}
						class="flex h-8 w-8 items-center justify-center rounded-full bg-primary-100 text-sm font-semibold text-primary-700"
						aria-label="User menu"
						aria-expanded={userMenuOpen}
						aria-haspopup="true"
					>
						{userInitial}
					</button>

					{#if userMenuOpen}
						<!-- Backdrop -->
						<div
							role="presentation"
							class="fixed inset-0 z-10"
							onclick={() => (userMenuOpen = false)}
						></div>
						<!-- Dropdown -->
						<div
							class="absolute right-0 z-20 mt-2 w-52 rounded-container border border-surface-200 bg-white py-1 shadow-lg"
							role="menu"
							tabindex="-1"
							onkeydown={handleUserMenuKeydown}
						>
							<!-- User info header -->
							<div class="border-b border-surface-100 px-4 py-2">
								<p class="truncate text-xs text-surface-500">{data.user?.email ?? ''}</p>
							</div>
							<!-- Actions -->
							{#if showAiButton}
								<button
									type="button"
									onclick={() => {
										toggleChatDrawer();
										userMenuOpen = false;
									}}
									class="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
									role="menuitem"
								>
									AI Chat
								</button>
							{/if}
							<form method="POST" action="/signout" use:enhance>
								<button
									type="submit"
									class="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
									role="menuitem"
								>
									<LogOut class="h-4 w-4 shrink-0" aria-hidden="true" />
									Sign Out
								</button>
							</form>
						</div>
					{/if}
				</div>
			</div>
		</div>
	</header>

	<!-- Mobile drawer overlay -->
	{#if drawerOpen}
		<div class="fixed inset-0 z-30 lg:hidden">
			<!-- Backdrop -->
			<div
				role="presentation"
				class="fixed inset-0 bg-black/50"
				onclick={() => (drawerOpen = false)}
			></div>
			<!-- Drawer -->
			<div
				class="fixed top-0 left-0 z-40 flex h-full w-64 flex-col bg-white shadow-xl"
				role="dialog"
				aria-modal="true"
				aria-label="Navigation menu"
				tabindex="-1"
				onkeydown={handleDrawerKeydown}
			>
				<div class="flex h-16 items-center justify-between border-b border-surface-200 px-6">
					<h1 class="text-lg font-bold text-primary-600">Denials Tracker</h1>
					<button
						bind:this={closeButtonRef}
						onclick={() => (drawerOpen = false)}
						class="btn p-1 hover:preset-tonal"
						aria-label="Close menu"
					>
						<X class="h-5 w-5" />
					</button>
				</div>
				<nav class="flex-1 space-y-1 px-3 py-4">
					{#each navItems as item (item.href)}
						<a
							href={resolve(item.href)}
							data-sveltekit-preload-data={item.href === '/report' ? 'off' : undefined}
							onclick={() => (drawerOpen = false)}
							aria-current={isActive(item.href) ? 'page' : undefined}
							class="btn w-full justify-start {isActive(item.href)
								? 'preset-tonal-primary'
								: 'hover:preset-tonal'}"
						>
							{item.label}
						</a>
					{/each}
				</nav>
			</div>
		</div>
	{/if}

	<!-- Page content -->
	<main class="flex-1 overflow-y-auto p-4 lg:p-8">
		{@render children()}
	</main>
</div>

<IdleTimeoutWarning timeoutMinutes={data.idleTimeoutMinutes} />

{#if data.aiEnabled}
	<AIChatDrawer
		canWriteKnowledge={data.effectivePermissions['ai.chat'] === true &&
			data.effectivePermissions['knowledge.read'] === true &&
			data.effectivePermissions['knowledge.write'] === true}
	/>
{/if}

<style>
	.desktop-nav :global {
		[data-scope='tabs'][data-part='trigger'] {
			position: relative;
			border-radius: 0.5rem 0.5rem 0 0;
			padding: 6px 12px;
			background-color: transparent;
			color: var(--color-surface-600);
			font-weight: 500;
			filter: none;
			transition:
				background-color 160ms ease,
				color 160ms ease;
		}

		[data-scope='tabs'][data-part='trigger']::after {
			content: '';
			position: absolute;
			inset: auto 10px 0;
			height: 2px;
			border-radius: 9999px;
			background-color: var(--color-primary-400);
			opacity: 0.75;
			transform: scaleX(0);
			transition:
				transform 160ms ease,
				background-color 160ms ease,
				height 160ms ease;
		}

		[data-scope='tabs'][data-part='trigger']:hover {
			background-color: color-mix(in oklab, var(--color-primary-500) 4%, transparent);
			color: var(--color-primary-700);
			filter: none;
		}

		[data-scope='tabs'][data-part='trigger']:hover::after,
		[data-scope='tabs'][data-part='trigger'][aria-selected='true']::after {
			transform: scaleX(1);
		}

		[data-scope='tabs'][data-part='trigger'][aria-selected='true'] {
			background-color: color-mix(in oklab, var(--color-primary-500) 11%, transparent);
			color: var(--color-primary-800);
			font-weight: 600;
		}

		[data-scope='tabs'][data-part='trigger'][aria-selected='true']::after {
			height: 3px;
			background-color: var(--color-primary-700);
			opacity: 1;
		}

		[data-scope='tabs'][data-part='trigger']:focus-visible {
			outline: 2px solid var(--color-primary-500);
			outline-offset: 2px;
		}
	}
</style>
