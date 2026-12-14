export { ANKI_LIMITS, FIELD_LIMITS } from './limits.js';
export type { AnkiLimits } from './limits.js';
export {
  APKG_REEXPORT_HINT_REASONS, APKG_REFUSED_MESSAGES, APKG_REFUSED_REASONS, APKG_WARNING_CODES, APKG_WARNING_MESSAGES, ApkgRefused, MAX_WARNING_EXAMPLES, ReportBuilder,
  isRefusedReason, isWarningCode,
} from './codes.js';
export type { ApkgLegacyBlock, ApkgRefusedReason, ApkgReport, ApkgReportCounts, ApkgWarning, ApkgWarningCode } from './codes.js';
export { ProtoError, concatBytes, encodeBytesField, encodeVarint, encodeVarintField, readFields, readVarint } from './protobuf.js';
export type { ProtoField } from './protobuf.js';
export {
  MAX_PACKAGE_VERSION, MAX_SCHEMA_VERSION, PACKAGE_VERSION, decideSchema, decidePackageVersion, decodeMediaEntries, decodeNotetypeKind, decodePackageMetadata, decodeTemplateConfig,
  encodeMediaEntries, encodeNotetypeConfig, encodePackageMetadata, encodeTemplateConfig,
} from './meta.js';
export type { MediaEntry, SchemaDecision } from './meta.js';
export { ankiFieldToMarkdown, decodeEntities, safeHref } from './fields.js';
export type { FieldOptions, FieldResult, MediaRef } from './fields.js';
export {
  FIELD_SEPARATOR, buildImportedCardState, importedReviewId, legacyBlockOf, mapNote, mapNoteType, mapNoteTypes, mapRevlog, templateShowsField, unknownNoteType,
} from './mapping.js';
export type {
  AnkiCardRow, AnkiModelRow, AnkiNoteRow, AnkiRevlogRow, ImportedCardState, MapNoteInput, MapNoteResult, MapRevlogOptions, MappedCard, MappedNote, NoteTypeKind, NoteTypeMapping, NoteTypeRule,
} from './mapping.js';
export {
  ANKI_NOTE_TYPES, ankiChecksum, ankiGuid, buildCollectionRows, buildDeckConfigJson, buildDecksJson, buildLegacyMediaMapJson, buildMediaEntriesMessage, buildModelsJson, buildPackageMeta,
  markdownToAnkiHtml, stripAnkiHtml,
} from './writer-model.js';
export type {
  AnkiCardOut, AnkiCollectionRows, AnkiDeckRow, AnkiNoteOut, AnkiNoteTypeDef, AnkiRevlogOut, ExportCardInput, ExportInput, ExportNoteInput, HtmlOptions, Sha1,
} from './writer-model.js';
