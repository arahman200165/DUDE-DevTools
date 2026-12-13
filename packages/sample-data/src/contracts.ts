export const SAMPLE_GROUPS = [
  'workbench', 'projects', 'pipelines', 'notes', 'captures', 'files', 'ink', 'processing',
] as const;

export type SampleGroup = typeof SAMPLE_GROUPS[number];
export type SampleCounts = Readonly<Record<SampleGroup, number>>;
export type SampleMode = 'simulation' | 'hub';
export type SamplePreset = 'empty' | 'new-user' | 'developer-showcase' | 'everyday-developer'
  | 'power-user' | 'edge-cases' | 'stress-test';

export interface SampleRecipe {
  readonly version: 1;
  readonly preset: SamplePreset;
  readonly seed: number;
  readonly referenceDate: string;
  readonly activityDays: number;
  readonly quantities: SampleCounts;
}

export interface SampleEstimate {
  readonly requested: SampleCounts;
  readonly counts: SampleCounts;
  readonly totalRecords: number;
  readonly mediaBytes: number;
  readonly warnings: readonly string[];
}

export interface SampleMedia {
  readonly filename: string;
  readonly mimeType: 'application/pdf' | 'image/png' | 'text/plain';
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface SampleInkStroke {
  readonly id: string;
  readonly points: readonly { readonly x: number; readonly y: number; readonly pressure: number; readonly time: number }[];
}

export interface SamplePdfAnnotation {
  readonly id: string;
  readonly page: 0;
  readonly quote: string;
  readonly text: string;
  readonly quad: readonly [number, number, number, number, number, number, number, number];
}

export type SampleRecordKind = 'tool-activity' | 'scratchpad' | 'saved-workspace' | 'project' | 'pipeline'
  | 'note' | 'bookmark' | 'capture' | 'pdf' | 'image' | 'attachment' | 'ink-note' | 'annotated-pdf' | 'processing';

export interface SampleRecord {
  readonly id: string;
  readonly group: SampleGroup;
  readonly kind: SampleRecordKind;
  readonly title: string;
  readonly text: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly linkIds: readonly string[];
  readonly tags: readonly string[];
  readonly collectionPath: readonly string[];
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly trashed: boolean;
  readonly url?: string;
  readonly media?: SampleMedia;
  readonly ink?: readonly SampleInkStroke[];
  readonly annotations?: readonly SamplePdfAnnotation[];
  readonly state?: 'queued' | 'processing' | 'ready' | 'failed' | 'needs-review';
  readonly revisions?: readonly { readonly at: string; readonly text: string }[];
  /** Present on items that were trashed and then restored; `trashed` is false for these. */
  readonly lifecycle?: { readonly trashedAt: string; readonly restoredAt: string };
  /** OCR fixture: the text a recognition engine is expected to extract from `media`. */
  readonly expectedText?: string;
  /** True when the record's processing outcome is authored by the generator, not produced by a real engine. */
  readonly simulated?: boolean;
}

export interface SampleRunReport {
  readonly requested: SampleCounts;
  readonly created: SampleCounts;
  readonly warnings: readonly string[];
  readonly failures: readonly string[];
  readonly verification: readonly string[];
  readonly mediaBytes: number;
  readonly durationMs?: number;
  readonly mode?: SampleMode;
  /** Plain-language notes on content whose processing result is authored, not computed (for example OCR fixtures). */
  readonly simulated?: readonly string[];
}

export interface SampleDataset {
  readonly recipe: SampleRecipe;
  readonly records: Readonly<Record<SampleGroup, readonly SampleRecord[]>>;
  readonly report: SampleRunReport;
}

export interface SampleProgress {
  readonly phase: 'generating' | 'materializing' | 'verifying';
  readonly completed: number;
  readonly total: number;
  /** The record group being generated, when the phase works on one group. */
  readonly group?: SampleGroup;
}

export interface SampleSession {
  readonly id: string;
  readonly mode: SampleMode;
  readonly recipe: SampleRecipe;
  readonly report?: SampleRunReport;
  launch(onProgress?: (progress: SampleProgress) => void): Promise<SampleRunReport>;
  cancel(): void;
  restart(recipe?: SampleRecipe): Promise<SampleRunReport>;
  dispose(): Promise<void>;
}
