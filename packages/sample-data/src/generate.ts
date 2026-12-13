import { COLLECTION_DEPTH_MAX, formatWikilink, uuidv7 } from '@dude-devtools/savesphere';
import { SAMPLE_GROUPS, type SampleDataset, type SampleGroup, type SampleRecipe, type SampleRecord } from './contracts.js';
import { estimateSampleRecipe, SAMPLE_MAX_MEDIA_BYTES } from './recipe.js';
import { sampleContent, storyFor } from './scenario.js';

const DAY_MS = 86_400_000;
const SAVE_SPHERE_GROUPS = new Set<SampleGroup>(['notes', 'captures', 'files', 'ink', 'processing']);

function seededSource(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

function stamp(time: number): string {
  return new Date(time).toISOString();
}

const EDGE_COLLECTION = [
  'Atlas', 'Engineering', 'Release', 'Staging', 'Regional rollout', 'Replay', 'Receipts', 'Reconciliation',
].slice(0, COLLECTION_DEPTH_MAX);

function connectedRecords(record: SampleRecord, index: number, records: SampleRecord[][], edge: boolean): SampleRecord[] {
  const [workbench, projects, pipelines, notes, captures, files, ink] = records;
  const selected = new Map<string, SampleRecord>();
  const add = (target: SampleRecord | undefined): void => {
    if (target && target.id !== record.id) selected.set(target.id, target);
  };
  switch (record.group) {
    case 'workbench':
      add(projects[index % projects.length]);
      add(pipelines[index % pipelines.length]);
      break;
    case 'projects':
      add(workbench[index % workbench.length]);
      add(notes[index % notes.length]);
      add(pipelines[index % pipelines.length]);
      break;
    case 'pipelines':
      add(projects[index % projects.length]);
      add(workbench[index % workbench.length]);
      break;
    case 'notes': {
      add(notes[(index + 1) % notes.length]);
      add(files[index % files.length]);
      if (index % 5 === 0) add(captures[index % captures.length]);
      if (edge && index === 7) for (const reference of notes.slice(8, 48)) add(reference);
      break;
    }
    case 'captures':
    case 'files':
    case 'ink':
      add(notes[index % notes.length]);
      break;
    case 'processing': {
      const sources = [files, ink, captures];
      const source = sources[index % sources.length];
      add(source[index % source.length] ?? files[0] ?? ink[0] ?? captures[0]);
      break;
    }
  }
  return [...selected.values()];
}

/** An incremental, deterministic dataset build: generate groups in bounded steps, then finalize. */
export interface SampleDatasetBuilder {
  /** Total primary records the recipe will produce. */
  readonly total: number;
  /** Records generated so far. */
  readonly produced: number;
  /** Generate up to `maxRecords` more records from the current group; `undefined` once every group is generated. */
  step(maxRecords: number): { readonly group: SampleGroup; readonly produced: number } | undefined;
  /** Link the generated records, verify the result and assemble the dataset. Requires every step to have finished. */
  finalize(): SampleDataset;
}

export function createSampleDatasetBuilder(recipe: SampleRecipe): SampleDatasetBuilder {
  const estimate = estimateSampleRecipe(recipe);
  const end = Date.parse(`${recipe.referenceDate}T00:00:00.000Z`) + DAY_MS - 1;
  const period = recipe.activityDays * DAY_MS;
  const edge = recipe.preset === 'edge-cases';
  const records: SampleRecord[][] = SAMPLE_GROUPS.map(() => []);
  let groupIndex = 0;
  let produced = 0;
  let random: (() => number) | undefined;
  let shift = 0;

  const generateOne = (group: SampleGroup, index: number, next: () => number): SampleRecord => {
    const activity = next();
    const created = end - Math.floor((edge ? activity ** 4 : activity) * period);
    const updated = Math.min(end, created + Math.floor(next() * 3 * DAY_MS));
    const id = uuidv7(() => created, (length) => Uint8Array.from({ length }, () => Math.floor(next() * 256)));
    const story = storyFor(index, index < 8 ? 0 : shift);
    const serial = 1 + index * 10 + Math.floor(next() * 10);
    const content = sampleContent(group, index, id, story, serial, edge);
    const organized = SAVE_SPHERE_GROUPS.has(group);
    const archived = organized && index % 13 === 9;
    const trashed = organized && index % 19 === 16;
    const restored = organized && !trashed && !archived && index % 17 === 4;
    return {
      id, group, ...content, createdAt: stamp(created), updatedAt: stamp(updated), linkIds: [],
      tags: organized ? ['atlas', story.tag] : [],
      collectionPath: !organized ? [] : edge && group === 'notes' && index === 7 ? EDGE_COLLECTION : ['Atlas', story.project, 'Release 2.8'],
      pinned: organized && index % 11 === 0,
      archived,
      trashed,
      ...(restored ? { lifecycle: { trashedAt: stamp(created + Math.floor((updated - created) / 2)), restoredAt: stamp(updated) } } : {}),
    };
  };

  return {
    total: estimate.totalRecords,
    get produced() { return produced; },
    step(maxRecords) {
      while (groupIndex < SAMPLE_GROUPS.length && records[groupIndex].length >= estimate.counts[SAMPLE_GROUPS[groupIndex]]) {
        groupIndex++;
        random = undefined;
      }
      if (groupIndex >= SAMPLE_GROUPS.length) return undefined;
      const group = SAMPLE_GROUPS[groupIndex];
      if (!random) {
        random = seededSource(recipe.seed ^ Math.imul(groupIndex + 1, 0x9e3779b9));
        shift = Math.floor(random() * 8);
      }
      const target = records[groupIndex];
      const stop = Math.min(estimate.counts[group], target.length + Math.max(1, maxRecords));
      while (target.length < stop) {
        target.push(generateOne(group, target.length, random));
        produced++;
      }
      return { group, produced };
    },
    finalize() {
      if (produced !== estimate.totalRecords) throw new Error('Sample generation has not finished.');
      return assemble(recipe, estimate, records, edge);
    },
  };
}

function assemble(recipe: SampleRecipe, estimate: ReturnType<typeof estimateSampleRecipe>, records: SampleRecord[][], edge: boolean): SampleDataset {
  const populated = records.map((groupRecords) => groupRecords.map((record, index): SampleRecord => {
    const linked = connectedRecords(record, index, records, edge);
    const linkIds = linked.map(({ id }) => id);
    const appendReferences = (record.kind === 'note' || record.kind === 'ink-note') && record.text && linked.length;
    const linkedNotes = linked.filter(({ kind }) => kind === 'note');
    const text = appendReferences && linkedNotes.length
      ? `${record.text}\n\n### Related notes\n\n${linkedNotes.map(({ title }) => formatWikilink({ title })).join(' · ')}`
      : record.text;
    const revisions = record.kind === 'note' && index % 7 === 0 && record.createdAt < record.updatedAt ? [
      { at: record.createdAt, text: '## Draft\n\nRecord the staging result after the initial Atlas deployment.' },
      { at: record.updatedAt, text },
    ] : undefined;
    return { ...record, linkIds, text, ...(revisions ? { revisions } : {}) };
  }));

  const ids = new Set(populated.flatMap((group) => group.map(({ id }) => id)));
  const mediaBytes = populated.reduce((total, group) => total + group.reduce((size, record) => size + (record.media?.bytes.length ?? 0), 0), 0);
  if (ids.size !== estimate.totalRecords || populated.some((group) => group.some(({ id, linkIds }) => linkIds.some((target) => target === id || !ids.has(target))))) {
    throw new Error('Generated sample record identities or references are inconsistent.');
  }
  if (mediaBytes > SAMPLE_MAX_MEDIA_BYTES || mediaBytes > estimate.mediaBytes) throw new Error('Generated media exceeds the sample budget.');

  const scans = populated[7].filter(({ expectedText }) => expectedText !== undefined).length;
  const restored = populated.reduce((total, group) => total + group.filter(({ lifecycle }) => lifecycle).length, 0);
  return {
    recipe: { ...recipe, quantities: { ...estimate.requested } },
    records: {
      workbench: populated[0], projects: populated[1], pipelines: populated[2], notes: populated[3],
      captures: populated[4], files: populated[5], ink: populated[6], processing: populated[7],
    },
    report: {
      requested: estimate.requested, created: estimate.counts, mediaBytes,
      warnings: estimate.warnings, failures: [],
      verification: [
        'Record identities and relationships are consistent.', 'Generated media fits the sample budget.',
        ...(restored ? [`${restored} trashed-then-restored items carry lifecycle timestamps.`] : []),
      ],
      ...(scans ? { simulated: [`${scans} OCR scan fixture${scans === 1 ? '' : 's'}: the scan image is generated locally and its extracted text (expectedText) is authored, not produced by an OCR engine.`] } : {}),
    },
  };
}

/** Build bounded, reproducible content without reading clocks, storage, credentials or a network. */
export function generateSampleDataset(recipe: SampleRecipe): SampleDataset {
  const builder = createSampleDatasetBuilder(recipe);
  while (builder.step(Number.MAX_SAFE_INTEGER)) { /* generate every group */ }
  return builder.finalize();
}
