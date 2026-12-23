<script lang="ts">
	import { enhance } from '$app/forms';
	import {
		AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
		BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW
	} from '$lib/authorization/defaultView';
	import {
		REPORT_DEFAULT_VIEW_EXAMPLE_JSON,
		REPORT_DEFAULT_VIEW_PREFERENCE_NAME
	} from '$lib/report/defaultView';
	import { toastSuccess, toastError } from '$lib/toast';
	import { untrack } from 'svelte';
	import { page } from '$app/state';

	const STRUCTURED_EXAMPLES: Record<string, string> = {
		[AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME]: JSON.stringify(
			BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			null,
			2
		),
		[REPORT_DEFAULT_VIEW_PREFERENCE_NAME]: REPORT_DEFAULT_VIEW_EXAMPLE_JSON
	};

	const DEFAULT_CHAT_PROMPT =
		'You are a helpful medical billing assistant for a denials tracking application. You help users understand denial claims, generate appeal letters, and analyze billing data. Be concise and professional. When generating appeal letters, use a formal business letter format. Always base your responses on the actual data provided through tool calls.';

	let { data } = $props();

	const initialData = untrack(() => ({
		aiBaseUrl: data.aiBaseUrl,
		aiModelName: data.aiModelName,
		idleTimeoutMinutes: data.idleTimeoutMinutes,
		aiChatSystemPrompt: data.aiChatSystemPrompt,
		aiReasoningEffort: data.aiReasoningEffort
	}));
	let aiBaseUrl = $state(initialData.aiBaseUrl ?? '');
	let aiModelName = $state(initialData.aiModelName ?? '');
	let idleTimeout = $state(initialData.idleTimeoutMinutes ?? 15);
	let aiChatPrompt = $state(initialData.aiChatSystemPrompt ?? '');
	let aiReasoningEffort = $state(initialData.aiReasoningEffort ?? 'low');
	let permissions = $derived((page.data as any).effectivePermissions ?? {});
	let canUpdate = $derived(
		permissions['system_preferences.update'] === true || permissions['break_glass.admin'] === true
	);
	let structuredNames = $derived(new Set<string>(data.structuredPreferenceNames ?? []));
	let structuredValues = $state<Record<number, string>>({});

	function getStructuredValue(pref: { id: number; value: string | null }): string {
		return structuredValues[pref.id] ?? pref.value ?? '';
	}

	function setStructuredValue(prefId: number, value: string) {
		structuredValues[prefId] = value;
	}

	function handleResult() {
		return ({ result }: any) => {
			if (result.type === 'success') {
				toastSuccess('Preference saved');
			} else if (result.type === 'failure') {
				toastError(result.data?.error ?? 'Failed to save preference');
			}
		};
	}

	function handleWikiTest() {
		return ({ result }: any) => {
			if (result.type === 'success') {
				toastSuccess(`Wiki OK — ${result.data?.wikiPageCount ?? 0} Markdown pages found`);
			} else if (result.type === 'failure') {
				toastError(result.data?.error ?? 'Wiki validation failed');
			}
		};
	}
</script>

<svelte:head>
	<title>System Preferences | Denials Tracker</title>
</svelte:head>

<div class="space-y-6">
	<header>
		<h2 class="text-xl font-semibold text-surface-900">System Preferences</h2>
		<p class="text-sm text-surface-500">
			Workspace-wide defaults for security, AI, and other system behavior.
		</p>
	</header>

	<!-- Session Timeout Section -->
	<section class="card border border-surface-200 bg-white p-6 shadow-sm">
		<h3 class="mb-4 text-lg font-semibold text-surface-900">Session timeout (HIPAA)</h3>
		<div class="mb-4 rounded-base border-l-4 border-warning-500 bg-warning-50 p-3">
			<p class="text-sm text-surface-800">
				Auto-logout protects PHI by ending idle sessions. The maximum allowed value is
				<strong>{data.maxIdleTimeout} minutes</strong> (set by server environment). Industry standard
				for healthcare is 15–30 minutes.
			</p>
		</div>

		<form
			method="POST"
			action="?/saveIdleTimeout"
			use:enhance={() =>
				async ({ result, update }) => {
					handleResult()({ result });
					await update();
				}}
			class="flex flex-col gap-3 sm:flex-row sm:items-end"
		>
			<label class="label flex-1">
				<span class="label-text">Idle timeout (minutes)</span>
				<input
					id="idle_timeout_minutes"
					name="idle_timeout_minutes"
					type="number"
					min="1"
					max={data.maxIdleTimeout}
					bind:value={idleTimeout}
					class="input max-w-xs"
					disabled={!canUpdate}
				/>
				<span class="text-xs text-surface-500">
					Range: 1–{data.maxIdleTimeout} minutes (max set by
					<code>SESSION_TIMEOUT_MINUTES</code>, up to 1440 / 24 h). Default: 15. Users see a
					2-minute warning before auto-signout.
				</span>
			</label>
			{#if canUpdate}
				<button type="submit" class="btn preset-filled-primary-500 btn-sm">Save</button>
			{/if}
		</form>
	</section>

	<!-- AI Configuration Section -->
	<section class="card border border-surface-200 bg-white p-6 shadow-sm">
		<div class="mb-4 flex items-center justify-between gap-3">
			<h3 class="text-lg font-semibold text-surface-900">AI configuration</h3>
			{#if aiBaseUrl && aiModelName}
				<span class="badge preset-tonal-success">● AI enabled</span>
			{:else}
				<span class="badge preset-tonal-surface">○ AI disabled</span>
			{/if}
		</div>
		<div class="mb-4 rounded-base border-l-4 border-primary-500 bg-primary-50 p-3">
			<p class="text-sm text-surface-800">
				AI features connect to a <strong>local AI server only</strong> (e.g. LM Studio, Ollama). The chat
				backend must support OpenAI-compatible streaming chat completions with tool-call deltas. No data
				is sent to external cloud services.
			</p>
		</div>

		<form
			method="POST"
			action="?/saveAIConfig"
			use:enhance={() =>
				async ({ result, update }) => {
					handleResult()({ result });
					await update();
				}}
			class="space-y-4"
		>
			<label class="label">
				<span class="label-text">AI base URL</span>
				<input
					id="ai_base_url"
					name="ai_base_url"
					type="url"
					bind:value={aiBaseUrl}
					placeholder="http://localhost:1234/v1"
					class="input"
					disabled={!canUpdate}
				/>
				<span class="text-xs text-surface-500">
					Full OpenAI-compatible base URL, with streaming enabled - e.g.
					<code>http://localhost:1234/v1</code> (LM Studio) or
					<code>http://localhost:11434/v1</code> (Ollama).
				</span>
			</label>
			<label class="label">
				<span class="label-text">AI model name</span>
				<input
					id="ai_model_name"
					name="ai_model_name"
					type="text"
					bind:value={aiModelName}
					placeholder="local-model"
					class="input"
					disabled={!canUpdate}
				/>
				<span class="text-xs text-surface-500">
					Model identifier as configured in your local AI server.
				</span>
			</label>
			{#if canUpdate}
				<div>
					<button type="submit" class="btn preset-filled-primary-500 btn-sm">
						Save AI settings
					</button>
				</div>
			{/if}
		</form>

		<form
			method="POST"
			action="?/saveAIReasoningEffort"
			use:enhance={() =>
				async ({ result, update }) => {
					handleResult()({ result });
					await update();
				}}
			class="mt-4 flex flex-col gap-3 border-t border-surface-200 pt-4 sm:flex-row sm:items-end"
		>
			<label class="label flex-1">
				<span class="label-text">Thinking level</span>
				<select
					id="ai_reasoning_effort"
					name="ai_reasoning_effort"
					bind:value={aiReasoningEffort}
					class="select max-w-xs"
					disabled={!canUpdate}
				>
					<option value="provider_default">Provider default</option>
					<option value="none">None</option>
					<option value="low">Low</option>
					<option value="medium">Medium</option>
					<option value="high">High</option>
				</select>
				<span class="text-xs text-surface-500">
					Controls the chat assistant reasoning effort. Provider default omits the
					<code>reasoning_effort</code> parameter.
				</span>
			</label>
			{#if canUpdate}
				<button type="submit" class="btn preset-filled-primary-500 btn-sm">Save</button>
			{/if}
		</form>

		<!-- AI System Prompts -->
		<div class="mt-6 space-y-6 border-t border-surface-200 pt-6">
			<div>
				<h4 class="text-base font-semibold text-surface-900">System prompts</h4>
				<p class="text-xs text-surface-500">
					Customize the instructions sent to the AI. Leave blank to use the built-in default.
				</p>
			</div>

			<!-- Chat assistant prompt -->
			<form
				method="POST"
				action="?/saveAIChatPrompt"
				use:enhance={() =>
					async ({ result, update }) => {
						handleResult()({ result });
						await update();
					}}
				class="space-y-2"
			>
				<label class="label">
					<span class="label-text">Chat assistant prompt</span>
					<textarea
						id="ai_chat_system_prompt"
						name="ai_chat_system_prompt"
						bind:value={aiChatPrompt}
						rows="5"
						placeholder={DEFAULT_CHAT_PROMPT}
						class="textarea font-mono"
						disabled={!canUpdate}
					></textarea>
				</label>
				{#if canUpdate}
					<div class="flex items-center gap-2">
						<button type="submit" class="btn preset-filled-primary-500 btn-sm">Save</button>
						{#if aiChatPrompt}
							<button
								type="button"
								class="btn preset-tonal btn-sm"
								onclick={() => (aiChatPrompt = '')}
							>
								Reset to default
							</button>
						{/if}
					</div>
				{/if}
			</form>
		</div>
	</section>

	<!-- Office Wiki Section -->
	<section class="card border border-surface-200 bg-white p-6 shadow-sm">
		<div class="mb-4 flex items-center justify-between gap-3">
			<h3 class="text-lg font-semibold text-surface-900">Office wiki (AI search)</h3>
			{#if data.wikiEnabled}
				<span class="badge preset-tonal-success">● Wiki enabled</span>
			{:else}
				<span class="badge preset-tonal-surface">○ Wiki disabled</span>
			{/if}
		</div>
		<div class="mb-4 rounded-base border-l-4 border-primary-500 bg-primary-50 p-3">
			<p class="text-sm text-surface-800">
				Lets the AI assistant answer office-procedure questions from your Markdown wiki via the
				<strong>search_wiki</strong> tool. Users also need the <code>wiki.read</code> permission. The
				wiki folder is deployment configuration and is mounted read-only; it is never modified by the
				app.
			</p>
		</div>

		<dl class="mb-4 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
			<div>
				<dt class="text-surface-500">Wiki path (WIKI_PATH)</dt>
				<dd class="font-mono text-surface-800">{data.wikiPath ?? 'not set'}</dd>
			</div>
			<div>
				<dt class="text-surface-500">Runtime</dt>
				<dd class="text-surface-800">
					{data.wikiStatus.supported ? 'Supported (Node)' : 'Not supported (Cloudflare build)'}
				</dd>
			</div>
			<div>
				<dt class="text-surface-500">Path status</dt>
				<dd class="text-surface-800">
					{#if data.wikiStatus.readable}
						Readable — {data.wikiStatus.pageCount ?? 0} Markdown pages
					{:else}
						{data.wikiStatus.error ?? 'Not validated'}
					{/if}
				</dd>
			</div>
			<div>
				<dt class="text-surface-500">Last scan</dt>
				<dd class="text-surface-800">
					{data.wikiStatus.scannedAt
						? new Date(data.wikiStatus.scannedAt).toLocaleString()
						: 'never'}
				</dd>
			</div>
		</dl>
		<p class="mb-4 text-xs text-surface-500">
			The path is set by the deployment (environment variable <code>WIKI_PATH</code>), not here.
			Changing the mounted folder requires updating the container; edits to Markdown files inside it
			are picked up on the next search without a restart.
		</p>

		<div class="flex flex-col gap-3 sm:flex-row sm:items-center">
			<form
				method="POST"
				action="?/saveWikiConfig"
				use:enhance={() =>
					async ({ result, update }) => {
						handleResult()({ result });
						await update();
					}}
				class="flex items-center gap-2"
			>
				<label class="flex items-center gap-2 text-sm text-surface-700">
					<input
						id="wiki_enabled"
						name="wiki_enabled"
						type="checkbox"
						class="checkbox"
						checked={data.wikiEnabled}
						disabled={!canUpdate}
					/>
					Enable wiki search
				</label>
				{#if canUpdate}
					<button type="submit" class="btn preset-filled-primary-500 btn-sm">Save</button>
				{/if}
			</form>
			<form
				method="POST"
				action="?/testWiki"
				use:enhance={() =>
					async ({ result, update }) => {
						handleWikiTest()({ result });
						await update();
					}}
			>
				<button type="submit" class="btn preset-tonal btn-sm">Test wiki path</button>
			</form>
		</div>
	</section>

	<!-- Other Preferences -->
	<section class="space-y-3">
		<h3 class="text-lg font-semibold text-surface-900">Other preferences</h3>
		{#if data.preferences.length === 0}
			<div class="rounded-container border-2 border-dashed border-surface-200 p-8 text-center">
				<p class="text-sm text-surface-500">No other system preferences found.</p>
			</div>
		{:else}
			<div class="space-y-3">
				{#each data.preferences as pref (pref.id)}
					{@const isStructured = structuredNames.has(pref.name)}
					{@const exampleJson = STRUCTURED_EXAMPLES[pref.name] ?? null}
					<form
						method="POST"
						action="?/setPreference"
						use:enhance={() =>
							async ({ result, update }) => {
								handleResult()({ result });
								await update({ reset: false });
								if (result.type === 'success' && isStructured) {
									delete structuredValues[pref.id];
								}
							}}
						class="space-y-3 card border border-surface-200 bg-white p-4 shadow-sm"
					>
						<input type="hidden" name="name" value={pref.name} />
						<input type="hidden" name="data_type" value={pref.data_type ?? 'string'} />
						{#if isStructured}
							<div class="space-y-2">
								<label class="label" for="pref-{pref.id}">
									<span class="label-text font-medium">{pref.name}</span>
									<textarea
										id="pref-{pref.id}"
										name="value"
										rows="8"
										value={getStructuredValue(pref)}
										oninput={(event) => setStructuredValue(pref.id, event.currentTarget.value)}
										placeholder={exampleJson ?? ''}
										class="textarea font-mono text-xs"
										disabled={!canUpdate}
									></textarea>
									<span class="text-xs text-surface-500">
										Type: <code>{pref.data_type ?? 'json'}</code> · Leave blank to clear the system default
										and inherit built-in behavior.
									</span>
								</label>
								{#if pref.name === AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME && data.legacyAuthorizationDefault}
									<p role="alert" class="text-xs text-surface-800">
										This default uses a removed authorization status. Authorizations uses the
										built-in view for users who would inherit this default. Valid personal defaults
										still apply.
									</p>
								{/if}
								{#if exampleJson}
									<details class="rounded-base border border-surface-200 bg-surface-50 p-3">
										<summary class="cursor-pointer text-xs font-medium text-surface-700">
											Valid JSON example
										</summary>
										<div class="mt-2 space-y-2">
											<pre
												class="overflow-x-auto rounded-base bg-white p-2 font-mono text-xs text-surface-800 select-text">{exampleJson}</pre>
											{#if canUpdate}
												<button
													type="button"
													onclick={() => setStructuredValue(pref.id, exampleJson)}
													class="btn preset-tonal btn-sm"
												>
													Use example
												</button>
											{/if}
										</div>
									</details>
								{/if}
								{#if canUpdate}
									<div>
										<button type="submit" class="btn preset-filled-primary-500 btn-sm">
											Save
										</button>
									</div>
								{/if}
							</div>
						{:else}
							<div class="flex flex-col gap-3 sm:flex-row sm:items-end">
								<label class="label flex-1" for="pref-{pref.id}">
									<span class="label-text">{pref.name}</span>
									<input
										id="pref-{pref.id}"
										name="value"
										type="text"
										value={pref.value ?? ''}
										class="input"
										disabled={!canUpdate}
									/>
									<span class="text-xs text-surface-500">
										Type: <code>{pref.data_type ?? 'string'}</code>
									</span>
								</label>
								{#if canUpdate}
									<button type="submit" class="btn preset-filled-primary-500 btn-sm"> Save </button>
								{/if}
							</div>
						{/if}
					</form>
				{/each}
			</div>
		{/if}
	</section>
</div>
