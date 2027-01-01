/**
 * Closed list of Hub audit events (PD-033). Detail payloads never carry credentials; see the Hub sanitizer.
 * Intentionally never written: `purge.previewed` and `purge.applied` (a purge deletes the database the event would live in),
 * `device.token-issued` (a token is issued every ~15 minutes per device and would drown the log) and `sync.state-reported`
 * (a routine device report with no security meaning).
 */
export const HUB_AUDIT_EVENTS = [
  'hub.started', 'hub.bootstrap',
  'owner.sign-in', 'owner.sign-out', 'owner.password-changed', 'owner.recovery-code-used',
  'owner.recovery-codes-regenerated', 'owner.reset-local', 'owner.recovery-device',
  'owner.step-up', 'session.revoked', 'session.revoked-all', 'session.rotated',
  // Android owner sign-in (32-SS6, Milestone 1082, PD-283): credential and device ids only.
  'owner.phone-signed-in', 'owner.phone-token-issued', 'owner.phone-signed-out',
  'pairing.created', 'device.enrolled', 'device.renamed', 'device.revoked', 'device.unenrolled',
  'device.recovery-trust-changed', 'device.token-issued', 'device.revoked-attempt', 'device.notifications-access-changed',
  'auth.failure',
  'tls.rotation-staged', 'tls.rotation-activated', 'tls.names-changed', 'tls.ca-created', 'tls.renewed',
  'tls.import-staged', 'tls.acme-issued', 'tls.acme-failed', 'tls.proxy-pin-staged', 'tls.proxy-pin-activated', 'tls.proxy-pin-removed',
  'network.mode-changed', 'network.proxy-changed', 'network.exposure-mode-changed', 'network.address-changed', 'network.reachability-verified', 'throttle.locked', 'security.ip-blocked', 'security.ip-unblocked', 'security.audit-ips-changed', 'purge.previewed', 'purge.applied',
  'sync.pushed', 'sync.snapshot', 'sync.state-reported', 'sync.compacted',
  'sync.environment-clear-previewed', 'sync.environment-cleared',
  'web.attached', 'web.access-changed',
  'hub.diagnostics-viewed',
  'backup.create-previewed', 'backup.created', 'backup.failed', 'backup.transferred', 'backup.reactivated',
  'backup.restore-previewed', 'backup.restored', 'backup.scheduled', 'backup.pruned',
  'backup.v2-created', 'backup.v2-failed', 'backup.v2-verified', 'backup.v2-pruned',
  'backup.destination-added', 'backup.destination-removed', 'backup.drive-authorized', 'backup.onedrive-authorized', 'backup.rewrapped', 'backup.drill-passed', 'backup.drill-failed',
  'collab.history-restored', 'collab.document-kept', 'collab.document-deleted',
  'blobs.verify-failed', 'blobs.gc-applied',
  'provisioning.run',
  'tunnel.enabled', 'tunnel.disabled', 'tunnel.token-set', 'tunnel.degraded',
  'oidc.configured', 'oidc.signin', 'oidc.signin-failed', 'oidc.refused-account', 'oidc.link-started', 'oidc.link', 'oidc.unlink', 'oidc.unreachable',
  'ingest.token-created', 'ingest.token-revoked', 'ingest.auth-failed',
  'upload.created', 'upload.completed', 'upload.aborted', 'upload.failed', 'upload.expired',
  'standby.granted', 'standby.revoked', 'standby.denied', 'standby.pulled',
  'power.changed', 'power.reverted', 'power.regressed',
  'savesphere.doc-refused', 'savesphere.doc-repaired',
  // Owner content changed before a guest could be shown it (32-SS6, Milestone 1058): counts only.
  'savesphere.doc-prepared',
  'savesphere.item-created', 'savesphere.item-updated', 'savesphere.item-trashed', 'savesphere.item-restored', 'savesphere.item-conflict-copied',
  'savesphere.collection-created', 'savesphere.collection-updated', 'savesphere.collection-trashed', 'savesphere.collection-restored',
  'savesphere.attachment-added', 'savesphere.attachment-trashed', 'savesphere.attachment-restored',
  'savesphere.history-thinned', 'savesphere.version-restored', 'savesphere.version-named', 'savesphere.settings-changed',
  'savesphere.item-purged', 'savesphere.purge-desktop', 'savesphere.trash-expiry-marked',
  'savesphere.replica-enabled', 'savesphere.replica-confirmed', 'savesphere.replica-disabled', 'savesphere.replica-refused',
  'savesphere.vault-created', 'savesphere.vault-unlocked', 'savesphere.vault-locked', 'savesphere.vault-unlock-failed',
  'savesphere.vault-recovery-used', 'savesphere.vault-secret-copied', 'savesphere.vault-rotated', 'savesphere.vault-destroyed', 'savesphere.item-moved-to-vault', 'savesphere.item-opened',
  'savesphere.vault-file-added', 'savesphere.vault-file-read', 'savesphere.vault-file-deleted',
  'savesphere.vault-token-minted', 'savesphere.vault-token-denied',
  'savesphere.vault-desktop-unlock', 'savesphere.vault-desktop-lock',
  'savesphere.export-created', 'savesphere.export-vault-included', 'savesphere.export-deleted',
  'savesphere.import-completed', 'savesphere.import-refused',
  'savesphere.capture-received', 'savesphere.capture-duplicate', 'savesphere.capture-refused', 'savesphere.capture-versioned',
  'savesphere.ingest-origin-changed', 'savesphere.fetch-blocked',
  'savesphere.archive-completed', 'savesphere.archive-refused',
  'savesphere.inbox-triaged',
  'savesphere.mail-received', 'savesphere.mail-dropped', 'savesphere.mail-settings-updated',
  'savesphere.mail-worker-deployed',
  'savesphere.mail-connection-changed', 'savesphere.mail-connector-polled',
  'savesphere.import-staged', 'savesphere.import-committed', 'savesphere.import-cancelled',
  'savesphere.ink-recognized', 'savesphere.annotation-layer-created', 'savesphere.pdf-export-annotated',
  'savesphere.ocr-completed', 'savesphere.ocr-failed', 'savesphere.recognition-backfill-started', 'savesphere.recognition-backfill-completed', 'savesphere.recognition-engine-changed',
  'savesphere.canvas-created',
  'savesphere.type-created', 'savesphere.type-updated', 'savesphere.type-deleted', 'savesphere.property-defined', 'savesphere.property-changed',
  'savesphere.view-created', 'savesphere.view-updated', 'savesphere.view-deleted',
  'savesphere.saved-search-created', 'savesphere.saved-search-updated', 'savesphere.saved-search-deleted', 'savesphere.smart-collection-frozen',
  'savesphere.task-completed', 'savesphere.task-completion-undone', 'savesphere.task-skipped', 'savesphere.task-skip-undone',
  'savesphere.reminder-created', 'savesphere.reminder-updated', 'savesphere.reminder-deleted',
  'savesphere.journal-opened',
  'savesphere.cards-created', 'savesphere.card-reviewed', 'savesphere.cards-reset', 'savesphere.deck-exported',
  'savesphere.ai-task-enabled', 'savesphere.ai-task-disabled', 'savesphere.ai-provider-added', 'savesphere.ai-provider-removed', 'savesphere.ai-provider-failed', 'savesphere.ai-key-set', 'savesphere.ai-key-cleared',
  'savesphere.ai-call', 'savesphere.ai-spend-cap-set', 'savesphere.ai-spend-cap-exceeded',
  'savesphere.embedding-model-set', 'savesphere.embeddings-rebuilt',
  'savesphere.transcription-completed', 'savesphere.transcription-model-set',
  'savesphere.ai-proposal-applied', 'savesphere.ai-proposal-rejected', 'savesphere.ai-proposal-undone', 'savesphere.ai-pin-set', 'savesphere.ai-pin-removed',
  'savesphere.copilot-thread-created', 'savesphere.copilot-thread-deleted', 'savesphere.copilot-answer',
  'savesphere.summary-created', 'savesphere.summary-deleted',
  'savesphere.resurface-updated',
  // Comments (32-SS6, Milestone 1073, PD-276): ids only, never a body or a quote; the actor is the owner or the guest.
  'savesphere.comment-created', 'savesphere.comment-updated', 'savesphere.comment-deleted', 'savesphere.comment-thread-resolved', 'savesphere.comment-thread-reopened',
  'savesphere.notification-sent', 'savesphere.notification-permission-denied', 'savesphere.notification-consent-changed',
  'savesphere.handwriting-model-consent', 'savesphere.image-links-upgraded',
  'savesphere.email-digest-sent', 'savesphere.mail-send-scope-granted', 'savesphere.mail-send-scope-revoked',
  // The invite email (Milestone 1079): sent or failed, by invite and connection id; never an address or the link.
  'guest.invite-emailed',
  'guest.invited', 'guest.invite-revoked', 'guest.redeemed', 'guest.signed-in', 'guest.refused', 'guest.session-revoked', 'guest.revoked',
  'guest.item-created', 'guest.item-trashed', 'guest.item-moved', 'guest.item-restored',
  // A guest renamed something, changed tags or a property, or added a file (Milestone 1069).
  'guest.item-updated',
  // Content leaving through a guest (Milestone 1058): a file download (at most one row per guest and file an hour) and every export.
  'guest.downloaded', 'guest.exported',
  // One row when a guest's download and export rows reach the hourly bound (Milestone 1060).
  'guest.audit-limited',
  'share.created', 'share.updated', 'share.revoked', 'share.preset-created', 'share.preset-updated', 'share.preset-deleted',
  'sharing.enabled', 'sharing.disabled', 'sharing.paused', 'sharing.resumed',
  // The owner took guest-written content as their own (Milestone 1076, PD-280): ids only.
  'sharing.treated-as-mine',
  // Public links (32-SS6, Milestone 1061). Visits are not audited (they are counted per link per day); refusals are bounded per hour, then one `public-link.audit-limited` row (PD-281).
  'public-link.created', 'public-link.updated', 'public-link.revoked', 'public-link.refused', 'public-link.audit-limited',
] as const;
export type HubAuditEvent = (typeof HUB_AUDIT_EVENTS)[number];

export const HUB_AUDIT_ACTOR_KINDS = ['owner', 'device', 'system', 'cli', 'anonymous', 'guest'] as const;
export type HubAuditActorKind = (typeof HUB_AUDIT_ACTOR_KINDS)[number];

export const HUB_AUDIT_OUTCOMES = ['success', 'failure', 'denied'] as const;
export type HubAuditOutcome = (typeof HUB_AUDIT_OUTCOMES)[number];

export function isHubAuditEvent(value: string): value is HubAuditEvent {
  return (HUB_AUDIT_EVENTS as readonly string[]).includes(value);
}
