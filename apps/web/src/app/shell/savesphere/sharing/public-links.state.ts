import { signal } from '@angular/core';
import type { SaveSpherePublicLink, SaveSphereShareCandidatesResponse, SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import type { SharingGateway } from './sharing.port';
import { mapSharingError } from './sharing-errors';
import type { ShareMessage } from './share-dialog.state';

export const BAD_PASSWORD = 'A link password is at least 8 characters, or leave it empty.';
export const BAD_VIEW_LIMIT = 'The view limit is a whole number from 1, or leave it empty.';

export interface LinkForm {
  readonly password: string;
  /** Days, or 'never'. */
  readonly expiry: string;
  readonly viewLimit: string;
  readonly stripMetadata: boolean;
  readonly hideDownloads: boolean;
  readonly included: readonly string[];
}

const NEW_FORM: LinkForm = { password: '', expiry: '30', viewLimit: '', stripMetadata: true, hideDownloads: false, included: [] };

/** The public-link half of the Share dialog (32-SS6, Milestone 1078; PD-277). The new link's address is held in memory only, until the dialog closes. */
export class PublicLinksState {
  readonly status = signal<'loading' | 'ready' | 'error'>('loading');
  readonly loadError = signal<string | null>(null);
  readonly links = signal<readonly SaveSpherePublicLink[]>([]);
  readonly candidates = signal<SaveSphereShareCandidatesResponse | null>(null);
  readonly form = signal<LinkForm>(NEW_FORM);
  readonly created = signal<string | null>(null);
  readonly busy = signal(false);
  readonly message = signal<ShareMessage | null>(null);

  constructor(private readonly gateway: SharingGateway, private readonly target: SaveSphereShareTarget, private readonly origin: string) {}

  async load(): Promise<void> {
    this.status.set('loading');
    try {
      this.links.set(await this.gateway.links(this.target));
      this.status.set('ready');
    } catch (error) {
      this.loadError.set(mapSharingError(error).message);
      this.status.set('error');
      return;
    }
    // The linked-item list is extra: without it a link is still made, of the target alone.
    this.candidates.set(await this.gateway.linkCandidates({ target: this.target }).catch(() => null));
  }

  patch(change: Partial<LinkForm>): void {
    this.form.update((form) => ({ ...form, ...change }));
  }

  toggleIncluded(itemId: string, on: boolean): void {
    const rest = this.form().included.filter((id) => id !== itemId);
    this.patch({ included: on ? [...rest, itemId] : rest });
  }

  async create(): Promise<void> {
    const form = this.form();
    if (form.password !== '' && [...form.password].length < 8) return this.message.set({ kind: 'error', text: BAD_PASSWORD });
    const limit = form.viewLimit.trim() === '' ? null : Number(form.viewLimit);
    if (limit !== null && !(Number.isInteger(limit) && limit >= 1 && limit <= 1_000_000)) return this.message.set({ kind: 'error', text: BAD_VIEW_LIMIT });
    await this.run(async () => {
      const result = await this.gateway.createLink({
        target: this.target,
        includedItemIds: [...form.included],
        ...(form.password === '' ? {} : { password: form.password }),
        expiresInDays: form.expiry === 'never' ? null : Number(form.expiry),
        viewLimit: limit,
        stripMetadata: form.stripMetadata,
        hideDownloads: form.hideDownloads,
      });
      this.created.set(result.url ?? `${this.origin}${result.path}`);
      this.form.set(NEW_FORM);
      this.links.set(await this.gateway.links(this.target));
    });
  }

  async revoke(linkId: string): Promise<void> {
    await this.run(async () => {
      await this.gateway.revokeLink(linkId);
      this.created.set(null);
      this.links.set(await this.gateway.links(this.target));
      this.message.set({ kind: 'info', text: 'Link revoked. It stops working at once.' });
    });
  }

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      await work();
    } catch (error) {
      this.message.set({ kind: 'error', text: mapSharingError(error).message });
    } finally {
      this.busy.set(false);
    }
  }
}
