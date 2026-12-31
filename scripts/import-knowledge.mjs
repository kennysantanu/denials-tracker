#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { knowledgeUuidSchema } from '../src/lib/knowledge/contracts.mjs';
import { planKnowledgeImport, scanKnowledgeImportRoot } from './knowledge-import-files.mjs';

/**
 * Loads an existing JSON manifest if present.
 *
 * @param {string | null} manifestPath
 * @returns {Promise<Record<string, any> | null>}
 */
async function readExistingManifest(manifestPath) {
	if (!manifestPath) return null;
	try {
		const raw = await fs.readFile(manifestPath, 'utf8');
		return JSON.parse(raw);
	} catch (err) {
		if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
			return null;
		}
		throw err;
	}
}

/**
 * Atomically writes the local manifest file (never contains credentials or raw PHI).
 *
 * @param {string | null} manifestPath
 * @param {Record<string, any>} manifest
 */
async function writeManifest(manifestPath, manifest) {
	if (!manifestPath) return;
	await fs.mkdir(path.dirname(path.resolve(manifestPath)), { recursive: true });
	const tmpPath = `${manifestPath}.${process.pid}.tmp`;
	await fs.writeFile(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, {
		encoding: 'utf8',
		mode: 0o600
	});
	await fs.rename(tmpPath, manifestPath);
}

const DEFAULT_POSTGREST_PAGE_SIZE = 500;

/**
 * Derives the sidecar conflict report path for a reviewed manifest so conflict
 * runs never overwrite the reviewed manifest.
 *
 * @param {string} manifestPath
 * @returns {string}
 */
export function conflictReportPathFor(manifestPath) {
	return manifestPath.endsWith('.json')
		? `${manifestPath.slice(0, -5)}.conflict-report.json`
		: `${manifestPath}.conflict-report.json`;
}

/**
 * Fetches every row from a deterministically ordered PostgREST query using
 * explicit `.range()` pagination so PGRST_DB_MAX_ROWS never truncates preflight.
 *
 * @param {string} label
 * @param {() => any} buildOrderedQuery
 * @param {number} pageSize
 * @returns {Promise<any[]>}
 */
async function fetchAllRows(label, buildOrderedQuery, pageSize) {
	/** @type {any[]} */
	const all = [];
	let from = 0;

	while (true) {
		const to = from + pageSize - 1;
		const { data, error } = await buildOrderedQuery().range(from, to);
		if (error) {
			throw new Error(`Failed to load ${label}: ${error.message}`);
		}
		const batch = data ?? [];
		all.push(...batch);
		if (batch.length < pageSize) {
			break;
		}
		from += batch.length;
	}

	return all;
}

/**
 * Loads existing database import sources, claims, and sections via service_role,
 * paginating each table past PostgREST's max-rows cap.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {number} [pageSize]
 * @returns {Promise<{
 *   importSources: Array<{
 *     source_key: string;
 *     page_id: string;
 *     source_sha256: string;
 *     slug: string;
 *     sections: Array<{ id: string; heading: string | null }>;
 *   }>;
 *   titleAliases: Map<string, string>;
 *   slugAliases: Map<string, string>;
 * }>}
 */
export async function loadConnectedDbState(supabase, pageSize = DEFAULT_POSTGREST_PAGE_SIZE) {
	const [sourcesData, aliasesData, pagesData, sectionsData] = await Promise.all([
		fetchAllRows(
			'import sources',
			() =>
				supabase
					.from('knowledge_import_sources')
					.select('source_key, page_id, source_sha256')
					.order('source_key', { ascending: true }),
			pageSize
		),
		fetchAllRows(
			'aliases',
			() =>
				supabase
					.from('knowledge_aliases')
					.select('kind, key, page_id')
					.order('kind', { ascending: true })
					.order('key', { ascending: true }),
			pageSize
		),
		fetchAllRows(
			'pages',
			() => supabase.from('knowledge_pages').select('id, slug').order('id', { ascending: true }),
			pageSize
		),
		fetchAllRows(
			'sections',
			() =>
				supabase
					.from('knowledge_sections')
					.select('id, page_id, ordinal, heading')
					.order('page_id', { ascending: true })
					.order('ordinal', { ascending: true }),
			pageSize
		)
	]);

	/** @type {Map<string, string>} */
	const slugByPageId = new Map();
	for (const page of pagesData) {
		slugByPageId.set(page.id, page.slug);
	}

	/** @type {Map<string, Array<{ id: string; heading: string | null }>>} */
	const sectionsByPageId = new Map();
	for (const sec of sectionsData) {
		const list = sectionsByPageId.get(sec.page_id) ?? [];
		list.push({ id: sec.id, heading: sec.heading });
		sectionsByPageId.set(sec.page_id, list);
	}

	/** @type {Map<string, string>} */
	const titleAliases = new Map();
	/** @type {Map<string, string>} */
	const slugAliases = new Map();
	for (const alias of aliasesData) {
		if (alias.kind === 'title') titleAliases.set(alias.key, alias.page_id);
		if (alias.kind === 'slug') slugAliases.set(alias.key, alias.page_id);
	}

	const importSources = sourcesData.map((src) => ({
		source_key: src.source_key,
		page_id: src.page_id,
		source_sha256: src.source_sha256,
		slug: slugByPageId.get(src.page_id) ?? '',
		sections: sectionsByPageId.get(src.page_id) ?? []
	}));

	return { importSources, titleAliases, slugAliases };
}

/**
 * Runs the Knowledge Base importer CLI workflow. Exported for programmatic tests.
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [envMap]
 * @param {{
 *   supabaseClient?: import('@supabase/supabase-js').SupabaseClient;
 *   pageSize?: number;
 *   log?: (line: string) => void;
 *   errorLog?: (line: string) => void;
 * }} [hooks]
 * @returns {Promise<{
 *   exitCode: number;
 *   mode: 'dry-run' | 'apply';
 *   manifest: Record<string, any> | null;
 *   reportPath: string | null;
 *   appliedCount: number;
 *   skippedExistingCount: number;
 * }>}
 */
export async function runKnowledgeImportCli(argv, envMap = process.env, hooks = {}) {
	const log = hooks.log ?? ((line) => console.log(line));
	const errorLog = hooks.errorLog ?? ((line) => console.error(line));

	const { values } = parseArgs({
		args: argv,
		options: {
			'dry-run': { type: 'boolean', default: false },
			apply: { type: 'boolean', default: false },
			root: { type: 'string' },
			actor: { type: 'string' },
			manifest: { type: 'string' },
			help: { type: 'boolean', short: 'h', default: false }
		}
	});

	if (values.help) {
		log(
			'Usage: node scripts/import-knowledge.mjs [--dry-run | --apply] --root <dir> --actor <uuid> [--manifest <file>] (--manifest is required for --apply)'
		);
		return {
			exitCode: 0,
			mode: 'dry-run',
			manifest: null,
			reportPath: null,
			appliedCount: 0,
			skippedExistingCount: 0
		};
	}

	if (values['dry-run'] && values.apply) {
		errorLog('[import-knowledge] Specify either --dry-run or --apply, not both.');
		return {
			exitCode: 1,
			mode: 'dry-run',
			manifest: null,
			reportPath: null,
			appliedCount: 0,
			skippedExistingCount: 0
		};
	}

	const mode = values.apply ? 'apply' : 'dry-run';
	const root = (values.root ?? envMap.WIKI_PATH ?? '').trim();
	if (!root) {
		errorLog('[import-knowledge] Missing --root <dir> (or WIKI_PATH fallback).');
		return {
			exitCode: 1,
			mode,
			manifest: null,
			reportPath: null,
			appliedCount: 0,
			skippedExistingCount: 0
		};
	}

	const manifestPath = values.manifest ? values.manifest.trim() : null;
	const actorId = values.actor ? values.actor.trim() : null;
	const supabaseUrl = (
		envMap.SUPABASE_URL ||
		envMap.SUPABASE_INTERNAL_URL ||
		envMap.PUBLIC_SUPABASE_URL ||
		''
	).trim();
	const serviceKey = (envMap.SUPABASE_SERVICE_ROLE_KEY || '').trim();

	const hasDbCreds = Boolean(hooks.supabaseClient || (supabaseUrl && serviceKey));

	if (mode === 'apply') {
		if (!manifestPath) {
			errorLog(
				'[import-knowledge] --apply requires --manifest <file> to preserve planned page and section IDs across resumes.'
			);
			return {
				exitCode: 1,
				mode,
				manifest: null,
				reportPath: null,
				appliedCount: 0,
				skippedExistingCount: 0
			};
		}
		if (!hasDbCreds) {
			errorLog(
				'[import-knowledge] --apply requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY via an env file.'
			);
			return {
				exitCode: 1,
				mode,
				manifest: null,
				reportPath: null,
				appliedCount: 0,
				skippedExistingCount: 0
			};
		}
		if (!actorId || !knowledgeUuidSchema.safeParse(actorId).success) {
			errorLog('[import-knowledge] --apply requires a valid --actor <uuid>.');
			return {
				exitCode: 1,
				mode,
				manifest: null,
				reportPath: null,
				appliedCount: 0,
				skippedExistingCount: 0
			};
		}
	}

	let supabase = hooks.supabaseClient ?? null;
	if (!supabase && hasDbCreds) {
		supabase = createClient(supabaseUrl, serviceKey, {
			auth: { persistSession: false, autoRefreshToken: false }
		});
	}

	let dbState = null;
	if (supabase) {
		if (!actorId || !knowledgeUuidSchema.safeParse(actorId).success) {
			errorLog('[import-knowledge] Connected preflight requires a valid --actor <uuid>.');
			return {
				exitCode: 1,
				mode,
				manifest: null,
				reportPath: null,
				appliedCount: 0,
				skippedExistingCount: 0
			};
		}

		const actorCheck = await supabase.rpc('verify_knowledge_import_actor', {
			p_actor_id: actorId
		});
		if (actorCheck.error || actorCheck.data !== true) {
			errorLog(
				'[import-knowledge] Actor is not authorized for import (requires explicit knowledge.manage, knowledge.read, knowledge.write, and admin.read).'
			);
			return {
				exitCode: 1,
				mode,
				manifest: null,
				reportPath: null,
				appliedCount: 0,
				skippedExistingCount: 0
			};
		}

		dbState = await loadConnectedDbState(supabase, hooks.pageSize);
	}

	const scan = await scanKnowledgeImportRoot(root);
	const existingManifest = await readExistingManifest(manifestPath);
	const { manifest, preparedBySourceKey } = planKnowledgeImport({
		files: scan.files,
		skipped: scan.skipped,
		existingManifest,
		dbState
	});

	/** @type {string | null} */
	let reportPath = null;
	const preserveExistingManifest = existingManifest !== null && manifest.summary.conflicts > 0;
	if (preserveExistingManifest) {
		if (manifestPath) {
			reportPath = conflictReportPathFor(manifestPath);
			await writeManifest(reportPath, manifest);
			errorLog(
				`[import-knowledge] Preserved reviewed manifest at ${manifestPath}; wrote conflict report to ${reportPath}.`
			);
		}
	} else {
		await writeManifest(manifestPath, manifest);
	}

	const { summary } = manifest;
	log(
		`[import-knowledge] ${mode}: total=${summary.totalFiles} planned=${summary.planned} alreadyImported=${summary.alreadyImported} skipped=${summary.skipped} unresolvedSkips=${summary.unresolvedSkips} conflicts=${summary.conflicts} invalid=${summary.invalid} unresolvedLinks=${summary.unresolvedLinks} ambiguousAnchors=${summary.ambiguousAnchors}`
	);

	const hasBlockingIssues =
		summary.conflicts > 0 || summary.invalid > 0 || summary.unresolvedSkips > 0;

	if (mode === 'dry-run') {
		return {
			exitCode: hasBlockingIssues ? 1 : 0,
			mode,
			manifest,
			reportPath,
			appliedCount: 0,
			skippedExistingCount: summary.alreadyImported
		};
	}

	if (hasBlockingIssues) {
		errorLog(
			'[import-knowledge] Aborting --apply due to conflicts, validation/PHI errors, or undispositioned skips. Review the manifest before applying.'
		);
		return {
			exitCode: 1,
			mode,
			manifest,
			reportPath,
			appliedCount: 0,
			skippedExistingCount: summary.alreadyImported
		};
	}

	if (!supabase) {
		errorLog('[import-knowledge] Missing Supabase client for --apply.');
		return {
			exitCode: 1,
			mode,
			manifest,
			reportPath,
			appliedCount: 0,
			skippedExistingCount: summary.alreadyImported
		};
	}

	let appliedCount = 0;
	let skippedExistingCount = 0;
	const requestId = randomUUID();

	for (const entry of manifest.entries) {
		if (entry.status === 'already_imported') {
			skippedExistingCount++;
			continue;
		}
		if (entry.status !== 'planned') continue;

		const prepared = preparedBySourceKey.get(entry.sourceKey);
		if (!prepared) {
			errorLog(`[import-knowledge] Missing prepared payload for ${entry.sourceKey}`);
			return { exitCode: 1, mode, manifest, reportPath, appliedCount, skippedExistingCount };
		}

		const { data, error } = await supabase.rpc('import_knowledge_page', {
			p_actor_id: actorId,
			p_operation_id: entry.operationId,
			p_request_id: requestId,
			p_source_key: entry.sourceKey,
			p_source_sha256: entry.sourceSha256,
			p_source_updated_on: entry.sourceUpdatedOn,
			p_page_id: entry.pageId,
			p_title: entry.title,
			p_title_key: entry.titleKey,
			p_slug: entry.slug,
			p_body_markdown: prepared.body_markdown,
			p_tags: entry.tags,
			p_sections: prepared.sections.map((sec) => ({
				id: sec.id,
				ordinal: sec.ordinal,
				heading: sec.heading,
				content_markdown: sec.content_markdown,
				title_search_text: sec.title_search_text,
				heading_search_text: sec.heading_search_text,
				tag_search_text: sec.tag_search_text,
				body_search_text: sec.body_search_text
			}))
		});

		if (error) {
			entry.status = 'failed';
			await writeManifest(manifestPath, manifest);
			errorLog(`[import-knowledge] Failed importing ${entry.sourceKey}: ${error.message}`);
			return { exitCode: 1, mode, manifest, reportPath, appliedCount, skippedExistingCount };
		}

		if (data && typeof data === 'object' && data.status === 'skipped_existing') {
			entry.status = 'already_imported';
			skippedExistingCount++;
		} else {
			entry.status = 'imported';
			if (data && typeof data === 'object' && typeof data.revision_id === 'string') {
				entry.revisionId = data.revision_id;
			}
			appliedCount++;
		}

		await writeManifest(manifestPath, manifest);
	}

	log(
		`[import-knowledge] apply complete: imported=${appliedCount} skippedExisting=${skippedExistingCount}`
	);
	return {
		exitCode: 0,
		mode,
		manifest,
		reportPath,
		appliedCount,
		skippedExistingCount
	};
}

// Execute when run directly as a CLI script.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	runKnowledgeImportCli(process.argv.slice(2))
		.then((result) => {
			process.exitCode = result.exitCode;
		})
		.catch((err) => {
			console.error(
				'[import-knowledge] Fatal error:',
				err instanceof Error ? err.message : String(err)
			);
			process.exitCode = 1;
		});
}
