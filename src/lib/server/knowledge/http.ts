import { isHttpError, json } from '@sveltejs/kit';
import {
	KNOWLEDGE_FORM_MAX_BYTES,
	KNOWLEDGE_REQUEST_MAX_BYTES
} from '$lib/knowledge/contracts.mjs';
import { KnowledgeServiceError } from '$lib/server/db/knowledge';

export const KNOWLEDGE_NO_STORE_HEADERS = {
	'cache-control': 'private, no-store'
} as const;

export function knowledgeJson(
	body: unknown,
	init?: { status?: number; headers?: Record<string, string> }
): Response {
	return json(body, {
		status: init?.status ?? 200,
		headers: {
			...KNOWLEDGE_NO_STORE_HEADERS,
			...(init?.headers ?? {})
		}
	});
}

/**
 * Translates KnowledgeServiceError and SvelteKit HttpError (including message-only
 * permission exceptions from `requirePermission`) into the safe JSON error contract.
 */
export function knowledgeErrorResponse(err: unknown): Response {
	if (err instanceof KnowledgeServiceError) {
		const payload: Record<string, unknown> = {
			code: err.code,
			message: err.message
		};
		if (err.fields && err.fields.length > 0) {
			payload.fields = err.fields.map((field) => ({
				field: field.field,
				code: field.code
			}));
		}
		if (err.current_updated_at) {
			payload.current_updated_at = err.current_updated_at;
		}
		if (err.canonical_path) {
			payload.canonical_path = err.canonical_path;
		}
		if (err.ambiguousCommit) {
			payload.ambiguous_commit = true;
		}
		return knowledgeJson({ error: payload }, { status: err.status });
	}

	if (isHttpError(err)) {
		switch (err.status) {
			case 400:
				return knowledgeJson(
					{ error: { code: 'validation_error', message: 'Invalid request.' } },
					{ status: 400 }
				);
			case 401:
				return knowledgeJson(
					{ error: { code: 'unauthenticated', message: 'Authentication required.' } },
					{ status: 401 }
				);
			case 403:
				return knowledgeJson(
					{
						error: {
							code: 'forbidden',
							message: 'You do not have permission to perform this Knowledge Base action.'
						}
					},
					{ status: 403 }
				);
			case 404:
				return knowledgeJson(
					{ error: { code: 'not_found', message: 'Knowledge page not found.' } },
					{ status: 404 }
				);
			case 413:
				return knowledgeJson(
					{
						error: {
							code: 'payload_too_large',
							message: 'Request body exceeds maximum allowed size.'
						}
					},
					{ status: 413 }
				);
			case 415:
				return knowledgeJson(
					{
						error: {
							code: 'unsupported_media_type',
							message: 'Content-Type must be application/json.'
						}
					},
					{ status: 415 }
				);
			default:
				return knowledgeJson(
					{ error: { code: 'request_error', message: 'Unable to process request.' } },
					{ status: err.status >= 400 && err.status < 600 ? err.status : 500 }
				);
		}
	}

	return knowledgeJson(
		{
			error: {
				code: 'internal_error',
				message: 'An unexpected error occurred.'
			}
		},
		{ status: 500 }
	);
}

/**
 * Requires `application/json` Content-Type on JSON mutation and suggestion endpoints.
 */
export function assertJsonContentType(request: Request): void {
	const raw = request.headers.get('content-type') ?? '';
	const mime = raw.split(';', 1)[0].trim().toLowerCase();
	if (mime !== 'application/json') {
		throw new KnowledgeServiceError(
			415,
			'unsupported_media_type',
			'Content-Type must be application/json.'
		);
	}
}

/**
 * Rejects a supplied `Origin` header that does not match the request origin.
 * Allows requests without an `Origin` header (such as non-browser session clients).
 */
export function assertMatchingOriginIfSupplied(request: Request, expectedOrigin: string): void {
	const origin = request.headers.get('origin');
	if (origin === null) return;
	if (origin.trim() !== expectedOrigin) {
		throw new KnowledgeServiceError(403, 'forbidden', 'Cross-origin requests are not allowed.');
	}
}

async function readBoundedBytes(
	request: Request,
	maxBytes: number
): Promise<Uint8Array<ArrayBuffer> | null> {
	const contentLength = request.headers.get('content-length');
	if (contentLength !== null) {
		const declared = Number(contentLength);
		if (Number.isFinite(declared) && declared > maxBytes) {
			throw new KnowledgeServiceError(
				413,
				'payload_too_large',
				'Request body exceeds maximum allowed size.'
			);
		}
	}

	if (!request.body) {
		return null;
	}

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				await reader.cancel();
				throw new KnowledgeServiceError(
					413,
					'payload_too_large',
					'Request body exceeds maximum allowed size.'
				);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	const merged = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}

	return merged;
}

/**
 * Reads and parses a JSON request body while enforcing a hard UTF-8 byte ceiling
 * before parsing.
 */
export async function readBoundedJsonBody(
	request: Request,
	maxBytes = KNOWLEDGE_REQUEST_MAX_BYTES
): Promise<unknown> {
	assertJsonContentType(request);

	const merged = await readBoundedBytes(request, maxBytes);
	if (!merged) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Request body is required.');
	}

	const rawText = new TextDecoder('utf-8', { fatal: false }).decode(merged);
	if (rawText.trim().length === 0) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Request body is required.');
	}

	try {
		return JSON.parse(rawText);
	} catch {
		throw new KnowledgeServiceError(400, 'validation_error', 'Request body must be valid JSON.');
	}
}

/**
 * Reads and parses a native HTML form submission while enforcing a hard byte
 * ceiling before parsing.
 */
export async function readBoundedFormData(
	request: Request,
	maxBytes = KNOWLEDGE_FORM_MAX_BYTES
): Promise<FormData> {
	const merged = await readBoundedBytes(request, maxBytes);
	if (!merged || merged.byteLength === 0) {
		return new FormData();
	}

	const contentType = request.headers.get('content-type');
	const boundedRequest = new Request('http://localhost', {
		method: 'POST',
		headers: contentType ? { 'content-type': contentType } : undefined,
		body: merged
	});

	try {
		return await boundedRequest.formData();
	} catch {
		throw new KnowledgeServiceError(400, 'validation_error', 'Invalid form submission.');
	}
}
