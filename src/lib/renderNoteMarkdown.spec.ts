import { describe, expect, it } from 'vitest';
import {
	extractKnowledgeLinkTitles,
	extractKnowledgeLinkTitlesFromMany,
	extractPlainTextKnowledgeLinkTitles,
	renderKnowledgeMarkdown,
	renderKnowledgeSections,
	renderNoteMarkdown,
	renderPlainTextWithKnowledgeLinks,
	type NoteKnowledgeLinkMap
} from './renderNoteMarkdown';

function hrefs(html: string): string[] {
	return [...html.matchAll(/href\s*=\s*["']([^"']*)["']/gi)].map((match) => match[1]);
}

function expectNoActiveHtml(html: string) {
	const lower = html.toLowerCase();
	expect(lower).not.toContain('<script');
	expect(lower).not.toContain('<iframe');
	expect(lower).not.toContain('<style');
	expect(lower).not.toContain('<svg');
	expect(lower).not.toContain('<img');
	expect(lower).not.toContain('onerror');
	expect(lower).not.toContain('onload');
	expect(lower).not.toContain('onclick');
	expect(lower).not.toContain('style=');
	for (const href of hrefs(html)) {
		expect(href).toMatch(/^(https?:|mailto:)/i);
	}
	for (const anchor of html.match(/<a\b[^>]*>/gi) ?? []) {
		expect(anchor).toContain('rel="noopener noreferrer"');
	}
}

describe('renderNoteMarkdown', () => {
	it.each([
		['script tag', '<script>alert(1)</script>'],
		['script tag with capital letters', '<ScRiPt>alert(1)</ScRiPt>'],
		['img onerror', '<img src=x onerror=alert(1)>'],
		['img onerror with quoted attributes', '<img src="x" onerror="alert(1)">'],
		['svg onload', '<svg onload=alert(1)></svg>'],
		['javascript link', '[click](javascript:alert(1))'],
		['javascript link with mixed case', '[click](JAVASCRIPT:alert(1))'],
		['single-quoted javascript href', `<a href='javascript:alert(1)'>x</a>`],
		['entity-encoded javascript scheme', '<a href="&#106;avascript:alert(1)">x</a>'],
		['entity-encoded javascript letters', '<a href="java&#115;cript:alert(1)">x</a>'],
		['entity-encoded colon', '<a href="javascript&#58;alert(1)">x</a>'],
		['hex-encoded javascript scheme', '<a href="&#x6A;avascript:alert(1)">x</a>'],
		['data url', '<a href="data:text/html,hi">x</a>'],
		['iframe', '<iframe src="https://evil.test"></iframe>'],
		['style tag', '<style>body{background:red}</style>'],
		['style attribute', '<div style="background:url(javascript:alert(1))">x</div>'],
		['click handler', '<p onclick="alert(1)">hi</p>'],
		[
			'handler on an otherwise safe link',
			'<a href="https://example.com" onclick="alert(1)">ok</a>'
		],
		['protocol-relative link', '[rel](//evil.test)']
	])('strips %s', (_name, markdown) => {
		expectNoActiveHtml(renderNoteMarkdown(markdown));
	});

	it('renders emphasis, lists, and code', () => {
		const html = renderNoteMarkdown('**bold** and *em*\n\n- a\n- b\n\n`inline`\n\n```\nblock\n```');

		expect(html).toContain('<strong>bold</strong>');
		expect(html).toContain('<em>em</em>');
		expect(html).toContain('<ul>');
		expect(html).toContain('<li>a</li>');
		expect(html).toContain('<li>b</li>');
		expect(html).toContain('<code>inline</code>');
		expect(html).toContain('<pre><code>block');
	});

	it('keeps headings and quotes', () => {
		const html = renderNoteMarkdown('# Title\n\n> quote');

		expect(html).toContain('<h1>Title</h1>');
		expect(html).toContain('<blockquote>');
		expect(html).toContain('<p>quote</p>');
	});

	it('keeps http and mailto links and sets rel', () => {
		const https = renderNoteMarkdown('[site](https://example.com)');
		const http = renderNoteMarkdown('[site](http://example.com)');
		const mailto = renderNoteMarkdown('[mail](mailto:a@b.co)');

		expect(https).toContain('href="https://example.com"');
		expect(http).toContain('href="http://example.com"');
		expect(mailto).toContain('href="mailto:a@b.co"');
		expectNoActiveHtml(https);
		expectNoActiveHtml(http);
		expectNoActiveHtml(mailto);
	});

	it('renders a single newline as a line break', () => {
		const html = renderNoteMarkdown('line one\nline two');

		expect(html).toMatch(/<p>line one<br\s*\/?>line two<\/p>/);
	});

	it('renders blank lines as separate paragraphs', () => {
		const html = renderNoteMarkdown('para one\n\npara two');

		expect(html).toContain('<p>para one</p>');
		expect(html).toContain('<p>para two</p>');
		expect(html).not.toMatch(/<br\s*\/?>/);
	});

	it('preserves list and code block structure with single newlines', () => {
		const listHtml = renderNoteMarkdown('- first line\n  second line\n- next item');
		expect(listHtml).toContain('<ul>');
		expect(listHtml).toMatch(/<li>first line<br\s*\/?>\s*second line<\/li>/);
		expect(listHtml).toContain('<li>next item</li>');

		const codeHtml = renderNoteMarkdown('```\nfirst line\nsecond line\n```');
		expect(codeHtml).toContain('<pre><code>first line\nsecond line\n</code></pre>');
		expect(codeHtml).not.toMatch(/<br\s*\/?>/);
	});

	it('leaves [[Title]] literal unless a linkMap is explicitly provided', () => {
		const plain = renderNoteMarkdown('Follow [[Aetna Appeals]] today.');
		expect(plain).toContain('[[Aetna Appeals]]');
		expect(plain).not.toContain('<a ');
	});

	it('resolves normalized current and historical [[Title]] targets while preserving author label', () => {
		const linkMap: NoteKnowledgeLinkMap = {
			'aetna appeals': { slug: 'aetna-appeals' },
			'old aetna title': { slug: 'aetna-appeals' }
		};

		const html = renderNoteMarkdown(
			'See [[  AETNA   Appeals ]] and [[Old Aetna Title]] plus [[Missing Page]].',
			linkMap
		);

		expect(html).toContain('href="/knowledge/aetna-appeals"');
		expect(html).toContain('>AETNA   Appeals</a>');
		expect(html).toContain('>Old Aetna Title</a>');
		expect(html).toContain('[[Missing Page]]');
	});

	it('ignores invalid slugs, prototype keys, code spans/blocks, raw HTML, and nested links', () => {
		const linkMap: NoteKnowledgeLinkMap = {
			'aetna appeals': { slug: 'aetna-appeals' },
			'bad slug': { slug: 'javascript:alert(1)' },
			'traversal slug': { slug: '../record/12' }
		};

		const markdown = [
			'Inline `[[Aetna Appeals]]` stay literal.',
			'',
			'```',
			'[[Aetna Appeals]]',
			'```',
			'',
			'Existing link: [outer [[Aetna Appeals]]](https://example.com)',
			'',
			'Raw anchor: <a href="https://example.com">[[Aetna Appeals]]</a>',
			'',
			'Prototype: [[constructor]] [[toString]]',
			'',
			'Bad targets: [[bad slug]] [[traversal slug]]'
		].join('\n');

		const html = renderNoteMarkdown(markdown, linkMap);
		expect(html).not.toContain('/knowledge/aetna-appeals');
		expect(html).not.toContain('javascript:');
		expect(html).not.toContain('/record/12');
		expect(html).toContain('[[constructor]]');
		expect(html).toContain('[[toString]]');
		expect(html).toContain('[[bad slug]]');
		expect(html).toContain('[[traversal slug]]');
	});

	it('escapes HTML payloads inside [[Title]] labels and keeps sanitize-html as final boundary', () => {
		const maliciousTitle = '<img src=x onerror=alert(1)>';
		const linkMap: NoteKnowledgeLinkMap = {
			'<img src=x onerror=alert(1)>': { slug: 'safe-page' }
		};

		const html = renderNoteMarkdown(`Check [[${maliciousTitle}]] now.`, linkMap);
		expect(html).not.toContain('<img');
		expect(html).not.toMatch(/<[^>]+onerror/i);
		expect(html).toContain('href="/knowledge/safe-page"');
		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
	});

	it('renders Knowledge Base sections with renderer-generated kb-<uuid> anchors only', () => {
		const secId = '11111111-1111-4111-8111-111111111111';
		const spoofId = '22222222-2222-4222-8222-222222222222';
		const html = renderKnowledgeSections(
			[
				{
					id: secId,
					ordinal: 0,
					heading: 'Filing deadlines',
					content_markdown: `## Filing deadlines\n\n<h2 id="kb-${spoofId}">Spoof</h2>\n<p id="custom">Raw html</p>\n\nSee [[Aetna Appeals]]`
				}
			],
			{ 'aetna appeals': { slug: 'aetna-appeals' } }
		);

		expect(html).toContain(`id="kb-${secId}"`);
		expect(html).not.toContain(`id="kb-${spoofId}"`);
		expect(html).not.toContain('id="custom"');
		expect(html).toContain('href="/knowledge/aetna-appeals"');
	});

	it('extracts unique bounded title keys while skipping code and existing links', () => {
		const keys = extractKnowledgeLinkTitlesFromMany(
			[
				'See [[Aetna Appeals]], `[[Code Ignored]]`, [link [[Nested]]](https://example.com)',
				'Again [[aetna   appeals]] and [[Medicare Timely Filing]]'
			],
			10
		);
		expect(keys).toEqual(['aetna appeals', 'medicare timely filing']);

		const capped = extractKnowledgeLinkTitles('[[One]] [[Two]] [[Three]]', 2);
		expect(capped).toEqual(['one', 'two']);
	});

	it('treats NFKC-expanded keys exceeding the 240-character key cap as literal text', () => {
		// 120 U+FB03 ligatures fit within the 120-char title length, but NFKC expands to 360 chars ('ffi' x 120).
		const oversizedLigatureTitle = 'ﬃ'.repeat(120);
		const markdown = `Check [[${oversizedLigatureTitle}]] and [[Aetna Appeals]].`;
		const linkMap: NoteKnowledgeLinkMap = {
			'aetna appeals': { slug: 'aetna-appeals' }
		};

		expect(extractKnowledgeLinkTitles(markdown)).toEqual(['aetna appeals']);
		const html = renderNoteMarkdown(markdown, linkMap);
		expect(html).toContain(`[[${oversizedLigatureTitle}]]`);
		expect(html).toContain('href="/knowledge/aetna-appeals"');

		expect(extractPlainTextKnowledgeLinkTitles(markdown)).toEqual(['aetna appeals']);
		const plainHtml = renderPlainTextWithKnowledgeLinks(markdown, linkMap);
		expect(plainHtml).toContain(`[[${oversizedLigatureTitle}]]`);
		expect(plainHtml).toContain('href="/knowledge/aetna-appeals"');
	});

	it('preserves existing [[1]](url) and [[1]][ref] Markdown links instead of consuming [[1]] as a KB token', () => {
		const linkMap: NoteKnowledgeLinkMap = {
			'1': { slug: 'page-one' }
		};

		const inlineMd =
			'Ref [[1]](https://example.com/a_(b) "cite"), [[1]] (note), and standalone [[1]].';
		expect(extractKnowledgeLinkTitles(inlineMd)).toEqual(['1']);
		const inlineHtml = renderNoteMarkdown(inlineMd, linkMap);
		expect(inlineHtml).toContain(
			'<a href="https://example.com/a_(b)" rel="noopener noreferrer">[1]</a>'
		);
		expect(inlineHtml).toContain(
			'<a href="/knowledge/page-one" rel="noopener noreferrer" class="knowledge-link">1</a> (note)'
		);
		expect(inlineHtml).toContain(
			'standalone <a href="/knowledge/page-one" rel="noopener noreferrer" class="knowledge-link">1</a>.'
		);

		const onlyMarkdownLink = 'Citation [[1]](https://example.com)';
		expect(extractKnowledgeLinkTitles(onlyMarkdownLink)).toEqual([]);

		const refMd = 'Citation [[1]][ref]\n\n[ref]: https://portal.example/docs';
		expect(extractKnowledgeLinkTitles(refMd)).toEqual([]);
		const refHtml = renderNoteMarkdown(refMd, linkMap);
		expect(refHtml).toContain(
			'<a href="https://portal.example/docs" rel="noopener noreferrer">[1]</a>'
		);
		expect(refHtml).not.toContain('/knowledge/page-one');
	});

	it('resolves reference-style links across headings in renderKnowledgeSections and allows tables in renderKnowledgeMarkdown', () => {
		const sec1 = '11111111-1111-4111-8111-111111111111';
		const sec2 = '22222222-2222-4222-8222-222222222222';
		const sections = [
			{
				id: sec1,
				ordinal: 0,
				heading: 'Overview',
				content_markdown: '## Overview\n\nOpen [Portal][p] and [[1]][p].'
			},
			{
				id: sec2,
				ordinal: 1,
				heading: 'References',
				content_markdown: '## References\n\n[p]: https://portal.example/login'
			}
		];

		const html = renderKnowledgeSections(sections, { '1': { slug: 'page-one' } });
		expect(html).toContain(
			'<a href="https://portal.example/login" rel="noopener noreferrer">Portal</a>'
		);
		expect(html).toContain(
			'<a href="https://portal.example/login" rel="noopener noreferrer">[1]</a>'
		);
		expect(html).not.toContain('/knowledge/page-one');

		const tableHtml = renderKnowledgeMarkdown(
			'| Payer | Days |\n| --- | --- |\n| Aetna | 180 |\n\nSee [[Aetna Appeals]].',
			{ 'aetna appeals': { slug: 'aetna-appeals' } }
		);
		expect(tableHtml).toContain('<table>');
		expect(tableHtml).toContain('<td>Aetna</td>');
		expect(tableHtml).toContain('href="/knowledge/aetna-appeals"');
	});

	describe('create links for missing pages', () => {
		const SECTION_ID = '11111111-1111-4111-8111-111111111111';
		const render = (
			markdown: string,
			keys: string[] = extractKnowledgeLinkTitles(markdown),
			linkMap: NoteKnowledgeLinkMap = {}
		) =>
			renderKnowledgeSections(
				[{ id: SECTION_ID, ordinal: 0, heading: null, content_markdown: markdown }],
				linkMap,
				markdown,
				{ createLinks: { checkedKeys: new Set(keys) } }
			);
		const createLink = (title: string, label = title) =>
			`<a href="/knowledge/new?title=${encodeURIComponent(title)}" rel="noopener noreferrer" class="knowledge-link knowledge-link-missing">${label}</a>`;

		it('links only checked, unresolved titles and only when requested', () => {
			const markdown = 'See [[New Guide]] and [[Aetna Appeals]].';
			const linkMap = { 'aetna appeals': { slug: 'aetna-appeals' } };
			const html = render(markdown, undefined, linkMap);
			expect(html).toContain(createLink('New Guide'));
			expect(html).toContain('href="/knowledge/aetna-appeals"');
			expect(html).toContain(`id="kb-${SECTION_ID}"`);
			expect(html).not.toContain('data-kb-create');

			expect(render(markdown, ['aetna appeals'], linkMap)).toContain('[[New Guide]]');
			const plain = renderKnowledgeSections([
				{ id: SECTION_ID, ordinal: 0, heading: null, content_markdown: markdown }
			]);
			expect(plain).not.toContain('/knowledge/new');
			expect(renderNoteMarkdown(markdown, linkMap)).toContain('[[New Guide]]');
			expect(renderKnowledgeMarkdown(markdown, linkMap)).toContain('[[New Guide]]');
		});

		it('rejects authored links that copy a generated URL, class, or marker', () => {
			const url = '/knowledge/new?title=New%20Guide';
			const html = render(
				[
					'Real [[New Guide]].',
					'',
					`<a href="${url}" class="knowledge-link knowledge-link-missing">raw</a>`,
					'',
					`<a href="${url}" data-kb-create="11111111-1111-4111-8111-111111111111">marked</a>`,
					'',
					`[markdown](${url})`
				].join('\n')
			);
			expect(hrefs(html)).toEqual([url]);
			expect(html).toContain(createLink('New Guide'));
			expect(html.match(/knowledge-link-missing/g)).toHaveLength(1);
			expect(html).not.toContain('data-kb-create');
		});

		it('does not let another section borrow a generated URL', () => {
			const other = '22222222-2222-4222-8222-222222222222';
			const html = renderKnowledgeSections(
				[
					{ id: SECTION_ID, ordinal: 0, heading: null, content_markdown: '[[New Guide]]' },
					{
						id: other,
						ordinal: 1,
						heading: null,
						content_markdown: '<a href="/knowledge/new?title=New%20Guide">borrowed</a>'
					}
				],
				{},
				undefined,
				{ createLinks: { checkedKeys: new Set(['new guide']) } }
			);
			expect(hrefs(html)).toHaveLength(1);
			expect(html).toContain('>borrowed</a>');
		});

		it('encodes hostile titles and keeps nested, escaped, and code tokens literal', () => {
			const hostile = `"><img src=x onerror=alert(1)>&x=1#y`;
			const html = render(`[[${hostile}]]`);
			expect(html).not.toMatch(/<img/i);
			expect(hrefs(html)).toEqual([`/knowledge/new?title=${encodeURIComponent(hostile)}`]);

			for (const markdown of [
				'[outer [[New Guide]]](https://example.com)',
				'<a href="https://example.com">[[New Guide]]</a>',
				'\\[\\[New Guide]]',
				'`[[New Guide]]`',
				'```\n[[New Guide]]\n```'
			]) {
				expect(render(markdown, ['new guide'])).not.toContain('/knowledge/new');
			}
		});

		it('leaves titles beyond the lookup limit literal and keeps citation links working', () => {
			const markdown = `[[One]] [[Two]] [cite](/knowledge/guide#kb-${SECTION_ID})`;
			const html = render(markdown, extractKnowledgeLinkTitles(markdown, 1));
			expect(html).toContain(createLink('One'));
			expect(html).toContain('[[Two]]');
			expect(html).toContain(`href="/knowledge/guide#kb-${SECTION_ID}"`);
		});
	});

	it('renders plain text with whitespace/escapes preserved and links only resolved [[Title]] tokens', () => {
		const text = [
			'Status: <pending>',
			'',
			'',
			'    #1 *keep* _literal_ `[[Prior Authorization]]`',
			'See [[Prior Authorization]] and [[Missing Page]] and [[<script>alert(1)</script>]].'
		].join('\n');

		const keys = extractPlainTextKnowledgeLinkTitles(text);
		expect(keys).toEqual(['prior authorization', 'missing page', '<script>alert(1)</script>']);

		const html = renderPlainTextWithKnowledgeLinks(text, {
			'prior authorization': { slug: 'prior-authorization' },
			'<script>alert(1)</script>': { slug: 'safe-slug' },
			'bad slug': { slug: 'javascript:alert(1)' }
		});

		expect(html).toContain('Status: &lt;pending&gt;\n\n\n    #1 *keep* _literal_ `');
		expect(html).toContain(
			'<a href="/knowledge/prior-authorization" rel="noopener noreferrer" class="knowledge-link">Prior Authorization</a>'
		);
		expect(html).toContain('[[Missing Page]]');
		expect(html).toContain(
			'<a href="/knowledge/safe-slug" rel="noopener noreferrer" class="knowledge-link">&lt;script&gt;alert(1)&lt;/script&gt;</a>'
		);
		expect(html).not.toContain('<p>');
		expect(html).not.toContain('<h1>');
		expect(html).not.toContain('<em>');
		expect(html).not.toContain('<script');

		const noLinksHtml = renderPlainTextWithKnowledgeLinks(
			'Keep <pending> & [[Prior Authorization]]'
		);
		expect(noLinksHtml).toBe('Keep &lt;pending&gt; &amp; [[Prior Authorization]]');
	});
});
