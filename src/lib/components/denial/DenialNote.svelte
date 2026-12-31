<script lang="ts">
	import type { Database } from '$lib/supabase';
	import { enhance } from '$app/forms';
	import { toastSuccess, toastError } from '$lib/toast';
	import { invalidateAll } from '$app/navigation';
	import { formatDate } from '$lib/utils';
	import { renderNoteMarkdown, type NoteKnowledgeLinkMap } from '$lib/renderNoteMarkdown';
	import { NoteEditor } from '$lib/components/ui';
	import { Menu } from '@skeletonlabs/skeleton-svelte';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Trash2 from '@lucide/svelte/icons/trash-2';

	type FileRow = Database['public']['Tables']['files']['Row'];

	type NoteRow = Database['public']['Tables']['notes']['Row'] & {
		created_by_user?: { username: string | null } | null;
		notes_files?: { file_name: string; files: FileRow | null }[];
	};

	interface Props {
		note: NoteRow;
		effectivePermissions: Record<string, boolean>;
		patientId: number;
		searchQuery?: string;
		knowledgeLinks?: NoteKnowledgeLinkMap;
	}

	let {
		note,
		effectivePermissions,
		patientId,
		searchQuery = '',
		knowledgeLinks
	}: Props = $props();

	let canUseKnowledgeLinks = $derived(
		effectivePermissions['knowledge.read'] === true ||
			effectivePermissions['break_glass.admin'] === true ||
			!('knowledge.read' in effectivePermissions)
	);

	function escapeHtml(str: string): string {
		return str
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	function highlightOutsideTags(html: string, query: string): string {
		const trimmed = query.trim();
		if (!trimmed) return html;
		const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		return html.replace(
			new RegExp(`(<[^>]+>|&(?:#\\d+|#x[\\da-f]+|[a-z]+);)|(${escaped})`, 'gi'),
			(_match, skip: string | undefined, hit: string | undefined) =>
				skip ? skip : `<mark class="bg-yellow-200 rounded-sm not-italic">${hit ?? ''}</mark>`
		);
	}

	function renderNote(
		text: string,
		query: string,
		prefix: string,
		links?: NoteKnowledgeLinkMap
	): string {
		let html = highlightOutsideTags(renderNoteMarkdown(text, links), query);
		// Inject prefix inside the first <p> so date/user and note text are truly inline
		if (prefix) {
			html = html.replace(/^<p>/, `<p>${prefix}`);
		}
		return html;
	}

	let notePrefix = $derived(
		formatDate(note.created_at) +
			(note.created_by_user?.username
				? ` <span class="font-bold">(${escapeHtml(note.created_by_user.username)}): </span>`
				: note.created_by
					? ` <span class="font-bold">(${escapeHtml(note.created_by)}): </span>`
					: ' ')
	);

	let renderedNote = $derived(renderNote(note.note, searchQuery, notePrefix, knowledgeLinks));

	let editing = $state(false);
	let editText = $state('');
	let deleteForm = $state<HTMLFormElement | null>(null);

	let attachedFiles = $derived(
		(note.notes_files ?? []).filter((nf) => nf.files).map((nf) => nf.files!)
	);

	let noteEditor = $state<ReturnType<typeof NoteEditor>>();

	function startEdit() {
		editText = note.note;
		editing = true;
	}

	function selectNoteAction(value: string) {
		switch (value) {
			case 'edit':
				startEdit();
				break;
			case 'delete':
				deleteForm?.requestSubmit();
				break;
		}
	}

	function cancelEdit() {
		editing = false;
		editText = note.note;
	}

	function displayFileName(name: string): string {
		const parts = name.split('/');
		const last = parts[parts.length - 1];
		const match = last.match(/^\d+_(.+)$/);
		return match ? match[1] : last;
	}
</script>

<div class="rounded border border-surface-200 bg-white p-3">
	{#if editing}
		<form
			method="POST"
			action="?/updateNote"
			enctype="multipart/form-data"
			class="space-y-3"
			use:enhance={() => {
				return async ({ result, update }) => {
					if (result.type === 'success') {
						toastSuccess('Note updated');
						editing = false;
						noteEditor?.reset();
						await invalidateAll();
					} else if (result.type === 'failure') {
						toastError('Error', (result.data as Record<string, string>)?.error || 'Update failed');
						await update({ reset: false });
					} else if (result.type === 'error') {
						toastError('Something went wrong');
					}
				};
			}}
		>
			<input type="hidden" name="id" value={note.id} />
			<input type="hidden" name="patient_id" value={patientId} />
			<NoteEditor
				bind:this={noteEditor}
				bind:value={editText}
				required
				{attachedFiles}
				enableKnowledgeLinks={canUseKnowledgeLinks}
			/>
			<div class="flex gap-2">
				<button type="submit" class="btn preset-filled-primary-500">Save</button>
				<button type="button" class="btn preset-outlined-surface-500" onclick={cancelEdit}>
					Cancel
				</button>
			</div>
		</form>
	{:else}
		<div class="flex items-start justify-between gap-2">
			<div class="flex-1">
				<div class="prose prose-sm max-w-none text-surface-800">
					{@html renderedNote}
				</div>
				{#if attachedFiles.length > 0}
					<div class="mt-2 flex flex-wrap gap-2">
						{#each attachedFiles as file (file.name)}
							<a
								href="/file/view?name={encodeURIComponent(file.name)}"
								class="inline-flex items-center gap-1.5 rounded-base border border-surface-200 bg-surface-50 px-2.5 py-1 text-xs text-primary-600 transition-colors hover:bg-surface-100 hover:text-primary-800"
								title={file.name}
							>
								<span class="max-w-37.5 truncate">{displayFileName(file.name)}</span>
							</a>
						{/each}
					</div>
				{/if}
			</div>

			{#if effectivePermissions['note.update'] || effectivePermissions['note.delete']}
				{#if effectivePermissions['note.delete']}
					<form
						bind:this={deleteForm}
						method="POST"
						action="?/deleteNote"
						class="hidden"
						use:enhance={() => {
							return async ({ result }) => {
								if (result.type === 'success') {
									toastSuccess('Note deleted');
									await invalidateAll();
								} else if (result.type === 'failure') {
									toastError(
										'Error',
										(result.data as Record<string, string>)?.error || 'Delete failed'
									);
								} else if (result.type === 'error') {
									toastError('Something went wrong');
								}
							};
						}}
					>
						<input type="hidden" name="id" value={note.id} />
						<button type="submit" class="hidden" tabindex="-1">Delete note</button>
					</form>
				{/if}
				<div class="relative">
					<Menu
						onSelect={(details) => selectNoteAction(details.value)}
						positioning={{ placement: 'bottom-end' }}
					>
						<Menu.Trigger>
							{#snippet element(attributes)}
								<button
									{...attributes}
									class="btn hover:bg-surface-200-800"
									title="Note actions"
									aria-label="Note actions"
								>
									⋮
								</button>
							{/snippet}
						</Menu.Trigger>
						<Menu.Positioner>
							<Menu.Content
								class="z-50 min-w-32 card border border-surface-200 bg-white py-1 shadow-lg outline-none"
							>
								{#if effectivePermissions['note.update']}
									<Menu.Item
										value="edit"
										class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm hover:bg-surface-100"
									>
										<Pencil class="h-4 w-4 shrink-0" aria-hidden="true" />
										<span>Edit</span>
									</Menu.Item>
								{/if}
								{#if effectivePermissions['note.delete']}
									<Menu.Item
										value="delete"
										class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm text-red-600 hover:bg-surface-100"
									>
										<Trash2 class="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
										<span>Delete</span>
									</Menu.Item>
								{/if}
							</Menu.Content>
						</Menu.Positioner>
					</Menu>
				</div>
			{/if}
		</div>
	{/if}
</div>
