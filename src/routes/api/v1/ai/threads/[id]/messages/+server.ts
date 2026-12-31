import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { Database, Json } from '$lib/supabase';
import {
	sanitizeToolArgsForDisplay,
	sanitizeToolResultForDisplay
} from '$lib/ai/toolRedaction';

export const GET: RequestHandler = async (event) => {
	const { locals, params, url } = event;
	const user = await locals.getUser();
	if (!user) error(401, 'Unauthorized');

	const threadId = params.id;
	if (!threadId) error(400, 'Missing thread ID');

	const before = url.searchParams.get('before');

	let query = locals.supabase
		.from('conversations')
		.select(
			'id, client_message_id, role, content, tool_name, tool_call_id, tool_calls, tool_args, tool_result, tool_round, tool_max_rounds, context_snapshot, created_at'
		)
		.eq('thread_id', threadId)
		.is('deleted_at', null)
		.order('created_at', { ascending: true })
		.limit(50);

	if (before) {
		query = query.lt('id', parseInt(before, 10));
	}

	const { data: rows, error: dbError } = await query;

	if (dbError) {
		return json({ error: 'Failed to load messages' }, { status: 500 });
	}

	return json({
		messages: (rows ?? []).map((m) => ({
			id: m.client_message_id ?? String(m.id),
			role: m.role,
			content: m.content,
			toolName: m.tool_name,
			toolCallId: m.tool_call_id,
			toolCalls: m.tool_calls,
			toolArgs: m.tool_args,
			toolResult: m.tool_result,
			round: m.tool_round,
			maxRounds: m.tool_max_rounds,
			contextSnapshot: m.context_snapshot,
			createdAt: m.created_at
		}))
	});
};

export const POST: RequestHandler = async (event) => {
	const { locals, params, request } = event;
	const user = await locals.getUser();
	if (!user) error(401, 'Unauthorized');

	const threadId = params.id;
	if (!threadId) error(400, 'Missing thread ID');

	const body = await request.json();
	const {
		clientMessageId,
		role,
		content,
		toolName,
		toolCallId,
		toolCalls,
		toolArgs,
		toolResult,
		round,
		maxRounds,
		contextSnapshot
	} = body as {
		clientMessageId: string;
		role: string;
		content: string;
		toolName?: string;
		toolCallId?: string;
		toolCalls?: Array<{ id: string; name: string; args: string }>;
		toolArgs?: unknown;
		toolResult?: unknown;
		round?: number;
		maxRounds?: number;
		contextSnapshot?: unknown;
	};

	if (!clientMessageId || !role || (content == null && role !== 'assistant')) {
		error(400, 'Missing required fields: clientMessageId, role, content');
	}

	if (!['user', 'assistant', 'tool'].includes(role)) {
		error(400, 'Invalid role');
	}

	// Sanitize Knowledge Base write arguments and exact-read bodies before
	// persisting so raw drafts and full KB pages never land in conversations.
	const sanitizedToolCalls = Array.isArray(toolCalls)
		? toolCalls.map((tc) => ({
				id: tc.id,
				name: tc.name,
				args: sanitizeToolArgsForDisplay(tc.name, tc.args).argsText
			}))
		: null;

	let sanitizedContent = content ?? '';
	let sanitizedToolArgs: unknown = toolArgs ?? null;
	let sanitizedToolResult: unknown = toolResult ?? null;

	if (role === 'tool') {
		if (toolArgs !== undefined && toolArgs !== null) {
			const cleanArgs = sanitizeToolArgsForDisplay(toolName, toolArgs);
			sanitizedToolArgs =
				typeof toolArgs === 'string' ? cleanArgs.argsText : cleanArgs.argsObject;
		}
		if (toolName === 'write_knowledge' || toolName === 'search_knowledge') {
			sanitizedContent = sanitizeToolResultForDisplay(toolName, content ?? toolResult ?? '');
			if (toolResult !== undefined && toolResult !== null) {
				sanitizedToolResult = sanitizeToolResultForDisplay(toolName, toolResult);
			}
		}
	}

	const sessionId = locals.session?.access_token ?? '';

	// Upsert: create thread row if first message
	const { data: existingThread } = await locals.supabase
		.from('chat_threads')
		.select('id')
		.eq('id', threadId)
		.maybeSingle();

	if (!existingThread) {
		const title = role === 'user' ? sanitizedContent.slice(0, 40) : 'New chat';
		const { error: threadError } = await locals.supabase.from('chat_threads').insert({
			id: threadId,
			user_id: user.id,
			title
		});

		if (threadError) {
			return json({ error: 'Failed to create thread' }, { status: 500 });
		}
	}

	// Insert message with idempotency guard
	const insertPayload: Database['public']['Tables']['conversations']['Insert'] = {
		thread_id: threadId,
		client_message_id: clientMessageId,
		user_id: user.id,
		session_id: sessionId,
		role,
		content: sanitizedContent,
		tool_name: toolName ?? null,
		tool_call_id: toolCallId ?? null,
		tool_calls: (sanitizedToolCalls ?? null) as Json | null,
		tool_args: (sanitizedToolArgs ?? null) as Json | null,
		tool_result: (sanitizedToolResult ?? null) as Json | null,
		tool_round: typeof round === 'number' ? round : null,
		tool_max_rounds: typeof maxRounds === 'number' ? maxRounds : null,
		context_snapshot: (contextSnapshot ?? null) as Json | null
	};

	const { data: inserted, error: insertError } = await locals.supabase
		.from('conversations')
		.insert(insertPayload)
		.select(
			'id, client_message_id, role, content, tool_name, tool_call_id, tool_calls, tool_args, tool_result, tool_round, tool_max_rounds, context_snapshot, created_at'
		)
		.single();

	if (insertError) {
		// Idempotency: if unique constraint violated, return existing row
		if (insertError.code === '23505') {
			const { data: existing } = await locals.supabase
				.from('conversations')
				.select(
					'id, client_message_id, role, content, tool_name, tool_call_id, tool_calls, tool_args, tool_result, tool_round, tool_max_rounds, context_snapshot, created_at'
				)
				.eq('thread_id', threadId)
				.eq('client_message_id', clientMessageId)
				.single();

			if (existing) {
				return json({
					message: {
						id: existing.client_message_id ?? String(existing.id),
						role: existing.role,
						content: existing.content,
						toolName: existing.tool_name,
						toolCallId: existing.tool_call_id,
						toolCalls: existing.tool_calls,
						toolArgs: existing.tool_args,
						toolResult: existing.tool_result,
						round: existing.tool_round,
						maxRounds: existing.tool_max_rounds,
						contextSnapshot: existing.context_snapshot,
						createdAt: existing.created_at
					}
				});
			}
		}
		return json({ error: 'Failed to persist message' }, { status: 500 });
	}

	// Update thread last_message_at
	await locals.supabase
		.from('chat_threads')
		.update({ last_message_at: new Date().toISOString() })
		.eq('id', threadId);

	return json({
		message: {
			id: inserted.client_message_id ?? String(inserted.id),
			role: inserted.role,
			content: inserted.content,
			toolName: inserted.tool_name,
			toolCallId: inserted.tool_call_id,
			toolCalls: inserted.tool_calls,
			toolArgs: inserted.tool_args,
			toolResult: inserted.tool_result,
			round: inserted.tool_round,
			maxRounds: inserted.tool_max_rounds,
			contextSnapshot: inserted.context_snapshot,
			createdAt: inserted.created_at
		}
	});
};
