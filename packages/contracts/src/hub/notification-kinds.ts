/**
 * The closed vocabularies of a Hub notification, in a module with no schema runtime (32-SS5, Milestone 1045): `notification-event.ts` re-validates an event in the eager web
 * bundle and imports these constants, and importing them from `notifications.schema.ts` pulled the whole TypeBox library (about 100 kB) into that bundle.
 */
/** The closed list of notification producers' kinds; a producer is added only with its own milestone. */
export const HUB_NOTIFICATION_KINDS = [
  'backup-failed', 'backup-recovered', 'backup-overdue', 'tls-renewed', 'tls-renewal-failed', 'sync-compaction-failed', 'address-changed', 'security-alert', 'ai-backlog', 'guest-activity', 'tunnel-degraded',
] as const;
export type HubNotificationKind = (typeof HUB_NOTIFICATION_KINDS)[number];

export const HUB_NOTIFICATION_SEVERITIES = ['info', 'warning', 'error'] as const;
export type HubNotificationSeverity = (typeof HUB_NOTIFICATION_SEVERITIES)[number];

export const HUB_NOTIFICATION_TITLE_MAX = 120;
