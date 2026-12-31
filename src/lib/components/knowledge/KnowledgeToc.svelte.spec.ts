import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import KnowledgeToc from './KnowledgeToc.svelte';

const sections = ['one', 'two', 'three'].map((name, index) => ({
	id: `${index + 1}`.repeat(8) + '-1111-4111-8111-111111111111',
	heading: `Section ${name}`
}));

let main: HTMLElement;

/** Mirrors the app shell: the page scrolls inside `<main>`, not the window. */
function setup() {
	main = document.createElement('main');
	main.style.cssText = 'height: 400px; overflow-y: auto; position: relative;';
	const target = document.createElement('div');
	main.append(target);
	sections.forEach((section, index) => {
		const element = document.createElement('section');
		element.id = `kb-${section.id}`;
		// The last section is too short to ever reach the top of the region.
		element.style.height = index === 2 ? '80px' : '900px';
		main.append(element);
	});
	document.body.append(main);
	render(KnowledgeToc, { target, props: { sections, path: '/knowledge/guide' } });
}

function current(): string[] {
	return [...main.querySelectorAll('[data-testid="kb-toc"] [aria-current="location"]')].map(
		(link) => link.textContent?.trim() ?? ''
	);
}

function scrollMain(top: number) {
	main.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
	main.scrollTop = top;
}

beforeEach(async () => {
	await page.viewport(1440, 900);
	history.replaceState(null, '', window.location.pathname + window.location.search);
});

afterEach(async () => {
	main.remove();
	await page.viewport(414, 896);
});

describe('KnowledgeToc.svelte', () => {
	it('marks the section being read, including a short last section, without history entries', async () => {
		setup();
		const entries = history.length;
		scrollMain(300);
		await expect.poll(current).toEqual(['Section one']);
		scrollMain(1000);
		await expect.poll(current).toEqual(['Section two']);
		scrollMain(main.scrollHeight);
		await expect.poll(current).toEqual(['Section three']);
		expect(history.length).toBe(entries);
	});

	it('honours an initial deep link and hash changes until the reader scrolls', async () => {
		history.replaceState(null, '', `#kb-${sections[1].id}`);
		setup();
		await expect.poll(current).toEqual(['Section two']);

		history.replaceState(null, '', `#kb-${sections[2].id}`);
		window.dispatchEvent(new HashChangeEvent('hashchange'));
		await expect.poll(current).toEqual(['Section three']);

		scrollMain(200);
		await expect.poll(current).toEqual(['Section one']);
	});

	it('shows a disclosure with section links and copy controls on narrow screens', async () => {
		await page.viewport(390, 844);
		setup();
		const disclosure = page.getByTestId('kb-toc-mobile');
		await expect.element(page.getByTestId('kb-toc')).not.toBeVisible();
		const details = disclosure.element() as HTMLDetailsElement;
		const summary = details.querySelector('summary')!;
		expect(summary.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
		expect(details.open).toBe(false);

		await disclosure.getByText('On this page').click();
		expect(details.open).toBe(true);
		const link = disclosure.getByRole('link', { name: 'Section two' });
		await expect.element(link).toHaveAttribute('href', `#kb-${sections[1].id}`);
		const copy = disclosure.getByRole('button', { name: 'Copy link to Section two' });
		await expect.element(copy).toBeVisible();
		expect(getComputedStyle(copy.element()).opacity).toBe('1');
		expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);

		await link.click();
		await expect.element(link).toHaveAttribute('aria-current', 'location');
	});

	it('reveals desktop copy controls on hover and keyboard focus', async () => {
		setup();
		const rail = page.getByTestId('kb-toc');
		const copy = rail.getByRole('button', { name: 'Copy link to Section two' });
		await expect.element(copy).toBeInTheDocument();
		const opacity = () => getComputedStyle(copy.element()).opacity;

		await rail.getByRole('heading', { name: 'On this page' }).hover();
		await expect.poll(opacity).toBe('0');
		await rail.getByRole('link', { name: 'Section two' }).hover();
		await expect.poll(opacity).toBe('1');
		await rail.getByRole('heading', { name: 'On this page' }).hover();
		await expect.poll(opacity).toBe('0');

		(copy.element() as HTMLButtonElement).focus();
		await expect.poll(opacity).toBe('1');
	});
});
