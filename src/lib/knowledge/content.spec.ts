import { describe, it, expect } from 'vitest';
import {
	assignKnowledgeSectionIds,
	lintKnowledgeContent,
	prepareKnowledgePageContent,
	splitKnowledgeSections
} from './content.mjs';

describe('splitKnowledgeSections', () => {
	it('splits preamble and top-level ATX and Setext headings while keeping nested headings inside enclosing sections', () => {
		const markdown = `Intro preamble text with [Aetna Guide](https://hidden.example/secret-path).

# Top ATX Heading

Paragraph with \`CO-197\` and **bold**.

\`\`\`markdown
# Heading inside fence must not split
\`\`\`

> ## Heading inside blockquote must not split

- ### Heading inside list must not split

Setext Section
--------------

Body after setext heading.

## Heading Only Section
`;

		const sections = splitKnowledgeSections(markdown);
		expect(sections).toHaveLength(4);
		expect(sections[0].heading).toBeNull();
		expect(sections[0].body_search_text).toContain('aetna guide');
		// Raw URL destination must be excluded from search text.
		expect(sections[0].body_search_text).not.toContain('hidden');
		expect(sections[0].body_search_text).not.toContain('secret');

		expect(sections[1].heading).toBe('Top ATX Heading');
		expect(sections[1].heading_search_text).toBe('top atx heading');
		expect(sections[1].content_markdown).toContain('# Heading inside fence must not split');
		expect(sections[1].content_markdown).toContain('> ## Heading inside blockquote must not split');
		expect(sections[1].content_markdown).toContain('- ### Heading inside list must not split');
		expect(sections[1].body_search_text).toContain('co 197');

		expect(sections[2].heading).toBe('Setext Section');
		expect(sections[2].body_search_text).toContain('body after setext heading');

		// Heading-only section is preserved.
		expect(sections[3].heading).toBe('Heading Only Section');
		expect(sections[3].body_search_text).toBe('');
		expect(sections[3].content_markdown).toBe('## Heading Only Section');
	});
});

describe('assignKnowledgeSectionIds', () => {
	it('keeps preamble ID, matches unchanged sections first, matches unique headings, and gives new IDs to ambiguous/new sections', () => {
		const initial = splitKnowledgeSections(
			`Preamble\n\n## Filing\n\nOld text\n\n## Notes\n\nFirst\n\n## Notes\n\nSecond\n`
		);
		const existing = initial.map((sec, idx) => ({
			...sec,
			id: `00000000-0000-4000-8000-00000000000${idx + 1}`
		}));

		const updated = splitKnowledgeSections(
			`Updated preamble\n\n## Notes\n\nSecond\n\n## Filing\n\nEdited filing text\n\n## Notes\n\nChanged first\n\n## New Section\n\nBrand new\n`
		);

		let seq = 100;
		const ids = assignKnowledgeSectionIds(
			updated,
			existing,
			() => `00000000-0000-4000-8000-000000000${++seq}`
		);

		// Preamble keeps its ID while present.
		expect(ids[0]).toBe(existing[0].id);
		// Unchanged "Notes / Second" keeps its exact original ID even when moved.
		expect(ids[1]).toBe(existing[3].id);
		// Unique heading "Filing" keeps its ID even though its body changed.
		expect(ids[2]).toBe(existing[1].id);
		// Remaining single "Notes" matches the remaining unused "Notes" uniquely.
		expect(ids[3]).toBe(existing[2].id);
		// Brand new section gets a new ID.
		expect(ids[4]).toBe('00000000-0000-4000-8000-000000000101');
	});

	it('assigns new IDs when multiple sections share an ambiguous edited heading', () => {
		const existing = splitKnowledgeSections(`## Notes\n\nA\n\n## Notes\n\nB\n`).map((sec, i) => ({
			...sec,
			id: `00000000-0000-4000-8000-00000000000${i + 1}`
		}));

		const updated = splitKnowledgeSections(`## Notes\n\nA edited\n\n## Notes\n\nB edited\n`);
		let seq = 200;
		const ids = assignKnowledgeSectionIds(
			updated,
			existing,
			() => `00000000-0000-4000-8000-000000000${++seq}`
		);

		expect(ids).toEqual([
			'00000000-0000-4000-8000-000000000201',
			'00000000-0000-4000-8000-000000000202'
		]);
	});
});

describe('lintKnowledgeContent', () => {
	it('allows clean operational clinic documentation without false positives', () => {
		const result = lintKnowledgeContent({
			title: 'Aetna Appeals — CO-197 & UB-04',
			tags: ['aetna', 'co-197', 'ub-04'],
			body_markdown: `# Aetna Appeals

Enter the patient ID and verify the date of birth on the CMS-1500 or UB-04 claim form.
Check the MRN on the face sheet before going to /record or /authorizations.
Submit appeals within 180 days for CARC 197 (CO-197) or PR-204.
See [Medicare Timely Filing](/knowledge/medicare-timely-filing).
Updated 2026-07-13.
`
		});
		expect(result.ok).toBe(true);
		expect(result.issues).toEqual([]);
	});

	it('catches SSNs, labeled patient IDs, labeled DOBs, and local record links across fields and destinations', () => {
		const res = lintKnowledgeContent({
			title: 'Patient ID: 48219 Notes',
			tags: ['dob-1985-05-15'],
			body_markdown: `SSN 123-45-6789
DOB: 05/15/1985
MRN: A99812
See [case](/record/42) and [auth](http://192.168.1.5:3000/authorizations/99).`
		});

		expect(res.ok).toBe(false);
		expect(res.issues).toEqual(
			expect.arrayContaining([
				{ field: 'title', rule: 'labeled_patient_id' },
				{ field: 'body_markdown', rule: 'ssn' },
				{ field: 'body_markdown', rule: 'labeled_dob' },
				{ field: 'body_markdown', rule: 'labeled_patient_id' },
				{ field: 'body_markdown', rule: 'local_record_link' }
			])
		);
	});

	it('catches local record links hidden inside percent-encoded Markdown destinations or reference links', () => {
		const res = lintKnowledgeContent({
			title: 'Workflow',
			tags: [],
			body_markdown: `See [patient link][ref]

[ref]: /record/%34%32`
		});
		expect(res.ok).toBe(false);
		expect(res.issues).toEqual([{ field: 'body_markdown', rule: 'local_record_link' }]);
	});

	it('catches PHI inside Markdown formatting (bold labels, table cells) and relative record links', () => {
		const boldDob = lintKnowledgeContent({
			title: 'Workflow',
			tags: [],
			body_markdown: '**DOB:** 01/02/1980'
		});
		expect(boldDob.ok).toBe(false);
		expect(boldDob.issues).toEqual([{ field: 'body_markdown', rule: 'labeled_dob' }]);

		const boldMrn = lintKnowledgeContent({
			title: 'Workflow',
			tags: [],
			body_markdown: '**MRN**: A99812'
		});
		expect(boldMrn.ok).toBe(false);
		expect(boldMrn.issues).toEqual([{ field: 'body_markdown', rule: 'labeled_patient_id' }]);

		const tableDob = lintKnowledgeContent({
			title: 'Workflow',
			tags: [],
			body_markdown: `| Field | Value |
| --- | --- |
| DOB | 01/02/1980 |`
		});
		expect(tableDob.ok).toBe(false);
		expect(tableDob.issues).toEqual([{ field: 'body_markdown', rule: 'labeled_dob' }]);

		const barePipeDob = lintKnowledgeContent({
			title: 'Workflow',
			tags: [],
			body_markdown: '| DOB | 01/02/1980 |'
		});
		expect(barePipeDob.ok).toBe(false);
		expect(barePipeDob.issues).toEqual([{ field: 'body_markdown', rule: 'labeled_dob' }]);

		const relativeRecordLink = lintKnowledgeContent({
			title: 'Workflow',
			tags: [],
			body_markdown: 'See [patient chart](../record/42) for details.'
		});
		expect(relativeRecordLink.ok).toBe(false);
		expect(relativeRecordLink.issues).toEqual([
			{ field: 'body_markdown', rule: 'local_record_link' }
		]);

		const relativePlainText = lintKnowledgeContent({
			title: 'Workflow',
			tags: [],
			body_markdown: 'Open ../record/42 directly.'
		});
		expect(relativePlainText.ok).toBe(false);
		expect(relativePlainText.issues).toEqual([
			{ field: 'body_markdown', rule: 'local_record_link' }
		]);
	});
});

describe('prepareKnowledgePageContent', () => {
	it('enforces the 250-section cap and populates shared tokenized search fields', () => {
		const tooMany = Array.from({ length: 251 }, (_, i) => `## Section ${i}\n\nText ${i}`).join(
			'\n\n'
		);
		const preparedOver = prepareKnowledgePageContent({
			title: 'Large Page',
			body_markdown: tooMany,
			tags: []
		});
		expect(preparedOver.errors.some((e) => e.message.includes('250'))).toBe(true);

		const prepared = prepareKnowledgePageContent({
			title: 'Adjustment Reference',
			body_markdown: '## Authorization absent\n\nDenied as CO-197 on EOB/ERA.',
			tags: ['co-197', 'eob-era']
		});
		expect(prepared.errors).toEqual([]);
		expect(prepared.lint.ok).toBe(true);
		expect(prepared.sections).toHaveLength(1);
		expect(prepared.sections[0].title_search_text).toBe('adjustment reference');
		expect(prepared.sections[0].heading_search_text).toBe('authorization absent');
		expect(prepared.sections[0].tag_search_text).toBe('co 197 eob era');
		expect(prepared.sections[0].body_search_text).toBe('denied as co 197 on eob era');
	});
});
