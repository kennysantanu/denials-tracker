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
import { runKnowledgeImportCli } from './import-knowledge.mjs';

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
				return {
					select() {
						return {
							order() {
								return Promise.resolve({ data: rows, error: null });
							},
							then(resolve) {
								return Promise.resolve({ data: rows, error: null }).then(resolve);
							}
						};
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

test('rewriteLocalMarkdownLinks leaves external links and images untouched', () => {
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
	assert.equal(result.unresolvedLinks.length, 0);
});
