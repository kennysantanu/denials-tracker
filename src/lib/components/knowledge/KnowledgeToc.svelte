<script lang="ts">
	import { onMount } from 'svelte';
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

{#snippet links()}
	<ul>
		{#each sections as section (section.id)}
			<li class="flex items-start gap-1">
				<a
					href="#kb-{section.id}"
					aria-current={activeId === section.id ? 'location' : undefined}
					onclick={() => follow(section.id)}
					class="min-w-0 flex-1 rounded-base px-3 py-1.5 text-sm break-words {activeId ===
					section.id
						? 'preset-tonal-primary font-semibold text-primary-700'
						: 'text-surface-700 hover:bg-surface-100'}"
				>
					{section.heading}
				</a>
				<KnowledgeCopyLink
					path="{path}#kb-{section.id}"
					label="Copy link to {section.heading}"
					iconOnly
					class="mt-0.5 shrink-0 rounded-base p-1.5 text-surface-500 hover:bg-surface-100 hover:text-primary-700"
				/>
			</li>
		{/each}
	</ul>
{/snippet}

<div bind:this={root}>
	<details class="card border border-surface-200 bg-white lg:hidden" data-testid="kb-toc-mobile">
		<summary class="cursor-pointer px-4 py-2.5 text-sm font-medium text-surface-800">
			On this page
		</summary>
		<nav aria-label="On this page" class="border-t border-surface-200 p-2">
			{@render links()}
		</nav>
	</details>

	<nav
		aria-labelledby="kb-toc-heading"
		class="sticky top-0 hidden max-h-[calc(100vh-10rem)] overflow-y-auto lg:block"
		data-testid="kb-toc"
	>
		<h2
			id="kb-toc-heading"
			class="mb-1 px-3 text-xs font-semibold tracking-wide text-surface-500 uppercase"
		>
			On this page
		</h2>
		{@render links()}
	</nav>
</div>
