import {
	KNOWLEDGE_SUGGEST_MAX_LIMIT,
	KNOWLEDGE_SUGGEST_TITLE_PREFIX_MAX
} from '$lib/knowledge/contracts.mjs';

export interface KnowledgeLinkTrigger {
	/** Character offset of the opening `[[`. */
	start: number;
	/** Caret offset at the end of the typed prefix. */
	end: number;
	/** Bounded candidate title prefix typed after `[[`. */
	prefix: string;
}

export interface KnowledgeTitleSuggestionItem {
	title: string;
	slug: string;
	path: string;
}

export interface KnowledgeLinkAutocompleteOptions {
	/** Enable or disable suggestions (for example when user lacks knowledge.read). */
	enabled?: boolean;
	/** Debounce delay in milliseconds before fetching suggestions (default: 150). */
	debounceMs?: number;
	/** Override endpoint path (default: /api/v1/knowledge/suggestions). */
	endpoint?: string;
	/** Custom fetch function for testing. */
	fetchFn?: typeof fetch;
	/**
	 * Receives keydown events the autocomplete does not use, so an editor can add
	 * its own keys without competing for them. Supplying it also makes Tab close an
	 * open menu and continue normal focus movement.
	 */
	onUnhandledKeydown?: (event: KeyboardEvent) => void;
	/** Called when a key press closes an active trigger or menu. */
	onDismiss?: () => void;
}

let listboxCounter = 0;

/**
 * Inspects `text` at `caret` and returns an active `[[prefix` trigger when the
 * caret is inside an unclosed same-line knowledge link token.
 */
export function findKnowledgeLinkTrigger(text: string, caret: number): KnowledgeLinkTrigger | null {
	if (caret < 2 || caret > text.length) return null;

	const beforeCaret = text.slice(0, caret);
	const lastNewline = Math.max(beforeCaret.lastIndexOf('\n'), beforeCaret.lastIndexOf('\r'));
	const lineStart = lastNewline + 1;
	const linePrefix = beforeCaret.slice(lineStart);

	const openIdx = linePrefix.lastIndexOf('[[');
	if (openIdx === -1) return null;

	// Avoid triggering on triple opening brackets (`[[[`).
	if (openIdx > 0 && linePrefix[openIdx - 1] === '[') return null;

	const candidate = linePrefix.slice(openIdx + 2);
	if (candidate.includes(']]') || candidate.includes('[') || candidate.includes(']')) {
		return null;
	}
	if (candidate.length > KNOWLEDGE_SUGGEST_TITLE_PREFIX_MAX) {
		return null;
	}

	return {
		start: lineStart + openIdx,
		end: caret,
		prefix: candidate
	};
}

/**
 * Replaces the active `[[prefix` trigger with `[[title]]` and returns the next
 * text value and caret position. Consumes an immediately trailing `]]` if present.
 */
export function applyKnowledgeLinkSelection(
	text: string,
	trigger: { start: number; end: number },
	title: string
): { value: string; caret: number } {
	const after = text.slice(trigger.end);
	const trailingOffset = after.startsWith(']]') ? 2 : 0;
	const inserted = `[[${title}]]`;
	const value = text.slice(0, trigger.start) + inserted + text.slice(trigger.end + trailingOffset);
	const caret = trigger.start + inserted.length;
	return { value, caret };
}

/**
 * Svelte action that attaches progressive `[[Title]]` autocomplete to a textarea.
 * Plain typing continues to work identically when JavaScript is disabled or when
 * suggestions are unauthorized/unavailable.
 */
export function knowledgeLinkAutocomplete(
	node: HTMLTextAreaElement,
	initialOptions: KnowledgeLinkAutocompleteOptions = {}
) {
	let options: KnowledgeLinkAutocompleteOptions = { ...initialOptions };
	const listboxId = `kb-link-suggestions-${++listboxCounter}`;

	let menuEl: HTMLUListElement | null = null;
	let activeTrigger: KnowledgeLinkTrigger | null = null;
	let suggestions: KnowledgeTitleSuggestionItem[] = [];
	let activeIndex = -1;
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	let abortController: AbortController | null = null;
	let requestSeq = 0;

	function isEnabled(): boolean {
		return options.enabled !== false;
	}

	function getDebounceMs(): number {
		return typeof options.debounceMs === 'number' && options.debounceMs >= 0
			? options.debounceMs
			: 150;
	}

	function getEndpoint(): string {
		return options.endpoint ?? '/api/v1/knowledge/suggestions';
	}

	function getFetch(): typeof fetch {
		return options.fetchFn ?? globalThis.fetch.bind(globalThis);
	}

	function cancelPending() {
		if (debounceTimer !== null) {
			clearTimeout(debounceTimer);
			debounceTimer = null;
		}
		if (abortController) {
			abortController.abort();
			abortController = null;
		}
	}

	function updateAria() {
		const isOpen = menuEl !== null && suggestions.length > 0;
		node.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
		if (isOpen) {
			node.setAttribute('aria-controls', listboxId);
			if (activeIndex >= 0 && activeIndex < suggestions.length) {
				node.setAttribute('aria-activedescendant', `${listboxId}-opt-${activeIndex}`);
			} else {
				node.removeAttribute('aria-activedescendant');
			}
		} else {
			node.removeAttribute('aria-controls');
			node.removeAttribute('aria-activedescendant');
		}
	}

	function closeMenu() {
		cancelPending();
		activeTrigger = null;
		suggestions = [];
		activeIndex = -1;
		if (menuEl) {
			menuEl.remove();
			menuEl = null;
		}
		updateAria();
	}

	function positionMenu() {
		if (!menuEl) return;
		const rect = node.getBoundingClientRect();
		const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
		const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
		const maxMenuHeight = 240;
		const spaceBelow = viewportHeight - rect.bottom;
		const openAbove = spaceBelow < 160 && rect.top > spaceBelow;

		const width = Math.min(Math.max(rect.width, 220), Math.max(220, viewportWidth - 16));
		const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8));

		menuEl.style.position = 'fixed';
		menuEl.style.left = `${left}px`;
		menuEl.style.width = `${width}px`;
		menuEl.style.maxHeight = `${maxMenuHeight}px`;

		if (openAbove) {
			menuEl.style.top = '';
			menuEl.style.bottom = `${Math.max(8, viewportHeight - rect.top + 4)}px`;
		} else {
			menuEl.style.bottom = '';
			menuEl.style.top = `${Math.min(viewportHeight - 48, rect.bottom + 4)}px`;
		}
	}

	function selectSuggestion(item: KnowledgeTitleSuggestionItem) {
		const trigger = activeTrigger ?? getCurrentTrigger();
		if (!trigger) {
			closeMenu();
			return;
		}

		const next = applyKnowledgeLinkSelection(node.value, trigger, item.title);
		node.value = next.value;
		node.focus();
		node.setSelectionRange(next.caret, next.caret);
		closeMenu();
		node.dispatchEvent(new Event('input', { bubbles: true }));
	}

	function renderMenu() {
		if (suggestions.length === 0) {
			if (menuEl) {
				menuEl.remove();
				menuEl = null;
			}
			activeIndex = -1;
			updateAria();
			return;
		}

		if (!menuEl) {
			menuEl = document.createElement('ul');
			menuEl.id = listboxId;
			menuEl.setAttribute('role', 'listbox');
			menuEl.setAttribute('aria-label', 'Knowledge Base page suggestions');
			menuEl.setAttribute('data-kb-autocomplete', 'listbox');
			menuEl.className =
				'z-50 overflow-y-auto rounded-md border border-surface-200 bg-white py-1 text-sm shadow-lg';

			// Append inside a parent <dialog> so top-layer modals do not cover the menu.
			const host = node.closest('dialog') ?? document.body;
			host.appendChild(menuEl);
		}

		menuEl.innerHTML = '';
		suggestions.forEach((item, index) => {
			const li = document.createElement('li');
			li.id = `${listboxId}-opt-${index}`;
			li.setAttribute('role', 'option');
			li.setAttribute('aria-selected', index === activeIndex ? 'true' : 'false');
			li.className =
				index === activeIndex
					? 'flex cursor-pointer items-center justify-between gap-2 bg-primary-50 px-3 py-1.5 text-primary-900'
					: 'flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-surface-800 hover:bg-surface-100';

			const titleSpan = document.createElement('span');
			titleSpan.className = 'truncate font-medium';
			titleSpan.textContent = item.title;

			const slugSpan = document.createElement('span');
			slugSpan.className = 'shrink-0 text-xs text-surface-500';
			slugSpan.textContent = item.path;

			li.appendChild(titleSpan);
			li.appendChild(slugSpan);

			li.addEventListener('mousedown', (event) => {
				event.preventDefault();
				selectSuggestion(item);
			});

			menuEl!.appendChild(li);
		});

		positionMenu();
		updateAria();
	}

	function getCurrentTrigger(): KnowledgeLinkTrigger | null {
		if (node.selectionStart !== node.selectionEnd) return null;
		const caret = node.selectionStart ?? node.value.length;
		return findKnowledgeLinkTrigger(node.value, caret);
	}

	async function fetchSuggestions(trigger: KnowledgeLinkTrigger, seq: number) {
		abortController?.abort();
		const controller = new AbortController();
		abortController = controller;

		try {
			const res = await getFetch()(getEndpoint(), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					kind: 'title',
					prefix: trigger.prefix.slice(0, KNOWLEDGE_SUGGEST_TITLE_PREFIX_MAX),
					limit: KNOWLEDGE_SUGGEST_MAX_LIMIT
				}),
				signal: controller.signal
			});

			if (!res.ok) {
				if (seq === requestSeq) {
					suggestions = [];
					renderMenu();
				}
				return;
			}

			const payload = (await res.json()) as {
				suggestions?: unknown;
			};

			if (seq !== requestSeq || controller.signal.aborted) return;

			const latestTrigger = getCurrentTrigger();
			if (!latestTrigger || latestTrigger.start !== trigger.start) {
				closeMenu();
				return;
			}

			const items = Array.isArray(payload?.suggestions)
				? payload.suggestions.filter(
						(entry): entry is KnowledgeTitleSuggestionItem =>
							entry !== null &&
							typeof entry === 'object' &&
							typeof (entry as Record<string, unknown>).title === 'string' &&
							typeof (entry as Record<string, unknown>).slug === 'string' &&
							typeof (entry as Record<string, unknown>).path === 'string'
					)
				: [];

			activeTrigger = latestTrigger;
			suggestions = items;
			activeIndex = items.length > 0 ? 0 : -1;
			renderMenu();
		} catch {
			if (!controller.signal.aborted && seq === requestSeq) {
				suggestions = [];
				renderMenu();
			}
		} finally {
			if (abortController === controller) {
				abortController = null;
			}
		}
	}

	function evaluateTrigger() {
		if (!isEnabled() || node.disabled || node.readOnly) {
			closeMenu();
			return;
		}

		const trigger = getCurrentTrigger();
		if (!trigger) {
			closeMenu();
			return;
		}

		activeTrigger = trigger;
		const seq = ++requestSeq;
		cancelPending();

		const delay = getDebounceMs();
		if (delay === 0) {
			void fetchSuggestions(trigger, seq);
		} else {
			debounceTimer = setTimeout(() => {
				debounceTimer = null;
				void fetchSuggestions(trigger, seq);
			}, delay);
		}
	}

	function handleInput() {
		evaluateTrigger();
	}

	function handleClick() {
		if (!activeTrigger && !node.value.includes('[[')) return;
		evaluateTrigger();
	}

	function handleKeydown(event: KeyboardEvent) {
		if (!menuEl || suggestions.length === 0) {
			if (event.key === 'Escape' && activeTrigger) {
				closeMenu();
				options.onDismiss?.();
				return;
			}
			options.onUnhandledKeydown?.(event);
			return;
		}

		if (event.key === 'ArrowDown') {
			event.preventDefault();
			activeIndex = (activeIndex + 1) % suggestions.length;
			renderMenu();
			return;
		}

		if (event.key === 'ArrowUp') {
			event.preventDefault();
			activeIndex = (activeIndex - 1 + suggestions.length) % suggestions.length;
			renderMenu();
			return;
		}

		if (event.key === 'Enter') {
			if (event.isComposing) return;
			const selected = suggestions[activeIndex >= 0 ? activeIndex : 0];
			if (selected) {
				event.preventDefault();
				event.stopPropagation();
				selectSuggestion(selected);
			}
			return;
		}

		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeMenu();
			options.onDismiss?.();
			return;
		}

		if (options.onUnhandledKeydown) {
			if (event.key === 'Tab') {
				closeMenu();
				options.onDismiss?.();
				return;
			}
			options.onUnhandledKeydown(event);
		}
	}

	function handleBlur() {
		// Delay slightly so mousedown selection completes cleanly.
		setTimeout(() => {
			if (document.activeElement !== node) {
				closeMenu();
			}
		}, 120);
	}

	function handleScrollOrResize() {
		if (menuEl) positionMenu();
	}

	node.addEventListener('input', handleInput);
	node.addEventListener('click', handleClick);
	node.addEventListener('keydown', handleKeydown);
	node.addEventListener('blur', handleBlur);
	window.addEventListener('resize', handleScrollOrResize);
	window.addEventListener('scroll', handleScrollOrResize, true);
	updateAria();

	return {
		update(nextOptions: KnowledgeLinkAutocompleteOptions = {}) {
			options = { ...nextOptions };
			if (!isEnabled()) {
				closeMenu();
			}
		},
		destroy() {
			closeMenu();
			node.removeEventListener('input', handleInput);
			node.removeEventListener('click', handleClick);
			node.removeEventListener('keydown', handleKeydown);
			node.removeEventListener('blur', handleBlur);
			window.removeEventListener('resize', handleScrollOrResize);
			window.removeEventListener('scroll', handleScrollOrResize, true);
		}
	};
}
