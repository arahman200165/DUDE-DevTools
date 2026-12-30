import type { DigestFailureCode, DigestSendProvider, SaveSphereInviteEmailResult, SaveSphereInviteMailState } from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { DigestSendError } from '../mail/mail-send-access.js';
import type { MailSendAccess } from '../mail/mail-send-access.js';
import { sendInvite } from './invite-mail-sender.js';

/**
 * Emailing guest invites (32-SS6, Milestone 1079, PD-269). The provider's send grant is the digest's; because it was given for the owner's own digest, the Hub also records that the owner allowed ONE connection to
 * email invites. That choice and the instants of recent sends (for the limits) are the `savesphere.db` `settings` row `notify.invite-mail`; no address, link or token is in it. A send happens inside the invite
 * request, from memory: nothing is queued or retried, so the link exists only in the answer and in the message.
 */
export const INVITE_MAIL_ROW = 'notify.invite-mail';
export const INVITE_MAIL_HOURLY_MAX = 10;
export const INVITE_MAIL_DAILY_MAX = 30;

interface Connector { send: MailSendAccess; list(): { connections: Array<{ id: string; accountHint: string }> } }

export interface InviteMailer {
  state(): SaveSphereInviteMailState;
  /** Records (an account id) or withdraws (null) the owner's consent. The account needs a send grant. */
  allow(accountId: string | null, actor: SaveSphereActor): SaveSphereInviteMailState;
  /** Never throws. */
  send(input: { inviteId: string; to: string; link: string }, actor: SaveSphereActor): Promise<SaveSphereInviteEmailResult>;
}

export function createInviteMailer(deps: { ctx: SaveSphereContext; gmail?: Connector | undefined; graph?: Connector | undefined; timeoutMs?: number; random?: (size: number) => Buffer }): InviteMailer {
  const { ctx } = deps;
  const db = ctx.db;

  const read = (): { accountId: string | null; sent: string[] } => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(INVITE_MAIL_ROW) as { value: string } | undefined;
    try {
      const raw = JSON.parse(row?.value ?? '{}') as { accountId?: unknown; sent?: unknown };
      return {
        accountId: typeof raw.accountId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.accountId) ? raw.accountId : null,
        sent: Array.isArray(raw.sent) ? raw.sent.filter((at): at is string => typeof at === 'string' && !Number.isNaN(Date.parse(at))).slice(-INVITE_MAIL_DAILY_MAX) : [],
      };
    } catch {
      return { accountId: null, sent: [] };
    }
  };
  const write = (value: { accountId: string | null; sent: string[] }): void => {
    db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(INVITE_MAIL_ROW, JSON.stringify(value), iso(ctx.now()));
  };

  const connectorOf = (provider: DigestSendProvider): Connector | undefined => (provider === 'gmail' ? deps.gmail : deps.graph);
  const accounts = (): SaveSphereInviteMailState['accounts'] => (['gmail', 'microsoft'] as const).flatMap((provider) => {
    try {
      const connector = connectorOf(provider);
      return (connector?.list().connections ?? []).map((c) => ({ id: c.id, provider, accountHint: c.accountHint.slice(0, 320), sendScopeGranted: connector!.send.hasSendGrant(c.id) === true }));
    } catch {
      return [];
    }
  });
  const state = (): SaveSphereInviteMailState => {
    const list = accounts();
    const { accountId } = read();
    return { accountId: list.some((a) => a.id === accountId && a.sendScopeGranted) ? accountId : null, accounts: list };
  };

  return {
    state,

    allow(accountId, actor) {
      if (accountId !== null) {
        const account = accounts().find((a) => a.id === accountId);
        if (account === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
        if (!account.sendScopeGranted) throw new SaveSphereError('invalid', 'Allow sending from that account first, under Settings, SaveSphere, Email digest.');
      }
      const before = read();
      if (before.accountId !== accountId) {
        commit(ctx, () => {
          write({ ...before, accountId });
          auditEvent(ctx, { event: 'savesphere.settings-changed', actor, at: ctx.now(), dedupeKey: `settings.changed:${ctx.newId()}`, detail: { setting: 'invite-mail', changed: accountId === null ? 'withdrawn' : 'account' } });
        });
      }
      return state();
    },

    async send(input, actor) {
      try {
        const stored = read();
        const account = accounts().find((a) => a.id === stored.accountId && a.sendScopeGranted);
        if (account === undefined) return { status: 'not-configured', code: null };
        const at = ctx.now();
        const recent = stored.sent.filter((sent) => at - Date.parse(sent) < 24 * 3600_000);
        if (recent.length >= INVITE_MAIL_DAILY_MAX || recent.filter((sent) => at - Date.parse(sent) < 3600_000).length >= INVITE_MAIL_HOURLY_MAX) return { status: 'rate-limited', code: null };
        // Counted before anything is awaited, so requests in flight cannot pass the limit together.
        write({ accountId: stored.accountId, sent: [...recent, iso(at)] });
        let code: DigestFailureCode | null;
        try {
          const opened = await connectorOf(account.provider)!.send.open(account.id);
          const result = await sendInvite(opened, { to: input.to, link: input.link, now: new Date(at), timeoutMs: deps.timeoutMs, random: deps.random });
          code = result.status === 'sent' ? null : result.code;
        } catch (error) {
          code = error instanceof DigestSendError ? error.code : 'internal';
        }
        commit(ctx, () => {
          auditEvent(ctx, {
            event: 'guest.invite-emailed', actor, at: ctx.now(), outcome: code === null ? 'success' : 'failure', dedupeKey: `guest.invite-emailed:${ctx.newId()}`,
            detail: { inviteId: input.inviteId, provider: account.provider, account: account.id, ...(code === null ? {} : { failure: code }) },
          });
        });
        return { status: code === null ? 'sent' : 'failed', code };
      } catch {
        return { status: 'failed', code: 'internal' };
      }
    },
  };
}
