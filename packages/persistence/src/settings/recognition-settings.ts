/**
 * The SaveSphere recognition settings (32-SS4, Milestone 983; PD-229, PD-235): stable key names, defaults and decoders shared by the Hub (which stores and enforces them) and the Settings > SaveSphere
 * recognition panel. Pure and dependency free.
 *
 * Recognition runs on the Hub, so the Hub is the one store: it keeps one `settings` row named `recognition` in `savesphere.db` and answers the owner routes. The keys are declared in the core
 * setting definitions (environment scope: the owner's choice follows the owner, never one device) so their names, defaults and scope are stable and inventoried; no client writes them through its own key/value
 * store. Every decoder is total: an unknown or out-of-range stored value reads as the default, never as a more permissive value (the cloud provider is `none` unless a known adapter is named).
 */
export const RECOGNITION_SETTINGS_NAMESPACE = 'savesphere.recognition';
export const RECOGNITION_LANGUAGE_KEY = 'language';
export const RECOGNITION_CONFIDENCE_THRESHOLD_KEY = 'confidenceThreshold';
export const RECOGNITION_CLOUD_PROVIDER_KEY = 'cloudProvider';
export const RECOGNITION_CLOUD_PAGE_CAP_KEY = 'cloudMonthlyPageCap';

/** English only (PD-229). The language is a setting with one value, so a second language later is data and tests, not a schema change. */
export const RECOGNITION_LANGUAGES = ['en'] as const;
export type RecognitionSettingLanguage = (typeof RECOGNITION_LANGUAGES)[number];
export const RECOGNITION_LANGUAGE_DEFAULT: RecognitionSettingLanguage = 'en';

/** Pages scoring below this (0 to 1) are marked "low confidence" in the item view (PD-230). */
export const RECOGNITION_CONFIDENCE_THRESHOLD_DEFAULT = 0.6;
export const RECOGNITION_CONFIDENCE_THRESHOLD_MIN = 0.1;
export const RECOGNITION_CONFIDENCE_THRESHOLD_MAX = 0.95;

/** The cloud recognition provider (PD-229): `none`, or `broker` (32-SS5, Milestone 1031), the AI broker's cloud-recognition task, which the owner turns on, gives a provider and a spend cap in the AI settings. */
export const RECOGNITION_CLOUD_PROVIDERS = ['none', 'broker'] as const;
export type RecognitionCloudProviderSetting = (typeof RECOGNITION_CLOUD_PROVIDERS)[number];
export const RECOGNITION_CLOUD_PROVIDER_DEFAULT: RecognitionCloudProviderSetting = 'none';

/** Cloud pages per calendar month the broker's cloud recognition may send. 0 means none (the default); the broker's own spend cap applies as well. */
export const RECOGNITION_CLOUD_PAGE_CAP_DEFAULT = 0;
export const RECOGNITION_CLOUD_PAGE_CAP_MAX = 100_000;

export const decodeRecognitionLanguage = (raw: unknown): RecognitionSettingLanguage => (typeof raw === 'string' && (RECOGNITION_LANGUAGES as readonly string[]).includes(raw) ? (raw as RecognitionSettingLanguage) : RECOGNITION_LANGUAGE_DEFAULT);

/** A finite number within the bounds, rounded to two places; anything else is the default. */
export function decodeRecognitionConfidenceThreshold(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < RECOGNITION_CONFIDENCE_THRESHOLD_MIN || raw > RECOGNITION_CONFIDENCE_THRESHOLD_MAX) return RECOGNITION_CONFIDENCE_THRESHOLD_DEFAULT;
  return Math.round(raw * 100) / 100;
}

export const decodeRecognitionCloudProvider = (raw: unknown): RecognitionCloudProviderSetting => (typeof raw === 'string' && (RECOGNITION_CLOUD_PROVIDERS as readonly string[]).includes(raw) ? (raw as RecognitionCloudProviderSetting) : RECOGNITION_CLOUD_PROVIDER_DEFAULT);

export const decodeRecognitionCloudPageCap = (raw: unknown): number =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= RECOGNITION_CLOUD_PAGE_CAP_MAX ? raw : RECOGNITION_CLOUD_PAGE_CAP_DEFAULT;
