/**
 * The row sections of `structure.json` (format 2, Milestone 1086, PD-286): everything of the owner's structure that is not an item, collection, tag, link or attachment record. A section is a closed list of
 * columns of one Hub table, carried as stored (a JSON column stays its JSON text), so a new column is one word here. NEVER a vault table: vault content travels only as `vault.enc`.
 * The guest sections carry only what restores a restriction on guest-written content (Milestone 1087): an `ai_policy` in place of the shares and no guest ID, name or contact detail.
 */
export const EXPORT_RECORD_SECTIONS = {
  /** The item columns the item record does not name (applied to the imported item). */
  itemState: { table: 'items', columns: ['id', 'type_id', 'inbox_at', 'inbox_reason', 'snoozed_until', 'source_meta', 'pins', 'owner_edited', 'resurface', 'last_opened_at'] },
  collectionState: { table: 'collections', columns: ['id', 'is_deck'] },
  itemTypes: { table: 'item_types', columns: ['id', 'name', 'icon', 'base_kind', 'body_template', 'default_notebook_id', 'builtin', 'position', 'revision', 'created_at', 'updated_at', 'deleted_at', 'needs_review', 'conflict_of'] },
  propertyDefs: { table: 'property_defs', columns: ['id', 'type_id', 'name', 'kind', 'config', 'builtin', 'position', 'revision', 'created_at', 'updated_at', 'deleted_at', 'needs_review', 'conflict_of'] },
  savedSearches: { table: 'saved_searches', columns: ['id', 'name', 'query', 'smart_collection_of', 'position', 'revision', 'created_at', 'updated_at', 'deleted_at', 'needs_review', 'conflict_of'] },
  views: { table: 'views', columns: ['id', 'name', 'kind', 'source', 'query', 'visible_properties', 'page_size', 'position', 'revision', 'created_at', 'updated_at', 'deleted_at', 'needs_review', 'conflict_of'] },
  itemProperties: { table: 'item_properties', columns: ['item_id', 'property_id', 'value_text', 'value_number', 'value_bool', 'value_date', 'value_json', 'base', 'revision', 'updated_at'] },
  taskCompletions: { table: 'task_completions', columns: ['id', 'task_id', 'completed_at', 'satisfied_due', 'prior_status', 'revision', 'created_at'] },
  reminders: { table: 'reminders', columns: ['id', 'item_id', 'kind', 'at', 'state', 'snoozed_until', 'updated_at', 'revision', 'created_at'] },
  cardStates: { table: 'card_state', columns: ['item_id', 'ordinal', 'card_key', 'kind', 'due', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'learning_step', 'reps', 'lapses', 'state', 'last_review', 'updated_at', 'revision'] },
  cardReviews: { table: 'card_reviews', columns: ['id', 'item_id', 'ordinal', 'kind', 'rating', 'reviewed_at', 'duration_ms', 'state_before', 'target_id', 'revision', 'created_at'] },
  bookmarks: { table: 'bookmarks', columns: ['item_id', 'url', 'normalized_url', 'final_url', 'site_name', 'description', 'icon_sha256', 'image_sha256', 'fetch_state', 'fetch_error', 'fetched_at', 'archive_state', 'archive_error'] },
  derivedArtifacts: { table: 'derived_artifacts', columns: ['id', 'item_id', 'kind', 'source_sha256', 'processor', 'processor_version', 'params_hash', 'state', 'error', 'output_sha256', 'output_size', 'created_at'] },
  recognitionPages: { table: 'recognition_pages', columns: ['artifact_id', 'page', 'item_id', 'state', 'engine', 'engine_version', 'confidence', 'reduced_resolution', 'reason', 'recognized_at'] },
  recognitionFlags: { table: 'recognition_item_flags', columns: ['item_id', 'never_cloud', 'updated_at'] },
  /** The searchable text read out of originals and recordings (the derived ordinal range of `doc_blocks`). Note, property and annotation passages are rebuilt, not carried. */
  derivedPassages: { table: 'doc_blocks', columns: ['item_id', 'ordinal', 'block_id', 'kind', 'text', 'hash'] },
  /** PDF annotation layers. Row `i` has its Yjs state (if it was ever written) in `annotations/<i>.json`; the annotation passages are rebuilt from it. */
  annotationLayers: { table: 'pdf_annotation_layers', columns: ['doc_id', 'item_id', 'attachment_id', 'source_sha256', 'created_at'] },
  commentThreads: { table: 'comment_threads', columns: ['id', 'item_id', 'anchor_kind', 'anchor', 'attachment_id', 'quote', 'orphaned', 'resolved_at', 'resolved_by_kind', 'resolved_by_name', 'revision', 'created_at', 'updated_at'] },
  /** A guest's comment is carried as written by "Guest". */
  comments: { table: 'comments', columns: ['id', 'thread_id', 'author_kind', 'author_id', 'author_name', 'body', 'revision', 'created_at', 'edited_at'] },
  guestRanges: { table: 'guest_ranges', columns: ['doc_id', 'item_id', 'client', 'clock_from', 'clock_to', 'ai_policy', 'source'] },
  guestPrints: { table: 'guest_prints', columns: ['kind', 'hash', 'doc_id', 'item_id', 'ai_policy'] },
  /** The titles guests typed as `[[Title]]`, which never resolve in that item (PD-274). */
  guestTypedLinks: { table: 'guest_typed_links', columns: ['item_id', 'title'] },
  /** What is not a document: `target` says which column set (`GUEST_VALUE_TARGETS`), `property_id` is set for `property` only. */
  guestValues: { table: '', columns: ['target', 'id', 'property_id', 'ai_policy'] },
} as const;

export const GUEST_VALUE_TARGETS = ['title', 'tag', 'collection', 'property', 'attachment', 'artifact'] as const;
export const EXPORT_AI_POLICIES = ['full', 'read', 'excluded'] as const;

export type ExportRecordSection = keyof typeof EXPORT_RECORD_SECTIONS;
export const EXPORT_RECORD_SECTION_NAMES = Object.keys(EXPORT_RECORD_SECTIONS) as ExportRecordSection[];
export type ExportRow = Record<string, string | number | null>;
export type ExportRecords = Record<ExportRecordSection, ExportRow[]>;

/** Derived artifact kinds that never travel (PD-254): vectors, proposals and Copilot turns. */
export const EXPORT_EXCLUDED_ARTIFACT_KINDS = ['embedding', 'proposal', 'thread'] as const;

/** A blob a record refers to (a bookmark's icon or image, a derived artifact's text), stored as an `original` part. */
export interface ExportBlobRecord { sha256: string; size: number; path: string }
