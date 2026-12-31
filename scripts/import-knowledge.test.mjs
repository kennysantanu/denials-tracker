import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
	parseImportFrontmatter,
	scanKnowledgeImportRoot,
	planKnowledgeImport,
	rewriteLocalMarkdownLinks
} from './knowledge-import-files.mjs';
import {
	conflictReportPathFor,
	loadConnectedDbState,
	runKnowledgeImportCli
} from './import-knowledge.mjs';

function createTempDir(prefix = 'kb-import-test-') {
	return mkdtempSync(path.join(tmpdir(), prefix));
}

function writeDoc(root, relPath, content) {
	const full = path.join(root, relPath);
	mkdirSync(path.dirname(full), { recursive: true });
	writeFileSync(full, content, 'utf8');
}

test('parseImportFrontmatter parses scalar, inline lists, dash lists, quotes, and reports confidence + unknown keys', () => {
	const raw = `---
title: "Appeals Process"
updated: 2026-07-13
type: process
tags: [Denials, Appeals]
aliases:
  - payer-appeals
  - "Appeal Workflow"
confidence: high
owner: billing-team
---

# Appeals Process

Follow the payer timeline.
`;
	const parsed = parseImportFrontmatter(raw);
	assert.equal(parsed.frontmatter.title, 'Appeals Process');
	assert.deepEqual(parsed.frontmatter.tags, ['Denials', 'Appeals']);
	assert.deepEqual(parsed.frontmatter.aliases, ['payer-appeals', 'Appeal Workflow']);
	assert.equal(parsed.frontmatter.updated, '2026-07-13');
	assert.equal(parsed.frontmatter.confidence, 'high');
	assert.deepEqual(parsed.frontmatter.unknownFields, ['owner', 'type']);
	assert.deepEqual(parsed.ignoredFrontmatterFields, ['confidence', 'owner', 'type']);
	assert.ok(parsed.body.startsWith('# Appeals Process'));
	assert.ok(!parsed.body.includes('confidence:'));

	const unclosed = parseImportFrontmatter('---\ntitle: Broken\n# Body\n');
	assert.equal(unclosed.frontmatter.title, null);
	assert.equal(unclosed.body, '---\ntitle: Broken\n# Body\n');
});

test('scanKnowledgeImportRoot enumerates deterministically and skips every symlink (including in-root) and unsupported file', async () => {
	const root = createTempDir();
	const outside = createTempDir('kb-import-outside-');
	try {
		writeDoc(root, 'z-guide.md', '# Z Guide\n\nLast in order.\n');
		writeDoc(root, 'a-folder/alpha.md', '# Alpha\n\nFirst in order.\n');
		writeDoc(root, 'notes.txt', 'not markdown');
		writeDoc(outside, 'secret.md', '# Secret\n\nOutside root.\n');

		try {
			symlinkSync(path.join(root, 'z-guide.md'), path.join(root, 'in-root-link.md'));
			symlinkSync(path.join(outside, 'secret.md'), path.join(root, 'escape-link.md'));
		} catch {
			// Skip symlink assertion only if filesystem prohibits symlinks.
		}

		const scan = await scanKnowledgeImportRoot(root);
		assert.deepEqual(
			scan.files.map((f) => f.sourceKey),
			['a-folder/alpha.md', 'z-guide.md']
		);
		const skippedReasons = new Map(scan.skipped.map((s) => [s.relativePath, s.reason]));
		assert.equal(skippedReasons.get('notes.txt'), 'unsupported_entry');
		assert.equal(skippedReasons.get('in-root-link.md'), 'symlink');
		assert.equal(skippedReasons.get('escape-link.md'), 'symlink');
		assert.ok(scan.skipped.every((s) => s.disposition === 'pending'));
	} finally {
		rmSync(root, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	}
});

test('planKnowledgeImport rewrites local Markdown links and anchors, skips code blocks, and flags ambiguous/unresolved targets', async () => {
	const root = createTempDir();
	try {
		writeDoc(
			root,
			'appeals/aetna.md',
			`---
title: Aetna Appeals
tags: [Aetna, Appeals]
aliases: [aetna-denials, "bad tag that is way too long to fit inside forty characters limit"]
updated: 2026-08-01
confidence: high
---

# Aetna Appeals

See [Medicare limits](../medicare.md#filing-limits) and [Medicare page](../medicare.md).
Also check [Broken](../missing.md) and [Dup](../medicare.md#notes).

\`\`\`markdown
Do not rewrite [code link](../medicare.md#filing-limits).
\`\`\`

Inline \`[inline](../medicare.md)\` stays literal.

## Filing deadlines

Submit within 180 days.
`
		);
		writeDoc(
			root,
			'medicare.md',
			`---
title: Medicare Timely Filing
tags: [medicare]
---

# Medicare Timely Filing

## Filing limits

One calendar year from date of service.

## Notes

First notes section.

## Notes

Second duplicate notes section.
`
		);

		const scan = await scanKnowledgeImportRoot(root);
		let counter = 0;
		const nextUuid = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
		const { manifest, preparedBySourceKey } = planKnowledgeImport({
			files: scan.files,
			skipped: scan.skipped,
			generateUuid: nextUuid
		});

		const aetna = manifest.entries.find((e) => e.sourceKey === 'appeals/aetna.md');
		const medicare = manifest.entries.find((e) => e.sourceKey === 'medicare.md');
		assert.ok(aetna);
		assert.ok(medicare);

		assert.deepEqual(aetna.tags, ['aetna', 'aetna-denials', 'appeals']);
		assert.equal(aetna.rejectedTags.length, 1);
		assert.deepEqual(aetna.ignoredFrontmatterFields, ['confidence']);
		assert.equal(aetna.rewrittenLinks.length, 2);
		assert.equal(aetna.unresolvedLinks.length, 1);
		assert.equal(aetna.unresolvedLinks[0].target, '../missing.md');
		assert.equal(aetna.ambiguousAnchors.length, 1);
		assert.equal(aetna.ambiguousAnchors[0].anchor, 'notes');

		const preparedAetna = preparedBySourceKey.get('appeals/aetna.md');
		assert.ok(preparedAetna);
		const filingLimitsSectionId = medicare.sectionIds[1];
		assert.ok(
			preparedAetna.body_markdown.includes(
				`[Medicare limits](/knowledge/medicare-timely-filing#kb-${filingLimitsSectionId})`
			)
		);
		assert.ok(
			preparedAetna.body_markdown.includes('[Medicare page](/knowledge/medicare-timely-filing)')
		);
		assert.ok(
			preparedAetna.body_markdown.includes(
				'Do not rewrite [code link](../medicare.md#filing-limits).'
			)
		);
		assert.ok(
			preparedAetna.body_markdown.includes('Inline `[inline](../medicare.md)` stays literal.')
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('planKnowledgeImport detects title collisions, reserved slugs, PHI lint failures, digest changes, and probable moves', async () => {
	const root = createTempDir();
	try {
		writeDoc(root, 'new.md', '---\ntitle: New\n---\n\n# New\n\nReserved slug gets -2 suffix.\n');
		writeDoc(root, 'dup1.md', '---\ntitle: CO-197 Guide\n---\n\n# CO-197\n\nBody one.\n');
		writeDoc(root, 'dup2.md', '---\ntitle: co-197   guide\n---\n\n# CO-197\n\nBody two.\n');
		writeDoc(
			root,
			'phi.md',
			'---\ntitle: Bad Note\n---\n\n# Bad\n\nPatient SSN 123-45-6789 and [record](/record/42).\n'
		);

		const scan = await scanKnowledgeImportRoot(root);
		const { manifest } = planKnowledgeImport({ files: scan.files, skipped: scan.skipped });

		const newEntry = manifest.entries.find((e) => e.sourceKey === 'new.md');
		assert.equal(newEntry.slug, 'new-2');

		const phiEntry = manifest.entries.find((e) => e.sourceKey === 'phi.md');
		assert.equal(phiEntry.status, 'invalid');
		assert.deepEqual(phiEntry.lintIssues.map((i) => i.rule).sort(), ['local_record_link', 'ssn']);
		// Manifest must never leak matched PHI values.
		assert.ok(!JSON.stringify(manifest).includes('123-45-6789'));

		assert.ok(manifest.conflicts.some((c) => c.code === 'title_collision'));

		// Test changed digest and probable move against DB state.
		const cleanEntry = manifest.entries.find((e) => e.sourceKey === 'new.md');
		const movedPlan = planKnowledgeImport({
			files: [scan.files.find((f) => f.sourceKey === 'new.md')],
			skipped: [],
			dbState: {
				importSources: [
					{
						source_key: 'old-location/new.md',
						page_id: '11111111-1111-4111-8111-111111111111',
						source_sha256: cleanEntry.sourceSha256,
						slug: 'new-2'
					}
				],
				titleAliases: new Map(),
				slugAliases: new Map()
			}
		});
		assert.ok(movedPlan.manifest.conflicts.some((c) => c.code === 'probable_move'));

		const changedPlan = planKnowledgeImport({
			files: [scan.files.find((f) => f.sourceKey === 'new.md')],
			skipped: [],
			dbState: {
				importSources: [
					{
						source_key: 'new.md',
						page_id: '11111111-1111-4111-8111-111111111111',
						source_sha256: '0'.repeat(64),
						slug: 'new-2'
					}
				],
				titleAliases: new Map(),
				slugAliases: new Map()
			}
		});
		assert.ok(changedPlan.manifest.conflicts.some((c) => c.code === 'digest_conflict'));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('runKnowledgeImportCli supports dry-run, apply, interruption/resume, and identical rerun using saved manifest', async () => {
	const root = createTempDir();
	const workDir = createTempDir('kb-import-work-');
	const manifestPath = path.join(workDir, 'manifest.json');
	const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

	try {
		writeDoc(root, 'a.md', '---\ntitle: Alpha Workflow\n---\n\n# Alpha\n\nFirst page.\n');
		writeDoc(root, 'b.md', '---\ntitle: Beta Workflow\n---\n\n# Beta\n\nSee [Alpha](./a.md).\n');

		// Fake in-memory Supabase client simulating RPC and table queries + interrupted apply.
		const imported = new Map();
		const titleAliases = [];
		const slugAliases = [];
		const pages = [];
		const sections = [];
		let failOnSecondPage = true;
		let rpcImportCalls = 0;

		const fakeClient = {
			from(table) {
				const rows =
					table === 'knowledge_import_sources'
						? [...imported.values()]
						: table === 'knowledge_aliases'
							? [...titleAliases, ...slugAliases]
							: table === 'knowledge_pages'
								? pages
								: sections;
				const builder = {
					order() {
						return builder;
					},
					range(from, to) {
						return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
					},
					then(resolve) {
						return Promise.resolve({ data: rows, error: null }).then(resolve);
					}
				};
				return {
					select() {
						return builder;
					}
				};
			},
			async rpc(fn, args) {
				if (fn === 'verify_knowledge_import_actor') {
					return { data: args.p_actor_id === actorId, error: null };
				}
				if (fn === 'import_knowledge_page') {
					rpcImportCalls++;
					if (imported.has(args.p_source_key)) {
						const existing = imported.get(args.p_source_key);
						return {
							data: {
								status: 'skipped_existing',
								page_id: existing.page_id,
								revision_id: null,
								slug: args.p_slug,
								path: `/knowledge/${args.p_slug}`,
								updated_at: '2026-12-30T00:00:00.000000Z'
							},
							error: null
						};
					}
					if (failOnSecondPage && args.p_source_key === 'b.md') {
						failOnSecondPage = false;
						return { data: null, error: { message: 'simulated transient interruption' } };
					}
					imported.set(args.p_source_key, {
						source_key: args.p_source_key,
						page_id: args.p_page_id,
						source_sha256: args.p_source_sha256
					});
					pages.push({ id: args.p_page_id, slug: args.p_slug });
					titleAliases.push({ kind: 'title', key: args.p_title_key, page_id: args.p_page_id });
					slugAliases.push({ kind: 'slug', key: args.p_slug, page_id: args.p_page_id });
					for (const sec of args.p_sections) {
						sections.push({
							id: sec.id,
							page_id: args.p_page_id,
							ordinal: sec.ordinal,
							heading: sec.heading
						});
					}
					return {
						data: {
							status: 'imported',
							page_id: args.p_page_id,
							revision_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
							revision_no: 1,
							slug: args.p_slug,
							path: `/knowledge/${args.p_slug}`,
							updated_at: '2026-12-30T00:00:00.000000Z'
						},
						error: null
					};
				}
				throw new Error(`Unexpected RPC ${fn}`);
			}
		};

		const logs = [];
		const errLogs = [];
		const hooks = {
			supabaseClient: fakeClient,
			log: (line) => logs.push(line),
			errorLog: (line) => errLogs.push(line)
		};

		// 1. Dry-run writes planned manifest with stable IDs.
		const dry = await runKnowledgeImportCli(
			['--dry-run', '--root', root, '--actor', actorId, '--manifest', manifestPath],
			{},
			hooks
		);
		assert.equal(dry.exitCode, 0);
		assert.equal(dry.manifest.summary.planned, 2);
		const plannedManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
		const plannedBetaId = plannedManifest.entries.find((e) => e.sourceKey === 'b.md').pageId;

		// 2. First apply imports a.md and simulates interruption on b.md.
		const interrupted = await runKnowledgeImportCli(
			['--apply', '--root', root, '--actor', actorId, '--manifest', manifestPath],
			{},
			hooks
		);
		assert.equal(interrupted.exitCode, 1);
		assert.equal(interrupted.appliedCount, 1);

		// 3. Resume apply skips a.md and imports b.md with the exact same planned pageId.
		const resumed = await runKnowledgeImportCli(
			['--apply', '--root', root, '--actor', actorId, '--manifest', manifestPath],
			{},
			hooks
		);
		assert.equal(resumed.exitCode, 0);
		assert.equal(resumed.appliedCount, 1);
		assert.equal(resumed.skippedExistingCount, 1);
		assert.equal(imported.get('b.md').page_id, plannedBetaId);

		// 4. Identical rerun skips both without any RPC import calls.
		const callsBeforeRerun = rpcImportCalls;
		const rerun = await runKnowledgeImportCli(
			['--apply', '--root', root, '--actor', actorId, '--manifest', manifestPath],
			{},
			hooks
		);
		assert.equal(rerun.exitCode, 0);
		assert.equal(rerun.appliedCount, 0);
		assert.equal(rerun.skippedExistingCount, 2);
		assert.equal(rpcImportCalls, callsBeforeRerun);

		// 5. Final dry-run reports 0 planned, 2 alreadyImported, 0 conflicts.
		const finalDry = await runKnowledgeImportCli(
			['--dry-run', '--root', root, '--actor', actorId, '--manifest', manifestPath],
			{},
			hooks
		);
		assert.equal(finalDry.exitCode, 0);
		assert.equal(finalDry.manifest.summary.planned, 0);
		assert.equal(finalDry.manifest.summary.alreadyImported, 2);
	} finally {
		rmSync(root, { recursive: true, force: true });
		rmSync(workDir, { recursive: true, force: true });
	}
});

test('rewriteLocalMarkdownLinks leaves external links and images untouched while reporting local image targets', () => {
	const index = new Map([
		['guide.md', { slug: 'guide', sections: [{ id: 'sec-1', heading: 'Intro' }] }]
	]);
	const md =
		'See [Web](https://example.com/guide.md), ![Diagram](./diagram.png), and [Local](./guide.md#intro).';
	const result = rewriteLocalMarkdownLinks(md, 'index.md', index);
	assert.equal(
		result.bodyMarkdown,
		'See [Web](https://example.com/guide.md), ![Diagram](./diagram.png), and [Local](/knowledge/guide#kb-sec-1).'
	);
	assert.equal(result.rewrittenLinks.length, 1);
	assert.deepEqual(result.unresolvedLinks, [
		{ target: './diagram.png', reason: 'local_image_target' }
	]);
});

test('B1: preserves byte-identical Markdown for link-free docs containing tables, Setext headings, and fenced code blocks', async () => {
	const body = [
		'Billing Overview',
		'----------------',
		'',
		'| Payer | Limit |',
		'| --- | --- |',
		'| Medicare | 365 days |',
		'| Aetna | 180 days |',
		'',
		'```sql',
		'SELECT code, description',
		'FROM payer_rules',
		'WHERE active = true;',
		'```',
		'',
		'Trailing paragraph with `inline code` and exact spacing.',
		''
	].join('\n');

	const rewritten = rewriteLocalMarkdownLinks(body, 'overview.md', new Map());
	assert.equal(rewritten.bodyMarkdown, body);
	assert.equal(rewritten.unresolvedLinks.length, 0);

	const root = createTempDir();
	try {
		writeDoc(root, 'overview.md', `---\ntitle: Billing Overview\n---\n\n${body}`);
		const scan = await scanKnowledgeImportRoot(root);
		const { manifest, preparedBySourceKey } = planKnowledgeImport({
			files: scan.files,
			skipped: scan.skipped
		});
		assert.equal(manifest.summary.planned, 1);
		const prepared = preparedBySourceKey.get('overview.md');
		assert.ok(prepared);
		assert.equal(prepared.body_markdown, body);
		assert.equal(prepared.sections.length, 1);
		assert.equal(prepared.sections[0].heading, 'Billing Overview');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('B2: preserves reviewed manifest on conflicts, writes a separate report, flags missing files, and fails two consecutive runs', async () => {
	const root = createTempDir();
	const workDir = createTempDir('kb-import-b2-');
	const manifestPath = path.join(workDir, 'manifest.json');
	const reportPath = conflictReportPathFor(manifestPath);

	try {
		writeDoc(root, 'a.md', '---\ntitle: Alpha\n---\n\n# Alpha\n\nOriginal content.\n');
		writeDoc(root, 'b.md', '---\ntitle: Beta\n---\n\n# Beta\n\nOriginal beta.\n');

		const dry1 = await runKnowledgeImportCli(
			['--dry-run', '--root', root, '--manifest', manifestPath],
			{},
			{ log: () => {}, errorLog: () => {} }
		);
		assert.equal(dry1.exitCode, 0);
		const reviewedBytes = readFileSync(manifestPath, 'utf8');

		// Modify a.md and delete b.md from the import root.
		writeDoc(root, 'a.md', '---\ntitle: Alpha\n---\n\n# Alpha\n\nChanged content.\n');
		rmSync(path.join(root, 'b.md'));

		const failRun1 = await runKnowledgeImportCli(
			['--dry-run', '--root', root, '--manifest', manifestPath],
			{},
			{ log: () => {}, errorLog: () => {} }
		);
		assert.equal(failRun1.exitCode, 1);
		assert.equal(failRun1.reportPath, reportPath);
		assert.equal(readFileSync(manifestPath, 'utf8'), reviewedBytes);
		assert.ok(failRun1.manifest.conflicts.some((c) => c.code === 'manifest_digest_mismatch'));
		assert.ok(failRun1.manifest.conflicts.some((c) => c.code === 'manifest_missing_file'));

		const savedReport = JSON.parse(readFileSync(reportPath, 'utf8'));
		assert.ok(savedReport.conflicts.some((c) => c.code === 'manifest_digest_mismatch'));
		assert.ok(savedReport.conflicts.some((c) => c.code === 'manifest_missing_file'));

		// Second consecutive run must STILL fail and STILL keep the reviewed manifest intact.
		const failRun2 = await runKnowledgeImportCli(
			['--dry-run', '--root', root, '--manifest', manifestPath],
			{},
			{ log: () => {}, errorLog: () => {} }
		);
		assert.equal(failRun2.exitCode, 1);
		assert.equal(readFileSync(manifestPath, 'utf8'), reviewedBytes);
		assert.ok(failRun2.manifest.conflicts.some((c) => c.code === 'manifest_digest_mismatch'));
		assert.ok(failRun2.manifest.conflicts.some((c) => c.code === 'manifest_missing_file'));
	} finally {
		rmSync(root, { recursive: true, force: true });
		rmSync(workDir, { recursive: true, force: true });
	}
});

test('S2: paginates all four connected preflight reads beyond the 1,000-row PostgREST cap', async () => {
	const totalRows = 1250;
	const importSources = Array.from({ length: totalRows }, (_, i) => {
		const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
		return {
			source_key: `doc-${String(i + 1).padStart(4, '0')}.md`,
			page_id: id,
			source_sha256: String(i + 1).padStart(64, '0')
		};
	});
	const pages = importSources.map((s, i) => ({
		id: s.page_id,
		slug: `doc-${i + 1}`
	}));
	const aliases = importSources.flatMap((s, i) => [
		{ kind: 'title', key: `doc ${i + 1}`, page_id: s.page_id },
		{ kind: 'slug', key: `doc-${i + 1}`, page_id: s.page_id }
	]);
	const sections = importSources.map((s, i) => ({
		id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
		page_id: s.page_id,
		ordinal: 0,
		heading: `Heading ${i + 1}`
	}));

	const rangeCalls = new Map();
	const fakeClient = {
		from(table) {
			const rows =
				table === 'knowledge_import_sources'
					? importSources
					: table === 'knowledge_aliases'
						? aliases
						: table === 'knowledge_pages'
							? pages
							: sections;
			const builder = {
				order() {
					return builder;
				},
				range(from, to) {
					rangeCalls.set(table, (rangeCalls.get(table) ?? 0) + 1);
					// Enforce a strict 1,000-row PostgREST server cap per request.
					const cappedEnd = Math.min(to, from + 999);
					return Promise.resolve({ data: rows.slice(from, cappedEnd + 1), error: null });
				}
			};
			return { select: () => builder };
		}
	};

	const state = await loadConnectedDbState(fakeClient);
	assert.equal(state.importSources.length, totalRows);
	assert.equal(state.titleAliases.size, totalRows);
	assert.equal(state.slugAliases.size, totalRows);
	assert.equal(state.importSources[totalRows - 1].slug, `doc-${totalRows}`);
	assert.equal(state.importSources[totalRows - 1].sections[0].heading, `Heading ${totalRows}`);
	assert.ok((rangeCalls.get('knowledge_import_sources') ?? 0) >= 3);
	assert.ok((rangeCalls.get('knowledge_aliases') ?? 0) >= 6);
	assert.ok((rangeCalls.get('knowledge_pages') ?? 0) >= 3);
	assert.ok((rangeCalls.get('knowledge_sections') ?? 0) >= 3);
});

test('S3: pairs resumed sections by unique normalized heading and reports renamed or duplicated headings as unresolved', async () => {
	const root = createTempDir();
	try {
		writeDoc(
			root,
			'medicare.md',
			`---
title: Medicare Guide
---

## Filing limits

One year from date of service.

## Appeal steps

Submit redetermination.
`
		);
		writeDoc(
			root,
			'aetna.md',
			`---
title: Aetna Guide
---

See [Limits](./medicare.md#filing-limits) and [Steps](./medicare.md#appeal-steps).
`
		);

		const scan = await scanKnowledgeImportRoot(root);
		const medicareFile = scan.files.find((f) => f.sourceKey === 'medicare.md');

		// Staff inserted a new heading at index 0, kept Filing limits uniquely, and duplicated Appeal steps.
		const staffBannerId = 'aaaaaaaa-0000-4000-8000-000000000001';
		const trueFilingId = 'aaaaaaaa-0000-4000-8000-000000000002';
		const dupStep1 = 'aaaaaaaa-0000-4000-8000-000000000003';
		const dupStep2 = 'aaaaaaaa-0000-4000-8000-000000000004';

		const { manifest, preparedBySourceKey } = planKnowledgeImport({
			files: scan.files,
			skipped: scan.skipped,
			dbState: {
				importSources: [
					{
						source_key: 'medicare.md',
						page_id: 'bbbbbbbb-0000-4000-8000-000000000001',
						source_sha256: medicareFile.sourceSha256,
						slug: 'medicare-guide',
						sections: [
							{ id: staffBannerId, heading: 'Staff Banner' },
							{ id: trueFilingId, heading: 'Filing Limits' },
							{ id: dupStep1, heading: 'Appeal steps' },
							{ id: dupStep2, heading: 'Appeal steps' }
						]
					}
				],
				titleAliases: new Map([['medicare guide', 'bbbbbbbb-0000-4000-8000-000000000001']]),
				slugAliases: new Map([['medicare-guide', 'bbbbbbbb-0000-4000-8000-000000000001']])
			}
		});

		const aetna = manifest.entries.find((e) => e.sourceKey === 'aetna.md');
		const preparedAetna = preparedBySourceKey.get('aetna.md');
		assert.ok(preparedAetna);
		assert.ok(
			preparedAetna.body_markdown.includes(`[Limits](/knowledge/medicare-guide#kb-${trueFilingId})`)
		);
		assert.ok(!preparedAetna.body_markdown.includes(staffBannerId));
		// Duplicated heading in DB is not paired by index and must be reported as unresolved.
		assert.ok(aetna.unresolvedLinks.some((u) => u.target === './medicare.md#appeal-steps'));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('S4: detects duplicate file digests within the same batch during dry-run', async () => {
	const root = createTempDir();
	try {
		const identicalContent = '# Shared Procedure\n\nSame bytes in two files.\n';
		writeDoc(root, 'copy-a.md', identicalContent);
		writeDoc(root, 'copy-b.md', identicalContent);

		const res = await runKnowledgeImportCli(
			['--dry-run', '--root', root],
			{},
			{ log: () => {}, errorLog: () => {} }
		);
		assert.equal(res.exitCode, 1);
		assert.ok(res.manifest.conflicts.some((c) => c.code === 'duplicate_digest'));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('S5: --apply fails unless --manifest is provided', async () => {
	const root = createTempDir();
	const errors = [];
	try {
		writeDoc(root, 'a.md', '---\ntitle: Alpha\n---\n\n# Alpha\n\nBody.\n');
		const res = await runKnowledgeImportCli(
			['--apply', '--root', root, '--actor', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
			{},
			{
				supabaseClient: {
					rpc: async () => ({ data: true, error: null }),
					from: () => ({ select: () => ({}) })
				},
				log: () => {},
				errorLog: (line) => errors.push(line)
			}
		);
		assert.equal(res.exitCode, 1);
		assert.ok(errors.some((line) => line.includes('--manifest')));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('S8: collects and reports every unresolved local link target (reference definitions, image links, parenthesized .md, non-Markdown targets)', () => {
	const index = new Map([
		['guide (v2).md', { slug: 'guide-v2', sections: [{ id: 'sec-1', heading: 'Overview' }] }],
		['target.md', { slug: 'target', sections: [] }]
	]);

	const md = [
		'Resolved paren link: [V2](guide (v2).md#overview).',
		'Missing paren link: [Missing V3](guide (v3).md).',
		'Image-wrapped resolved link: [![Thumb](./thumb.png)](./target.md).',
		'Image-wrapped missing link: [![Icon](./icon.svg)](./missing-target.md).',
		'Local PDF: [Packet](./forms/appeal-packet.pdf).',
		'Used reference link: [See Other][ref1].',
		'',
		'[ref1]: ./ref-target.md',
		'[unused]: ./unused-ref.md',
		''
	].join('\n');

	const result = rewriteLocalMarkdownLinks(md, 'index.md', index);
	assert.ok(result.bodyMarkdown.includes('[V2](/knowledge/guide-v2#kb-sec-1)'));
	assert.ok(result.bodyMarkdown.includes('[![Thumb](./thumb.png)](/knowledge/target)'));

	const unresolvedTargets = result.unresolvedLinks.map((u) => u.target);
	assert.ok(unresolvedTargets.includes('guide (v3).md'));
	assert.ok(unresolvedTargets.includes('./thumb.png'));
	assert.ok(unresolvedTargets.includes('./icon.svg'));
	assert.ok(unresolvedTargets.includes('./missing-target.md'));
	assert.ok(unresolvedTargets.includes('./forms/appeal-packet.pdf'));
	assert.ok(unresolvedTargets.includes('./ref-target.md'));
	assert.ok(unresolvedTargets.includes('./unused-ref.md'));
});
