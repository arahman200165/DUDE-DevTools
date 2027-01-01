import { Component, DestroyRef, inject, signal } from '@angular/core';
import type { AuditListEvent, ConfirmPreview, SecurityAlert, SessionInfo } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { refetchOnHubChange } from '../../../core/hub-events/refetch-on-hub-change';
import { HubSignOutCancelled } from '../../../core/savesphere/savesphere-capture-sign-out.service';
import { HubWebSignOut } from '../../../core/hub-web/hub-web-sign-out.service';
import { PlatformService } from '../../../core/platform/platform.service';
import { MIN_PASSWORD_LENGTH, RetryCountdown, describeHubError } from '../../hub/hub-utils';
import { RecoveryCodesDisplay } from '../../hub/recovery-codes-display';
import { GoogleAccountsPanel } from './hub/google-accounts-panel';
import { HubOwnerSession } from './hub/hub-owner-session.service';
import { PasswordField } from '../../../shared/components/password-field/password-field';

/** Human names for the closed `HUB_AUDIT_EVENTS` list; an unknown (newer) event falls back to its raw name. */
export const AUDIT_EVENT_LABELS: Readonly<Record<string, string>> = {
  'hub.started': 'Hub started',
  'hub.bootstrap': 'Hub set up',
  'owner.sign-in': 'Owner signed in',
  'owner.sign-out': 'Owner signed out',
  'owner.password-changed': 'Password changed',
  'owner.recovery-code-used': 'Recovery code used',
  'owner.recovery-codes-regenerated': 'Recovery codes regenerated',
  'owner.reset-local': 'Owner reset from the Hub machine',
  'owner.recovery-device': 'Recovery by a trusted device',
  'session.revoked': 'Session revoked',
  'session.revoked-all': 'All other sessions revoked',
  'pairing.created': 'Pairing code created',
  'owner.phone-signed-in': 'Phone signed in as owner',
  'owner.phone-token-issued': 'Phone used its owner sign-in',
  'owner.phone-signed-out': 'Phone owner sign-in ended',
  'device.enrolled': 'Device enrolled',
  'device.renamed': 'Device renamed',
  'device.notifications-access-changed': 'Notification access changed',
  'device.revoked': 'Device revoked',
  'device.revoked-attempt': 'Revoked device tried to connect',
  'device.unenrolled': 'Device unenrolled',
  'device.recovery-trust-changed': 'Device recovery trust changed',
  'device.token-issued': 'Device token issued',
  'auth.failure': 'Authentication failed',
  'tls.rotation-staged': 'Certificate rotation staged',
  'tls.rotation-activated': 'Certificate rotation activated',
  'tls.names-changed': 'Certificate names changed',
  'tls.ca-created': 'Local CA created',
  'tls.renewed': 'Certificate renewed',
  'tls.import-staged': 'Imported certificate staged',
  'tls.acme-issued': 'ACME certificate staged',
  'tls.acme-failed': 'ACME certificate request failed',
  'tls.proxy-pin-staged': 'Proxy certificate pin staged',
  'tls.proxy-pin-activated': 'Proxy certificate pin activated',
  'tls.proxy-pin-removed': 'Proxy certificate pin removed',
  'network.mode-changed': 'Network mode changed',
  'network.proxy-changed': 'Reverse proxy changed',
  'network.exposure-mode-changed': 'Exposure mode changed',
  'network.address-changed': 'Hub address changed',
  'throttle.locked': 'Sign-in locked after failures',
  'purge.previewed': 'Purge previewed',
  'purge.applied': 'Purge applied',
  'web.attached': 'Browser attached',
  'web.access-changed': 'Web access changed',
  'hub.diagnostics-viewed': 'Endpoint diagnostics viewed',
  'security.ip-blocked': 'Address blocked',
  'security.ip-unblocked': 'Address unblocked',
  'security.audit-ips-changed': 'Audit address recording changed',
  'owner.step-up': 'Owner confirmed with password',
  'session.rotated': 'Session renewed',
  'oidc.configured': 'Google sign-in configured',
  'oidc.signin': 'Signed in with Google',
  'oidc.signin-failed': 'Google sign-in failed',
  'oidc.refused-account': 'Unlinked Google account refused',
  'oidc.link-started': 'Google link started',
  'oidc.link': 'Google account linked',
  'oidc.unlink': 'Google account unlinked',
  'oidc.unreachable': 'Google could not be reached',
  'ingest.token-created': 'Ingest token created',
  'ingest.token-revoked': 'Ingest token revoked',
  'ingest.auth-failed': 'Ingest token refused',
  'upload.created': 'Upload started',
  'upload.completed': 'Upload completed',
  'upload.aborted': 'Upload cancelled',
  'upload.failed': 'Upload failed verification',
  'upload.expired': 'Upload expired',
  'network.reachability-verified': 'Internet reachability verified',
  'sync.pushed': 'Changes pushed',
  'sync.snapshot': 'Sync snapshot taken',
  'sync.state-reported': 'Sync state reported',
  'sync.compacted': 'Sync history compacted',
  'sync.environment-clear-previewed': 'Environment clear previewed',
  'sync.environment-cleared': 'Environment cleared',
  'backup.create-previewed': 'Backup previewed',
  'backup.created': 'Backup created',
  'backup.failed': 'Backup failed',
  'backup.transferred': 'Hub retired for transfer',
  'backup.reactivated': 'Retired Hub returned to service',
  'backup.restore-previewed': 'Restore previewed',
  'backup.restored': 'Hub restored from a backup',
  'backup.scheduled': 'Backup schedule changed',
  'backup.pruned': 'Old backups pruned',
  'backup.v2-created': 'Backup written to a destination',
  'backup.v2-failed': 'Backup to a destination failed',
  'backup.v2-verified': 'Backup verified',
  'backup.v2-pruned': 'Destination pruned',
  'backup.destination-added': 'Backup destination added',
  'backup.drive-authorized': 'Google Drive backup authorized',
  'backup.onedrive-authorized': 'OneDrive backup authorized',
  'backup.destination-removed': 'Backup destination removed',
  'backup.rewrapped': 'Backup passphrase changed',
  'backup.drill-passed': 'Restore drill passed',
  'backup.drill-failed': 'Restore drill failed',
  'collab.history-restored': 'Document version restored',
  'collab.document-kept': 'Document kept on the Hub',
  'collab.document-deleted': 'Kept document deleted',
  'blobs.verify-failed': 'Attachment failed its integrity check',
  'blobs.gc-applied': 'Unused attachments removed',
  'provisioning.run': 'Hub storage provisioned',
  'tunnel.enabled': 'Cloudflare Tunnel turned on',
  'tunnel.disabled': 'Cloudflare Tunnel turned off',
  'tunnel.token-set': 'Tunnel connector token stored',
  'tunnel.degraded': 'Tunnel connection degraded',
  'standby.granted': 'Warm standby access granted',
  'standby.revoked': 'Warm standby access revoked',
  'standby.denied': 'Standby pull refused (no grant)',
  'standby.pulled': 'Standby copied a backup',
  'power.changed': 'Power policy changed',
  'power.reverted': 'Power policy reverted',
  'power.regressed': 'Computer may sleep again',
  'savesphere.doc-refused': 'Note change refused (over a size limit)',
  'savesphere.doc-repaired': 'Duplicate note block IDs repaired',
  'savesphere.doc-prepared': 'Note prepared for a guest',
  'guest.invited': 'Guest invited',
  'guest.invite-revoked': 'Guest invitation revoked',
  'guest.invite-emailed': 'Guest invitation emailed',
  'guest.redeemed': 'Guest accepted an invitation',
  'guest.signed-in': 'Guest signed in',
  'guest.downloaded': 'Guest downloaded a file',
  'guest.exported': 'Guest exported shared content',
  'guest.audit-limited': 'Guest download records capped for an hour',
  'guest.refused': 'Guest sign-in refused',
  'guest.session-revoked': 'Guest session ended',
  'guest.revoked': 'Guest removed',
  'guest.item-created': 'Guest created an item',
  'guest.item-trashed': 'Guest moved an item to the trash',
  'guest.item-moved': 'Guest moved an item',
  'guest.item-restored': 'Guest restored an item',
  'guest.item-updated': 'Guest changed an item',
  'share.created': 'Share created',
  'share.updated': 'Share changed',
  'share.revoked': 'Share ended',
  'share.preset-created': 'Sharing preset created',
  'share.preset-updated': 'Sharing preset changed',
  'share.preset-deleted': 'Sharing preset deleted',
  'sharing.enabled': 'Sharing turned on',
  'sharing.disabled': 'Sharing turned off',
  'sharing.paused': 'Sharing paused',
  'sharing.treated-as-mine': 'Guest content marked as mine',
  'sharing.resumed': 'Sharing resumed',
  'public-link.created': 'Public link created',
  'public-link.updated': 'Public link changed',
  'public-link.revoked': 'Public link revoked',
  'public-link.refused': 'Public link refused',
  'public-link.audit-limited': 'Public link refusal records capped for an hour',
  'savesphere.item-created': 'Note or file created',
  'savesphere.item-updated': 'Note or file details changed',
  'savesphere.item-trashed': 'Note or file moved to the trash',
  'savesphere.item-restored': 'Note or file restored from the trash',
  'savesphere.item-conflict-copied': 'Conflicting edit kept as a copy',
  'savesphere.collection-created': 'Notebook or collection created',
  'savesphere.collection-updated': 'Notebook or collection changed',
  'savesphere.collection-trashed': 'Notebook or collection moved to the trash',
  'savesphere.collection-restored': 'Notebook or collection restored from the trash',
  'savesphere.attachment-added': 'File attached to a note or saved as a file item',
  'savesphere.ink-recognized': 'Handwriting in a note recognized by the Hub',
  'savesphere.annotation-layer-created': 'Annotation layer started for a PDF',
  'savesphere.pdf-export-annotated': 'Annotated copy of a PDF exported',
  'savesphere.ocr-completed': 'Text recognized in a scan or image',
  'savesphere.ocr-failed': 'Text recognition of a scan or image failed',
  'savesphere.recognition-backfill-started': 'Re-running text recognition started',
  'savesphere.recognition-backfill-completed': 'Re-running text recognition finished',
  'savesphere.recognition-engine-changed': 'The set of text recognition engines on the Hub changed',
  'savesphere.canvas-created': 'Canvas created',
  'savesphere.type-created': 'Item type created',
  'savesphere.type-updated': 'Item type changed',
  'savesphere.type-deleted': 'Item type deleted',
  'savesphere.property-defined': 'Property defined on a type',
  'savesphere.property-changed': 'Property changed or removed',
  'savesphere.view-created': 'View created',
  'savesphere.view-updated': 'View changed',
  'savesphere.view-deleted': 'View deleted',
  'savesphere.saved-search-created': 'Saved search created',
  'savesphere.saved-search-updated': 'Saved search changed',
  'savesphere.saved-search-deleted': 'Saved search deleted',
  'savesphere.smart-collection-frozen': 'Smart collection frozen into a normal collection',
  'savesphere.task-completed': 'Task completed',
  'savesphere.task-completion-undone': 'Task completion undone',
  'savesphere.task-skipped': 'Recurring task occurrence skipped',
  'savesphere.task-skip-undone': 'Recurring task skip undone',
  'savesphere.reminder-created': 'Reminder created',
  'savesphere.reminder-updated': 'Reminder changed',
  'savesphere.reminder-deleted': 'Reminder deleted',
  'savesphere.journal-opened': 'Journal entry opened',
  'savesphere.cards-created': 'Flashcards made from a note',
  'savesphere.card-reviewed': 'Flashcard reviewed',
  'savesphere.cards-reset': 'Flashcard scheduling reset',
  'savesphere.deck-exported': 'Flashcard deck exported',
  'savesphere.ai-task-enabled': 'AI task turned on',
  'savesphere.ai-task-disabled': 'AI task turned off',
  'savesphere.ai-provider-added': 'AI provider added',
  'savesphere.ai-provider-removed': 'AI provider removed',
  'savesphere.ai-provider-failed': 'AI provider call failed',
  'savesphere.ai-key-set': 'AI provider key stored',
  'savesphere.ai-key-cleared': 'AI provider key cleared',
  'savesphere.ai-call': 'AI call made',
  'savesphere.ai-spend-cap-set': 'AI monthly spend cap changed',
  'savesphere.ai-spend-cap-exceeded': 'AI call refused: spend cap reached',
  'savesphere.embedding-model-set': 'Embedding model set',
  'savesphere.embeddings-rebuilt': 'Search embeddings rebuilt or repaired',
  'savesphere.transcription-completed': 'Recording transcribed',
  'savesphere.transcription-model-set': 'Transcription model chosen or installed',
  'savesphere.ai-proposal-applied': 'AI organization suggestion applied',
  'savesphere.ai-proposal-rejected': 'AI organization suggestion rejected',
  'savesphere.ai-proposal-undone': 'AI organization change undone',
  'savesphere.ai-pin-set': 'Item field pinned against AI changes',
  'savesphere.ai-pin-removed': 'Item field pin removed',
  'savesphere.copilot-answer': 'Copilot question answered',
  'savesphere.copilot-thread-created': 'Copilot conversation started',
  'savesphere.copilot-thread-deleted': 'Copilot conversation deleted',
  'savesphere.summary-created': 'AI summary created',
  'savesphere.summary-deleted': 'AI summary deleted',
  'savesphere.resurface-updated': 'Resurfacing choice changed',
  'savesphere.comment-created': 'Comment added',
  'savesphere.comment-updated': 'Comment changed',
  'savesphere.comment-deleted': 'Comment deleted',
  'savesphere.comment-thread-resolved': 'Comment thread resolved',
  'savesphere.comment-thread-reopened': 'Comment thread reopened',
  'savesphere.notification-sent': 'Notification shown or previewed',
  'savesphere.notification-consent-changed': 'Notification choice changed on a device',
  'savesphere.handwriting-model-consent': 'Handwriting model download answered on a device',
  'savesphere.image-links-upgraded': 'Linked images shown inline in a note',
  'savesphere.notification-permission-denied': 'Notification permission refused on a device',
  'savesphere.email-digest-sent': 'Email digest sent',
  'savesphere.mail-send-scope-granted': 'Permission to send the email digest granted',
  'savesphere.mail-send-scope-revoked': 'Permission to send the email digest revoked',
  'savesphere.attachment-trashed': 'Attachment moved to the trash',
  'savesphere.attachment-restored': 'Attachment restored from the trash',
  'savesphere.history-thinned': 'Old note history thinned',
  'savesphere.version-named': 'A version of a note saved with a name',
  'savesphere.version-restored': 'Earlier version of a note or file restored',
  'savesphere.settings-changed': 'SaveSphere setting changed',
  'savesphere.item-purged': 'Items in the trash permanently deleted',
  'savesphere.purge-desktop': 'Items in the trash permanently deleted from the desktop app',
  'savesphere.trash-expiry-marked': 'Trashed items marked as ready to delete',
  'savesphere.replica-enabled': 'A device started setting up a SaveSphere replica',
  'savesphere.replica-confirmed': 'A device confirmed its SaveSphere replica and storage budget',
  'savesphere.replica-disabled': 'A device stopped its SaveSphere replica',
  'savesphere.replica-refused': 'A device was refused SaveSphere sync (not enabled)',
  'savesphere.vault-created': 'Vault created',
  'savesphere.vault-unlocked': 'Vault unlocked',
  'savesphere.vault-locked': 'Vault locked',
  'savesphere.vault-unlock-failed': 'Vault unlock failed',
  'savesphere.vault-recovery-used': 'Vault opened with the recovery key',
  'savesphere.vault-secret-copied': 'A vault secret was copied',
  'savesphere.vault-rotated': 'Vault key rotated',
  'savesphere.vault-destroyed': 'Vault permanently destroyed',
  'savesphere.item-moved-to-vault': 'Item moved into the vault',
  'savesphere.item-opened': 'Item opened',
  'savesphere.vault-file-added': 'File added to the vault',
  'savesphere.vault-file-read': 'Vault file opened',
  'savesphere.vault-file-deleted': 'Vault file permanently deleted',
  'savesphere.vault-token-minted': 'Phone vault access granted',
  'savesphere.vault-token-denied': 'Phone vault access refused',
  'savesphere.vault-desktop-unlock': 'Vault unlocked from the desktop app',
  'savesphere.vault-desktop-lock': 'Vault locked from the desktop app',
  'savesphere.export-created': 'SaveSphere export made',
  'savesphere.export-vault-included': 'SaveSphere export included the vault (encrypted with an export passphrase)',
  'savesphere.export-deleted': 'SaveSphere export deleted',
  'savesphere.import-completed': 'SaveSphere import completed',
  'savesphere.import-refused': 'SaveSphere import refused (the package failed verification or the request was not allowed)',
  'savesphere.capture-received': 'SaveSphere capture saved (a note, bookmark or file item was created)',
  'savesphere.capture-duplicate': 'SaveSphere capture matched an item you already have (seen again)',
  'savesphere.capture-versioned': 'SaveSphere capture became a new version of a watched file you already have (counts only, never a path or a name)',
  'savesphere.capture-refused': 'SaveSphere capture refused (it was invalid, too large or named an upload that cannot be used)',
  'savesphere.ingest-origin-changed': 'SaveSphere extension-origin allowlist changed (counts only, no origin is recorded)',
  'savesphere.fetch-blocked': 'SaveSphere link fetch refused (the address was not a public web address; the reason and host name are recorded, never the link)',
  'savesphere.archive-completed': 'SaveSphere archived the original of a video or social bookmark (the size is recorded, never the link)',
  'savesphere.archive-refused': 'SaveSphere did not archive a bookmark (the closed reason is recorded, never the link)',
  'savesphere.inbox-triaged': 'SaveSphere inbox items filed, tagged, archived, trashed, marked done or snoozed (the action and counts are recorded, never titles)',
  'savesphere.mail-received': 'SaveSphere kept a message forwarded to the save address (the note, the size and how the sender was verified are recorded, never the sender, subject or text)',
  'savesphere.mail-dropped': 'SaveSphere dropped a forwarded message (the closed reason and the size are recorded, never the sender, subject or text)',
  'savesphere.mail-settings-updated': 'SaveSphere mail sender allowlist replaced (only the counts are recorded, never an address)',
  'savesphere.mail-connection-changed': 'SaveSphere changed a Gmail, Microsoft or IMAP connection (linked, relinked, label or watch changed, Teams turned on or off, paused or resumed, removed or needing the account linked again; only the connection id and the kind of change are recorded, never an address or a token)',
  'savesphere.mail-connector-polled': 'SaveSphere polled a Gmail, Microsoft or IMAP connection (only counts and a closed outcome are recorded, never a message id, a subject or an address)',
  'savesphere.import-staged': 'SaveSphere staged an export for import (the run, the importer kind and the size are recorded, never a file name or any content)',
  'savesphere.import-committed': 'SaveSphere committed a staged import to the library (the run and counts of items created, versioned and unchanged are recorded, never titles)',
  'savesphere.import-cancelled': 'SaveSphere cancelled an import run (the run and its state are recorded)',
  'savesphere.mail-worker-deployed': 'SaveSphere deployed or redeployed the save address Email Worker on Cloudflare (only the closed result and step outcomes are recorded, never the API token, the zone or the domain)',
};

export function auditEventLabel(event: string): string {
  return AUDIT_EVENT_LABELS[event] ?? event;
}

/** `{a: 1, b: 'x'}` as `a=1 b=x`; nested values are compacted to JSON and long values are shortened. */
export function auditDetailText(detail: Readonly<Record<string, unknown>> | null): string {
  if (detail === null) return '';
  return Object.entries(detail)
    .map(([key, value]) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return `${key}=${text.length > 48 ? `${text.slice(0, 47)}…` : text}`;
    })
    .join(' ');
}

/** A short "Browser on OS" label from a user agent; falls back to a truncated raw string. */
export function shortUserAgent(userAgent: string | null): string {
  if (userAgent === null || userAgent === '') return 'Unknown client';
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /Firefox\//.test(userAgent) ? 'Firefox' : /Electron\//.test(userAgent) ? 'DUDE-DevTools desktop' : /Chrome\//.test(userAgent) ? 'Chrome' : /Safari\//.test(userAgent) ? 'Safari' : null;
  const os = /Windows/.test(userAgent) ? 'Windows' : /Android/.test(userAgent) ? 'Android' : /iPhone|iPad/.test(userAgent) ? 'iOS' : /Mac OS X/.test(userAgent) ? 'macOS' : /Linux/.test(userAgent) ? 'Linux' : null;
  if (browser !== null) return os === null ? browser : `${browser} on ${os}`;
  return userAgent.length > 40 ? `${userAgent.slice(0, 39)}…` : userAgent;
}

export function formatHubTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

type RevokeAllState =
  | { readonly type: 'idle' }
  | { readonly type: 'preview'; readonly preview: ConfirmPreview }
  | { readonly type: 'working' };

type CodesState =
  | { readonly type: 'idle' }
  | { readonly type: 'preview'; readonly preview: ConfirmPreview }
  | { readonly type: 'working' }
  | { readonly type: 'show'; readonly codes: readonly string[] };

/**
 * Settings > Security & Sessions. Destructive-Action Contract: "Sign out all other sessions" and "Generate new
 * recovery codes" each PREVIEW first (nothing changes), and only the explicit Confirm applies, with the token
 * the preview returned. Cancel discards the preview. New recovery codes live only in component state.
 */
@Component({
  selector: 'app-security-settings',
  imports: [PasswordField, RecoveryCodesDisplay, GoogleAccountsPanel],
  templateUrl: './security-settings.html',
})
export class SecuritySettings {
  private readonly admin = inject(HUB_ADMIN);
  private readonly platform = inject(PlatformService);
  private readonly webSignOut = inject(HubWebSignOut);
  private readonly ownerSession = inject(HubOwnerSession);

  protected readonly sessions = signal<readonly SessionInfo[]>([]);
  protected readonly sessionsLoaded = signal(false);
  protected readonly sessionsError = signal('');
  protected readonly sessionNotice = signal('');
  protected readonly revokeAll = signal<RevokeAllState>({ type: 'idle' });
  protected readonly revokeAllError = signal('');

  protected readonly remainingCodes = signal<number | null>(null);
  protected readonly codes = signal<CodesState>({ type: 'idle' });
  protected readonly codesError = signal('');

  protected readonly currentPassword = signal('');
  protected readonly newPassword = signal('');
  protected readonly confirmPassword = signal('');
  protected readonly passwordBusy = signal(false);
  protected readonly passwordError = signal('');
  protected readonly passwordDone = signal(false);
  protected readonly passwordCountdown = new RetryCountdown();
  protected readonly minPassword = MIN_PASSWORD_LENGTH;

  protected readonly audit = signal<readonly AuditListEvent[]>([]);
  protected readonly auditNext = signal<number | null>(null);
  protected readonly auditLoaded = signal(false);
  protected readonly auditBusy = signal(false);
  protected readonly auditError = signal('');

  protected readonly alerts = signal<readonly SecurityAlert[]>([]);
  protected readonly alertsUnseen = signal(0);
  protected readonly alertsSeenSeq = signal(0);
  protected readonly alertsLoaded = signal(false);
  protected readonly alertsBusy = signal(false);
  protected readonly alertsError = signal('');

  protected readonly auditLabel = auditEventLabel;
  protected readonly auditDetail = auditDetailText;
  protected readonly shortAgent = shortUserAgent;
  protected readonly formatTime = formatHubTime;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.codes.set({ type: 'idle' });
      this.currentPassword.set('');
      this.newPassword.set('');
      this.confirmPassword.set('');
    });
    void this.loadSessions();
    void this.loadRemainingCodes();
    void this.loadAudit(true);
    void this.loadAlerts();
    // A security alert was raised or marked seen elsewhere (PD-113): refetch the read-only list. The password and recovery-code
    // flows below are separate state, so none of them resets.
    refetchOnHubChange('alerts', () => void this.loadAlerts(), { when: () => this.alertsLoaded() && !this.alertsBusy() });
  }

  protected async loadAlerts(): Promise<void> {
    try {
      const result = await this.admin.listSecurityAlerts();
      this.alerts.set(result.alerts);
      this.alertsUnseen.set(result.unseen);
      this.alertsSeenSeq.set(result.seenSeq);
      this.alertsError.set('');
    } catch (e) {
      this.alertsError.set(describeHubError(e).message);
    } finally {
      this.alertsLoaded.set(true);
    }
  }

  protected isUnseen(alert: SecurityAlert): boolean {
    return alert.seq > this.alertsSeenSeq();
  }

  protected async markAlertsSeen(): Promise<void> {
    if (this.alertsBusy() || this.alerts().length === 0) return;
    this.alertsBusy.set(true);
    try {
      await this.admin.markSecurityAlertsSeen(Math.max(...this.alerts().map((a) => a.seq)));
      await this.loadAlerts();
    } catch (e) {
      this.alertsError.set(describeHubError(e).message);
    } finally {
      this.alertsBusy.set(false);
    }
  }

  protected async loadSessions(): Promise<void> {
    try {
      this.sessions.set(await this.admin.listSessions());
      this.sessionsError.set('');
    } catch (e) {
      this.sessionsError.set(describeHubError(e).message);
    } finally {
      this.sessionsLoaded.set(true);
    }
  }

  private async loadRemainingCodes(): Promise<void> {
    try {
      this.remainingCodes.set((await this.admin.currentSession()).owner.remainingRecoveryCodes);
    } catch {
      // Only the Hub-served build exposes the owner record; elsewhere the count appears in the regeneration preview.
    }
  }

  protected async revokeSession(session: SessionInfo): Promise<void> {
    this.sessionNotice.set('');
    this.sessionsError.set('');
    try {
      if (session.current) {
        if (this.platform.hostKind === 'hub-web') {
          await this.webSignOut.request(() => this.admin.ownerSignOut());
          await this.webSignOut.completeSignOut();
          return;
        }
        await this.admin.ownerSignOut();
        this.ownerSession.markSignedOut();
        this.sessionNotice.set('Signed out.');
      } else {
        await this.admin.revokeSession(session.sessionId);
        this.sessionNotice.set('Session revoked.');
      }
      await this.loadSessions();
    } catch (e) {
      // The owner cancelled the unsent-captures warning: nothing changed.
      if (e instanceof HubSignOutCancelled) return;
      this.sessionsError.set(describeHubError(e).message);
    }
  }

  protected otherSessionCount(): number {
    return this.sessions().filter((s) => !s.current).length;
  }

  protected async startRevokeAll(): Promise<void> {
    this.revokeAllError.set('');
    this.sessionNotice.set('');
    try {
      this.revokeAll.set({ type: 'preview', preview: await this.admin.revokeAllPreview() });
    } catch (e) {
      this.revokeAllError.set(describeHubError(e).message);
    }
  }

  protected revokeAllCount(): number {
    const state = this.revokeAll();
    return state.type === 'preview' ? (state.preview.summary.affectedSessions ?? this.otherSessionCount()) : 0;
  }

  protected cancelRevokeAll(): void {
    this.revokeAll.set({ type: 'idle' });
    this.revokeAllError.set('');
  }

  protected async confirmRevokeAll(): Promise<void> {
    const state = this.revokeAll();
    if (state.type !== 'preview') return;
    const count = this.revokeAllCount();
    this.revokeAll.set({ type: 'working' });
    try {
      await this.admin.revokeAll(state.preview.confirmToken);
      this.revokeAll.set({ type: 'idle' });
      this.sessionNotice.set(`Signed out ${count} other ${count === 1 ? 'session' : 'sessions'}.`);
      await this.loadSessions();
    } catch (e) {
      this.revokeAll.set({ type: 'idle' });
      const code = e instanceof HubAdminError ? e.code : '';
      this.revokeAllError.set(code === 'conflict' ? 'Sessions changed; review again.' : describeHubError(e).message);
      await this.loadSessions();
    }
  }

  protected async startCodes(): Promise<void> {
    this.codesError.set('');
    try {
      const preview = await this.admin.recoveryCodesPreview();
      if (preview.summary.remainingRecoveryCodes !== undefined) this.remainingCodes.set(preview.summary.remainingRecoveryCodes);
      this.codes.set({ type: 'preview', preview });
    } catch (e) {
      this.codesError.set(describeHubError(e).message);
    }
  }

  protected cancelCodes(): void {
    this.codes.set({ type: 'idle' });
    this.codesError.set('');
  }

  protected async confirmCodes(): Promise<void> {
    const state = this.codes();
    if (state.type !== 'preview') return;
    this.codes.set({ type: 'working' });
    try {
      const result = await this.admin.regenerateRecoveryCodes(state.preview.confirmToken);
      this.remainingCodes.set(result.recoveryCodes.length);
      this.codes.set({ type: 'show', codes: result.recoveryCodes });
    } catch (e) {
      this.codes.set({ type: 'idle' });
      const code = e instanceof HubAdminError ? e.code : '';
      this.codesError.set(code === 'conflict' || code === 'unauthorized' ? 'The confirmation expired. Review and try again.' : describeHubError(e).message);
    }
  }

  protected shownCodes(): readonly string[] {
    const state = this.codes();
    return state.type === 'show' ? state.codes : [];
  }

  protected dismissCodes(): void {
    this.codes.set({ type: 'idle' });
  }

  protected passwordValid(): boolean {
    return this.currentPassword() !== '' && this.newPassword().length >= MIN_PASSWORD_LENGTH && this.newPassword() === this.confirmPassword();
  }

  protected async changePassword(): Promise<void> {
    if (!this.passwordValid() || this.passwordBusy() || this.passwordCountdown.seconds() > 0) return;
    this.passwordBusy.set(true);
    this.passwordError.set('');
    this.passwordDone.set(false);
    try {
      await this.admin.changePassword(this.currentPassword(), this.newPassword());
      this.currentPassword.set('');
      this.newPassword.set('');
      this.confirmPassword.set('');
      this.passwordDone.set(true);
    } catch (e) {
      const d = describeHubError(e, { unauthorized: 'The current password is not correct.', forbidden: 'The current password is not correct.' });
      this.passwordError.set(d.message);
      this.passwordCountdown.start(d.retryAfterMs);
    } finally {
      this.passwordBusy.set(false);
    }
  }

  protected async loadAudit(first: boolean): Promise<void> {
    if (this.auditBusy()) return;
    this.auditBusy.set(true);
    try {
      const page = await this.admin.listAudit(first ? undefined : (this.auditNext() ?? undefined));
      this.audit.set(first ? page.events : [...this.audit(), ...page.events]);
      this.auditNext.set(page.nextBeforeSeq);
      this.auditError.set('');
    } catch (e) {
      this.auditError.set(describeHubError(e).message);
    } finally {
      this.auditBusy.set(false);
      this.auditLoaded.set(true);
    }
  }
}
