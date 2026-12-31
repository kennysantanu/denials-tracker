import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubToolCallSpec {
	index?: number;
	id?: string;
	name: string;
	arguments: Record<string, unknown> | string;
	/** Optional number of argument chunks to split into when streaming deltas. */
	chunkCount?: number;
}

export type StubScriptAction =
	| {
			kind: 'tool_calls';
			calls: StubToolCallSpec[];
			delayMs?: number;
			/** Optional prefix text streamed before tool calls. */
			content?: string;
	  }
	| {
			kind: 'text';
			content: string;
			delayMs?: number;
	  }
	| {
			kind: 'http_error';
			status: number;
			message: string;
	  }
	| {
			kind: 'hang_until_abort';
			/** Optional callback invoked once the stub holds the connection open. */
			onHolding?: () => void;
	  }
	| {
			kind: 'custom';
			handler: (req: IncomingMessage, res: ServerResponse, body: RecordedStubRequest) => Promise<void>;
	  };

export interface RecordedStubRequest {
	model?: string;
	messages: Array<Record<string, unknown>>;
	tools?: Array<{ type: string; function?: { name: string } }>;
	stream?: boolean;
}

export interface KnowledgeOpenAIStub {
	readonly baseUrl: string;
	readonly requests: RecordedStubRequest[];
	enqueue(...actions: StubScriptAction[]): void;
	reset(): void;
	close(): Promise<void>;
}

function writeSseChunk(res: ServerResponse, delta: Record<string, unknown>) {
	const payload = {
		id: `chatcmpl-stub-${Date.now()}`,
		object: 'chat.completion.chunk',
		created: Math.floor(Date.now() / 1000),
		model: 'stub-model',
		choices: [
			{
				index: 0,
				delta,
				finish_reason: null
			}
		]
	};
	res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Starts a local loopback HTTP OpenAI-compatible streaming stub server for E2E
 * tests configured via the `ai_base_url` system preference.
 */
export async function startKnowledgeOpenAIStub(): Promise<KnowledgeOpenAIStub> {
	const queue: StubScriptAction[] = [];
	const requests: RecordedStubRequest[] = [];

	const server: Server = createServer(async (req, res) => {
		if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
			res.writeHead(404, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ error: { message: 'Not found' } }));
			return;
		}

		const chunks: Buffer[] = [];
		for await (const chunk of req) {
			chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		}

		let parsed: RecordedStubRequest;
		try {
			parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RecordedStubRequest;
		} catch {
			res.writeHead(400, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }));
			return;
		}

		requests.push(parsed);

		const action = queue.shift();
		if (!action) {
			res.writeHead(500, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify({ error: { message: 'No scripted stub action queued for this request' } })
			);
			return;
		}

		if (action.kind === 'custom') {
			await action.handler(req, res, parsed);
			return;
		}

		if (action.kind === 'http_error') {
			res.writeHead(action.status, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ error: { message: action.message, type: 'invalid_request_error' } }));
			return;
		}

		if (action.kind === 'hang_until_abort') {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				Connection: 'keep-alive'
			});
			writeSseChunk(res, { role: 'assistant', content: '' });
			action.onHolding?.();
			await new Promise<void>((resolve) => {
				req.once('close', () => resolve());
				res.once('close', () => resolve());
			});
			if (!res.writableEnded) res.end();
			return;
		}

		if (action.delayMs && action.delayMs > 0) {
			await sleep(action.delayMs);
		}

		res.writeHead(200, {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			Connection: 'keep-alive'
		});

		if (action.kind === 'text') {
			writeSseChunk(res, { role: 'assistant', content: action.content });
			res.write('data: [DONE]\n\n');
			res.end();
			return;
		}

		// kind === 'tool_calls'
		if (action.content) {
			writeSseChunk(res, { role: 'assistant', content: action.content });
		}

		for (let i = 0; i < action.calls.length; i++) {
			const spec = action.calls[i];
			const idx = spec.index ?? i;
			const argsStr =
				typeof spec.arguments === 'string' ? spec.arguments : JSON.stringify(spec.arguments);
			const partsCount = Math.max(1, spec.chunkCount ?? 2);
			const step = Math.max(1, Math.ceil(argsStr.length / partsCount));

			for (let offset = 0; offset < argsStr.length || offset === 0; offset += step) {
				const slice = argsStr.slice(offset, offset + step);
				const isFirst = offset === 0;
				writeSseChunk(res, {
					tool_calls: [
						{
							index: idx,
							...(isFirst && spec.id !== undefined ? { id: spec.id } : {}),
							type: 'function',
							function: {
								...(isFirst ? { name: spec.name } : {}),
								arguments: slice
							}
						}
					]
				});
				if (argsStr.length === 0) break;
			}
		}

		res.write('data: [DONE]\n\n');
		res.end();
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});

	const address = server.address() as AddressInfo;
	const baseUrl = `http://127.0.0.1:${address.port}/v1`;

	return {
		baseUrl,
		requests,
		enqueue(...actions: StubScriptAction[]) {
			queue.push(...actions);
		},
		reset() {
			queue.length = 0;
			requests.length = 0;
		},
		async close() {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	};
}
