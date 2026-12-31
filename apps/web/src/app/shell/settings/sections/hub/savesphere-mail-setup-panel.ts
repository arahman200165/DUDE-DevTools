import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import type { MailWorkerDeployRequest } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { describeHubError } from '../../../hub/hub-utils';
import {
  CLOUDFLARE_DISCLOSURE, CLOUDFLARE_ONE_TIME_STEP, CLOUDFLARE_TOKEN_NOTE, CLOUDFLARE_TOKEN_PERMISSIONS, EMPTY_MAIL_DEPLOY_FORM, TOKEN_SHAPE_MESSAGE, defaultHubUrl, describeDeployPreview, toDeployDetails,
  toDeployResultView, tokenShape, validateDeployForm, validateDomain, validateForwardTo, validateHubUrl, type DeployPreview, type DeployResultView, type MailDeployForm, type TokenShape,
} from '../../../../core/savesphere/savesphere-mail';
import { PasswordField } from '../../../../shared/components/password-field/password-field';

type Phase = 'edit' | 'preview' | 'working';
type Details = Omit<MailWorkerDeployRequest, 'apiToken'>;

/**
 * Settings > SaveSphere > Mail > Set up save@ with Cloudflare (32-SS3, Milestone 907 part B; PD-192). Calls `POST /api/v1/savesphere/mail/worker/deploy`, which uploads the embedded Email Worker to the
 * owner's Cloudflare account and routes `save@<domain>` to it. Hub web only.
 *
 * - **Two steps (Destructive-Action Contract; `remote-write` and `secret-management`).** "Review setup" only builds a preview of what will be created or updated and sends NOTHING; the separate
 *   "Set up save@" button in that preview is the one gesture that calls the Hub (which asks for the password: step-up). While the preview shows, the fields are read-only so the preview is what is sent.
 *   Rendering the panel, typing and reviewing never call the deploy.
 * - **The API token is write-only.** It exists only as the value of one `type=password` input with autocomplete off. No signal, form object, storage key, URL, log line or preview holds it: the panel
 *   keeps only a three-way shape (`empty`/`invalid`/`ok`) to enable the button, reads the value at the confirm click, clears the input in the same tick and hands the string to the call. After any outcome
 *   (done, failed or a cancelled password prompt) it has to be pasted again.
 * - The answer is closed words only: a headline, an instruction where one applies, and a checklist of the five steps. Nothing Cloudflare or the Hub wrote is shown.
 */
@Component({
  selector: 'app-savesphere-mail-setup-panel',
  imports: [PasswordField],
  template: `
    @if (supported) {
      <section data-setting class="flex flex-col gap-2" data-testid="mail-setup" aria-labelledby="mail-setup-h">
        <h3 id="mail-setup-h" class="text-ui-sm font-semibold text-text">Set up save@ with Cloudflare</h3>
        <p class="text-ui text-text-muted">
          This puts a small program (an Email Worker) in your own Cloudflare account that passes mail for save@your-domain to this Hub. You need a domain whose DNS is on Cloudflare and a short-lived API
          token.
        </p>
        <p class="text-ui text-text-muted" data-testid="mail-disclosure">{{ disclosure }}</p>
        <p class="rounded-sm border border-border bg-panel p-2 text-ui text-text" data-testid="mail-one-time-step">{{ oneTimeStep }}</p>

        <div class="flex flex-col gap-1 text-ui text-text-muted" data-testid="mail-permissions">
          <h4 class="text-ui font-semibold text-text">Create an API token with exactly these permissions</h4>
          <ul class="flex flex-col gap-0.5">
            @for (p of permissions; track p.permission) {
              <li class="text-text" data-testid="mail-permission"><span class="text-text-muted">{{ p.scope }}:</span> {{ p.permission }}</li>
            }
          </ul>
          <p>{{ tokenNote }}</p>
        </div>

        <form class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="mail-setup-form" aria-labelledby="mail-setup-form-h" autocomplete="off" (submit)="$event.preventDefault(); review()">
          <h4 id="mail-setup-form-h" class="text-ui font-semibold text-text">Your domain and Hub</h4>
          <label class="flex flex-col gap-1 text-ui text-text" for="mail-setup-domain">Domain in Cloudflare
            <input id="mail-setup-domain" type="text" class="rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text read-only:opacity-70" data-testid="mail-domain" autocomplete="off" spellcheck="false" autocapitalize="off"
              placeholder="example.com" [readOnly]="phase() !== 'edit'" [attr.aria-invalid]="domainProblem() ? 'true' : null" [attr.aria-describedby]="domainProblem() ? 'mail-domain-problem' : null"
              [value]="form().domain" (input)="setField('domain', $any($event.target).value)" />
          </label>
          @if (domainProblem(); as problem) { <p id="mail-domain-problem" class="text-ui-sm text-text-muted" data-testid="mail-domain-problem">{{ problem }}</p> }
          <label class="flex flex-col gap-1 text-ui text-text" for="mail-setup-hub-url">Public address of this Hub (https)
            <input id="mail-setup-hub-url" type="text" class="rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text read-only:opacity-70" data-testid="mail-hub-url" autocomplete="off" spellcheck="false" autocapitalize="off"
              placeholder="https://hub.example.com" [readOnly]="phase() !== 'edit'" [attr.aria-invalid]="hubUrlProblem() ? 'true' : null" [attr.aria-describedby]="hubUrlProblem() ? 'mail-hub-url-problem' : 'mail-hub-url-help'"
              [value]="form().hubUrl" (input)="setField('hubUrl', $any($event.target).value)" />
          </label>
          <p id="mail-hub-url-help" class="text-ui-sm text-text-muted">Cloudflare posts each message to this address, so it must be reachable from the internet.</p>
          @if (hubUrlProblem(); as problem) { <p id="mail-hub-url-problem" class="text-ui-sm text-text-muted" data-testid="mail-hub-url-problem">{{ problem }}</p> }
          <label class="flex flex-col gap-1 text-ui text-text" for="mail-setup-forward">Forward to, if this Hub is down (optional)
            <input id="mail-setup-forward" type="text" class="rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text read-only:opacity-70" data-testid="mail-forward-to" autocomplete="off" spellcheck="false" autocapitalize="off"
              placeholder="you@example.net" [readOnly]="phase() !== 'edit'" [attr.aria-invalid]="forwardProblem() ? 'true' : null" [attr.aria-describedby]="forwardProblem() ? 'mail-forward-problem' : 'mail-forward-help'"
              [value]="form().forwardTo" (input)="setField('forwardTo', $any($event.target).value)" />
          </label>
          <p id="mail-forward-help" class="text-ui-sm text-text-muted">Must be a destination address you have already verified in Cloudflare Email Routing. Leave empty and the sender is asked to retry later instead.</p>
          @if (forwardProblem(); as problem) { <p id="mail-forward-problem" class="text-ui-sm text-text-muted" data-testid="mail-forward-problem">{{ problem }}</p> }
          <div class="flex flex-col gap-1 text-ui text-text">
            <label for="mail-setup-api-token">Cloudflare API token</label>
            <app-password-field label="API token">
              <input #apiToken id="mail-setup-api-token" type="password" class="min-w-0 flex-1 rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text read-only:opacity-70" data-testid="mail-api-token" autocomplete="off" spellcheck="false" autocapitalize="off"
                [readOnly]="phase() !== 'edit'" [attr.aria-invalid]="token() === 'invalid' ? 'true' : null" [attr.aria-describedby]="token() === 'invalid' ? 'mail-token-problem' : 'mail-token-help'"
                (input)="onTokenInput()" />
            </app-password-field>
          </div>
          <p id="mail-token-help" class="text-ui-sm text-text-muted">Used once and forgotten. It is cleared from this box as soon as you set up, so you paste it again for every run.</p>
          @if (token() === 'invalid') { <p id="mail-token-problem" class="text-ui-sm text-text-muted" data-testid="mail-token-problem">{{ tokenMessage }}</p> }

          @if (phase() === 'edit') {
            <div>
              <button type="submit" class="rounded-sm border border-border px-3 py-1 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="mail-review" [disabled]="!canReview()">Review setup</button>
            </div>
          }
        </form>

        @if (preview(); as p) {
          <div role="alertdialog" aria-labelledby="mail-preview-h" class="flex flex-col gap-2 rounded-sm border border-accent bg-panel p-2" data-testid="mail-preview">
            <h4 id="mail-preview-h" class="text-ui font-semibold text-text">Review: set up {{ p.address }}</h4>
            <p class="text-ui text-text-muted">Nothing has been sent yet. Setting up will do the following in your Cloudflare account and on this Hub:</p>
            <ol class="flex list-decimal flex-col gap-0.5 pl-4 text-ui text-text">
              @for (line of p.lines; track line) { <li data-testid="mail-preview-line">{{ line }}</li> }
            </ol>
            @if (p.forwardTo; as forward) { <p class="text-ui-sm text-text-muted" data-testid="mail-preview-forward">Fallback address: <code class="font-mono text-text">{{ forward }}</code></p> }
            <p class="text-ui-sm text-text-muted">The Hub asks for your password first. If this is a re-run, the Worker and the rule are updated, not duplicated.</p>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui font-semibold text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="mail-deploy-apply" [disabled]="phase() === 'working'" (click)="confirm()">{{ phase() === 'working' ? 'Setting up…' : 'Set up save@' }}</button>
              <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="mail-deploy-cancel" [disabled]="phase() === 'working'" (click)="cancelReview()">Change details</button>
            </div>
          </div>
        }

        <div aria-live="polite" role="status" class="flex flex-col gap-2" data-testid="mail-deploy-status">
          @if (error()) { <p class="text-ui text-error" role="alert" data-testid="mail-deploy-error">{{ error() }}</p> }
          @if (result(); as r) {
            <div class="flex flex-col gap-2 rounded-sm border bg-panel p-2" [class.border-success]="r.success" [class.border-error]="!r.success" data-testid="mail-deploy-result">
              <p class="text-ui font-semibold" [class.text-success]="r.success" [class.text-error]="!r.success" data-testid="mail-deploy-headline">{{ r.headline }}</p>
              @if (r.instruction; as instruction) { <p class="text-ui text-text" data-testid="mail-deploy-instruction">{{ instruction }}</p> }
              <ol class="flex flex-col gap-0.5" aria-label="Setup steps" data-testid="mail-deploy-steps">
                @for (s of r.steps; track s.step) {
                  <li class="flex flex-wrap items-baseline gap-x-2 text-ui" data-testid="mail-deploy-step" [attr.data-step]="s.step" [attr.data-outcome]="s.outcome">
                    <span class="min-w-24 font-semibold" [class.text-success]="s.outcome === 'ok' || s.outcome === 'created' || s.outcome === 'updated'" [class.text-error]="s.outcome === 'failed'" [class.text-text-muted]="s.outcome === 'skipped'">{{ s.outcomeLabel }}</span>
                    <span class="text-text">{{ s.label }}</span>
                  </li>
                }
              </ol>
              @if (r.rotated) { <p class="text-ui-sm text-text-muted" data-testid="mail-deploy-rotated">The access key made by an earlier setup was revoked and replaced.</p> }
              @if (r.success) { <p class="text-ui-sm text-text-muted">You can delete the Cloudflare API token now. Then send a test message from an address on the allowlist.</p> }
            </div>
          }
        </div>
      </section>
    }
  `,
})
export class SaveSphereMailSetupPanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly tokenInput = viewChild<ElementRef<HTMLInputElement>>('apiToken');

  protected readonly supported = this.admin.deployMailWorker !== undefined;
  protected readonly permissions = CLOUDFLARE_TOKEN_PERMISSIONS;
  protected readonly disclosure = CLOUDFLARE_DISCLOSURE;
  protected readonly oneTimeStep = CLOUDFLARE_ONE_TIME_STEP;
  protected readonly tokenNote = CLOUDFLARE_TOKEN_NOTE;
  protected readonly tokenMessage = TOKEN_SHAPE_MESSAGE;

  protected readonly form = signal<MailDeployForm>({ ...EMPTY_MAIL_DEPLOY_FORM, hubUrl: defaultHubUrl(globalThis.location?.origin) });
  /** Only the SHAPE of the token is kept (to enable the button); the value never leaves the input until the confirm click. */
  protected readonly token = signal<TokenShape>('empty');
  protected readonly phase = signal<Phase>('edit');
  protected readonly preview = signal<DeployPreview | null>(null);
  private frozen: Details | null = null;
  protected readonly result = signal<DeployResultView | null>(null);
  protected readonly error = signal('');

  // A problem is only worded once the field has something in it (an untouched form is not scolded); the button stays disabled either way.
  protected readonly domainProblem = computed(() => (this.form().domain.trim() === '' ? null : validateDomain(this.form().domain)));
  protected readonly hubUrlProblem = computed(() => (this.form().hubUrl.trim() === '' ? null : validateHubUrl(this.form().hubUrl)));
  protected readonly forwardProblem = computed(() => validateForwardTo(this.form().forwardTo));
  protected readonly canReview = computed(() => this.token() === 'ok' && validateDeployForm(this.form()) === null);

  protected setField(field: keyof MailDeployForm, value: string): void {
    this.form.update((form) => ({ ...form, [field]: value }));
  }

  protected onTokenInput(): void {
    this.token.set(tokenShape(this.tokenInput()?.nativeElement.value ?? ''));
  }

  /** Step one: build the preview from the validated form. Sends nothing. */
  protected review(): void {
    if (this.phase() !== 'edit' || !this.canReview()) return;
    this.frozen = toDeployDetails(this.form());
    this.preview.set(describeDeployPreview(this.frozen));
    this.result.set(null);
    this.error.set('');
    this.phase.set('preview');
  }

  protected cancelReview(): void {
    if (this.phase() === 'working') return;
    this.frozen = null;
    this.preview.set(null);
    this.phase.set('edit');
  }

  /** Step two, the one call. The token is read here, cleared in the same tick and exists afterwards only inside the request the adapter is sending. */
  protected async confirm(): Promise<void> {
    const details = this.frozen;
    const input = this.tokenInput()?.nativeElement;
    if (this.phase() !== 'preview' || details === null || input === undefined || this.admin.deployMailWorker === undefined) return;
    const apiToken = input.value;
    if (tokenShape(apiToken) !== 'ok') {
      this.error.set(TOKEN_SHAPE_MESSAGE);
      this.cancelReview();
      return;
    }
    const request: MailWorkerDeployRequest = { ...details, apiToken };
    input.value = '';
    this.token.set('empty');
    this.phase.set('working');
    this.error.set('');
    this.result.set(null);
    try {
      // The Hub asks for the password (step-up) before it answers; the adapter prompts and retries with this same request.
      this.result.set(toDeployResultView(await this.admin.deployMailWorker(request)));
    } catch (e) {
      const code = e instanceof HubAdminError ? e.code : '';
      this.error.set(code === 'step-up-required' ? 'Setup needs your password. Nothing was changed. Paste the token again to retry.'
        : code === 'bad-request' || code === 'invalid' ? 'The Hub refused these details. Check the domain, the Hub address and the token, then paste the token again.'
          : `${describeHubError(e).message} Paste the token again to retry.`);
    } finally {
      this.frozen = null;
      this.preview.set(null);
      this.phase.set('edit');
    }
  }
}
