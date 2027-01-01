export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
	graphql_public: {
		Tables: {
			[_ in never]: never;
		};
		Views: {
			[_ in never]: never;
		};
		Functions: {
			graphql: {
				Args: {
					operationName?: string;
					query?: string;
					variables?: Json;
					extensions?: Json;
				};
				Returns: Json;
			};
		};
		Enums: {
			[_ in never]: never;
		};
		CompositeTypes: {
			[_ in never]: never;
		};
	};
	pgbouncer: {
		Tables: {
			[_ in never]: never;
		};
		Views: {
			[_ in never]: never;
		};
		Functions: {
			get_auth: {
				Args: { p_usename: string };
				Returns: {
					username: string;
					password: string;
				}[];
			};
		};
		Enums: {
			[_ in never]: never;
		};
		CompositeTypes: {
			[_ in never]: never;
		};
	};
	public: {
		Tables: {
			ai_interactions: {
				Row: {
					created_at: string;
					denial_id: number | null;
					duration_ms: number | null;
					id: number;
					interaction_type: string;
					model_used: string | null;
					prompt_summary: string | null;
					response_summary: string | null;
					tokens_used: number | null;
					tool_name: string | null;
					user_id: string | null;
				};
				Insert: {
					created_at?: string;
					denial_id?: number | null;
					duration_ms?: number | null;
					id?: number;
					interaction_type: string;
					model_used?: string | null;
					prompt_summary?: string | null;
					response_summary?: string | null;
					tokens_used?: number | null;
					tool_name?: string | null;
					user_id?: string | null;
				};
				Update: {
					created_at?: string;
					denial_id?: number | null;
					duration_ms?: number | null;
					id?: number;
					interaction_type?: string;
					model_used?: string | null;
					prompt_summary?: string | null;
					response_summary?: string | null;
					tokens_used?: number | null;
					tool_name?: string | null;
					user_id?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'ai_interactions_denial_id_fkey';
						columns: ['denial_id'];
						referencedRelation: 'denials';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'ai_interactions_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			app_events: {
				Row: {
					actor_ref: string | null;
					actor_role_ids: number[];
					actor_user_id: string | null;
					count: number | null;
					created_at: string;
					duration_ms: number | null;
					event_name: string;
					feature_area: string;
					id: number;
					ip_address: unknown | null;
					metadata: Json;
					outcome: string;
					permission_key: string | null;
					permission_source: string;
					request_id: string | null;
					resource_id: string | null;
					resource_type: string | null;
					session_id: string | null;
					subject_denial_id: number | null;
					subject_patient_id: number | null;
				};
				Insert: {
					actor_ref?: string | null;
					actor_role_ids?: number[];
					actor_user_id?: string | null;
					count?: number | null;
					created_at?: string;
					duration_ms?: number | null;
					event_name: string;
					feature_area: string;
					id?: number;
					ip_address?: unknown | null;
					metadata?: Json;
					outcome: string;
					permission_key?: string | null;
					permission_source?: string;
					request_id?: string | null;
					resource_id?: string | null;
					resource_type?: string | null;
					session_id?: string | null;
					subject_denial_id?: number | null;
					subject_patient_id?: number | null;
				};
				Update: {
					actor_ref?: string | null;
					actor_role_ids?: number[];
					actor_user_id?: string | null;
					count?: number | null;
					created_at?: string;
					duration_ms?: number | null;
					event_name?: string;
					feature_area?: string;
					id?: number;
					ip_address?: unknown | null;
					metadata?: Json;
					outcome?: string;
					permission_key?: string | null;
					permission_source?: string;
					request_id?: string | null;
					resource_id?: string | null;
					resource_type?: string | null;
					session_id?: string | null;
					subject_denial_id?: number | null;
					subject_patient_id?: number | null;
				};
				Relationships: [
					{
						foreignKeyName: 'app_events_actor_user_id_fkey';
						columns: ['actor_user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'app_events_permission_key_fkey';
						columns: ['permission_key'];
						referencedRelation: 'permission_catalog';
						referencedColumns: ['key'];
					},
					{
						foreignKeyName: 'app_events_subject_denial_id_fkey';
						columns: ['subject_denial_id'];
						referencedRelation: 'denials';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'app_events_subject_patient_id_fkey';
						columns: ['subject_patient_id'];
						referencedRelation: 'patients';
						referencedColumns: ['id'];
					}
				];
			};
			audit_log: {
				Row: {
					action: string;
					actor_ref: string | null;
					created_at: string;
					details: Json | null;
					id: number;
					ip_address: unknown | null;
					request_id: string | null;
					resource_id: string | null;
					resource_type: string;
					user_agent: string | null;
					user_id: string | null;
				};
				Insert: {
					action: string;
					actor_ref?: string | null;
					created_at?: string;
					details?: Json | null;
					id?: number;
					ip_address?: unknown | null;
					request_id?: string | null;
					resource_id?: string | null;
					resource_type: string;
					user_agent?: string | null;
					user_id?: string | null;
				};
				Update: {
					action?: string;
					actor_ref?: string | null;
					created_at?: string;
					details?: Json | null;
					id?: number;
					ip_address?: unknown | null;
					request_id?: string | null;
					resource_id?: string | null;
					resource_type?: string;
					user_agent?: string | null;
					user_id?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'audit_log_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			authorizations: {
				Row: {
					auth_number: string | null;
					created_at: string;
					deleted_at: string | null;
					end_date: string | null;
					facility_id: number;
					id: number;
					insurance_id: number;
					is_closed: boolean;
					member_id: string | null;
					notes: string | null;
					patient_id: number;
					qty: number | null;
					renew_on: string | null;
					renewal_received_at: string | null;
					renewal_requested_at: string | null;
					request_method: string | null;
					start_date: string | null;
					updated_at: string;
				};
				Insert: {
					auth_number?: string | null;
					created_at?: string;
					deleted_at?: string | null;
					end_date?: string | null;
					facility_id: number;
					id?: number;
					insurance_id: number;
					is_closed?: boolean;
					member_id?: string | null;
					notes?: string | null;
					patient_id: number;
					qty?: number | null;
					renew_on?: string | null;
					renewal_received_at?: string | null;
					renewal_requested_at?: string | null;
					request_method?: string | null;
					start_date?: string | null;
					updated_at?: string;
				};
				Update: {
					auth_number?: string | null;
					created_at?: string;
					deleted_at?: string | null;
					end_date?: string | null;
					facility_id?: number;
					id?: number;
					insurance_id?: number;
					is_closed?: boolean;
					member_id?: string | null;
					notes?: string | null;
					patient_id?: number;
					qty?: number | null;
					renew_on?: string | null;
					renewal_received_at?: string | null;
					renewal_requested_at?: string | null;
					request_method?: string | null;
					start_date?: string | null;
					updated_at?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'authorizations_facility_id_fkey';
						columns: ['facility_id'];
						referencedRelation: 'facilities';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'authorizations_insurance_id_fkey';
						columns: ['insurance_id'];
						referencedRelation: 'insurances';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'authorizations_patient_id_fkey';
						columns: ['patient_id'];
						referencedRelation: 'patients';
						referencedColumns: ['id'];
					}
				];
			};
			backup_runs: {
				Row: {
					archive_name: string | null;
					bytes: number | null;
					error: string | null;
					finished_at: string | null;
					id: number;
					started_at: string;
					status: string;
				};
				Insert: {
					archive_name?: string | null;
					bytes?: number | null;
					error?: string | null;
					finished_at?: string | null;
					id?: number;
					started_at: string;
					status: string;
				};
				Update: {
					archive_name?: string | null;
					bytes?: number | null;
					error?: string | null;
					finished_at?: string | null;
					id?: number;
					started_at?: string;
					status?: string;
				};
				Relationships: [];
			};
			chat_threads: {
				Row: {
					archived_at: string | null;
					created_at: string;
					id: string;
					last_message_at: string;
					title: string;
					user_id: string;
				};
				Insert: {
					archived_at?: string | null;
					created_at?: string;
					id?: string;
					last_message_at?: string;
					title?: string;
					user_id: string;
				};
				Update: {
					archived_at?: string | null;
					created_at?: string;
					id?: string;
					last_message_at?: string;
					title?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'chat_threads_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			conversations: {
				Row: {
					client_message_id: string | null;
					content: string;
					context_snapshot: Json | null;
					created_at: string;
					deleted_at: string | null;
					id: number;
					role: string;
					session_id: string;
					thread_id: string | null;
					tool_args: Json | null;
					tool_call_id: string | null;
					tool_calls: Json | null;
					tool_max_rounds: number | null;
					tool_name: string | null;
					tool_round: number | null;
					tool_result: Json | null;
					user_id: string;
				};
				Insert: {
					client_message_id?: string | null;
					content: string;
					context_snapshot?: Json | null;
					created_at?: string;
					deleted_at?: string | null;
					id?: number;
					role: string;
					session_id: string;
					thread_id?: string | null;
					tool_args?: Json | null;
					tool_call_id?: string | null;
					tool_calls?: Json | null;
					tool_max_rounds?: number | null;
					tool_name?: string | null;
					tool_round?: number | null;
					tool_result?: Json | null;
					user_id: string;
				};
				Update: {
					client_message_id?: string | null;
					content?: string;
					context_snapshot?: Json | null;
					created_at?: string;
					deleted_at?: string | null;
					id?: number;
					role?: string;
					session_id?: string;
					thread_id?: string | null;
					tool_args?: Json | null;
					tool_call_id?: string | null;
					tool_calls?: Json | null;
					tool_max_rounds?: number | null;
					tool_name?: string | null;
					tool_round?: number | null;
					tool_result?: Json | null;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'conversations_thread_id_fkey';
						columns: ['thread_id'];
						referencedRelation: 'chat_threads';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'conversations_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			denials: {
				Row: {
					billed_amount: number | null;
					created_at: string;
					follow_up_date: string | null;
					id: number;
					is_closed: boolean;
					paid_amount: number | null;
					patient_id: number;
					service_end_date: string | null;
					service_start_date: string;
					updated_at: string | null;
				};
				Insert: {
					billed_amount?: number | null;
					created_at?: string;
					follow_up_date?: string | null;
					id?: number;
					is_closed?: boolean;
					paid_amount?: number | null;
					patient_id: number;
					service_end_date?: string | null;
					service_start_date: string;
					updated_at?: string | null;
				};
				Update: {
					billed_amount?: number | null;
					created_at?: string;
					follow_up_date?: string | null;
					id?: number;
					is_closed?: boolean;
					paid_amount?: number | null;
					patient_id?: number;
					service_end_date?: string | null;
					service_start_date?: string;
					updated_at?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'public_denials_patient_id_fkey';
						columns: ['patient_id'];
						referencedRelation: 'patients';
						referencedColumns: ['id'];
					}
				];
			};
			denials_insurances: {
				Row: {
					created_at: string;
					denial_id: number;
					insurance_id: number;
				};
				Insert: {
					created_at?: string;
					denial_id: number;
					insurance_id: number;
				};
				Update: {
					created_at?: string;
					denial_id?: number;
					insurance_id?: number;
				};
				Relationships: [
					{
						foreignKeyName: 'denials_insurances_denial_id_fkey';
						columns: ['denial_id'];
						referencedRelation: 'denials';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'denials_insurances_insurance_id_fkey';
						columns: ['insurance_id'];
						referencedRelation: 'insurances';
						referencedColumns: ['id'];
					}
				];
			};
			denials_labels: {
				Row: {
					created_at: string;
					denial_id: number;
					label_id: number;
				};
				Insert: {
					created_at?: string;
					denial_id: number;
					label_id: number;
				};
				Update: {
					created_at?: string;
					denial_id?: number;
					label_id?: number;
				};
				Relationships: [
					{
						foreignKeyName: 'public_denials_labels_denial_id_fkey';
						columns: ['denial_id'];
						referencedRelation: 'denials';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'public_denials_labels_label_id_fkey';
						columns: ['label_id'];
						referencedRelation: 'labels';
						referencedColumns: ['id'];
					}
				];
			};
			facilities: {
				Row: {
					created_at: string;
					id: number;
					name: string;
					updated_at: string;
				};
				Insert: {
					created_at?: string;
					id?: number;
					name: string;
					updated_at?: string;
				};
				Update: {
					created_at?: string;
					id?: number;
					name?: string;
					updated_at?: string;
				};
				Relationships: [];
			};
			files: {
				Row: {
					created_at: string;
					metadata: Json | null;
					mimetype: string | null;
					name: string;
					size: number | null;
				};
				Insert: {
					created_at?: string;
					metadata?: Json | null;
					mimetype?: string | null;
					name: string;
					size?: number | null;
				};
				Update: {
					created_at?: string;
					metadata?: Json | null;
					mimetype?: string | null;
					name?: string;
					size?: number | null;
				};
				Relationships: [];
			};
			insurances: {
				Row: {
					created_at: string;
					id: number;
					name: string;
					note: string | null;
				};
				Insert: {
					created_at?: string;
					id?: number;
					name: string;
					note?: string | null;
				};
				Update: {
					created_at?: string;
					id?: number;
					name?: string;
					note?: string | null;
				};
				Relationships: [];
			};
			knowledge_aliases: {
				Row: {
					created_at: string;
					is_current: boolean;
					key: string;
					kind: string;
					page_id: string;
				};
				Insert: {
					created_at?: string;
					is_current?: boolean;
					key: string;
					kind: string;
					page_id: string;
				};
				Update: {
					created_at?: string;
					is_current?: boolean;
					key?: string;
					kind?: string;
					page_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'knowledge_aliases_page_id_fkey';
						columns: ['page_id'];
						referencedRelation: 'knowledge_pages';
						referencedColumns: ['id'];
					}
				];
			};
			knowledge_import_sources: {
				Row: {
					imported_at: string;
					page_id: string;
					source_key: string;
					source_sha256: string;
					source_updated_on: string | null;
				};
				Insert: {
					imported_at?: string;
					page_id: string;
					source_key: string;
					source_sha256: string;
					source_updated_on?: string | null;
				};
				Update: {
					imported_at?: string;
					page_id?: string;
					source_key?: string;
					source_sha256?: string;
					source_updated_on?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'knowledge_import_sources_page_id_fkey';
						columns: ['page_id'];
						referencedRelation: 'knowledge_pages';
						referencedColumns: ['id'];
					}
				];
			};
			knowledge_pages: {
				Row: {
					body_markdown: string;
					created_at: string;
					created_by: string;
					deleted_at: string | null;
					deleted_by: string | null;
					id: string;
					slug: string;
					tags: string[];
					title: string;
					title_key: string;
					updated_at: string;
					updated_by: string;
				};
				Insert: {
					body_markdown: string;
					created_at?: string;
					created_by: string;
					deleted_at?: string | null;
					deleted_by?: string | null;
					id?: string;
					slug: string;
					tags?: string[];
					title: string;
					title_key: string;
					updated_at?: string;
					updated_by: string;
				};
				Update: {
					body_markdown?: string;
					created_at?: string;
					created_by?: string;
					deleted_at?: string | null;
					deleted_by?: string | null;
					id?: string;
					slug?: string;
					tags?: string[];
					title?: string;
					title_key?: string;
					updated_at?: string;
					updated_by?: string;
				};
				Relationships: [];
			};
			knowledge_revisions: {
				Row: {
					actor_ref: string;
					body_markdown: string;
					id: string;
					is_deleted: boolean;
					operation: string;
					operation_id: string;
					page_id: string;
					recorded_at: string;
					request_id: string;
					restored_from_revision_id: string | null;
					revision_no: number;
					section_manifest: Json;
					slug: string;
					source: string;
					tags: string[];
					title: string;
				};
				Insert: {
					actor_ref: string;
					body_markdown: string;
					id?: string;
					is_deleted: boolean;
					operation: string;
					operation_id: string;
					page_id: string;
					recorded_at: string;
					request_id: string;
					restored_from_revision_id?: string | null;
					revision_no: number;
					section_manifest: Json;
					slug: string;
					source: string;
					tags?: string[];
					title: string;
				};
				Update: {
					actor_ref?: string;
					body_markdown?: string;
					id?: string;
					is_deleted?: boolean;
					operation?: string;
					operation_id?: string;
					page_id?: string;
					recorded_at?: string;
					request_id?: string;
					restored_from_revision_id?: string | null;
					revision_no?: number;
					section_manifest?: Json;
					slug?: string;
					source?: string;
					tags?: string[];
					title?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'knowledge_revisions_page_id_fkey';
						columns: ['page_id'];
						referencedRelation: 'knowledge_pages';
						referencedColumns: ['id'];
					}
				];
			};
			knowledge_sections: {
				Row: {
					body_search_text: string;
					content_markdown: string;
					heading: string | null;
					heading_search_text: string;
					id: string;
					knowledge_excerpt_source: string | null;
					ordinal: number;
					page_id: string;
					search_english: unknown;
					search_simple: unknown;
					tag_search_text: string;
					title_search_text: string;
				};
				Insert: {
					body_search_text: string;
					content_markdown: string;
					heading?: string | null;
					heading_search_text: string;
					id?: string;
					ordinal: number;
					page_id: string;
					tag_search_text: string;
					title_search_text: string;
				};
				Update: {
					body_search_text?: string;
					content_markdown?: string;
					heading?: string | null;
					heading_search_text?: string;
					id?: string;
					ordinal?: number;
					page_id?: string;
					tag_search_text?: string;
					title_search_text?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'knowledge_sections_page_id_fkey';
						columns: ['page_id'];
						referencedRelation: 'knowledge_pages';
						referencedColumns: ['id'];
					}
				];
			};
			labels: {
				Row: {
					bg_color: string;
					created_at: string;
					id: number;
					label_name: string;
					order: number | null;
					txt_color: string;
				};
				Insert: {
					bg_color: string;
					created_at?: string;
					id?: number;
					label_name: string;
					order?: number | null;
					txt_color: string;
				};
				Update: {
					bg_color?: string;
					created_at?: string;
					id?: number;
					label_name?: string;
					order?: number | null;
					txt_color?: string;
				};
				Relationships: [];
			};
			notes: {
				Row: {
					created_at: string;
					created_by: string | null;
					denial_id: number;
					id: number;
					modified_at: string | null;
					modified_by: string | null;
					note: string;
					updated_at: string | null;
				};
				Insert: {
					created_at?: string;
					created_by?: string | null;
					denial_id: number;
					id?: number;
					modified_at?: string | null;
					modified_by?: string | null;
					note: string;
					updated_at?: string | null;
				};
				Update: {
					created_at?: string;
					created_by?: string | null;
					denial_id?: number;
					id?: number;
					modified_at?: string | null;
					modified_by?: string | null;
					note?: string;
					updated_at?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'public_notes_created_by_fkey';
						columns: ['created_by'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'public_notes_denial_id_fkey';
						columns: ['denial_id'];
						referencedRelation: 'denials';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'public_notes_modified_by_fkey';
						columns: ['modified_by'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			notes_files: {
				Row: {
					created_at: string;
					file_name: string;
					note_id: number;
				};
				Insert: {
					created_at?: string;
					file_name: string;
					note_id: number;
				};
				Update: {
					created_at?: string;
					file_name?: string;
					note_id?: number;
				};
				Relationships: [
					{
						foreignKeyName: 'notes_files_file_name_fkey';
						columns: ['file_name'];
						referencedRelation: 'files';
						referencedColumns: ['name'];
					},
					{
						foreignKeyName: 'notes_files_note_id_fkey';
						columns: ['note_id'];
						referencedRelation: 'notes';
						referencedColumns: ['id'];
					}
				];
			};
			patients: {
				Row: {
					created_at: string;
					date_of_birth: string;
					first_name: string;
					id: number;
					is_active: boolean;
					last_name: string;
					note: string | null;
					oa_pid: string | null;
					updated_at: string | null;
				};
				Insert: {
					created_at?: string;
					date_of_birth: string;
					first_name: string;
					id?: number;
					is_active?: boolean;
					last_name: string;
					note?: string | null;
					oa_pid?: string | null;
					updated_at?: string | null;
				};
				Update: {
					created_at?: string;
					date_of_birth?: string;
					first_name?: string;
					id?: number;
					is_active?: boolean;
					last_name?: string;
					note?: string | null;
					oa_pid?: string | null;
					updated_at?: string | null;
				};
				Relationships: [];
			};
			patients_files: {
				Row: {
					created_at: string;
					file_name: string;
					patient_id: number;
				};
				Insert: {
					created_at?: string;
					file_name: string;
					patient_id: number;
				};
				Update: {
					created_at?: string;
					file_name?: string;
					patient_id?: number;
				};
				Relationships: [
					{
						foreignKeyName: 'patients_files_file_name_fkey';
						columns: ['file_name'];
						referencedRelation: 'files';
						referencedColumns: ['name'];
					},
					{
						foreignKeyName: 'patients_files_patient_id_fkey';
						columns: ['patient_id'];
						referencedRelation: 'patients';
						referencedColumns: ['id'];
					}
				];
			};
			permission_catalog: {
				Row: {
					category: string;
					deprecated_at: string | null;
					description: string;
					introduced_at: string;
					is_active: boolean;
					is_kpi_relevant: boolean;
					key: string;
					legacy_keys: string[];
					risk_level: string;
				};
				Insert: {
					category: string;
					deprecated_at?: string | null;
					description: string;
					introduced_at?: string;
					is_active?: boolean;
					is_kpi_relevant?: boolean;
					key: string;
					legacy_keys?: string[];
					risk_level?: string;
				};
				Update: {
					category?: string;
					deprecated_at?: string | null;
					description?: string;
					introduced_at?: string;
					is_active?: boolean;
					is_kpi_relevant?: boolean;
					key?: string;
					legacy_keys?: string[];
					risk_level?: string;
				};
				Relationships: [];
			};
			permission_compatibility_map: {
				Row: {
					direction: string;
					is_active: boolean;
					legacy_key: string;
					notes: string | null;
					permission_key: string;
				};
				Insert: {
					direction: string;
					is_active?: boolean;
					legacy_key: string;
					notes?: string | null;
					permission_key: string;
				};
				Update: {
					direction?: string;
					is_active?: boolean;
					legacy_key?: string;
					notes?: string | null;
					permission_key?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'permission_compatibility_map_permission_key_fkey';
						columns: ['permission_key'];
						referencedRelation: 'permission_catalog';
						referencedColumns: ['key'];
					}
				];
			};
			preference_users: {
				Row: {
					created_at: string;
					preference_id: number;
					user_id: string;
					user_value: string | null;
				};
				Insert: {
					created_at?: string;
					preference_id: number;
					user_id: string;
					user_value?: string | null;
				};
				Update: {
					created_at?: string;
					preference_id?: number;
					user_id?: string;
					user_value?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'preference_users_preference_id_fkey';
						columns: ['preference_id'];
						referencedRelation: 'preferences';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'preference_users_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			preferences: {
				Row: {
					created_at: string;
					data_type: string;
					id: number;
					name: string;
					value: string | null;
				};
				Insert: {
					created_at?: string;
					data_type: string;
					id?: number;
					name: string;
					value?: string | null;
				};
				Update: {
					created_at?: string;
					data_type?: string;
					id?: number;
					name?: string;
					value?: string | null;
				};
				Relationships: [];
			};
			role_permissions: {
				Row: {
					created_at: string;
					created_by: string | null;
					permission_key: string;
					role_id: number;
				};
				Insert: {
					created_at?: string;
					created_by?: string | null;
					permission_key: string;
					role_id: number;
				};
				Update: {
					created_at?: string;
					created_by?: string | null;
					permission_key?: string;
					role_id?: number;
				};
				Relationships: [
					{
						foreignKeyName: 'role_permissions_created_by_fkey';
						columns: ['created_by'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'role_permissions_permission_key_fkey';
						columns: ['permission_key'];
						referencedRelation: 'permission_catalog';
						referencedColumns: ['key'];
					},
					{
						foreignKeyName: 'role_permissions_role_id_fkey';
						columns: ['role_id'];
						referencedRelation: 'role_daily_kpis';
						referencedColumns: ['role_id'];
					},
					{
						foreignKeyName: 'role_permissions_role_id_fkey';
						columns: ['role_id'];
						referencedRelation: 'roles';
						referencedColumns: ['id'];
					}
				];
			};
			roles: {
				Row: {
					created_at: string;
					created_by: string | null;
					description: string | null;
					id: number;
					is_default: boolean;
					is_system: boolean;
					role_name: string;
					updated_at: string | null;
					updated_by: string | null;
				};
				Insert: {
					created_at?: string;
					created_by?: string | null;
					description?: string | null;
					id?: number;
					is_default?: boolean;
					is_system?: boolean;
					role_name: string;
					updated_at?: string | null;
					updated_by?: string | null;
				};
				Update: {
					created_at?: string;
					created_by?: string | null;
					description?: string | null;
					id?: number;
					is_default?: boolean;
					is_system?: boolean;
					role_name?: string;
					updated_at?: string | null;
					updated_by?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'roles_created_by_fkey';
						columns: ['created_by'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'roles_updated_by_fkey';
						columns: ['updated_by'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			roles_legacy_permissions_archive: {
				Row: {
					archived_at: string | null;
					legacy_permissions_json: Json | null;
					role_id: number | null;
					role_name: string | null;
				};
				Insert: {
					archived_at?: string | null;
					legacy_permissions_json?: Json | null;
					role_id?: number | null;
					role_name?: string | null;
				};
				Update: {
					archived_at?: string | null;
					legacy_permissions_json?: Json | null;
					role_id?: number | null;
					role_name?: string | null;
				};
				Relationships: [];
			};
			user_role_assignments: {
				Row: {
					assigned_at: string;
					assigned_by: string | null;
					id: number;
					reason: string | null;
					revoked_at: string | null;
					revoked_by: string | null;
					role_id: number;
					user_id: string;
				};
				Insert: {
					assigned_at?: string;
					assigned_by?: string | null;
					id?: number;
					reason?: string | null;
					revoked_at?: string | null;
					revoked_by?: string | null;
					role_id: number;
					user_id: string;
				};
				Update: {
					assigned_at?: string;
					assigned_by?: string | null;
					id?: number;
					reason?: string | null;
					revoked_at?: string | null;
					revoked_by?: string | null;
					role_id?: number;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'user_role_assignments_assigned_by_fkey';
						columns: ['assigned_by'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'user_role_assignments_revoked_by_fkey';
						columns: ['revoked_by'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'user_role_assignments_role_id_fkey';
						columns: ['role_id'];
						referencedRelation: 'role_daily_kpis';
						referencedColumns: ['role_id'];
					},
					{
						foreignKeyName: 'user_role_assignments_role_id_fkey';
						columns: ['role_id'];
						referencedRelation: 'roles';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'user_role_assignments_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
			users: {
				Row: {
					created_at: string;
					id: string;
					password_changed_at: string | null;
					username: string | null;
				};
				Insert: {
					created_at?: string;
					id?: string;
					password_changed_at?: string | null;
					username?: string | null;
				};
				Update: {
					created_at?: string;
					id?: string;
					password_changed_at?: string | null;
					username?: string | null;
				};
				Relationships: [];
			};
		};
		Views: {
			authorization_denials_daily: {
				Row: {
					day: string | null;
					denial_count: number | null;
					distinct_resources: number | null;
					last_denied_at: string | null;
					permission_key: string | null;
					user_id: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'app_events_actor_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'app_events_permission_key_fkey';
						columns: ['permission_key'];
						referencedRelation: 'permission_catalog';
						referencedColumns: ['key'];
					}
				];
			};
			permission_usage_daily: {
				Row: {
					day: string | null;
					distinct_actors: number | null;
					event_count: number | null;
					outcome: string | null;
					permission_key: string | null;
					permission_source: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'app_events_permission_key_fkey';
						columns: ['permission_key'];
						referencedRelation: 'permission_catalog';
						referencedColumns: ['key'];
					}
				];
			};
			role_daily_kpis: {
				Row: {
					active_users: number | null;
					ai_invocations: number | null;
					auth_denials: number | null;
					day: string | null;
					denials_worked: number | null;
					distinct_denials_touched: number | null;
					events_total: number | null;
					failures: number | null;
					files_uploaded: number | null;
					notes_created: number | null;
					role_id: number | null;
					role_name: string | null;
				};
				Relationships: [];
			};
			user_daily_kpis: {
				Row: {
					ai_invocations: number | null;
					auth_denials: number | null;
					day: string | null;
					denials_closed: number | null;
					denials_created: number | null;
					denials_deleted: number | null;
					denials_reopened: number | null;
					denials_updated: number | null;
					denials_worked: number | null;
					distinct_denials_touched: number | null;
					distinct_patients_touched: number | null;
					events_total: number | null;
					failures: number | null;
					files_deleted: number | null;
					files_uploaded: number | null;
					notes_created: number | null;
					notes_deleted: number | null;
					notes_updated: number | null;
					patients_created: number | null;
					patients_updated: number | null;
					user_id: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'app_events_actor_user_id_fkey';
						columns: ['user_id'];
						referencedRelation: 'users';
						referencedColumns: ['id'];
					}
				];
			};
		};
		Functions: {
			close_denial_as_paid: {
				Args: {
					p_denial_id: number;
					p_ip_address?: string;
					p_note?: string;
					p_paid_amount: number;
					p_patient_id: number;
					p_user_agent?: string;
				};
				Returns: Json;
			};
			create_authorization: {
				Args: {
					p_patient_id: number | null;
					p_new_patient: Json | null;
					p_fields: Json;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			create_facility: {
				Args: {
					p_name: string;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			create_knowledge_page: {
				Args: {
					p_actor_id: string;
					p_source: string;
					p_operation_id: string;
					p_request_id: string;
					p_title: string;
					p_title_key: string;
					p_slug_base: string;
					p_body_markdown: string;
					p_tags: string[];
					p_sections: Json;
					p_ip_address?: string | null;
					p_page_id?: string | null;
				};
				Returns: Json;
			};
			current_user_has_permission: {
				Args: { perm_key: string };
				Returns: boolean;
			};
			delete_authorization: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			delete_knowledge_page: {
				Args: {
					p_actor_id: string;
					p_source: string;
					p_operation_id: string;
					p_request_id: string;
					p_slug: string;
					p_expected_updated_at: string;
					p_ip_address?: string | null;
				};
				Returns: Json;
			};
			get_authorization_detail: {
				Args: {
					p_id: number;
					p_today: string;
				};
				Returns: Json | null;
			};
			get_knowledge_actor_usernames: {
				Args: {
					p_page_id: string;
					p_revision_ids?: string[];
				};
				Returns: Json;
			};
			get_knowledge_page_by_slug: {
				Args: {
					p_slug: string;
					p_include_deleted?: boolean;
				};
				Returns: Json | null;
			};
			import_knowledge_page: {
				Args: {
					p_actor_id: string;
					p_operation_id: string;
					p_request_id: string;
					p_source_key: string;
					p_source_sha256: string;
					p_source_updated_on: string | null;
					p_page_id: string;
					p_title: string;
					p_title_key: string;
					p_slug: string;
					p_body_markdown: string;
					p_tags: string[];
					p_sections: Json;
				};
				Returns: Json;
			};
			list_authorization_renewals: {
				Args: {
					p_month_start: string;
					p_next_month_start: string;
					p_facility_id?: number | null;
					p_insurance_id?: number | null;
					p_renewal_status?: string | null;
					p_today: string;
					p_include_earlier?: boolean;
					p_limit?: number;
					p_offset?: number;
					p_no_date_offset?: number;
				};
				Returns: Json;
			};
			list_knowledge_tags: {
				Args: {
					p_limit?: number;
				};
				Returns: {
					tag: string;
					page_count: number;
				}[];
			};
			print_authorization_renewals: {
				Args: {
					p_month_start: string;
					p_next_month_start: string;
					p_facility_id?: number | null;
					p_insurance_id?: number | null;
					p_renewal_status?: string | null;
					p_today: string;
					p_include_earlier?: boolean;
				};
				Returns: Json;
			};
			receive_authorization_renewal: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_fields: Json;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			rename_facility: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_name: string;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			replace_denial_labels: {
				Args: { p_denial_id: number; p_label_ids?: number[] };
				Returns: undefined;
			};
			replace_knowledge_page: {
				Args: {
					p_actor_id: string;
					p_source: string;
					p_operation_id: string;
					p_request_id: string;
					p_slug: string;
					p_expected_updated_at: string;
					p_title: string;
					p_title_key: string;
					p_slug_base: string;
					p_body_markdown: string;
					p_tags: string[];
					p_sections: Json;
					p_ip_address?: string | null;
				};
				Returns: Json;
			};
			replace_role_permissions: {
				Args: {
					p_role_id: number;
					p_keys: string[];
					p_actor_user_id?: string;
					p_operation?: string;
				};
				Returns: number;
			};
			request_authorization_renewal: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			reset_authorization_renewal_to_requested: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			resolve_knowledge_titles: {
				Args: {
					p_title_keys: string[];
				};
				Returns: {
					title_key: string;
					page_id: string;
					title: string;
					slug: string;
				}[];
			};
			restore_knowledge_revision: {
				Args: {
					p_actor_id: string;
					p_source: string;
					p_operation_id: string;
					p_request_id: string;
					p_page_id: string;
					p_revision_id: string;
					p_expected_updated_at: string;
					p_title_key: string;
					p_snapshot_title: string;
					p_snapshot_slug: string;
					p_snapshot_body_markdown: string;
					p_snapshot_tags: string[];
					p_sections: Json;
					p_ip_address?: string | null;
				};
				Returns: Json;
			};
			search_authorizations: {
				Args: {
					p_sort?: string | null;
					p_sort_dir?: string;
					p_search?: string | null;
					p_patient_id?: number | null;
					p_facility_id?: number | null;
					p_insurance_id?: number | null;
					p_closed?: string | null;
					p_status?: string | null;
					p_progress?: string | null;
					p_renew_from?: string | null;
					p_renew_before?: string | null;
					p_today: string;
					p_limit?: number;
					p_offset?: number;
				};
				Returns: Json;
			};
			search_knowledge_sections: {
				Args: {
					p_normalized_query: string;
					p_terms: string[];
					p_code_phrases?: string[];
					p_tag?: string | null;
					p_limit?: number;
				};
				Returns: {
					section_id: string;
					page_id: string;
					ordinal: number;
					title: string;
					title_key: string;
					slug: string;
					heading: string | null;
					content_markdown: string;
					tags: string[];
					updated_at: string;
					exact_title_match: boolean;
					exact_heading_match: boolean;
					code_phrase_match: boolean;
					matched_term_count: number;
					exact_term_count: number;
					rank_score: number;
				}[];
			};
			set_authorization_closed: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_closed: boolean;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			suggest_knowledge_tags: {
				Args: {
					p_prefix?: string;
					p_limit?: number;
				};
				Returns: {
					tag: string;
					page_count: number;
				}[];
			};
			suggest_knowledge_titles: {
				Args: {
					p_prefix?: string;
					p_limit?: number;
				};
				Returns: {
					page_id: string;
					title: string;
					slug: string;
				}[];
			};
			verify_knowledge_import_actor: {
				Args: {
					p_actor_id: string;
				};
				Returns: boolean;
			};
			undo_authorization_request: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			update_authorization: {
				Args: {
					p_id: number;
					p_expected_updated_at: string;
					p_fields: Json;
					p_ip_address?: string | null;
					p_user_agent?: string | null;
				};
				Returns: number;
			};
			write_event: {
				Args: {
					p_stream: string;
					p_actor_ref: string | null;
					p_request_id: string | null;
					p_ip: string | null;
					p_user_agent: string | null;
					p_payload: Json;
				};
				Returns: undefined;
			};
		};
		Enums: {
			[_ in never]: never;
		};
		CompositeTypes: {
			[_ in never]: never;
		};
	};
	storage: {
		Tables: {
			buckets: {
				Row: {
					allowed_mime_types: string[] | null;
					avif_autodetection: boolean | null;
					created_at: string | null;
					file_size_limit: number | null;
					id: string;
					name: string;
					owner: string | null;
					owner_id: string | null;
					public: boolean | null;
					type: Database['storage']['Enums']['buckettype'];
					updated_at: string | null;
				};
				Insert: {
					allowed_mime_types?: string[] | null;
					avif_autodetection?: boolean | null;
					created_at?: string | null;
					file_size_limit?: number | null;
					id: string;
					name: string;
					owner?: string | null;
					owner_id?: string | null;
					public?: boolean | null;
					type?: Database['storage']['Enums']['buckettype'];
					updated_at?: string | null;
				};
				Update: {
					allowed_mime_types?: string[] | null;
					avif_autodetection?: boolean | null;
					created_at?: string | null;
					file_size_limit?: number | null;
					id?: string;
					name?: string;
					owner?: string | null;
					owner_id?: string | null;
					public?: boolean | null;
					type?: Database['storage']['Enums']['buckettype'];
					updated_at?: string | null;
				};
				Relationships: [];
			};
			buckets_analytics: {
				Row: {
					created_at: string;
					format: string;
					id: string;
					type: Database['storage']['Enums']['buckettype'];
					updated_at: string;
				};
				Insert: {
					created_at?: string;
					format?: string;
					id: string;
					type?: Database['storage']['Enums']['buckettype'];
					updated_at?: string;
				};
				Update: {
					created_at?: string;
					format?: string;
					id?: string;
					type?: Database['storage']['Enums']['buckettype'];
					updated_at?: string;
				};
				Relationships: [];
			};
			iceberg_namespaces: {
				Row: {
					bucket_id: string;
					created_at: string;
					id: string;
					name: string;
					updated_at: string;
				};
				Insert: {
					bucket_id: string;
					created_at?: string;
					id?: string;
					name: string;
					updated_at?: string;
				};
				Update: {
					bucket_id?: string;
					created_at?: string;
					id?: string;
					name?: string;
					updated_at?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'iceberg_namespaces_bucket_id_fkey';
						columns: ['bucket_id'];
						referencedRelation: 'buckets_analytics';
						referencedColumns: ['id'];
					}
				];
			};
			iceberg_tables: {
				Row: {
					bucket_id: string;
					created_at: string;
					id: string;
					location: string;
					name: string;
					namespace_id: string;
					updated_at: string;
				};
				Insert: {
					bucket_id: string;
					created_at?: string;
					id?: string;
					location: string;
					name: string;
					namespace_id: string;
					updated_at?: string;
				};
				Update: {
					bucket_id?: string;
					created_at?: string;
					id?: string;
					location?: string;
					name?: string;
					namespace_id?: string;
					updated_at?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'iceberg_tables_bucket_id_fkey';
						columns: ['bucket_id'];
						referencedRelation: 'buckets_analytics';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'iceberg_tables_namespace_id_fkey';
						columns: ['namespace_id'];
						referencedRelation: 'iceberg_namespaces';
						referencedColumns: ['id'];
					}
				];
			};
			migrations: {
				Row: {
					executed_at: string | null;
					hash: string;
					id: number;
					name: string;
				};
				Insert: {
					executed_at?: string | null;
					hash: string;
					id: number;
					name: string;
				};
				Update: {
					executed_at?: string | null;
					hash?: string;
					id?: number;
					name?: string;
				};
				Relationships: [];
			};
			objects: {
				Row: {
					bucket_id: string | null;
					created_at: string | null;
					id: string;
					last_accessed_at: string | null;
					level: number | null;
					metadata: Json | null;
					name: string | null;
					owner: string | null;
					owner_id: string | null;
					path_tokens: string[] | null;
					updated_at: string | null;
					user_metadata: Json | null;
					version: string | null;
				};
				Insert: {
					bucket_id?: string | null;
					created_at?: string | null;
					id?: string;
					last_accessed_at?: string | null;
					level?: number | null;
					metadata?: Json | null;
					name?: string | null;
					owner?: string | null;
					owner_id?: string | null;
					path_tokens?: string[] | null;
					updated_at?: string | null;
					user_metadata?: Json | null;
					version?: string | null;
				};
				Update: {
					bucket_id?: string | null;
					created_at?: string | null;
					id?: string;
					last_accessed_at?: string | null;
					level?: number | null;
					metadata?: Json | null;
					name?: string | null;
					owner?: string | null;
					owner_id?: string | null;
					path_tokens?: string[] | null;
					updated_at?: string | null;
					user_metadata?: Json | null;
					version?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'objects_bucketId_fkey';
						columns: ['bucket_id'];
						referencedRelation: 'buckets';
						referencedColumns: ['id'];
					}
				];
			};
			prefixes: {
				Row: {
					bucket_id: string;
					created_at: string | null;
					level: number;
					name: string;
					updated_at: string | null;
				};
				Insert: {
					bucket_id: string;
					created_at?: string | null;
					level?: number;
					name: string;
					updated_at?: string | null;
				};
				Update: {
					bucket_id?: string;
					created_at?: string | null;
					level?: number;
					name?: string;
					updated_at?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'prefixes_bucketId_fkey';
						columns: ['bucket_id'];
						referencedRelation: 'buckets';
						referencedColumns: ['id'];
					}
				];
			};
			s3_multipart_uploads: {
				Row: {
					bucket_id: string;
					created_at: string;
					id: string;
					in_progress_size: number;
					key: string;
					owner_id: string | null;
					upload_signature: string;
					user_metadata: Json | null;
					version: string;
				};
				Insert: {
					bucket_id: string;
					created_at?: string;
					id: string;
					in_progress_size?: number;
					key: string;
					owner_id?: string | null;
					upload_signature: string;
					user_metadata?: Json | null;
					version: string;
				};
				Update: {
					bucket_id?: string;
					created_at?: string;
					id?: string;
					in_progress_size?: number;
					key?: string;
					owner_id?: string | null;
					upload_signature?: string;
					user_metadata?: Json | null;
					version?: string;
				};
				Relationships: [
					{
						foreignKeyName: 's3_multipart_uploads_bucket_id_fkey';
						columns: ['bucket_id'];
						referencedRelation: 'buckets';
						referencedColumns: ['id'];
					}
				];
			};
			s3_multipart_uploads_parts: {
				Row: {
					bucket_id: string;
					created_at: string;
					etag: string;
					id: string;
					key: string;
					owner_id: string | null;
					part_number: number;
					size: number;
					upload_id: string;
					version: string;
				};
				Insert: {
					bucket_id: string;
					created_at?: string;
					etag: string;
					id?: string;
					key: string;
					owner_id?: string | null;
					part_number: number;
					size?: number;
					upload_id: string;
					version: string;
				};
				Update: {
					bucket_id?: string;
					created_at?: string;
					etag?: string;
					id?: string;
					key?: string;
					owner_id?: string | null;
					part_number?: number;
					size?: number;
					upload_id?: string;
					version?: string;
				};
				Relationships: [
					{
						foreignKeyName: 's3_multipart_uploads_parts_bucket_id_fkey';
						columns: ['bucket_id'];
						referencedRelation: 'buckets';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 's3_multipart_uploads_parts_upload_id_fkey';
						columns: ['upload_id'];
						referencedRelation: 's3_multipart_uploads';
						referencedColumns: ['id'];
					}
				];
			};
		};
		Views: {
			[_ in never]: never;
		};
		Functions: {
			add_prefixes: {
				Args: { _bucket_id: string; _name: string };
				Returns: undefined;
			};
			can_insert_object: {
				Args: { bucketid: string; name: string; owner: string; metadata: Json };
				Returns: undefined;
			};
			delete_prefix: {
				Args: { _bucket_id: string; _name: string };
				Returns: boolean;
			};
			extension: {
				Args: { name: string };
				Returns: string;
			};
			filename: {
				Args: { name: string };
				Returns: string;
			};
			foldername: {
				Args: { name: string };
				Returns: string[];
			};
			get_level: {
				Args: { name: string };
				Returns: number;
			};
			get_prefix: {
				Args: { name: string };
				Returns: string;
			};
			get_prefixes: {
				Args: { name: string };
				Returns: string[];
			};
			get_size_by_bucket: {
				Args: Record<PropertyKey, never>;
				Returns: {
					size: number;
					bucket_id: string;
				}[];
			};
			list_multipart_uploads_with_delimiter: {
				Args: {
					bucket_id: string;
					prefix_param: string;
					delimiter_param: string;
					max_keys?: number;
					next_key_token?: string;
					next_upload_token?: string;
				};
				Returns: {
					key: string;
					id: string;
					created_at: string;
				}[];
			};
			list_objects_with_delimiter: {
				Args: {
					bucket_id: string;
					prefix_param: string;
					delimiter_param: string;
					max_keys?: number;
					start_after?: string;
					next_token?: string;
				};
				Returns: {
					name: string;
					id: string;
					metadata: Json;
					updated_at: string;
				}[];
			};
			operation: {
				Args: Record<PropertyKey, never>;
				Returns: string;
			};
			search: {
				Args: {
					prefix: string;
					bucketname: string;
					limits?: number;
					levels?: number;
					offsets?: number;
					search?: string;
					sortcolumn?: string;
					sortorder?: string;
				};
				Returns: {
					name: string;
					id: string;
					updated_at: string;
					created_at: string;
					last_accessed_at: string;
					metadata: Json;
				}[];
			};
			search_legacy_v1: {
				Args: {
					prefix: string;
					bucketname: string;
					limits?: number;
					levels?: number;
					offsets?: number;
					search?: string;
					sortcolumn?: string;
					sortorder?: string;
				};
				Returns: {
					name: string;
					id: string;
					updated_at: string;
					created_at: string;
					last_accessed_at: string;
					metadata: Json;
				}[];
			};
			search_v1_optimised: {
				Args: {
					prefix: string;
					bucketname: string;
					limits?: number;
					levels?: number;
					offsets?: number;
					search?: string;
					sortcolumn?: string;
					sortorder?: string;
				};
				Returns: {
					name: string;
					id: string;
					updated_at: string;
					created_at: string;
					last_accessed_at: string;
					metadata: Json;
				}[];
			};
			search_v2: {
				Args: {
					prefix: string;
					bucket_name: string;
					limits?: number;
					levels?: number;
					start_after?: string;
				};
				Returns: {
					key: string;
					name: string;
					id: string;
					updated_at: string;
					created_at: string;
					metadata: Json;
				}[];
			};
		};
		Enums: {
			buckettype: 'STANDARD' | 'ANALYTICS';
		};
		CompositeTypes: {
			[_ in never]: never;
		};
	};
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>];

export type Tables<
	DefaultSchemaTableNameOrOptions extends
		| keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
		| { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
				DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
		: never = never
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
			DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
			Row: infer R;
		}
		? R
		: never
	: DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
		? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
				Row: infer R;
			}
			? R
			: never
		: never;

export type TablesInsert<
	DefaultSchemaTableNameOrOptions extends
		| keyof DefaultSchema['Tables']
		| { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
		: never = never
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
			Insert: infer I;
		}
		? I
		: never
	: DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
		? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
				Insert: infer I;
			}
			? I
			: never
		: never;

export type TablesUpdate<
	DefaultSchemaTableNameOrOptions extends
		| keyof DefaultSchema['Tables']
		| { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
		: never = never
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
			Update: infer U;
		}
		? U
		: never
	: DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
		? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
				Update: infer U;
			}
			? U
			: never
		: never;

export type Enums<
	DefaultSchemaEnumNameOrOptions extends
		| keyof DefaultSchema['Enums']
		| { schema: keyof DatabaseWithoutInternals },
	EnumName extends DefaultSchemaEnumNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
		: never = never
> = DefaultSchemaEnumNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
	: DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
		? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
		: never;

export type CompositeTypes<
	PublicCompositeTypeNameOrOptions extends
		| keyof DefaultSchema['CompositeTypes']
		| { schema: keyof DatabaseWithoutInternals },
	CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
		: never = never
> = PublicCompositeTypeNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
	: PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
		? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
		: never;

export const Constants = {
	graphql_public: {
		Enums: {}
	},
	pgbouncer: {
		Enums: {}
	},
	public: {
		Enums: {}
	},
	storage: {
		Enums: {
			buckettype: ['STANDARD', 'ANALYTICS']
		}
	}
} as const;
