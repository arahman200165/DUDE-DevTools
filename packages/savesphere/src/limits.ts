/**
 * Shared SaveSphere metadata limits (32-SS2, Milestone 864). The Hub validates with them, replicas and the web client
 * check them before queueing an operation, and the metadata merge refuses to grow past them. A metadata record stays far
 * inside `SYNC_LIMITS.maxRecordBytes` (128 KiB): the worst case is 50 tags of 64 characters plus 50 collection IDs.
 * Document ceilings (4 MiB state, 256 KiB per update) are not repeated here: they belong to `@dude-devtools/savesphere-doc` and
 * to the Device Agent's `ceilings.ts` (PD-161).
 */
export const TITLE_MAX_LENGTH = 300;
export const TAG_NAME_MAX_LENGTH = 64;
export const TAGS_PER_ITEM_MAX = 50;
export const COLLECTIONS_PER_ITEM_MAX = 50;
export const COLLECTION_NAME_MAX_LENGTH = 120;
/** Deepest notebook or collection nesting the Hub accepts (a root collection is depth 1). */
export const COLLECTION_DEPTH_MAX = 8;
export const LINK_LABEL_MAX_LENGTH = 200;
/** Typed and wikilink-derived links one item may own. */
export const LINKS_PER_ITEM_MAX = 1000;
export const SNAPSHOT_LABEL_MAX_LENGTH = 120;
/** Longest attachment file name kept (display data, the same bound as an upload's). */
export const ATTACHMENT_NAME_MAX_LENGTH = 255;
/** Attachments (live and trashed) one note may hold. A file has exactly one. There is no size cap: uploads are bounded by free disk (PD-148). */
export const ATTACHMENTS_PER_ITEM_MAX = 200;
/** Longest block ID the validators accept (`savesphere-doc` mints 15-character IDs). */
export const BLOCK_ID_MAX_LENGTH = 64;

/** The capture envelope (32-SS3, PD-184). `CAPTURE_TEXT_MAX_BYTES` is a UTF-8 byte ceiling the Hub enforces after parsing (a schema `maxLength` counts characters, which can be fewer bytes). */
export const CAPTURE_TEXT_MAX_BYTES = 256 * 1024;
export const CAPTURE_URL_MAX_LENGTH = 8192;
export const CAPTURE_REMARK_MAX_LENGTH = 4000;
/** Completed uploads one capture may carry. */
export const CAPTURE_FILES_MAX = 50;
export const CAPTURE_KEY_MIN_LENGTH = 8;
export const CAPTURE_KEY_MAX_LENGTH = 128;
export const CAPTURE_SOURCE_FIELD_MAX_LENGTH = 512;

/**
 * Structure limits (32-SS5, Milestone 1006, PD-243, PD-244, PD-246). The Hub validates with them on every write path (route, replica apply, import), replicas and clients check them before queueing an
 * operation, and the merge refuses to grow past them. Counts are per owner unless a name says otherwise.
 */
export const OWNER_ITEM_TYPES_MAX = 100;
export const PROPERTIES_PER_TYPE_MAX = 64;
export const VIEWS_MAX = 200;
export const SAVED_SEARCHES_MAX = 100;
/** Options of one `select` or `multi-select` property. */
export const SELECT_OPTIONS_MAX = 100;
/** A `text` (and a `url`) property value, in characters. */
export const PROPERTY_TEXT_MAX_LENGTH = 10_000;
/** Items one `relation` property value holds (PD-244; a rollup reads up to 1,000 related items through the reverse side, PD-245). */
export const RELATIONS_PER_PROPERTY_MAX = 100;
export const ITEM_TYPE_NAME_MAX_LENGTH = 80;
export const PROPERTY_NAME_MAX_LENGTH = 80;
export const SELECT_OPTION_NAME_MAX_LENGTH = 80;
export const VIEW_NAME_MAX_LENGTH = 120;
export const SAVED_SEARCH_NAME_MAX_LENGTH = 120;
/** A type's Markdown body template, in characters. */
export const ITEM_TYPE_TEMPLATE_MAX_LENGTH = 20_000;
/** Source of one formula, in characters (PD-245). */
export const FORMULA_SOURCE_MAX_LENGTH = 1000;
/** A view page (PD-246): 200 rows with a cursor; the default is 50. */
export const VIEW_PAGE_SIZE_MAX = 200;
export const VIEW_PAGE_SIZE_DEFAULT = 50;
/** Filter groups and sorts of one view or saved search (PD-246). */
export const VIEW_FILTER_GROUPS_MAX = 10;
export const VIEW_SORTS_MAX = 5;
/** Properties one view shows. */
export const VIEW_VISIBLE_PROPERTIES_MAX = 64;
/** A `url` property value, in characters (PD-244, Milestone 1007). */
export const PROPERTY_URL_MAX_LENGTH = 2048;
/** The longest property passage text kept for the search index (the value is cut, never refused). */
export const PROPERTY_PASSAGE_MAX_LENGTH = 1000;
/** Property changes one `PATCH /items/:id/properties` request carries (one per property of a type). */
export const PROPERTY_WRITES_PER_REQUEST_MAX = PROPERTIES_PER_TYPE_MAX;

/**
 * Portable query model limits (32-SS5, Milestone 1011, PD-246). The filter-group, sort and page limits above are the PD-246 ones; these bound the rest of one query so a stored or ad hoc query is
 * cheap to validate, compile and hash.
 */
/** Conditions in one filter group. */
export const QUERY_CONDITIONS_PER_GROUP_MAX = 20;
/** Values one condition lists (an any-of, has-any or has-all). */
export const QUERY_VALUES_PER_CONDITION_MAX = 50;
/** The full-text part of a query, in characters (the search limit). */
export const QUERY_TEXT_MAX_LENGTH = 256;
/** A text operand of a condition, in characters. */
export const QUERY_OPERAND_TEXT_MAX_LENGTH = 200;
/** The candidate set a computed filter or sort that is not materialized reads in memory, and the members a smart collection shows (PD-246). */
export const QUERY_CANDIDATE_SCAN_MAX = 5000;
/** Days a relative date condition can look ahead or back. */
export const QUERY_RELATIVE_DAYS_MAX = 3650;

/**
 * Task limits (32-SS5, Milestone 1015, PD-247). The task count is a SOFT limit: the Hub shows a banner past it and keeps accepting writes. The completion log is pruned to the newest entries per task.
 */
export const TASKS_SOFT_LIMIT = 20000;
/** Completion log records kept per task (the newest by `completedAt`, then ID). */
export const TASK_COMPLETION_LOG_LIMIT = 1000;
/** Characters of a quick-add phrase that are parsed; the rest is dropped (the capture box shows the same ceiling). */
export const QUICK_ADD_MAX_LENGTH = 500;

/** Reminders one item carries (derived due and before reminders plus custom ones; PD-248). A task's default offsets past this are dropped, the smallest offsets first kept. */
export const REMINDERS_PER_ITEM_LIMIT = 10;
