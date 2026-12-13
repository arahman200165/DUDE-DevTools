import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import {
  SAMPLE_GROUPS, SAMPLE_MAX_RECORDS, SAMPLE_PRESETS, createSampleRecipe, estimateSampleRecipe, validateSampleRecipe,
  type SampleGroup, type SampleMode, type SamplePreset, type SampleRecipe,
} from '@dude-devtools/sample-data';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { launchSampleSession } from '../../../core/sample-data/sample-launch';
import { randomSampleSeed, sampleReferenceDate } from '../../../core/sample-data/sample-recipe-date';

const GROUP_LABELS: Readonly<Record<SampleGroup, string>> = {
  workbench: 'Workbench activity', projects: 'Projects and workspaces', pipelines: 'Pipelines and history', notes: 'Notes',
  captures: 'Bookmarks and captures', files: 'Files and attachments', ink: 'Ink and annotated PDFs', processing: 'Processing and review',
};

const ACTIVITY_PRESET_DAYS: readonly number[] = [7, 30, 90, 180, 365];

type CapabilityState = 'Available' | 'Simulated' | 'Unavailable';
interface Capability { readonly label: string; readonly state: CapabilityState; readonly note: string }

const SIMULATION_CAPABILITIES: readonly Capability[] = [
  { label: 'Browsing and editing sample data', state: 'Available', note: 'in the sample tab' },
  { label: 'OCR and text extraction', state: 'Simulated', note: 'results are generated, not computed' },
  { label: 'Search', state: 'Simulated', note: 'runs locally in the sample tab' },
  { label: 'Desktop-to-web sync', state: 'Unavailable', note: 'the sample session is isolated' },
  { label: 'Your regular Hub', state: 'Unavailable', note: 'the sample session never connects to it' },
];
const HUB_CAPABILITIES: readonly Capability[] = [
  { label: 'Browsing and editing sample data', state: 'Available', note: 'in the sample window' },
  { label: 'OCR and text extraction', state: 'Available', note: 'real processing where the installed Hub supports it' },
  { label: 'Search', state: 'Available', note: 'served by the temporary Hub' },
  { label: 'Linked Hub web window', state: 'Available', note: 'opens from the Sample badge' },
  { label: 'Your regular Hub', state: 'Unavailable', note: 'a temporary loopback Hub is used instead' },
];

@Component({
  selector: 'app-sample-data-settings',
  imports: [DecimalPipe],
  templateUrl: './sample-data-settings.html',
})
export class SampleDataSettings {
  private readonly native = inject(PLATFORM_BRIDGE).get()?.sampleData;
  protected readonly groups = SAMPLE_GROUPS;
  protected readonly labels = GROUP_LABELS;
  protected readonly presets = SAMPLE_PRESETS;
  protected readonly recordLimit = SAMPLE_MAX_RECORDS;
  protected readonly recipe = signal(createSampleRecipe(undefined, undefined, sampleReferenceDate()));
  protected readonly mode = signal<SampleMode>('simulation');
  protected readonly validation = computed(() => validateSampleRecipe(this.recipe()));
  protected readonly estimate = computed(() => this.validation().valid ? estimateSampleRecipe(this.recipe()) : null);
  protected readonly availability = signal<{ readonly available: boolean; readonly reason?: string }>({
    available: false,
    reason: this.native ? 'Checking for a compatible installed Hub…' : 'Real Hub sessions start from the Windows desktop app.',
  });
  protected readonly pending = signal<string | null>(null);
  protected readonly progress = signal('Preparing sample session…');
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly importedRecipe = signal('');
  protected readonly dependencyNotice = signal('');
  protected readonly cancelling = signal(false);
  /** Native launches emit progress events; the browser-tab launch shows progress on the new tab instead. */
  protected readonly hasNativeProgress = !!this.native;
  protected readonly capabilities = computed<readonly Capability[]>(() => this.mode() === 'hub' ? HUB_CAPABILITIES : SIMULATION_CAPABILITIES);
  protected readonly capabilitySummary = computed(() => {
    const all = this.capabilities();
    return (['Available', 'Simulated', 'Unavailable'] as const)
      .map((state) => ({ state, count: all.filter((item) => item.state === state).length }))
      .filter(({ count }) => count > 0)
      .map(({ state, count }) => `${count} ${state.toLowerCase()}`)
      .join(', ');
  });
  protected readonly periodOptions = computed(() => {
    const days = this.recipe().activityDays;
    return ACTIVITY_PRESET_DAYS.includes(days) ? ACTIVITY_PRESET_DAYS.map((value) => ({ value, label: `Last ${value} days` }))
      : [...ACTIVITY_PRESET_DAYS.map((value) => ({ value, label: `Last ${value} days` })), { value: days, label: `Custom (${days} days)` }];
  });

  constructor() {
    const off = this.native?.onProgress((id, progress) => {
      if (id === this.pending()) this.progress.set(progress);
    });
    if (off) inject(DestroyRef).onDestroy(off);
    void this.native?.availability().then((result) => this.availability.set(result)).catch(() => {
      this.availability.set({ available: false, reason: 'The installed Hub could not be checked.' });
    });
  }

  protected changePreset(preset: string): void {
    this.dependencyNotice.set('');
    this.recipe.update((current) => ({ ...createSampleRecipe(preset as SamplePreset, current.seed, current.referenceDate), activityDays: current.activityDays }));
  }

  protected changeQuantity(group: SampleGroup, count: number): void {
    this.recipe.update((value) => ({ ...value, quantities: { ...value.quantities, [group]: count } }));
  }

  protected toggleGroup(group: SampleGroup, enabled: boolean): void {
    const preset = this.presets.find(({ id }) => id === this.recipe().preset);
    const starting = (target: SampleGroup): number => Math.max(1, preset?.quantities[target] ?? 1);
    const quantities = { ...this.recipe().quantities, [group]: enabled ? starting(group) : 0 };
    const notices: string[] = [];
    if (enabled && group === 'ink' && quantities.notes === 0) {
      quantities.notes = starting('notes');
      notices.push('Notes were turned on because ink and annotated PDFs require them.');
    }
    if (!enabled && group === 'notes' && quantities.ink > 0) {
      quantities.ink = 0;
      notices.push('Ink and annotated PDFs were turned off because they require notes.');
    }
    if (!enabled && group !== 'processing' && quantities.processing > 0 && quantities.files + quantities.ink + quantities.captures === 0) {
      quantities.processing = 0;
      notices.push('Processing and review were turned off because they need files, ink or captures.');
    }
    this.dependencyNotice.set(notices.join(' '));
    this.recipe.update((value) => ({ ...value, quantities }));
  }

  protected changeSeed(seed: number): void { this.recipe.update((current) => ({ ...current, seed })); }
  protected randomize(): void { this.changeSeed(randomSampleSeed()); }
  protected changePeriod(activityDays: number): void { this.recipe.update((current) => ({ ...current, activityDays })); }

  protected restoreDefaults(): void {
    this.recipe.set(createSampleRecipe(undefined, undefined, sampleReferenceDate()));
    this.mode.set('simulation');
    this.error.set('');
    this.dependencyNotice.set('');
  }

  protected applyRecipe(): void {
    try {
      const raw = this.importedRecipe();
      if (raw.length > 4096) throw new Error('The copied recipe is too long.');
      const value: unknown = JSON.parse(raw);
      const validation = validateSampleRecipe(value);
      if (!validation.valid) throw new Error(validation.errors.join(' '));
      this.recipe.set(value as SampleRecipe);
      this.importedRecipe.set('');
      this.error.set('');
      this.dependencyNotice.set('');
      this.message.set('Copied recipe loaded.');
    } catch (error) {
      this.error.set(error instanceof SyntaxError ? 'Paste the JSON from Copy recipe.' : error instanceof Error ? error.message : 'The copied recipe is invalid.');
    }
  }

  protected async launch(): Promise<void> {
    if (this.pending() || !this.validation().valid || (this.mode() === 'hub' && !this.availability().available)) return;
    const requestId = crypto.randomUUID();
    this.pending.set(requestId);
    this.cancelling.set(false);
    this.progress.set('Preparing sample session…');
    this.error.set('');
    this.message.set('');
    try {
      await launchSampleSession(this.mode(), this.recipe(), requestId);
      this.message.set('Sample session opened in a separate tab or window.');
    } catch (error) {
      if (this.cancelling()) this.message.set('Launch cancelled. No sample session was opened.');
      else this.error.set(this.describeFailure(error));
    } finally {
      this.pending.set(null);
      this.cancelling.set(false);
    }
  }

  protected cancel(): void {
    const id = this.pending();
    if (!id || !this.native || this.cancelling()) return;
    this.cancelling.set(true);
    void this.native.cancel(id).catch(() => {
      this.cancelling.set(false);
      this.error.set('The pending launch could not be cancelled. Wait for it to finish, then close the sample window if it opens.');
    });
  }

  /** What failed, and what to try next. */
  private describeFailure(error: unknown): string {
    const detail = error instanceof Error && error.message ? error.message.replace(/\s+$/, '') : '';
    const next = this.mode() === 'hub'
      ? 'Check that a compatible Hub is installed, or switch to Quick Simulation, which needs no Hub.'
      : 'Allow pop-ups for DUDE and try again.';
    if (!detail) return `The sample session could not start. ${next}`;
    // Messages from the launcher that already say what to do are shown as they are.
    if (/try again|allow pop-ups|open settings|try quick simulation/i.test(detail)) return detail;
    return `The sample session could not start: ${detail}${/[.!?]$/.test(detail) ? '' : '.'} ${next}`;
  }
}
