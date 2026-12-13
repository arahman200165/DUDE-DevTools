import { InjectionToken } from '@angular/core';
import type { SampleMode, SampleRecipe, SampleRunReport } from '@dude-devtools/sample-data';

export interface SampleContext {
  readonly mode: SampleMode;
  readonly recipe: SampleRecipe;
  readonly report: SampleRunReport;
  restart(recipe: SampleRecipe): Promise<void>;
  dispose(): Promise<void>;
  openLinkedHub?(): Promise<void>;
}

export const SAMPLE_CONTEXT = new InjectionToken<SampleContext | null>('Sample data session', {
  providedIn: 'root', factory: () => null,
});
