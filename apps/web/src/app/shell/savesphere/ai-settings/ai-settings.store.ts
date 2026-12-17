import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  SaveSphereAiDisclosureResponse,
  SaveSphereAiProcessingStatus,
  SaveSphereAiProvider,
  SaveSphereAiProviderConfirmation,
  SaveSphereAiSettings,
  SaveSphereAiSettingsUpdate,
  SaveSphereAiTask,
  SaveSphereAiUsageResponse,
} from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { describeHubError } from '../../hub/hub-utils';
import { UNAVAILABLE_MESSAGE, isUnavailableCode } from '../ai-processing/ai-processing-labels';
import { ackKey, canEnableTask, isPreview, planProviderChange, submitKey } from './ai-settings-view';
import type { EndpointRequest, KeyField } from './ai-settings-view';

/**
 * The state of the AI settings area (32-SS5, Milestone 1033), provided by the page so every panel reads one copy: the settings, the processing status (which tasks have a processor), this month's usage and the one-source
 * disclosure text. Every write goes through `HUB_ADMIN` (which asks for the password and retries when a route needs step-up) and then re-reads the settings, so what is shown is what the Hub holds.
 *
 * KEYS: a key is only ever a local value inside `setKey` for the duration of one request. It is read from the input element, the element is cleared at once, and no signal, field, log line, URL or error text here holds it.
 */
@Injectable()
export class AiSettingsStore {
  private readonly admin = inject(HUB_ADMIN);

  readonly available = this.admin.getAiSettings !== undefined && this.admin.updateAiSettings !== undefined && this.admin.addAiProvider !== undefined;
  readonly settings = signal<SaveSphereAiSettings | null>(null);
  readonly processing = signal<SaveSphereAiProcessingStatus | null>(null);
  readonly usage = signal<SaveSphereAiUsageResponse | null>(null);
  readonly disclosure = signal<SaveSphereAiDisclosureResponse | null>(null);
  readonly error = signal('');
  /** The last success, announced politely (`aria-live`). */
  readonly notice = signal('');
  readonly busy = signal(false);
  /** Tasks and providers whose disclosure the owner acknowledged in this open page (`task|provider`); never saved, so each visit asks again. */
  readonly acked = signal<ReadonlySet<string>>(new Set());
  readonly providers = computed(() => this.settings()?.providers ?? []);

  /** Reads everything again. A part that is not there on this Hub (an older Hub, or a pipeline that is down) leaves its signal as it was. */
  async refresh(): Promise<void> {
    if (!this.available) { this.error.set(UNAVAILABLE_MESSAGE); return; }
    try {
      this.settings.set(await this.admin.getAiSettings!());
    } catch (e) {
      this.report(e);
      return;
    }
    await Promise.all([
      this.admin.getAiProcessing?.().then((p) => this.processing.set(p), () => undefined),
      this.admin.getAiUsage?.().then((u) => this.usage.set(u), () => undefined),
      this.disclosure() === null ? this.admin.getAiDisclosure?.().then((d) => this.disclosure.set(d), () => undefined) : undefined,
    ]);
  }

  report(e: unknown): void {
    const code = e instanceof HubAdminError ? e.code : '';
    this.error.set(isUnavailableCode(code) ? UNAVAILABLE_MESSAGE : describeHubError(e).message);
  }

  /** One write at a time; clears the error, runs `work`, then re-reads. Resolves whether it succeeded. */
  async run(success: string, work: () => Promise<unknown>): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await work();
    } catch (e) {
      this.report(e);
      this.busy.set(false);
      return false;
    }
    this.busy.set(false);
    await this.refresh();
    if (success !== '') this.notice.set(success);
    return true;
  }

  acknowledge(task: SaveSphereAiTask, providerId: string, on: boolean): void {
    this.acked.update((set) => {
      const next = new Set(set);
      if (on) next.add(ackKey(task, providerId));
      else next.delete(ackKey(task, providerId));
      return next;
    });
  }

  update(update: SaveSphereAiSettingsUpdate, success: string): Promise<boolean> {
    return this.run(success, () => this.admin.updateAiSettings!(update));
  }

  /** Turns a task on or off. Turning on is refused here too (not only in the view) unless `canEnableTask` allows it, so a cloud task is never enabled without the acknowledgement. */
  async setTaskEnabled(task: SaveSphereAiTask, enabled: boolean, label: string): Promise<boolean> {
    const s = this.settings();
    if (s === null) return false;
    if (enabled) {
      const decision = canEnableTask(task, s, this.processing(), this.acked());
      if (!decision.ok) { this.error.set(decision.reason); return false; }
    }
    return this.update({ tasks: { [task]: { enabled } } }, `${label} ${enabled ? 'turned on' : 'turned off'}.`);
  }

  async changeProvider(task: SaveSphereAiTask, providerId: string | null, label: string): Promise<boolean> {
    const s = this.settings();
    if (s === null) return false;
    const plan = planProviderChange(task, s, providerId, this.acked());
    return this.update({ tasks: { [task]: plan.update } }, plan.turnedOff ? `${label} turned off: read what is sent to this provider and turn it on again.` : `${label} provider changed.`);
  }

  changeModel(task: SaveSphereAiTask, model: string | null, label: string): Promise<boolean> {
    return this.update({ tasks: { [task]: { model } } }, `${label} model changed.`);
  }

  setPaused(paused: boolean): Promise<boolean> {
    return this.update({ paused }, paused ? 'AI paused.' : 'AI resumed.');
  }

  /**
   * The first request of adding a provider. A cloud provider or a LAN endpoint is answered with the provider itself; a local endpoint outside the private range is answered with the preview, which the caller (the confirm
   * state machine) shows. The second request carries the token.
   */
  async addProvider(request: EndpointRequest | { id: string; kind: 'anthropic'; label: string; models: string[] }, confirmToken?: string): Promise<SaveSphereAiProvider | SaveSphereAiProviderConfirmation> {
    const body = 'baseUrl' in request ? { id: request.id, kind: 'local-openai' as const, label: request.label, baseUrl: request.baseUrl, models: request.models, ...(confirmToken === undefined ? {} : { confirmToken }) } : { ...request };
    const result = await this.admin.addAiProvider!(body);
    if (!isPreview(result)) {
      await this.refresh();
      this.notice.set(`Provider ${result.label} added.`);
    }
    return result;
  }

  removeProvider(provider: SaveSphereAiProvider): Promise<boolean> {
    return this.run(`Provider ${provider.label} removed.`, () => this.admin.removeAiProvider!(provider.id));
  }

  setModels(provider: SaveSphereAiProvider, models: string[], prices: Record<string, { inputMicroUsdPerMTok: number; outputMicroUsdPerMTok: number }> | undefined): Promise<boolean> {
    return this.run(`Models of ${provider.label} saved.`, () => this.admin.setAiProviderModels!(provider.id, { models, ...(prices === undefined ? {} : { prices }) }));
  }

  /** Reads the key out of `field` (clearing it first), sends it, and reports presence only. The failure texts are fixed: no server text, and no part of the key, can appear in them. */
  async setKey(provider: SaveSphereAiProvider, field: KeyField): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    let outcome: Awaited<ReturnType<typeof submitKey>>;
    try {
      outcome = await submitKey(field, (key) => this.admin.setAiKey!(provider.id, key));
    } finally {
      this.busy.set(false);
    }
    if (outcome.status === 'invalid') { this.error.set(outcome.reason); return false; }
    if (outcome.status === 'failed') { this.error.set('The key could not be saved. Check it and your password, then try again.'); return false; }
    await this.refresh();
    this.notice.set(`Key for ${provider.label} stored. It will not be shown again.`);
    return true;
  }

  clearKey(provider: SaveSphereAiProvider): Promise<boolean> {
    return this.run(`Key for ${provider.label} cleared.`, () => this.admin.clearAiKey!(provider.id));
  }

  setCap(microUsd: number): Promise<boolean> {
    return this.run(microUsd === 0 ? 'Monthly cap set to $0.00: no cloud call can run.' : 'Monthly cap saved.', () => this.admin.setAiCap!(microUsd));
  }
}
