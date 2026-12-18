export function copyTextToClipboard(text: string): boolean {
	if (
		typeof document === 'undefined' ||
		!document.body ||
		typeof document.execCommand !== 'function'
	) {
		return false;
	}

	const previousFocus = document.activeElement;
	let textarea: HTMLTextAreaElement | undefined;
	try {
		textarea = document.createElement('textarea');
		textarea.value = text;
		textarea.readOnly = true;
		textarea.tabIndex = -1;
		textarea.setAttribute('aria-hidden', 'true');
		textarea.style.fontSize = '16px';
		Object.assign(textarea.style, { position: 'fixed', top: '0', left: '-9999px', opacity: '0' });
		document.body.append(textarea);
		textarea.focus({ preventScroll: true });
		textarea.select();
		textarea.setSelectionRange(0, textarea.value.length);
		return document.execCommand('copy');
	} catch {
		return false;
	} finally {
		textarea?.remove();
		if (
			previousFocus instanceof HTMLElement &&
			previousFocus.isConnected &&
			previousFocus !== document.activeElement
		) {
			try {
				previousFocus.focus({ preventScroll: true });
			} catch {
				// Focus restoration is best effort.
			}
		}
	}
}
