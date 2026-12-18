import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, vi } from 'vitest';
import type { SaveSphereAiProvider, SaveSphereAiProviderAddResponse, SaveSphereAiSettings } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_AI_TASKS } from '@dude-devtools/contracts/hub';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle, typeInto } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereAiSettingsPage } from './savesphere-ai-settings-page';

const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
const all = (el: HTMLElement, id: string): HTMLElement[] => Array.from(el.querySelectorAll(`[data-testid="${id}"]`));
const SENTINEL = 'sk-ant-SENTINEL-key-9f3a7c1d55e0';

const LOCAL: SaveSphereAiProvider = { id: 'ollama', kind: 'local-openai', label: 'Ollama', baseUrl: 'http://localhost:11434', models: ['llama3.2'], egress: 'local', keyPresent: false, adapterReady: true };
const CLOUD: SaveSphereAiProvider = { id: 'claude', kind: 'anthropic', label: 'Anthropic', models: ['claude-sonnet-5-5'], prices: { 'claude-sonnet-5-5': { inputMicroUsdPerMTok: 2_000_000, outputMicroUsdPerMTok: 10_000_000 } }, egress: 'cloud', keyPresent: false, adapterReady: true };

function baseSettings(over: Partial<SaveSphereAiSettings> = {}): SaveSphereAiSettings {
  return {
    tasks: Object.fromEntries(SAVESPHERE_AI_TASKS.map((t) => [t, { enabled: false }])) as SaveSphereAiSettings['tasks'],
    providers: [LOCAL, CLOUD], monthlyCapMicroUsd: 0, autoApplyThreshold: 0.85, paused: false, organizeAutoFields: [], warnings: [], ...over,
  };
}

const PROCESSING = {
  paused: false, hubBusy: false, queued: 0, alarm: { threshold: 1000, active: false }, provenance: [],
  kinds: ['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.summarize', 'ai.recognize-cloud', 'ai.resurface-rank'].map((kind) => ({ kind, task: 'organization', taskState: 'disabled', engine: 'ready', processor: kind === 'ai.resurface-rank' ? 'resurface.rank@1' : 'p@1', concurrency: 1, queued: 0, running: 0, failed: 0, lastError: null, backfill: null })),
};
const DISCLOSURE = { tasks: SAVESPHERE_AI_TASKS.map((task) => ({ task, local: `LOCAL-TEXT-${task}`, cloud: `CLOUD-TEXT-${task}` })) };
const USAGE = { month: '2026-12', monthlyCapMicroUsd: 10_000_000, spentMicroUsd: 2_500_000, remainingMicroUsd: 7_500_000, groups: [{ task: 'organization', providerId: 'claude', calls: 3, inputTokens: 100, outputTokens: 50, costMicroUsd: 2_500_000 }], disclosures: [{ outcome: 'ok', calls: 3 }, { outcome: 'refused:spend-cap', calls: 2 }] };

interface Setup { settings?: SaveSphereAiSettings; extra?: Record<string, unknown> }
async function setup({ settings = baseSettings(), extra = {} }: Setup = {}) {
  let current = settings;
  const admin = Object.assign(fakeHubAdmin(), {
    getAiSettings: vi.fn(async () => current),
    updateAiSettings: vi.fn(async (update: { tasks?: Record<string, { enabled?: boolean; providerId?: string | null; model?: string | null }>; paused?: boolean }) => {
      const tasks = { ...current.tasks };
      for (const [task, change] of Object.entries(update.tasks ?? {})) {
        const entry = { ...(tasks as Record<string, Record<string, unknown>>)[task] };
        if (change.enabled !== undefined) entry['enabled'] = change.enabled;
        if (change.providerId !== undefined) { if (change.providerId === null) delete entry['providerId']; else entry['providerId'] = change.providerId; }
        (tasks as Record<string, unknown>)[task] = entry;
      }
      current = { ...current, tasks, ...(update.paused === undefined ? {} : { paused: update.paused }) };
      return current;
    }),
    getAiProcessing: vi.fn(async () => PROCESSING),
    getAiUsage: vi.fn(async () => USAGE),
    getAiDisclosure: vi.fn(async () => DISCLOSURE),
    getAiLedger: vi.fn(async () => ({ month: '2026-12', rows: [{ id: 2, at: Date.UTC(2026, 11, 17, 10, 0, 0), month: '2026-12', task: 'organization', providerId: 'claude', model: 'claude-sonnet-5-5', inputTokens: 12, outputTokens: 3, costMicroUsd: 54 }] })),
    setAiKey: vi.fn(async () => { current = { ...current, providers: current.providers.map((p) => (p.id === 'claude' ? { ...p, keyPresent: true } : p)) }; return { providerId: 'claude', keyPresent: true }; }),
    clearAiKey: vi.fn(async () => ({ providerId: 'claude', keyPresent: false })),
    setAiCap: vi.fn(async (microUsd: number) => { current = { ...current, monthlyCapMicroUsd: microUsd }; return { monthlyCapMicroUsd: microUsd, warnings: [] }; }),
    addAiProvider: vi.fn(),
    removeAiProvider: vi.fn(async () => ({ removed: true, tasksDisabled: [] })),
    setAiProviderModels: vi.fn(async () => CLOUD),
    getEmbeddingModel: vi.fn(async () => ({ state: 'not-installed', modelId: 'bge-small-en-v1.5', totalBytes: 34_000_000, files: [], lastError: null, runtime: 'present', vectors: 'available', engine: 'missing', notice: 'Runs on this Hub.' })),
    getEmbeddingsStatus: vi.fn(async () => ({ vectors: 0, vectorItems: 0, passages: 5, queuedJobs: 0 })),
    installEmbeddingModel: vi.fn(),
    ...extra,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereAiSettingsPage);
  await settle(fixture);
  return { fixture, el: fixture.nativeElement as HTMLElement, admin, current: () => current };
}

describe('SaveSphereAiSettingsPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('states that nothing is sent by default and lists every task, each with its controls', async () => {
    const { el } = await setup();
    expect(byId(el, 'ai-banner')?.textContent).toContain('works with no provider. Nothing is sent anywhere by default.');
    for (const task of SAVESPHERE_AI_TASKS) expect(byId(el, `ai-task-${task}`), task).not.toBeNull();
    expect(byId(el, 'ai-task-status-copilot')?.textContent).toBe('Disabled'); // a Hub service: switched on like any chat task (Milestone 1035)
    expect(byId(el, 'ai-task-status-resurface-rank')?.textContent).toBe('Disabled'); // a Hub service over stored vectors since Milestone 1038
    expect(byId(el, 'ai-enable-copilot')).not.toBeNull();
    expect(byId(el, 'ai-enable-resurface-rank')).not.toBeNull();
    expect(byId(el, 'ai-task-status-organization')?.textContent).toBe('Disabled');
    expect(byId(el, 'ai-cap-default')?.textContent).toContain('Cloud calls are impossible at 0');
  });

  it('lists a provider that cannot serve a task as unavailable with the reason', async () => {
    const { el } = await setup();
    const select = byId(el, 'ai-provider-select-embeddings') as HTMLSelectElement;
    const claude = Array.from(select.options).find((o) => o.value === 'claude')!;
    expect(claude.disabled).toBe(true);
    expect(claude.textContent).toContain('unavailable');
    expect(byId(el, 'ai-provider-why-embeddings-claude')?.textContent).toContain('embeddings');
    expect((Array.from((byId(el, 'ai-provider-select-organization') as HTMLSelectElement).options).find((o) => o.value === 'claude')!).disabled).toBe(false);
  });

  it('shows the cloud disclosure and calls the enabling update only after the acknowledgement is ticked', async () => {
    const settings = baseSettings({ tasks: { ...baseSettings().tasks, organization: { enabled: false, providerId: 'claude' } } });
    const { el, fixture, admin } = await setup({ settings });
    expect(byId(el, 'ai-disclosure-organization')?.textContent).toContain('CLOUD-TEXT-organization');
    expect(byId(el, 'ai-disclosure-organization')?.textContent).toContain('api.anthropic.com');
    const toggle = byId(el, 'ai-enable-organization') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    toggle.click();
    await settle(fixture);
    expect(admin.updateAiSettings).not.toHaveBeenCalled();
    byId(el, 'ai-ack-organization')!.click();
    await settle(fixture);
    expect(toggle.disabled).toBe(false);
    toggle.click();
    await settle(fixture);
    expect(admin.updateAiSettings).toHaveBeenCalledExactlyOnceWith({ tasks: { organization: { enabled: true } } });
    expect(byId(el, 'ai-task-status-organization')?.textContent).toBe('Enabled');
    expect(byId(el, 'ai-disclosure-organization')?.textContent).toContain('CLOUD-TEXT-organization'); // still visible afterwards
  });

  it('enables a local task without an acknowledgement and shows the local text', async () => {
    const settings = baseSettings({ tasks: { ...baseSettings().tasks, organization: { enabled: false, providerId: 'ollama' } } });
    const { el, fixture, admin } = await setup({ settings });
    expect(byId(el, 'ai-ack-organization')).toBeNull();
    byId(el, 'ai-enable-organization')!.click();
    await settle(fixture);
    expect(admin.updateAiSettings).toHaveBeenCalledExactlyOnceWith({ tasks: { organization: { enabled: true } } });
    expect(byId(el, 'ai-disclosure-organization')?.textContent).toContain('LOCAL-TEXT-organization');
  });

  it('shows the Hub warning for a cloud task at a zero cap, and the pause control', async () => {
    const warning = 'The organization task uses a cloud provider and the monthly spend cap is 0, so no cloud call will run until you set a cap.';
    const { el, fixture, admin } = await setup({ settings: baseSettings({ warnings: [warning] }) });
    expect(byId(el, 'ai-warnings')?.textContent).toContain(warning);
    byId(el, 'ai-pause')!.click();
    await settle(fixture);
    expect(admin.updateAiSettings).toHaveBeenCalledExactlyOnceWith({ paused: true });
    expect(byId(el, 'ai-pause')?.textContent).toContain('Resume AI');
    expect(byId(el, 'ai-pause-state')?.textContent).toContain('Paused');
  });

  describe('the write-only key', () => {
    it('never renders the key after saving: the input is cleared, only "Key set" shows, and the sentinel is in no DOM text, attribute or console output', async () => {
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
      const { el, fixture, admin } = await setup();
      expect(byId(el, 'ai-key-state-claude')?.textContent).toBe('No key');
      const input = byId(el, 'ai-key-input-claude') as HTMLInputElement;
      expect(input.type).toBe('password');
      expect(input.getAttribute('autocomplete')).toBe('off');
      input.value = SENTINEL;
      byId(el, 'ai-key-save-claude')!.click();
      expect(input.value).toBe(''); // cleared synchronously, before the request resolves
      await settle(fixture);
      expect(admin.setAiKey).toHaveBeenCalledExactlyOnceWith('claude', SENTINEL);
      expect(byId(el, 'ai-key-state-claude')?.textContent).toBe('Key set');
      expect(byId(el, 'ai-key-clear-claude')).not.toBeNull();
      expect(input.value).toBe('');
      expect(el.innerHTML).not.toContain(SENTINEL);
      expect(el.textContent).not.toContain(SENTINEL);
      expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain(SENTINEL);
      for (const call of admin.getAiSettings.mock.calls.concat(admin.updateAiSettings.mock.calls)) expect(JSON.stringify(call)).not.toContain(SENTINEL);
    });

    it('does not echo the key or the server text when the save fails, and the field is still cleared', async () => {
      const failing = vi.fn(async () => { throw new Error(`bad ${SENTINEL}`); });
      const { el, fixture } = await setup({ extra: { setAiKey: failing } });
      const input = byId(el, 'ai-key-input-claude') as HTMLInputElement;
      input.value = SENTINEL;
      byId(el, 'ai-key-save-claude')!.click();
      await settle(fixture);
      expect(input.value).toBe('');
      expect(byId(el, 'ai-settings-error')?.textContent).toContain('could not be saved');
      expect(el.innerHTML).not.toContain(SENTINEL);
    });

    it('refuses a malformed key without sending it', async () => {
      const { el, fixture, admin } = await setup();
      const input = byId(el, 'ai-key-input-claude') as HTMLInputElement;
      input.value = 'short';
      byId(el, 'ai-key-save-claude')!.click();
      await settle(fixture);
      expect(admin.setAiKey).not.toHaveBeenCalled();
      expect(byId(el, 'ai-settings-error')?.textContent).toContain('at least 8');
      expect(input.value).toBe('');
    });
  });

  describe('adding a local provider (two steps outside the private range)', () => {
    const PREVIEW: SaveSphereAiProviderAddResponse = { status: 'confirmation-required', confirmToken: 'tok-1', expiresAt: '2999-01-01T00:00:00.000Z', consequenceClass: ['database-write'], host: 'gpu.example.com', port: 8443, plaintext: false, summary: 's' };
    const fill = (el: HTMLElement) => {
      typeInto(el, '[data-testid="ai-add-local-url"]', 'https://gpu.example.com:8443/v1');
      typeInto(el, '[data-testid="ai-add-local-name"]', 'GPU box');
      typeInto(el, '[data-testid="ai-add-local-models"]', 'llama3.2, nomic-embed-text');
    };

    it('names the exact host and port, sends the second request with the token only on Confirm', async () => {
      const added = { ...LOCAL, id: 'gpu-box', label: 'GPU box', baseUrl: 'https://gpu.example.com:8443/v1', confirmedHost: 'gpu.example.com' };
      const add = vi.fn().mockResolvedValueOnce(PREVIEW).mockResolvedValueOnce(added);
      const { el, fixture, admin } = await setup({ extra: { addAiProvider: add } });
      fill(el);
      (byId(el, 'ai-add-local-submit') as HTMLButtonElement).click();
      await settle(fixture);
      expect(add).toHaveBeenCalledTimes(1);
      expect(add.mock.calls[0]![0]).toEqual({ id: 'gpu-box', kind: 'local-openai', label: 'GPU box', baseUrl: 'https://gpu.example.com:8443/v1', models: ['llama3.2', 'nomic-embed-text'] });
      const panel = byId(el, 'ai-endpoint-confirm')!;
      expect(panel).not.toBeNull();
      expect(byId(el, 'ai-endpoint-confirm-target')?.textContent).toContain('gpu.example.com');
      expect(byId(el, 'ai-endpoint-confirm-target')?.textContent).toContain('8443');
      expect(byId(el, 'ai-endpoint-confirm-consequence')?.textContent).toContain('outside your private network');
      expect(document.activeElement).toBe(panel); // focus moved to the confirm panel
      byId(el, 'ai-endpoint-confirm-apply')!.click();
      await settle(fixture);
      expect(add).toHaveBeenCalledTimes(2);
      expect(add.mock.calls[1]![0]).toMatchObject({ confirmToken: 'tok-1', baseUrl: 'https://gpu.example.com:8443/v1' });
      expect(byId(el, 'ai-endpoint-confirm')).toBeNull();
      expect(admin.getAiSettings).toHaveBeenCalled();
    });

    it('cancel discards the confirmation and sends nothing more; a LAN endpoint is added with no confirm panel', async () => {
      const add = vi.fn().mockResolvedValueOnce(PREVIEW).mockResolvedValueOnce({ ...LOCAL, id: 'lan', label: 'lan' });
      const { el, fixture } = await setup({ extra: { addAiProvider: add } });
      fill(el);
      (byId(el, 'ai-add-local-submit') as HTMLButtonElement).click();
      await settle(fixture);
      byId(el, 'ai-endpoint-confirm-cancel')!.click();
      await settle(fixture);
      expect(add).toHaveBeenCalledTimes(1);
      expect(byId(el, 'ai-endpoint-confirm')).toBeNull();
      fill(el);
      (byId(el, 'ai-add-local-submit') as HTMLButtonElement).click();
      await settle(fixture);
      expect(add).toHaveBeenCalledTimes(2);
      expect(add.mock.calls[1]![0]).not.toHaveProperty('confirmToken');
      expect(byId(el, 'ai-endpoint-confirm')).toBeNull();
    });

    it('shows a Hub refusal (forbidden address) as an error and keeps no confirmation', async () => {
      const { HubAdminError } = await import('../../../core/hub/hub-admin.port');
      const add = vi.fn().mockRejectedValue(new HubAdminError('invalid', 'That address is never allowed for a local AI endpoint.'));
      const { el, fixture } = await setup({ extra: { addAiProvider: add } });
      fill(el);
      (byId(el, 'ai-add-local-submit') as HTMLButtonElement).click();
      await settle(fixture);
      expect(byId(el, 'ai-settings-error')?.textContent).toContain('never allowed');
      expect(byId(el, 'ai-endpoint-confirm')).toBeNull();
    });

    it('asks for a model and a base URL before sending anything', async () => {
      const add = vi.fn();
      const { el, fixture } = await setup({ extra: { addAiProvider: add } });
      (byId(el, 'ai-add-local-submit') as HTMLButtonElement).click();
      await settle(fixture);
      expect(add).not.toHaveBeenCalled();
      expect(byId(el, 'ai-add-local-error')?.textContent).toContain('base URL');
    });
  });

  it('adds Anthropic with the fixed destination and no URL field', async () => {
    const add = vi.fn().mockResolvedValue({ ...CLOUD, id: 'anthropic-2' });
    const { el, fixture } = await setup({ settings: baseSettings({ providers: [LOCAL] }), extra: { addAiProvider: add } });
    expect(byId(el, 'ai-add-anthropic-destination')?.textContent).toBe('api.anthropic.com');
    expect(byId(el, 'ai-add-anthropic')!.querySelector('input')).toBeNull();
    (byId(el, 'ai-add-anthropic-submit') as HTMLButtonElement).click();
    await settle(fixture);
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'anthropic', label: 'Anthropic', models: expect.arrayContaining(['claude-sonnet-5-5']) }));
    expect(add.mock.calls[0]![0]).not.toHaveProperty('baseUrl');
  });

  it('removes a provider only after a second click', async () => {
    const { el, fixture, admin } = await setup();
    byId(el, 'ai-remove-start-claude')!.click();
    await settle(fixture);
    expect(admin.removeAiProvider).not.toHaveBeenCalled();
    byId(el, 'ai-remove-apply-claude')!.click();
    await settle(fixture);
    expect(admin.removeAiProvider).toHaveBeenCalledExactlyOnceWith('claude');
  });

  it('labels prices as estimates and saves edited prices as micro-USD integers', async () => {
    const { el, fixture, admin } = await setup();
    expect(byId(el, 'ai-price-note-claude')?.textContent).toContain('estimate');
    expect((byId(el, 'ai-price-in-claude-sonnet-5-5') as HTMLInputElement).value).toBe('2');
    typeInto(el, '[data-testid="ai-price-in-claude-sonnet-5-5"]', '0.1');
    await settle(fixture);
    (byId(el, 'ai-models-save-claude') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.setAiProviderModels).toHaveBeenCalledExactlyOnceWith('claude', { models: ['claude-sonnet-5-5'], prices: { 'claude-sonnet-5-5': { inputMicroUsdPerMTok: 100_000, outputMicroUsdPerMTok: 10_000_000 } } });
  });

  it('refuses an invalid price without calling the Hub', async () => {
    const { el, fixture, admin } = await setup();
    typeInto(el, '[data-testid="ai-price-out-claude-sonnet-5-5"]', '-3');
    await settle(fixture);
    (byId(el, 'ai-models-save-claude') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.setAiProviderModels).not.toHaveBeenCalled();
    expect(byId(el, 'ai-models-problem-claude')?.textContent).toContain('not valid');
  });

  describe('the spend cap', () => {
    it('saves dollars as exact micro-USD: 0.1 and 2.5 are 100,000 and 2,500,000', async () => {
      const { el, fixture, admin } = await setup();
      typeInto(el, '[data-testid="ai-cap-input"]', '2.5');
      await settle(fixture);
      (byId(el, 'ai-cap-save') as HTMLButtonElement).click();
      await settle(fixture);
      expect(admin.setAiCap).toHaveBeenCalledExactlyOnceWith(2_500_000);
      expect((byId(el, 'ai-cap-input') as HTMLInputElement).value).toBe('2.5');
    });

    it('rejects a negative or non-numeric cap and says zero means no cloud calls', async () => {
      const { el, fixture, admin } = await setup();
      expect(byId(el, 'ai-cap-zero')?.textContent).toContain('Cloud calls are impossible');
      for (const bad of ['-1', 'abc', '1e6']) {
        typeInto(el, '[data-testid="ai-cap-input"]', bad);
        await settle(fixture);
        (byId(el, 'ai-cap-save') as HTMLButtonElement).click();
        await settle(fixture);
        expect(byId(el, 'ai-cap-problem'), bad).not.toBeNull();
      }
      expect(admin.setAiCap).not.toHaveBeenCalled();
    });

    it('shows month usage as a meter with a text equivalent, and explains a reached cap', async () => {
      const { el } = await setup({ settings: baseSettings({ monthlyCapMicroUsd: 2_500_000 }), extra: { getAiUsage: vi.fn(async () => ({ ...USAGE, monthlyCapMicroUsd: 2_500_000 })) } });
      const meter = byId(el, 'ai-cap-meter')!;
      expect(meter.getAttribute('aria-valuenow')).toBe('100');
      expect(byId(el, 'ai-cap-usage-text')?.textContent).toContain('$2.50 of $2.50 used');
      expect(byId(el, 'ai-cap-exceeded')?.textContent).toContain('refused');
    });
  });

  it('reuses the 1032 threshold component here', async () => {
    const { el } = await setup();
    expect(byId(el, 'ai-organization-settings')).not.toBeNull();
    expect(byId(el, 'ai-organization-threshold-value')?.textContent).toBe('85%');
  });

  describe('the ledger', () => {
    it('renders closed columns only, the disclosure outcomes in plain language and the usage groups', async () => {
      const { el } = await setup();
      const headers = Array.from(byId(el, 'ai-ledger-table')!.querySelectorAll('th')).map((h) => h.textContent?.trim());
      expect(headers).toEqual(['Time', 'Task', 'Provider', 'Model', 'Tokens in / out', 'Estimated cost']);
      const row = all(el, 'ai-ledger-row')[0]!;
      expect(row.textContent).toContain('claude-sonnet-5-5');
      expect(row.textContent).toContain('$0.000054');
      expect(byId(el, 'ai-disclosure-outcomes')?.textContent).toContain('Refused: The monthly spending cap was zero or would have been exceeded.');
      expect(all(el, 'ai-usage-row')).toHaveLength(1);
      expect(byId(el, 'ai-ledger-disclosure')?.textContent).toContain('CLOUD-TEXT-organization');
    });

    it('asks for the chosen month and exports CSV from the loaded rows', async () => {
      const { el, fixture, admin } = await setup();
      const select = byId(el, 'ai-ledger-month') as HTMLSelectElement;
      select.value = '2026-11';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(fixture);
      expect(admin.getAiLedger).toHaveBeenLastCalledWith({ month: '2026-11', limit: 500 });
      const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      (byId(el, 'ai-ledger-csv') as HTMLButtonElement).click();
      const blob = create.mock.calls[0]![0] as Blob;
      const text = await blob.text();
      expect(text.split('\n')[0]).toBe('time,month,task,provider,model,input_tokens,output_tokens,estimated_cost_usd');
      expect(text).toContain('claude-sonnet-5-5');
    });

    it('pages the rows', async () => {
      const rows = Array.from({ length: 30 }, (_, i) => ({ id: 30 - i, at: 1_800_000_000_000 - i, month: '2026-12', task: 'summaries', providerId: 'claude', model: 'm', inputTokens: 1, outputTokens: 1, costMicroUsd: 1 }));
      const { el, fixture } = await setup({ extra: { getAiLedger: vi.fn(async () => ({ month: '2026-12', rows })) } });
      expect(all(el, 'ai-ledger-row')).toHaveLength(25);
      byId(el, 'ai-ledger-next')!.click();
      await settle(fixture);
      expect(all(el, 'ai-ledger-row')).toHaveLength(5);
      expect(byId(el, 'ai-ledger-page')?.textContent).toContain('Page 2 of 2');
    });
  });

  it('installs the embedding model in two clicks and links to the Processing page for transcription', async () => {
    const install = vi.fn(async () => ({ state: 'downloading', modelId: 'bge-small-en-v1.5', totalBytes: 34_000_000, files: [], lastError: null, runtime: 'present', vectors: 'available', engine: 'missing', notice: '' }));
    const { el, fixture } = await setup({ extra: { installEmbeddingModel: install } });
    byId(el, 'ai-embedding-install-start')!.click();
    await settle(fixture);
    expect(install).not.toHaveBeenCalled();
    byId(el, 'ai-embedding-install-apply')!.click();
    await settle(fixture);
    expect(install).toHaveBeenCalledTimes(1);
    expect(byId(el, 'ai-transcription-link')!.querySelector('a')?.getAttribute('href')).toContain('/savesphere/processing');
  });

  it('says it is unavailable where the Hub AI settings cannot be reached', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: HUB_ADMIN, useValue: fakeHubAdmin() }] });
    const fixture = TestBed.createComponent(SaveSphereAiSettingsPage);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(byId(el, 'ai-settings-error')?.textContent).toContain('not available');
    expect(byId(el, 'ai-overview')).toBeNull();
  });
});
