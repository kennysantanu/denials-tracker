<script lang="ts">
	import { onMount } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import KnowledgeCopyLink from './KnowledgeCopyLink.svelte';

	interface Props {
		sections: { id: string; heading: string }[];
		/** Canonical page path used by the section copy controls. */
		path: string;
	}

	let { sections, path }: Props = $props();

	/** Distance below the top of the scrolling region at which a section becomes current. */
	const READING_LINE = 120;
	const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];

	let activeId = $state<string | null>(null);
	let root = $state<HTMLElement>();
	/** A section reached by link stays current until the reader scrolls. */
	let targetId: string | null = null;
	let frame = 0;

	function locate() {
		frame = 0;
		if (targetId) {
			activeId = targetId;
			return;
		}
		const scroller = root?.closest('main') ?? document.documentElement;
		const top = scroller === document.documentElement ? 0 : scroller.getBoundingClientRect().top;
		const atEnd =
			scroller.scrollTop > 0 &&
			scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
		if (atEnd) {
			activeId = sections.at(-1)?.id ?? null;
			return;
		}

		let current: string | null = null;
		for (const section of sections) {
			const element = document.getElementById(`kb-${section.id}`);
			if (element && element.getBoundingClientRect().top - top <= READING_LINE) {
				current = section.id;
			}
		}
		activeId = current;
	}

	function schedule() {
		if (!frame) frame = requestAnimationFrame(locate);
	}

	function followHash() {
		const id = window.location.hash.replace(/^#kb-/, '');
		targetId = sections.some((section) => section.id === id) ? id : null;
		schedule();
	}

	onMount(() => {
		const release = (event: Event) => {
			if (event instanceof KeyboardEvent && !SCROLL_KEYS.includes(event.key)) return;
			// Pressing on the region itself means dragging its scrollbar.
			if (event.type === 'pointerdown' && event.target !== root?.closest('main')) return;
			targetId = null;
		};
		const passive = { capture: true, passive: true };

		followHash();
		window.addEventListener('hashchange', followHash);
		window.addEventListener('resize', schedule);
		window.addEventListener('scroll', schedule, passive);
		window.addEventListener('wheel', release, passive);
		window.addEventListener('touchmove', release, passive);
		window.addEventListener('pointerdown', release, passive);
		window.addEventListener('keydown', release, passive);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener('hashchange', followHash);
			window.removeEventListener('resize', schedule);
			window.removeEventListener('scroll', schedule, passive);
			window.removeEventListener('wheel', release, passive);
			window.removeEventListener('touchmove', release, passive);
			window.removeEventListener('pointerdown', release, passive);
			window.removeEventListener('keydown', release, passive);
		};
	});

	function follow(id: string) {
		targetId = id;
		schedule();
	}
</script>

{#snippet links(touch: boolean)}
	<ul class="border-l border-surface-200">
		{#each sections as section (section.id)}
			{@const active = activeId === section.id}
			<!-- The accent bar covers the guide line drawn by the list. -->
			<li
				class={[
					'group/row relative flex items-start rounded-r-base transition-colors motion-reduce:transition-none',
					active
						? 'preset-tonal-primary before:absolute before:inset-y-0 before:-left-px before:w-0.5 before:bg-primary-500'
						: 'hover:bg-surface-100/50'
				]}
			>
				<a
					href="#kb-{section.id}"
					aria-current={active ? 'location' : undefined}
					onclick={() => follow(section.id)}
					class={[
						'min-w-0 flex-1 rounded-r-base pl-4 text-sm break-words focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500',
						touch ? 'py-3' : 'py-1.5',
						active ? 'text-primary-700' : 'text-surface-700 hover:text-surface-900'
					]}
				>
					{section.heading}
				</a>
				<!-- With a mouse, the rail shows this only for the row in use. Touch always shows it. -->
				<KnowledgeCopyLink
					path="{path}#kb-{section.id}"
					label="Copy link to {section.heading}"
					iconOnly
					class="shrink-0 rounded-base hover:text-primary-700 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500 {active
						? 'text-surface-600'
						: 'text-surface-400'} {touch
						? 'p-3.5'
						: 'p-2 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 motion-reduce:transition-none pointer-fine:opacity-0 any-pointer-coarse:opacity-100'}"
				/>
			</li>
		{/each}
	</ul>
{/snippet}

<div bind:this={root} class="min-w-0">
	<details class="group/toc border-y border-surface-200 lg:hidden" data-testid="kb-toc-mobile">
		<summary
			class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-xs font-semibold tracking-wide text-surface-600 uppercase hover:text-surface-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500 [&::-webkit-details-marker]:hidden"
		>
			<span>On this page</span>
			<ChevronDown
				class="mr-3.5 h-4 w-4 shrink-0 transition-transform group-open/toc:rotate-180 motion-reduce:transition-none"
				aria-hidden="true"
			/>
		</summary>
		<nav aria-label="On this page" class="pt-1 pb-4 pl-1">
			{@render links(true)}
		</nav>
	</details>

	<nav
		aria-labelledby="kb-toc-heading"
		class="sticky top-0 hidden max-h-[calc(100vh-10rem)] overflow-y-auto lg:block"
		data-testid="kb-toc"
	>
		<h2
			id="kb-toc-heading"
			class="mb-2 text-xs font-semibold tracking-wide text-surface-600 uppercase"
		>
			On this page
		</h2>
		{@render links(false)}
	</nav>
</div>
