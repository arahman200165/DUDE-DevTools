/**
 * The SaveSphere flashcard settings (32-SS5, Milestone 1018; PD-250): stable key names, defaults, bounds and decoders shared by the Hub (which stores them and builds the daily queue from them) and the review
 * screen's settings. Pure and dependency free.
 *
 * The daily new-card and review limits are the owner's own choice of workload, so they are environment preferences like the reminder settings: the Hub keeps them as one `settings` row named `srs` in `savesphere.db`
 * and serves them to the owner routes; the keys are declared in the core setting definitions so their names, defaults and scope are stable and inventoried. Every decoder is total: an unknown or out-of-range stored
 * value reads as the default, never as something more permissive.
 */
export const SRS_SETTINGS_NAMESPACE = 'savesphere.srs';
export const SRS_NEW_PER_DAY_KEY = 'newPerDay';
export const SRS_REVIEWS_PER_DAY_KEY = 'reviewsPerDay';

export const SRS_NEW_PER_DAY_DEFAULT = 20;
export const SRS_NEW_PER_DAY_MAX = 1000;
export const SRS_REVIEWS_PER_DAY_DEFAULT = 200;
export const SRS_REVIEWS_PER_DAY_MAX = 9999;

const whole = (raw: unknown, max: number): number | null => (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= max ? raw : null);

/** A strictly valid daily new-card limit (0 to 1,000), or null. */
export const strictNewPerDay = (raw: unknown): number | null => whole(raw, SRS_NEW_PER_DAY_MAX);
/** A strictly valid daily review limit (0 to 9,999), or null. */
export const strictReviewsPerDay = (raw: unknown): number | null => whole(raw, SRS_REVIEWS_PER_DAY_MAX);

export const decodeNewPerDay = (raw: unknown): number => strictNewPerDay(raw) ?? SRS_NEW_PER_DAY_DEFAULT;
export const decodeReviewsPerDay = (raw: unknown): number => strictReviewsPerDay(raw) ?? SRS_REVIEWS_PER_DAY_DEFAULT;
