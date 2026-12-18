import type { SaveSphereAiProcessingStatus, SaveSphereAiProvider, SaveSphereAiSettings, SaveSphereAiTask } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_AI_TASKS } from '@dude-devtools/contracts/hub';
import {
  KIND_SLOTS, TASK_LABELS, TASK_NEEDS, TASK_ORDER, ackKey, canEnableTask, checkKeyShape, dollarsToMicroUsd, endpointConfirmExpired, endpointConsequence, formatUsd, hasProcessor, ledgerToCsv, microUsdToField, monthOptions,
  outcomeLabel, parseDollars, parsePrice, planProviderChange, providerEligibility, providerIdFromLabel, reduceEndpointFlow, spendMeter, submitKey, taskStatus,
} from './ai-settings-view';
import type { EndpointFlow } from './ai-settings-view';

const provider = (over: Partial<SaveSphereAiProvider> & Pick<SaveSphereAiProvider, 'id' | 'kind'>): SaveSphereAiProvider => ({
  label: over.id, models: ['m'], egress: over.kind === 'anthropic' ? 'cloud' : 'local', keyPresent: false, adapterReady: true, ...over,
});
const LOCAL = provider({ id: 'ollama', kind: 'local-openai', baseUrl: 'http://localhost:11434' });
const CLOUD = provider({ id: 'claude', kind: 'anthropic', keyPresent: true });

const settings = (over: Partial<SaveSphereAiSettings> = {}): SaveSphereAiSettings => ({
  tasks: Object.fromEntries(SAVESPHERE_AI_TASKS.map((t) => [t, { enabled: false }])) as SaveSphereAiSettings['tasks'],
  providers: [LOCAL, CLOUD], monthlyCapMicroUsd: 0, autoApplyThreshold: 0.85, paused: false, warnings: [], ...over,
});
const processing = (withProcessor: Partial<Record<string, string | null>> = {}): SaveSphereAiProcessingStatus => ({
  paused: false, hubBusy: false, queued: 0, alarm: { threshold: 1000, active: false },
  kinds: ['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.summarize', 'ai.recognize-cloud', 'ai.resurface-rank'].map((kind) => ({ kind, processor: kind in withProcessor ? withProcessor[kind] : 'p@1' })),
  provenance: [],
}) as unknown as SaveSphereAiProcessingStatus;

describe('money: dollars to micro-USD without floating point', () => {
  it('parses plain amounts exactly', () => {
    expect(parseDollars('0')).toEqual({ ok: true, microUsd: 0 });
    expect(parseDollars('5')).toEqual({ ok: true, microUsd: 5_000_000 });
    expect(parseDollars('$2.50')).toEqual({ ok: true, microUsd: 2_500_000 });
    expect(parseDollars('0.000001')).toEqual({ ok: true, microUsd: 1 });
    expect(parseDollars('0.3')).toEqual({ ok: true, microUsd: 300_000 });
    expect(parseDollars('1000000')).toEqual({ ok: true, microUsd: 1_000_000_000_000 });
    expect(parseDollars('12.')).toEqual({ ok: true, microUsd: 12_000_000 });
  });

  it('is exact where a float is not: 0.1 + 0.2 becomes 300,000 and 1e6 is the ceiling', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(dollarsToMicroUsd(0.1 + 0.2)).toEqual({ ok: true, microUsd: 300_000 });
    expect(dollarsToMicroUsd(1e6)).toEqual({ ok: true, microUsd: 1_000_000_000_000 });
    expect(dollarsToMicroUsd(1.005)).toEqual({ ok: true, microUsd: 1_005_000 });
    expect(dollarsToMicroUsd(19.99)).toEqual({ ok: true, microUsd: 19_990_000 });
    expect(dollarsToMicroUsd(0)).toEqual({ ok: true, microUsd: 0 });
  });

  it('refuses negatives, NaN, infinity, exponents, signs, separators, too many decimals and over the maximum', () => {
    for (const bad of ['', '  ', '-1', '-0.01', 'abc', '1e6', '1,000', '1 000', '.5', '1.2.3', '0.0000001', '+5', '$', '5%', 'NaN', 'Infinity']) expect(parseDollars(bad).ok, bad).toBe(false);
    expect(parseDollars('1000000.000001').ok).toBe(false);
    expect(parseDollars('9999999999999').ok).toBe(false);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0.000001, 1_000_000.01, 1e21]) expect(dollarsToMicroUsd(bad).ok, String(bad)).toBe(false);
    expect(dollarsToMicroUsd('5' as unknown as number).ok).toBe(false);
  });

  it('formats and round-trips micro-USD with integer math', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(1_500_000)).toBe('$1.50');
    expect(formatUsd(24)).toBe('$0.000024');
    expect(formatUsd(1_000_000_000_000)).toBe('$1,000,000.00');
    expect(microUsdToField(5_000_000)).toBe('5');
    expect(microUsdToField(2_500_000)).toBe('2.5');
    expect(microUsdToField(1)).toBe('0.000001');
    for (const micro of [0, 1, 999_999, 1_000_001, 123_456_789_012]) expect(parseDollars(microUsdToField(micro))).toEqual({ ok: true, microUsd: micro });
    expect(parsePrice('2000').ok).toBe(false); // above 1,000 per million tokens
    expect(parsePrice('2')).toEqual({ ok: true, microUsd: 2_000_000 });
  });

  it('states the meter in words as well as a percentage, and says plainly that zero means no cloud calls', () => {
    expect(spendMeter(0, 0)).toMatchObject({ state: 'no-cap', percent: 0 });
    expect(spendMeter(0, 0).text).toContain('no cloud call can run');
    expect(spendMeter(1_000_000, 10_000_000)).toMatchObject({ state: 'ok', percent: 10 });
    expect(spendMeter(8_500_000, 10_000_000)).toMatchObject({ state: 'near', percent: 85 });
    expect(spendMeter(10_000_000, 10_000_000)).toMatchObject({ state: 'exceeded', percent: 100 });
    expect(spendMeter(12_000_000, 10_000_000).text).toContain('refused');
  });
});

describe('task and provider eligibility by slot', () => {
  it('knows the slots of each task and each provider kind, and every contract task has an entry', () => {
    for (const task of SAVESPHERE_AI_TASKS) {
      expect(TASK_NEEDS[task]).toBeDefined();
      expect(TASK_LABELS[task]).toBeDefined();
      expect(TASK_ORDER).toContain(task);
    }
    expect(TASK_ORDER).toHaveLength(SAVESPHERE_AI_TASKS.length);
    expect(KIND_SLOTS.anthropic).not.toContain('embeddings');
    expect(KIND_SLOTS['local-openai']).not.toContain('handwriting');
  });

  it('restricts providers to the slot a task needs and says why one is unavailable', () => {
    expect(providerEligibility('organization', LOCAL).eligible).toBe(true);
    expect(providerEligibility('organization', CLOUD).eligible).toBe(true);
    expect(providerEligibility('embeddings', LOCAL).eligible).toBe(true);
    const noEmbed = providerEligibility('embeddings', CLOUD);
    expect(noEmbed.eligible).toBe(false);
    expect(noEmbed.reason).toContain('embeddings');
    expect(providerEligibility('cloud-recognition', CLOUD).eligible).toBe(true);
    expect(providerEligibility('cloud-recognition', LOCAL).eligible).toBe(true); // vision
    expect(providerEligibility('transcription', LOCAL).eligible).toBe(false);
    expect(providerEligibility('transcription', CLOUD).eligible).toBe(false);
    const noAdapter = providerEligibility('organization', { ...LOCAL, adapterReady: false });
    expect(noAdapter).toMatchObject({ eligible: false });
    expect(noAdapter.reason).toContain('no adapter');
  });

  it('marks a task with no processor "later release", treats the Copilot as a Hub service, and leaves every task open when the status is unknown', () => {
    expect(hasProcessor('copilot', null)).toBe(true);
    expect(hasProcessor('copilot', processing())).toBe(true); // a Hub service (no job kind): switched on like any chat task (Milestone 1035)
    expect(hasProcessor('resurface-rank', processing({ 'ai.resurface-rank': null }))).toBe(false);
    expect(hasProcessor('summaries', processing())).toBe(true);
    expect(taskStatus('copilot', settings(), processing())).toBe('disabled');
    expect(taskStatus('resurface-rank', settings(), processing({ 'ai.resurface-rank': null }))).toBe('later-release');
    expect(taskStatus('organization', settings(), processing())).toBe('disabled');
  });

  it('reports enabled, paused and no provider', () => {
    const on = (task: SaveSphereAiTask, providerId?: string) => settings({ tasks: { ...settings().tasks, [task]: { enabled: true, ...(providerId === undefined ? {} : { providerId }) } } });
    expect(taskStatus('organization', on('organization', 'ollama'), processing())).toBe('enabled');
    expect(taskStatus('organization', { ...on('organization', 'ollama'), paused: true }, processing())).toBe('paused');
    expect(taskStatus('organization', on('organization'), processing())).toBe('no-provider');
    expect(taskStatus('organization', on('organization', 'gone'), processing())).toBe('no-provider');
    expect(taskStatus('embeddings', on('embeddings'), processing())).toBe('enabled'); // the Hub's own model needs no provider
  });
});

describe('gating: a cloud task cannot be enabled without the acknowledgement', () => {
  const s = (task: SaveSphereAiTask, providerId?: string) => settings({ tasks: { ...settings().tasks, [task]: { enabled: false, ...(providerId === undefined ? {} : { providerId }) } } });

  it('blocks a cloud task until its disclosure is acknowledged, for that task and provider only', () => {
    const state = s('organization', 'claude');
    expect(canEnableTask('organization', state, processing(), new Set())).toMatchObject({ ok: false, needsAck: true });
    expect(canEnableTask('organization', state, processing(), new Set([ackKey('summaries', 'claude')]))).toMatchObject({ ok: false, needsAck: true });
    expect(canEnableTask('organization', state, processing(), new Set([ackKey('organization', 'claude')]))).toEqual({ ok: true, needsAck: false, reason: '' });
  });

  it('allows a local task without an acknowledgement and still allows a cloud task at a zero cap (the Hub warns)', () => {
    expect(canEnableTask('organization', s('organization', 'ollama'), processing(), new Set()).ok).toBe(true);
    expect(settings().monthlyCapMicroUsd).toBe(0);
    expect(canEnableTask('organization', s('organization', 'claude'), processing(), new Set([ackKey('organization', 'claude')])).ok).toBe(true);
  });

  it('blocks a task that needs a provider and has none, a provider that cannot serve it, a missing provider and a later-release task', () => {
    expect(canEnableTask('organization', s('organization'), processing(), new Set())).toMatchObject({ ok: false, reason: 'Choose a provider first.' });
    expect(canEnableTask('embeddings', s('embeddings', 'claude'), processing(), new Set()).ok).toBe(false);
    expect(canEnableTask('organization', s('organization', 'gone'), processing(), new Set()).ok).toBe(false);
    expect(canEnableTask('resurface-rank', s('resurface-rank', 'ollama'), processing({ 'ai.resurface-rank': null }), new Set()).ok).toBe(false);
    expect(canEnableTask('resurface-rank', s('resurface-rank'), processing(), new Set())).toMatchObject({ ok: true, needsAck: false }); // a Hub service over stored vectors: no provider needed (Milestone 1038)
    expect(canEnableTask('copilot', s('copilot', 'ollama'), processing(), new Set()).ok).toBe(true);
    expect(canEnableTask('copilot', s('copilot', 'claude'), processing(), new Set())).toMatchObject({ ok: false, needsAck: true });
    expect(canEnableTask('copilot', s('copilot'), processing(), new Set())).toMatchObject({ ok: false, reason: 'Choose a provider first.' });
    expect(canEnableTask('embeddings', s('embeddings'), processing(), new Set()).ok).toBe(true);
    expect(canEnableTask('transcription', s('transcription'), processing(), new Set()).ok).toBe(true);
  });

  it('tests the provider the owner is choosing, not only the saved one', () => {
    expect(canEnableTask('organization', s('organization', 'ollama'), processing(), new Set(), 'claude').needsAck).toBe(true);
  });

  it('turns an enabled task off in the same update when its provider changes to an unacknowledged cloud provider', () => {
    const enabled = settings({ tasks: { ...settings().tasks, organization: { enabled: true, providerId: 'ollama' } } });
    expect(planProviderChange('organization', enabled, 'claude', new Set())).toEqual({ update: { enabled: false, providerId: 'claude', model: null }, turnedOff: true });
    expect(planProviderChange('organization', enabled, 'claude', new Set([ackKey('organization', 'claude')]))).toEqual({ update: { providerId: 'claude', model: null }, turnedOff: false });
    expect(planProviderChange('organization', enabled, 'ollama', new Set())).toEqual({ update: { providerId: 'ollama', model: null }, turnedOff: false });
    expect(planProviderChange('organization', enabled, null, new Set()).update).toEqual({ providerId: null, model: null });
    expect(planProviderChange('summaries', settings(), 'claude', new Set()).turnedOff).toBe(false); // an off task stays off
  });
});

describe('the two-step endpoint confirmation state machine', () => {
  const request = { id: 'gpu', label: 'GPU', baseUrl: 'https://gpu.example.com:8443/v1', models: ['llama'] };
  const preview = { status: 'confirmation-required' as const, confirmToken: 'tok-1', expiresAt: '2026-12-17T10:01:00.000Z', consequenceClass: ['database-write'], host: 'gpu.example.com', port: 8443, plaintext: false, summary: 's' };
  const drive = (events: Parameters<typeof reduceEndpointFlow>[1][]): EndpointFlow => events.reduce(reduceEndpointFlow, { state: 'idle' } as EndpointFlow);

  it('goes submit, preview, confirm, added and carries the token only on the second request', () => {
    const submitting = drive([{ type: 'submit', request }]);
    expect(submitting).toEqual({ state: 'submitting', request });
    const confirming = drive([{ type: 'submit', request }, { type: 'preview', preview }]);
    expect(confirming).toMatchObject({ state: 'confirming', host: 'gpu.example.com', port: 8443, confirmToken: 'tok-1', plaintext: false });
    const second = drive([{ type: 'submit', request }, { type: 'preview', preview }, { type: 'confirm' }]);
    expect(second).toEqual({ state: 'submitting', request, confirmToken: 'tok-1' });
    expect(drive([{ type: 'submit', request }, { type: 'preview', preview }, { type: 'confirm' }, { type: 'added', providerId: 'gpu' }])).toEqual({ state: 'added', providerId: 'gpu' });
  });

  it('adds a LAN endpoint at once with no confirming state', () => {
    expect(drive([{ type: 'submit', request }, { type: 'added', providerId: 'gpu' }]).state).toBe('added');
  });

  it('discards the token on cancel, and nothing confirms from anywhere but confirming', () => {
    const cancelled = drive([{ type: 'submit', request }, { type: 'preview', preview }, { type: 'cancel' }]);
    expect(cancelled).toEqual({ state: 'idle' });
    expect(JSON.stringify(cancelled)).not.toContain('tok-1');
    expect(drive([{ type: 'confirm' }])).toEqual({ state: 'idle' });
    expect(drive([{ type: 'submit', request }, { type: 'confirm' }]).state).toBe('submitting');
    expect(drive([{ type: 'submit', request }, { type: 'confirm' }])).not.toHaveProperty('confirmToken');
    expect(drive([{ type: 'preview', preview }]).state).toBe('idle');
  });

  it('never reuses a token: a failed second request needs a fresh first request, and a second preview is ignored', () => {
    const failed = drive([{ type: 'submit', request }, { type: 'preview', preview }, { type: 'confirm' }, { type: 'failed', message: 'x' }]);
    expect(failed.state).toBe('failed');
    expect(JSON.stringify(failed)).not.toContain('tok-1');
    expect(reduceEndpointFlow(failed, { type: 'confirm' })).toBe(failed);
    const second = drive([{ type: 'submit', request }, { type: 'preview', preview }, { type: 'confirm' }]);
    expect(reduceEndpointFlow(second, { type: 'preview', preview: { ...preview, confirmToken: 'tok-2' } })).toBe(second);
    expect(reduceEndpointFlow(failed, { type: 'submit', request }).state).toBe('submitting');
  });

  it('expires with the 60-second token and names the exact host and port in the consequence', () => {
    const confirming = drive([{ type: 'submit', request }, { type: 'preview', preview }]) as Extract<EndpointFlow, { state: 'confirming' }>;
    expect(endpointConfirmExpired(confirming, Date.parse('2026-12-17T10:00:59.000Z'))).toBe(false);
    expect(endpointConfirmExpired(confirming, Date.parse('2026-12-17T10:01:00.000Z'))).toBe(true);
    expect(endpointConsequence('gpu.example.com', 8443, false)).toContain('gpu.example.com on port 8443');
    expect(endpointConsequence('gpu.example.com', 8080, true)).toContain('unencrypted');
  });

  it('derives a valid provider id from a label and avoids taken ids', () => {
    expect(providerIdFromLabel('My GPU Box!', [])).toBe('my-gpu-box');
    expect(providerIdFromLabel('My GPU Box!', ['my-gpu-box'])).toBe('my-gpu-box-2');
    expect(providerIdFromLabel('!!!', [])).toBe('');
    expect(providerIdFromLabel('x'.repeat(100), [])).toHaveLength(40);
  });
});

describe('the key lifecycle', () => {
  const SENTINEL = 'sk-ant-SENTINEL-key-0123456789';

  it('clears the field before anything is sent and reports presence only', async () => {
    const field = { value: SENTINEL };
    let seenInField: string | undefined;
    const outcome = await submitKey(field, async (key) => { seenInField = field.value; expect(key).toBe(SENTINEL); return { keyPresent: true }; });
    expect(seenInField).toBe('');
    expect(field.value).toBe('');
    expect(outcome).toEqual({ status: 'sent', keyPresent: true });
    expect(JSON.stringify(outcome)).not.toContain(SENTINEL);
  });

  it('clears the field and reports a fixed failure when the request throws, with no part of the key or the error', async () => {
    const field = { value: SENTINEL };
    const outcome = await submitKey(field, async () => { throw new Error(`rejected ${SENTINEL}`); });
    expect(field.value).toBe('');
    expect(outcome).toEqual({ status: 'failed' });
    expect(JSON.stringify(outcome)).not.toContain(SENTINEL);
  });

  it('clears the field and refuses a malformed key without sending it, and the reason names no part of it', async () => {
    let sent = 0;
    for (const value of ['short', `${SENTINEL} with spaces`, 'x'.repeat(513), '']) {
      const field = { value };
      const outcome = await submitKey(field, async () => { sent += 1; return { keyPresent: true }; });
      expect(field.value).toBe('');
      expect(outcome.status).toBe('invalid');
      if (outcome.status === 'invalid' && value !== '') expect(outcome.reason).not.toContain(value.slice(0, 8));
    }
    expect(sent).toBe(0);
    expect(checkKeyShape(SENTINEL)).toEqual({ ok: true });
  });
});

describe('the ledger view', () => {
  it('spells refusals in plain language and leaves other outcomes alone', () => {
    expect(outcomeLabel('refused:spend-cap')).toBe('Refused: The monthly spending cap was zero or would have been exceeded.');
    expect(outcomeLabel('refused:never-cloud')).toContain('never send to cloud');
    expect(outcomeLabel('refused:something-new')).toBe('Refused: something-new');
    expect(outcomeLabel('ok')).toBe('ok');
  });

  it('lists 24 months back from the current one across a year boundary', () => {
    const months = monthOptions('2026-02');
    expect(months).toHaveLength(24);
    expect(months.slice(0, 3)).toEqual(['2026-02', '2026-01', '2025-12']);
    expect(months.at(-1)).toBe('2024-03');
  });

  it('exports only the closed columns, with exact costs, quoting and a formula guard', () => {
    const csv = ledgerToCsv([{ at: Date.UTC(2026, 11, 17, 10, 0, 0), month: '2026-12', task: 'organization', providerId: 'claude', model: 'claude-sonnet-5-5', inputTokens: 12, outputTokens: 3, costMicroUsd: 54 },
      { at: 0, month: '2026-12', task: 'summaries', providerId: '=cmd', model: 'a,b', inputTokens: 0, outputTokens: 0, costMicroUsd: 1_500_000 }]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('time,month,task,provider,model,input_tokens,output_tokens,estimated_cost_usd');
    expect(lines[1]).toBe('2026-12-17T10:00:00.000Z,2026-12,organization,claude,claude-sonnet-5-5,12,3,0.000054');
    expect(lines[2]).toBe("1970-01-01T00:00:00.000Z,2026-12,summaries,'=cmd,\"a,b\",0,0,1.5");
  });
});
