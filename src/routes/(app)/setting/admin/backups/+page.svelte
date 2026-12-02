<script lang="ts">
	import { invalidateAll } from '$app/navigation';

	let { data } = $props();

	function firstRun<T>(runs: T[]): T | null {
		if (runs.length === 0) return null;
		return runs[0];
	}

	let history = $derived(data.history ?? []);
	let latest = $derived(data.latest ?? firstRun(history));
	let pending = $state(false);
	let notice = $state<
		| { tone: 'success' | 'busy' | 'unreachable'; text: string }
		| { tone: 'failure'; text: string }
		| null
	>(null);

	const STATUS_LABEL: Record<string, string> = {
		running: 'Running',
		success: 'Succeeded',
		failure: 'Failed'
	};

	function statusLabel(status: string): string {
		return STATUS_LABEL[status] ?? status;
	}

	function statusClass(status: string): string {
		if (status === 'success') return 'preset-tonal-success';
		if (status === 'failure') return 'preset-tonal-error';
		return 'preset-tonal-warning';
	}

	function formatWhen(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return iso;
		const year = date.getUTCFullYear();
		const month = String(date.getUTCMonth() + 1).padStart(2, '0');
		const day = String(date.getUTCDate()).padStart(2, '0');
		const hour = String(date.getUTCHours()).padStart(2, '0');
		const minute = String(date.getUTCMinutes()).padStart(2, '0');
		return `${year}-${month}-${day} ${hour}:${minute} UTC`;
	}

	function formatBytes(bytes: number | null): string {
		if (bytes === null || !Number.isFinite(bytes)) return '—';
		if (bytes < 0) return `${bytes} B`;
		const units = ['B', 'KB', 'MB', 'GB'];
		let value = bytes;
		let index = 0;
		while (value >= 1024 && index < units.length - 1) {
			value /= 1024;
			index += 1;
		}
		const rounded = index === 0 ? value.toFixed(0) : value.toFixed(1);
		const amount = rounded.endsWith('.0') ? rounded.slice(0, -2) : rounded;
		return `${amount} ${units[index]}`;
	}

	function noticeClass(tone: 'success' | 'busy' | 'failure' | 'unreachable'): string {
		if (tone === 'success') return 'border-success-500 bg-success-50 text-success-800';
		if (tone === 'busy') return 'border-warning-500 bg-warning-50 text-warning-800';
		return 'border-error-500 bg-error-50 text-error-800';
	}

	function messageFrom(body: unknown): {
		tone: 'success' | 'busy' | 'failure' | 'unreachable';
		text: string;
	} {
		if (!body || typeof body !== 'object' || !('outcome' in body)) {
			return { tone: 'unreachable', text: 'The backup service did not respond.' };
		}
		if (body.outcome === 'success') return { tone: 'success', text: 'Backup finished.' };
		if (body.outcome === 'busy') return { tone: 'busy', text: 'A backup is already running.' };
		if (body.outcome === 'failure' && 'error' in body && typeof body.error === 'string') {
			return { tone: 'failure', text: body.error };
		}
		return { tone: 'unreachable', text: 'The backup service did not respond.' };
	}

	async function backUpNow() {
		if (pending) return;
		pending = true;
		notice = null;
		try {
			const response = await fetch('/api/v1/backups/run', { method: 'POST' });
			const body: unknown = await response.json().catch(() => null);
			const next = messageFrom(body);
			notice = next;
			if (next.tone === 'success') await invalidateAll();
		} catch {
			notice = { tone: 'unreachable', text: 'The backup service did not respond.' };
		} finally {
			pending = false;
		}
	}
</script>

<svelte:head>
	<title>Backups | Denials Tracker</title>
</svelte:head>

<div class="space-y-6">
	<header class="flex flex-wrap items-end justify-between gap-3">
		<div>
			<h2 class="text-xl font-semibold text-surface-900">Backups</h2>
			<p class="text-sm text-surface-500">History of database backups on this server.</p>
		</div>
		{#if data.enabled}
			<button
				type="button"
				class="btn preset-filled-primary-500 btn-sm"
				disabled={pending}
				aria-busy={pending ? 'true' : 'false'}
				onclick={backUpNow}
			>
				Back up now
			</button>
		{/if}
	</header>

	{#if notice}
		<p class="rounded-base border-l-4 p-4 text-sm {noticeClass(notice.tone)}" role="status">
			{notice.text}
		</p>
	{/if}

	{#if !data.enabled}
		<div class="card border border-surface-200 bg-white p-6 shadow-sm">
			<p class="text-sm text-surface-700">
				Backups are managed in the Supabase dashboard under Database, then Backups.
				<a class="font-medium text-primary-600 underline" href={data.dashboardUrl}
					>Supabase dashboard</a
				>
			</p>
		</div>
	{:else if latest}
		<div class="card border border-surface-200 bg-white p-4 shadow-sm">
			<h3 class="text-sm font-semibold text-surface-900">Last backup</h3>
			<dl class="mt-3 grid gap-4 sm:grid-cols-3">
				<div>
					<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Time</dt>
					<dd class="mt-1 text-sm text-surface-800">
						<time datetime={latest.startedAt}>{formatWhen(latest.startedAt)}</time>
					</dd>
				</div>
				<div>
					<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Status</dt>
					<dd class="mt-1">
						<span class="badge {statusClass(latest.status)}">{statusLabel(latest.status)}</span>
					</dd>
				</div>
				<div>
					<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Size</dt>
					<dd class="mt-1 text-sm text-surface-800">{formatBytes(latest.bytes)}</dd>
				</div>
			</dl>
			{#if latest.status === 'failure' && latest.error}
				<p class="mt-4 text-sm text-error-700">{latest.error}</p>
			{/if}
		</div>

		<div class="card border border-surface-200 bg-white p-0 shadow-sm">
			<div class="table-wrap">
				<table class="table caption-bottom">
					<thead>
						<tr>
							<th>Time</th>
							<th>Status</th>
							<th>Size</th>
							<th>Error</th>
						</tr>
					</thead>
					<tbody>
						{#each history as run (run.id)}
							<tr>
								<td class="whitespace-nowrap text-surface-700">
									<time datetime={run.startedAt}>{formatWhen(run.startedAt)}</time>
								</td>
								<td>
									<span class="badge {statusClass(run.status)}">{statusLabel(run.status)}</span>
								</td>
								<td class="text-surface-700">{formatBytes(run.bytes)}</td>
								<td class="max-w-md text-sm break-words text-surface-700">
									{run.status === 'failure' && run.error ? run.error : '—'}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	{:else}
		<p class="text-sm text-surface-500">No backups yet.</p>
	{/if}
</div>
