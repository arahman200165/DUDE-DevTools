import { Component, inject, signal } from '@angular/core';
import { SAMPLE_GROUPS, SAMPLE_PRESETS, type SampleRecipe } from '@dude-devtools/sample-data';
import { SAMPLE_CONTEXT } from '../../core/sample-data/sample-context';
import { randomSampleSeed, sampleReferenceDate } from '../../core/sample-data/sample-recipe-date';

type SampleAction = 'restart' | 'regenerate' | 'discard';
const CONFIRMATION_TEXT: Readonly<Record<SampleAction, string>> = {
  restart: 'Discard all edits and reload this exact recipe?',
  regenerate: 'Discard all edits and start a fresh dataset with a new seed?',
  discard: 'Discard all sample data and close the sample session?',
};

@Component({
  selector: 'app-sample-session-badge',
  templateUrl: './sample-session-badge.html',
})
export class SampleSessionBadge {
  protected readonly sample = inject(SAMPLE_CONTEXT);
  protected readonly groups = SAMPLE_GROUPS;
  protected readonly presets = SAMPLE_PRESETS;
  protected readonly confirmation = signal<SampleAction | null>(null);
  protected readonly confirmationText = CONFIRMATION_TEXT;
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');

  protected async copy(): Promise<void> {
    if (!this.sample) return;
    this.message.set('');
    this.error.set('');
    try {
      await navigator.clipboard.writeText(JSON.stringify(this.sample.recipe, null, 2));
      this.message.set('Recipe copied.');
    } catch {
      this.error.set('Clipboard access is unavailable. Select and copy the recipe below.');
    }
  }

  /** Derived only from what the report carries: the requested and created counts for the processing group. */
  protected processingStatus(): string {
    const sample = this.sample;
    if (!sample) return '';
    const source = sample.mode === 'simulation' ? 'Simulated' : 'Temporary Hub';
    const requested = sample.report.requested.processing;
    const created = sample.report.created.processing;
    if (requested === 0) return `${source} · No processing items requested`;
    const missing = Math.max(0, requested - created);
    return `${source} · ${created} of ${requested} processing items created${missing > 0 ? `, ${missing} not created` : ''}`;
  }

  protected viewRecipe(recipe: SampleRecipe): string { return JSON.stringify(recipe, null, 2); }

  protected async linkedHub(): Promise<void> {
    this.error.set('');
    try {
      await this.sample?.openLinkedHub?.();
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'The linked Hub window could not open.');
    }
  }

  protected async confirm(): Promise<void> {
    const action = this.confirmation();
    const sample = this.sample;
    if (!action || !sample || this.busy()) return;
    this.confirmation.set(null);
    this.error.set('');
    this.busy.set(true);
    try {
      if (action === 'discard') await sample.dispose();
      else {
        const recipe = action === 'restart' ? sample.recipe : { ...sample.recipe, seed: randomSampleSeed(), referenceDate: sampleReferenceDate() };
        await sample.restart(recipe);
      }
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'The sample action could not finish.');
    } finally {
      this.busy.set(false);
    }
  }
}
