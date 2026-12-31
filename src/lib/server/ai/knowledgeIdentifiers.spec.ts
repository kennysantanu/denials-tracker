import { describe, expect, it } from 'vitest';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import {
	MAX_CONTEXT_SNAPSHOTS,
	MAX_EXAMINED_MESSAGES,
	MAX_TOOL_RESULT_BYTES,
	TurnKnowledgeIdentifierTracker
} from './knowledgeIdentifiers';

describe('TurnKnowledgeIdentifierTracker', () => {
	it('collects structured identifiers from current page context and blocks matches without leaking values', () => {
		const tracker = new TurnKnowledgeIdentifierTracker();
		tracker.collectFromPageContext({
			patientId: 42,
			pageData: {
				route: '/record/42',
				patient: {
					id: 42,
					first_name: 'Elena',
					last_name: "O'Connor",
					date_of_birth: '1984-07-09',
					note: 'Free text note mentioning Unrelated Name should be ignored'
				},
				denials: [{ id: 197, patient_id: 42 }]
			}
		});

		// Operational draft with CO-197 (same short digits as denial ID 197) is allowed.
		expect(
			tracker.checkDraft({
				title: 'Aetna Prior Auth Denials',
				body_markdown: 'Submit appeals for CO-197 within 180 days using CMS-1500.',
				tags: ['aetna', 'appeals']
			})
		).toEqual({ ok: true });

		// Name match (forward and reversed) is rejected without echoing the patient name.
		const nameResult = tracker.checkDraft({
			title: 'Operational SOP',
			body_markdown: "Follow up on O'Connor, Elena appeal checklist.",
			tags: []
		});
		expect(nameResult.ok).toBe(false);
		if (!nameResult.ok && nameResult.code === 'turn_identifier_match') {
			expect(nameResult.fields).toEqual([
				{ field: 'body_markdown', code: 'turn_patient_name' }
			]);
			expect(JSON.stringify(nameResult)).not.toContain('Elena');
			expect(JSON.stringify(nameResult)).not.toContain("O'Connor");
		}

		// DOB variant match (M/D/YYYY and written month).
		const dobSlash = tracker.checkDraft({
			title: 'Policy',
			body_markdown: 'Born 7/9/1984.',
			tags: []
		});
		expect(dobSlash).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_dob' }]
		});

		const dobWords = tracker.checkDraft({
			title: 'Policy',
			body_markdown: 'Verify July 9, 1984 before submitting.',
			tags: []
		});
		expect(dobWords).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_dob' }]
		});

		// Short numeric patient/denial IDs match in identifying contexts and Markdown destinations.
		const shortIdContext = tracker.checkDraft({
			title: 'Policy',
			body_markdown: 'See denial #197 for the template.',
			tags: []
		});
		expect(shortIdContext).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_denial_id' }]
		});

		const destMatch = tracker.checkDraft({
			title: 'Policy',
			body_markdown: 'See [reference](https://clinic.local/record/42?tab=notes).',
			tags: []
		});
		expect(destMatch).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_patient_id' }]
		});

		// Free-form patient note text was ignored.
		expect(
			tracker.checkDraft({
				title: 'Policy',
				body_markdown: 'Unrelated Name workflow guide.',
				tags: []
			})
		).toEqual({ ok: true });
	});

	it('collects identifiers from paired search_patients and search_denials messages and ignores unpaired or unrelated tools', () => {
		const tracker = new TurnKnowledgeIdentifierTracker();
		const messages: ChatCompletionMessageParam[] = [
			{ role: 'user', content: 'Look up patient 887766 and denial 554433' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_pat',
						type: 'function',
						function: { name: 'search_patients', arguments: '{"name":"Ignored Arg"}' }
					},
					{
						id: 'call_den_list',
						type: 'function',
						function: { name: 'search_denials', arguments: '{"patient_id":887766}' }
					},
					{
						id: 'call_kb',
						type: 'function',
						function: { name: 'search_knowledge', arguments: '{"query":"appeals"}' }
					}
				]
			},
			{
				role: 'tool',
				tool_call_id: 'call_pat',
				content: JSON.stringify({
					patients: [
						{
							patient_id: 887766,
							name: 'Marcus Vance',
							date_of_birth: '1975-11-22',
							is_active: true
						}
					],
					count: 1
				})
			},
			{
				role: 'tool',
				tool_call_id: 'call_den_list',
				content: JSON.stringify({
					denials: [
						{
							denial_id: 554433,
							patient_id: 887766,
							patient: 'Clara Bell',
							is_closed: false
						}
					],
					count: 1,
					has_more: false
				})
			},
			{
				role: 'tool',
				tool_call_id: 'call_kb',
				content: JSON.stringify({
					sections: [{ title: 'Fake Patient', content: 'Arthur Pendelton 1999-01-01' }]
				})
			},
			// Unpaired tool result must be ignored.
			{
				role: 'tool',
				tool_call_id: 'call_unpaired',
				content: JSON.stringify({
					patients: [{ patient_id: 999111, name: 'Ghost Patient', date_of_birth: '1990-02-03' }]
				})
			},
			// Second exchange with search_denials detail shape.
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_den_detail',
						type: 'function',
						function: { name: 'search_denials', arguments: '{"denial_id":665544}' }
					}
				]
			},
			{
				role: 'tool',
				tool_call_id: 'call_den_detail',
				content: JSON.stringify({
					available: true,
					denial: { id: 665544, patient_id: 776655 },
					patient: { patient_id: 776655, name: 'Nora Lin', date_of_birth: '1991-03-14' },
					notes: [{ note: 'Private Note Person should not be collected' }]
				})
			}
		];

		tracker.collectFromSubmittedMessages(messages);

		// Long (6+ digit) IDs match even standalone.
		expect(
			tracker.checkDraft({
				title: 'Workflow 887766',
				body_markdown: 'General steps.',
				tags: []
			})
		).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'title', code: 'turn_patient_id' }]
		});

		expect(
			tracker.checkDraft({
				title: 'Workflow',
				body_markdown: 'Reference 665544 in steps.',
				tags: []
			})
		).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_denial_id' }]
		});

		// Names from both list and detail shapes match, including in tags and encoded links.
		expect(
			tracker.checkDraft({
				title: 'Workflow',
				body_markdown: 'Steps for [guide](https://example.test/Clara%20Bell).',
				tags: []
			})
		).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_patient_name' }]
		});

		expect(
			tracker.checkDraft({
				title: 'Workflow',
				body_markdown: 'Steps.',
				tags: ['nora-lin']
			})
		).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'tags', code: 'turn_patient_name' }]
		});

		// Unpaired tool, unrelated KB tool, tool args, and note bodies were ignored.
		expect(
			tracker.checkDraft({
				title: 'Workflow',
				body_markdown: 'Ghost Patient Arthur Pendelton Private Note Person Ignored Arg.',
				tags: []
			})
		).toEqual({ ok: true });
	});

	it('collects identifiers from earlier turns contextSnapshots even with no tool calls', () => {
		const tracker = new TurnKnowledgeIdentifierTracker();
		tracker.collectFromContextSnapshots([
			{
				patientId: 123456,
				pageData: {
					patient: {
						id: 123456,
						first_name: 'Sonia',
						last_name: 'Patel',
						date_of_birth: '1988-05-19'
					}
				}
			}
		]);

		expect(
			tracker.checkDraft({
				title: 'Payer SOP',
				body_markdown: 'Example for Sonia Patel.',
				tags: []
			})
		).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_patient_name' }]
		});
	});

	it('collects identifiers from live tool results before truncation', () => {
		const tracker = new TurnKnowledgeIdentifierTracker();
		tracker.collectFromLiveToolResult('search_patients', {
			patients: [
				{
					patient_id: 234567,
					name: 'Devon Brooks',
					date_of_birth: '1979-12-01',
					is_active: true
				}
			]
		});

		expect(
			tracker.checkDraft({
				title: 'Appeals Guide',
				body_markdown: 'Use 12/01/1979 as sample date.',
				tags: []
			})
		).toMatchObject({
			ok: false,
			code: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_dob' }]
		});
	});

	it('fails safely when a recognized historical tool result was truncated or bounds are exceeded', () => {
		const truncatedTracker = new TurnKnowledgeIdentifierTracker();
		truncatedTracker.collectFromSubmittedMessages([
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'c1', type: 'function', function: { name: 'search_patients', arguments: '{}' } }
				]
			},
			{
				role: 'tool',
				tool_call_id: 'c1',
				content: '{"patients":[{"patient_id":1,"name":"Jane…[truncated]'
			}
		]);
		expect(truncatedTracker.incompleteInspection).toBe(true);
		expect(
			truncatedTracker.checkDraft({
				title: 'Clean Operational Guide',
				body_markdown: 'No PHI here at all.',
				tags: []
			})
		).toMatchObject({
			ok: false,
			code: 'phi_inspection_incomplete'
		});

		const tooManyMessages = new TurnKnowledgeIdentifierTracker();
		const bigMessages: ChatCompletionMessageParam[] = Array.from(
			{ length: MAX_EXAMINED_MESSAGES + 1 },
			(_, idx) => ({ role: 'user', content: `msg ${idx}` })
		);
		tooManyMessages.collectFromSubmittedMessages(bigMessages);
		expect(tooManyMessages.incompleteInspection).toBe(true);

		const oversizedResult = new TurnKnowledgeIdentifierTracker();
		oversizedResult.collectFromSubmittedMessages([
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'c2', type: 'function', function: { name: 'search_denials', arguments: '{}' } }
				]
			},
			{
				role: 'tool',
				tool_call_id: 'c2',
				content: 'x'.repeat(MAX_TOOL_RESULT_BYTES + 10)
			}
		]);
		expect(oversizedResult.incompleteInspection).toBe(true);

		const tooManySnapshots = new TurnKnowledgeIdentifierTracker();
		tooManySnapshots.collectFromContextSnapshots(
			Array.from({ length: MAX_CONTEXT_SNAPSHOTS + 1 }, () => ({ patientId: 1 }))
		);
		expect(tooManySnapshots.incompleteInspection).toBe(true);
	});

	it('marks inspection incomplete when a recognized patient/denial tool result has an unrecognized shape or snapshots were client-truncated', () => {
		// Mis-paired KB write receipt under a search_patients call_id must fail safe.
		const mispairedPatient = new TurnKnowledgeIdentifierTracker();
		mispairedPatient.collectFromSubmittedMessages([
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'call_0', type: 'function', function: { name: 'search_patients', arguments: '{}' } }
				]
			},
			{
				role: 'tool',
				tool_call_id: 'call_0',
				content: JSON.stringify({
					status: 'committed',
					operation: 'create',
					page_id: 'p-1',
					path: '/knowledge/aetna-appeals'
				})
			}
		]);
		expect(mispairedPatient.incompleteInspection).toBe(true);
		expect(
			mispairedPatient.checkDraft({
				title: 'Clean Guide',
				body_markdown: 'Operational text.',
				tags: []
			})
		).toMatchObject({ ok: false, code: 'phi_inspection_incomplete' });

		// Mis-paired KB error receipt (has status + error) must also fail safe, not be treated as neutral tool error.
		const mispairedKbErr = new TurnKnowledgeIdentifierTracker();
		mispairedKbErr.collectFromSubmittedMessages([
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'call_1', type: 'function', function: { name: 'search_patients', arguments: '{}' } }
				]
			},
			{
				role: 'tool',
				tool_call_id: 'call_1',
				content: JSON.stringify({
					status: 'error',
					error: 'phi_lint_failed',
					message: 'Blocked'
				})
			}
		]);
		expect(mispairedKbErr.incompleteInspection).toBe(true);

		// Unrecognized search_denials shape fails safe.
		const unrecognizedDenials = new TurnKnowledgeIdentifierTracker();
		unrecognizedDenials.collectFromSubmittedMessages([
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'call_2', type: 'function', function: { name: 'search_denials', arguments: '{}' } }
				]
			},
			{
				role: 'tool',
				tool_call_id: 'call_2',
				content: JSON.stringify({ mode: 'exact_read', available: true, page: { title: 'SOP' } })
			}
		]);
		expect(unrecognizedDenials.incompleteInspection).toBe(true);

		// Legitimate neutral toolError on search_patients does NOT mark incomplete.
		const neutralErr = new TurnKnowledgeIdentifierTracker();
		neutralErr.collectFromSubmittedMessages([
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'call_3', type: 'function', function: { name: 'search_patients', arguments: '{}' } }
				]
			},
			{
				role: 'tool',
				tool_call_id: 'call_3',
				content: JSON.stringify({ error: 'Not authorized to use this tool.' })
			}
		]);
		expect(neutralErr.incompleteInspection).toBe(false);

		// Client-side contextSnapshots truncation flag marks inspection incomplete.
		const truncatedSnapshots = new TurnKnowledgeIdentifierTracker();
		truncatedSnapshots.collectFromContextSnapshots([{ patientId: 10 }], { truncated: true });
		expect(truncatedSnapshots.incompleteInspection).toBe(true);
		expect(
			truncatedSnapshots.checkDraft({
				title: 'Clean Guide',
				body_markdown: 'Operational text.',
				tags: []
			})
		).toMatchObject({ ok: false, code: 'phi_inspection_incomplete' });
	});
});
