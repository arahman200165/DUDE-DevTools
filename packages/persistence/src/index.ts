export { uuidv7, isUuid, isUuidShaped } from './ids/uuidv7.js';
export {
  DEVICE_RECORD_SCHEMA_VERSION, DEVICE_PLATFORMS, defaultDisplayName, validateDisplayName, decodeDeviceRecord,
} from './device/device-record.model.js';
export type { EnrollmentState, DeviceEnrollment, DevicePlatform, DeviceCapabilities, DeviceRecord, DisplayNameResult } from './device/device-record.model.js';
export { decodeEnvironmentRecord } from './device/environment.model.js';
export type { EnvironmentRecord } from './device/environment.model.js';
export type { SettingStorage, SettingDefinition } from './settings/setting-definition.model.js';
export { SETTING_DEFINITIONS, findSettingDefinition } from './settings/core-setting-definitions.js';
export { WORK_DEVICE_NAMESPACE, WORK_DEVICE_KEY, WORK_DEVICE_SOURCE_ACCOUNT, isWorkDeviceOn, withWorkDeviceSource } from './settings/work-device.js';
export {
  INK_SETTINGS_NAMESPACE, INK_DRAW_WITH_FINGER_KEY, INK_DEFAULT_TOOL_KEY, INK_DEFAULT_COLOUR_KEY, INK_PEN_WIDTH_KEY, INK_HIGHLIGHTER_WIDTH_KEY, INK_HANDWRITING_CONSENT_KEY,
  INK_DEFAULT_TOOLS, INK_DEFAULT_TOOL, INK_DEFAULT_COLOUR, INK_DEFAULT_WIDTH_INDEX,
  isInkDrawWithFingerOn, decodeInkDefaultTool, decodeInkDefaultColour, decodeInkWidthIndex,
  INK_HANDWRITING_CONSENTS, INK_HANDWRITING_CONSENT_DEFAULT, decodeInkHandwritingConsent,
} from './settings/ink-settings.js';
export type { InkDefaultTool, InkWidthIndex, InkHandwritingConsent } from './settings/ink-settings.js';
export {
  RECOGNITION_SETTINGS_NAMESPACE, RECOGNITION_LANGUAGE_KEY, RECOGNITION_CONFIDENCE_THRESHOLD_KEY, RECOGNITION_CLOUD_PROVIDER_KEY, RECOGNITION_CLOUD_PAGE_CAP_KEY,
  RECOGNITION_LANGUAGES, RECOGNITION_LANGUAGE_DEFAULT, RECOGNITION_CONFIDENCE_THRESHOLD_DEFAULT, RECOGNITION_CONFIDENCE_THRESHOLD_MIN, RECOGNITION_CONFIDENCE_THRESHOLD_MAX,
  RECOGNITION_CLOUD_PROVIDERS, RECOGNITION_CLOUD_PROVIDER_DEFAULT, RECOGNITION_CLOUD_PAGE_CAP_DEFAULT, RECOGNITION_CLOUD_PAGE_CAP_MAX,
  decodeRecognitionLanguage, decodeRecognitionConfidenceThreshold, decodeRecognitionCloudProvider, decodeRecognitionCloudPageCap,
} from './settings/recognition-settings.js';
export type { RecognitionSettingLanguage, RecognitionCloudProviderSetting } from './settings/recognition-settings.js';
export {
  REMINDER_SETTINGS_NAMESPACE, REMINDER_DEFAULT_OFFSETS_KEY, REMINDER_QUIET_HOURS_KEY, OWNER_TIME_ZONE_NAMESPACE, OWNER_TIME_ZONE_KEY, REMINDER_DEFAULT_OFFSETS, OWNER_TIME_ZONE_DEFAULT,
  REMINDER_DEFAULT_OFFSETS_MAX_COUNT, REMINDER_OFFSET_MAX_MINUTES_SETTING, isValidTimeZone, strictReminderOffsets, strictQuietHours, decodeReminderOffsets, decodeQuietHours, decodeOwnerTimeZone,
} from './settings/reminder-settings.js';
export type { ReminderQuietHoursSetting } from './settings/reminder-settings.js';
export {
  SRS_SETTINGS_NAMESPACE, SRS_NEW_PER_DAY_KEY, SRS_REVIEWS_PER_DAY_KEY, SRS_NEW_PER_DAY_DEFAULT, SRS_NEW_PER_DAY_MAX, SRS_REVIEWS_PER_DAY_DEFAULT, SRS_REVIEWS_PER_DAY_MAX,
  strictNewPerDay, strictReviewsPerDay, decodeNewPerDay, decodeReviewsPerDay,
} from './settings/srs-settings.js';
export { resolveToolKeyScope } from './settings/scope-rules.js';
export { resolveKvScope, createManifestScopeLookup } from './settings/kv-scope.js';
export type { ManifestScopeLookup } from './settings/kv-scope.js';
export { isSyncableSettingKey } from './settings/syncable-key.js';
export { KV_ENTITY_BINDINGS, findKvEntityBinding, findKvBindingForEntity } from './settings/kv-entity-bindings.js';
export type { KvEntityBinding } from './settings/kv-entity-bindings.js';
export type { SyncableToolInfo } from './settings/syncable-key.js';
export type { ToolSettingScopeOverride } from './settings/scope-rules.js';
export * from './codecs/index.js';
export type {
  KvEntry, KvKey, KvWriteMeta, KeyValueRepository, CommitResult, EntityCollectionRepository,
  HistoryRecord, HistoryRetention, HistoryAddResult, HistoryRepository,
  NetworkRunRecord, NetworkRunRetention, NetworkRunAddResult, NetworkRunRepository,
  OutboxSummary, OutboxStatusReader, DeviceIdentity, DeviceIdentityPort,
} from './repositories/ports.js';
export { SECRET_PURPOSES, isSecretPurpose, isSecretRef, maskSecretHint } from './secrets/secret-ref.model.js';
export type { SecretRef, SecretRefRecord, SecretPurpose, SecretStatus } from './secrets/secret-ref.model.js';
export { kvSyncEntityOf, kvSyncEntityOfStored } from './web/kv-sync-entity.js';
export type { KvSyncEntity } from './web/kv-sync-entity.js';
export { wipeHubWebOrigin } from './web/origin-wipe.js';
export type { WipeHubWebOriginDeps, WipeIdb, WipeResult, WipeStorage } from './web/origin-wipe.js';
