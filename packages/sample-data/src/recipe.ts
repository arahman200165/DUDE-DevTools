import { SAMPLE_GROUPS, type SampleCounts, type SampleEstimate, type SamplePreset, type SampleRecipe } from './contracts.js';

export const SAMPLE_RECIPE_VERSION = 1;
export const SAMPLE_MAX_RECORDS = 5_000;
export const SAMPLE_MAX_MEDIA_RECORDS = 256;
/** At most this many processing records carry a synthetic OCR scan image. */
export const SAMPLE_MAX_OCR_SCANS = 4;
export const SAMPLE_MAX_MEDIA_BYTES = (SAMPLE_MAX_MEDIA_RECORDS + SAMPLE_MAX_OCR_SCANS) * 2_048;

/** Processing records at index 1, 6, 11... (the `ready` state) carry an OCR scan, up to the cap. */
export function ocrScanCount(processing: number): number {
  return processing > 1 ? Math.min(SAMPLE_MAX_OCR_SCANS, Math.floor((processing - 2) / 5) + 1) : 0;
}
export const SAMPLE_DEFAULT_SEED = 20_261_212;
export const SAMPLE_DEFAULT_REFERENCE_DATE = '2026-12-12';

interface PresetDefinition {
  readonly id: SamplePreset;
  readonly label: string;
  readonly quantities: SampleCounts;
}

export const SAMPLE_PRESETS: readonly PresetDefinition[] = [
  { id: 'empty', label: 'Empty', quantities: { workbench: 0, projects: 0, pipelines: 0, notes: 0, captures: 0, files: 0, ink: 0, processing: 0 } },
  { id: 'new-user', label: 'New User', quantities: { workbench: 5, projects: 1, pipelines: 1, notes: 4, captures: 2, files: 1, ink: 0, processing: 1 } },
  { id: 'developer-showcase', label: 'Developer Showcase', quantities: { workbench: 120, projects: 8, pipelines: 35, notes: 100, captures: 40, files: 15, ink: 8, processing: 12 } },
  { id: 'everyday-developer', label: 'Everyday Developer', quantities: { workbench: 190, projects: 12, pipelines: 40, notes: 160, captures: 64, files: 18, ink: 6, processing: 10 } },
  { id: 'power-user', label: 'Power User', quantities: { workbench: 720, projects: 28, pipelines: 110, notes: 760, captures: 300, files: 40, ink: 16, processing: 26 } },
  { id: 'edge-cases', label: 'Edge Cases', quantities: { workbench: 110, projects: 12, pipelines: 26, notes: 144, captures: 56, files: 22, ink: 12, processing: 18 } },
  { id: 'stress-test', label: 'Stress Test', quantities: { workbench: 1_700, projects: 50, pipelines: 200, notes: 2_100, captures: 780, files: 100, ink: 30, processing: 40 } },
];

export function createSampleRecipe(
  preset: SamplePreset = 'developer-showcase',
  seed = SAMPLE_DEFAULT_SEED,
  referenceDate = SAMPLE_DEFAULT_REFERENCE_DATE,
): SampleRecipe {
  const definition = SAMPLE_PRESETS.find(({ id }) => id === preset);
  if (!definition) throw new Error(`Unknown sample preset: ${preset}`);
  return { version: SAMPLE_RECIPE_VERSION, preset, seed, referenceDate, activityDays: 90, quantities: { ...definition.quantities } };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isReferenceDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1971-01-01') return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateSampleRecipe(input: unknown): { valid: boolean; errors: readonly string[] } {
  if (!isObject(input)) return { valid: false, errors: ['Recipe must be an object.'] };
  const errors: string[] = [];
  if (input.version !== SAMPLE_RECIPE_VERSION) errors.push('Unsupported sample recipe version.');
  if (!SAMPLE_PRESETS.some(({ id }) => id === input.preset)) errors.push('Choose a supported sample preset.');
  if (!isIntegerInRange(input.seed, 0, 0xffffffff)) errors.push('Seed must be an integer from 0 to 4294967295.');
  if (!isReferenceDate(input.referenceDate)) errors.push('Reference date must be a valid date in YYYY-MM-DD format from 1971 onward.');
  if (!isIntegerInRange(input.activityDays, 1, 365)) errors.push('Activity period must be between 1 and 365 days.');

  if (!isObject(input.quantities)) {
    errors.push('Provide a quantity for each dataset group.');
  } else {
    let total = 0;
    for (const group of SAMPLE_GROUPS) {
      const count = input.quantities[group];
      if (!isIntegerInRange(count, 0, SAMPLE_MAX_RECORDS)) errors.push(`Invalid quantity for ${group}.`);
      else total += count;
    }
    if (total > SAMPLE_MAX_RECORDS) errors.push(`A sample recipe may request at most ${SAMPLE_MAX_RECORDS} records.`);
  }
  return { valid: errors.length === 0, errors };
}

export function estimateSampleRecipe(recipe: SampleRecipe): SampleEstimate {
  const validation = validateSampleRecipe(recipe);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  const requested = { ...recipe.quantities };
  const counts = { ...requested };
  const warnings: string[] = [];
  if (counts.notes === 0 && counts.ink > 0) {
    counts.ink = 0;
    warnings.push('Ink and annotated PDFs require notes.');
  }
  if (counts.files + counts.ink > SAMPLE_MAX_MEDIA_RECORDS) {
    counts.files = Math.min(counts.files, SAMPLE_MAX_MEDIA_RECORDS);
    counts.ink = Math.min(counts.ink, SAMPLE_MAX_MEDIA_RECORDS - counts.files);
    warnings.push(`Media groups are limited to ${SAMPLE_MAX_MEDIA_RECORDS} records per session.`);
  }
  if (counts.processing > 0 && counts.files + counts.ink + counts.captures === 0) {
    counts.processing = 0;
    warnings.push('Processing and review require files, ink, or captures.');
  }
  const totalRecords = SAMPLE_GROUPS.reduce((total, group) => total + counts[group], 0);
  return { requested, counts, totalRecords, mediaBytes: (counts.files + counts.ink + ocrScanCount(counts.processing)) * 2_048, warnings };
}
