import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: {} }));

import { logAudit } from './audit';

function controlledClient(insertResult: () => Promise<unknown>) {
	const insert = vi.fn(insertResult);
	const from = vi.fn(() => ({ insert }));
	return { client: { from } as any, from, insert };
}

const unhandled = vi.fn();

beforeEach(() => {
	process.on('unhandledRejection', unhandled);
});

afterEach(() => {
	process.off('unhandledRejection', unhandled);
	vi.restoreAllMocks();
	unhandled.mockReset();
});

it('stores user_agent null for an undefined request and passes IP and details through', async () => {
	const { client, from, insert } = controlledClient(async () => ({ error: null }));
	logAudit(
		client,
		'user-1',
		'view',
		'file',
		'synthetic.pdf',
		{ requestId: 'req-1', endpoint: '/api/file-preview' },
		undefined,
		'203.0.113.9'
	);
	await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
	expect(from).toHaveBeenCalledWith('audit_log');
	expect(insert).toHaveBeenCalledWith({
		user_id: 'user-1',
		action: 'view',
		resource_type: 'file',
		resource_id: 'synthetic.pdf',
		ip_address: '203.0.113.9',
		user_agent: null,
		details: { requestId: 'req-1', endpoint: '/api/file-preview' }
	});
});

it('returns before a delayed insert completes', async () => {
	let finish!: (value: { error: null }) => void;
	let settled = false;
	const { client, insert } = controlledClient(
		() =>
			new Promise((resolve) => {
				finish = (value) => {
					settled = true;
					resolve(value);
				};
			})
	);
	const returned = logAudit(client, 'user-1', 'view', 'patients', null, {}, undefined, null);
	expect(returned).toBeUndefined();
	await vi.waitFor(() => expect(insert).toHaveBeenCalled());
	expect(settled).toBe(false);
	finish({ error: null });
	await vi.waitFor(() => expect(settled).toBe(true));
});

it('reports an insert that resolves with an error, without an unhandled rejection', async () => {
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	const failure = { message: 'insert denied' };
	const { client } = controlledClient(async () => ({ error: failure }));
	logAudit(client, 'user-1', 'view', 'file', null, {}, undefined, null);
	await vi.waitFor(() =>
		expect(consoleError).toHaveBeenCalledWith('[audit] Failed to write audit log entry:', failure)
	);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(unhandled).not.toHaveBeenCalled();
});

it('reports a rejected insert promise, without an unhandled rejection', async () => {
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	const failure = new Error('network down');
	const { client } = controlledClient(() => Promise.reject(failure));
	logAudit(client, 'user-1', 'view', 'file', null, {}, undefined, null);
	await vi.waitFor(() =>
		expect(consoleError).toHaveBeenCalledWith('[audit] Failed to write audit log entry:', failure)
	);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(unhandled).not.toHaveBeenCalled();
});
