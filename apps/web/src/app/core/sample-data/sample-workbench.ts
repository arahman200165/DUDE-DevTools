import {
  SAMPLE_PIPELINE_FIXTURES, SAMPLE_WORKBENCH_TOOLS, sampleWorkbenchHistoryState, sampleWorkbenchInput,
  type SampleDataset, type SampleRecord,
} from '@dude-devtools/sample-data';
import {
  favoriteCodec, favoritesToItems, historyEntryCodec, homeLayoutCodec, itemsToFavorites, pipelineCodec,
  projectCodec, scratchpadCodec, usageCodec, workspaceLayoutCodec, workspaceTemplateCodec, type EntityCodec,
} from '@dude-devtools/persistence';
import { HISTORY_ENTRY_SCHEMA_VERSION } from '@dude-devtools/domain/core/history/history.model';
import { EMPTY_USAGE_STORE, recordUsage } from '@dude-devtools/domain/core/usage/usage.model';
import { findFirstLeaf, type PanelNode } from '@dude-devtools/domain/core/workspace/workspace.model';
import { GRID_COLUMNS, firstFit } from '@dude-devtools/domain/core/home-layout/grid-engine';
import { defaultConfig } from '@dude-devtools/domain/core/home-layout/panel-config';
import type { HomeLayoutStore } from '@dude-devtools/domain/core/home-layout/home-layout-store.model';
import type { PipelineValue } from '@dude-devtools/contracts/shared/models/pipeline-step.model';
import type { EntityCommit } from '@dude-devtools/contracts';
import { buildDefaultLayout } from '@dude-devtools/tool-engine/core/home-layout/default-layout';
import { buildStorageKey } from '@dude-devtools/tool-engine/core/persistence/persistence-keys';
import { entryToRecord, IndexedDbHistoryRepository, WEB_HISTORY_RETENTION } from '../history/history-repository';
import { loadPipelineStep } from '../pipeline/pipeline-step-loader';
import { PANEL_DEFINITIONS } from '../registry/panel-definitions';
import { TOOL_METADATA } from '@dude-devtools/tool-registry';
import { loadWorkspaceStep } from '../workspace/workspace-step-loader';

// Outside the workbench key prefix so clearing workbench data can't replay the initial fixtures.
export const SAMPLE_WORKBENCH_SEEDED = 'dude:sample:workbench-seeded';

interface WorkbenchRecords {
  readonly deviceId: string;
  add(record: EntityCommit): void;
}

function composeRecord<T, C>(codec: EntityCodec<T, C>, value: T, records?: WorkbenchRecords): unknown {
  const payload = codec.encode(value);
  records?.add({ entityType: codec.entityType, entityId: codec.idOf(value), op: 'upsert', payload });
  return payload;
}

function decode<T>(codec: EntityCodec<T>, value: unknown): T {
  const decoded = codec.decode(value);
  if (decoded === null) throw new Error(`Invalid sample ${codec.entityType}.`);
  return decoded;
}

function write(storage: Storage, namespace: string, key: string, value: unknown): void {
  storage.setItem(buildStorageKey(namespace, key), JSON.stringify(value));
}

function workspaceFor(record: SampleRecord, toolIds: readonly string[], offset: number) {
  const openTabs = toolIds.map((_, index) => toolIds[(offset + index) % toolIds.length]);
  const leaf = (toolId: string, index: number): PanelNode => ({ kind: 'leaf', nodeId: `${record.id}-${index}`, toolId });
  const left = openTabs[0] ? leaf(openTabs[0], 0) : null;
  const right = openTabs[1] ? leaf(openTabs[1], 1) : null;
  const panelTree: PanelNode | null = left && right
    ? { kind: 'split', nodeId: `${record.id}-split`, ratio: 0.55, a: left, b: right }
    : left;
  return { openTabs, panelTree };
}

function seedHome(local: Storage, summary: SampleRecord, records?: WorkbenchRecords): void {
  const definitions = new Map(PANEL_DEFINITIONS.map((def) => [def.id, def]));
  const note = PANEL_DEFINITIONS.find((def) => def.userContent === 'text' && def.multiInstance);
  if (!note) return;
  const defaults = buildDefaultLayout(PANEL_DEFINITIONS);
  const id = 'atlas-staging-note';
  const size = { w: note.defaultPlacement?.w ?? note.size.minW, h: note.defaultPlacement?.h ?? note.size.minH };
  const narrowSize = { ...size, w: Math.min(note.size.maxW ?? GRID_COLUMNS, GRID_COLUMNS) };
  const value: HomeLayoutStore = {
    schemaVersion: 1,
    customized: true,
    narrowCustomized: true,
    instances: [...defaults.instances, { id, kindId: note.id, config: defaultConfig(note.config), visible: true }],
    wide: [...defaults.wide, { id, ...firstFit(defaults.wide, size) }],
    narrow: [...defaults.narrow, { id, ...firstFit(defaults.narrow, narrowSize) }],
    content: { [id]: { kind: 'text', title: 'Atlas staging handoff', text: summary.text } },
  };
  const layout = homeLayoutCodec.decode(value, { catalog: { resolve: (id) => definitions.get(id) }, defaults });
  if (!layout) throw new Error('Invalid sample Home layout.');
  write(local, '__home-layout__', 'layout', composeRecord(homeLayoutCodec, layout, records));
}

async function validatePipelineFixtures(signal: AbortSignal): Promise<void> {
  const steps = new Map(await Promise.all(
    [...new Set(SAMPLE_PIPELINE_FIXTURES.flatMap(({ toolIds }) => [...toolIds]))]
      .map(async (id) => [id, await loadPipelineStep(id)] as const),
  ));
  for (const fixture of SAMPLE_PIPELINE_FIXTURES) {
    let value: PipelineValue = { type: 'text', value: fixture.input };
    for (const id of fixture.toolIds) {
      signal.throwIfAborted();
      const step = steps.get(id);
      if (!step?.accepts.includes(value.type)) throw new Error(`Sample pipeline step ${id} cannot accept ${value.type}.`);
      const result = await step.run(value, { signal });
      if (!result.ok) throw new Error(`Sample pipeline step ${id} failed. ${result.error.message}`);
      value = result.output;
    }
  }
}

/** Called before Angular starts with the sandbox's already-scoped Storage and IndexedDB. */
export async function seedSampleWorkbench(local: Storage, session: Storage, dataset: SampleDataset, signal: AbortSignal, records?: WorkbenchRecords): Promise<void> {
  signal.throwIfAborted();
  if (local.getItem(SAMPLE_WORKBENCH_SEEDED) === '1') return;
  const { workbench, projects, pipelines } = dataset.records;
  if (workbench.length + projects.length + pipelines.length === 0) {
    if (!records) local.setItem(SAMPLE_WORKBENCH_SEEDED, '1');
    return;
  }

  const definitions = new Map(TOOL_METADATA.map((definition) => [definition.id, definition]));
  const toolIds = SAMPLE_WORKBENCH_TOOLS.filter((id) => definitions.has(id));
  if (toolIds.length === 0) throw new Error('The sample workbench tools are unavailable.');
  if (pipelines.length) await validatePipelineFixtures(signal);

  const activities = workbench.filter(({ kind }) => kind === 'tool-activity')
    .map((record, index) => ({ record, toolId: toolIds[index % toolIds.length] }))
    .sort((a, b) => a.record.updatedAt.localeCompare(b.record.updatedAt));
  if (activities.length) {
    const usage = activities.reduce((store, { record, toolId }) => recordUsage(store, toolId, record.updatedAt), EMPTY_USAGE_STORE);
    const ownedUsage = records ? { ...usage, deviceId: records.deviceId } : usage;
    write(local, '__usage__', 'activity', composeRecord(usageCodec, decode(usageCodec, ownedUsage), records));
    // Seed only the input fields and only under the tool's current declared input policy.
    const lastActivityByTool = new Map(activities.map(({ record, toolId }) => [toolId, record]));
    for (const [toolId, record] of lastActivityByTool) {
      const policy = definitions.get(toolId)?.persistence?.input;
      if (policy !== 'session' && policy !== 'user-choice' && policy !== 'local') continue;
      for (const [key, value] of Object.entries(sampleWorkbenchInput(toolId, record))) {
        write(policy === 'local' ? local : session, toolId, key, value);
      }
    }
  }

  const savedPipelines = pipelines.map((record, index) => {
    const fixture = SAMPLE_PIPELINE_FIXTURES[index % SAMPLE_PIPELINE_FIXTURES.length];
    return composeRecord(pipelineCodec, decode(pipelineCodec, {
      schemaVersion: 1,
      id: record.id,
      name: record.title,
      description: `${record.text}\n\nSample input (paste into Pipeline Input)\n${fixture.input}`,
      steps: fixture.toolIds.map((toolId, step) => ({ kind: 'tool', stepId: `${record.id}-${step}`, toolId })),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      lastRunAt: record.updatedAt,
      lastRunStatus: 'succeeded',
    }), records);
  });
  if (savedPipelines.length) write(local, '__pipelines__', 'saved', { schemaVersion: 1, pipelines: savedPipelines });

  const pipelineIds = new Set(pipelines.map(({ id }) => id));
  const savedProjects = projects.map((record, index) => composeRecord(projectCodec, decode(projectCodec, {
    id: record.id,
    name: record.title,
    description: record.text,
    createdAt: record.createdAt,
    lastActivatedAt: record.updatedAt,
    pinnedPipelineIds: record.linkIds.filter((id) => pipelineIds.has(id)),
    ...workspaceFor(record, toolIds, index),
  }), records));
  if (savedProjects.length) write(local, '__projects__', 'projects', { schemaVersion: 1, projects: savedProjects });

  const templates = workbench.filter(({ kind }) => kind === 'saved-workspace');
  if (templates.length) {
    const userTemplates = templates.map((record, index) => composeRecord(workspaceTemplateCodec, decode(workspaceTemplateCodec, {
      id: record.id,
      name: record.title,
      description: record.text,
      ...workspaceFor(record, toolIds, index),
    }), records));
    write(local, '__workspace-templates__', 'userTemplates', { schemaVersion: 1, userTemplates });
    write(local, '__workspace-templates__', 'recentlyApplied', [templates[0].id]);
  }

  const firstWorkspace = templates[0] ?? projects[0] ?? workbench[0];
  if (firstWorkspace) {
    const layout = workspaceFor(firstWorkspace, toolIds, 0);
    write(local, '__workspace__', 'layout', workspaceLayoutCodec.encode(decode(workspaceLayoutCodec, {
      schemaVersion: 1, ...layout, focusedNodeId: findFirstLeaf(layout.panelTree)?.nodeId ?? null,
    })));
  }

  const scratchpadRecords = workbench.filter(({ kind }) => kind === 'scratchpad')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pipelineExamples = pipelines.slice(0, SAMPLE_PIPELINE_FIXTURES.length).map((record, index) => ({
    id: record.id,
    title: `Pipeline input · ${record.title}`,
    body: SAMPLE_PIPELINE_FIXTURES[index].input,
    createdAt: record.createdAt,
  }));
  const snippets = [
    ...scratchpadRecords.map(({ id, title, text, createdAt }) => ({ id, title, body: text, createdAt })),
    ...pipelineExamples,
  ];
  if (snippets.length) {
    const scratchpad = decode(scratchpadCodec, {
      schemaVersion: 1,
      snippets,
      drawerExpanded: false,
    });
    write(local, '__workspace__', 'scratchpad', scratchpadCodec.encode(scratchpad));
  }
  const handoff = scratchpadRecords[0] ?? workbench[0];
  if (handoff) seedHome(local, handoff, records);

  const favorites = favoritesToItems({
    toolIds: [...new Set(activities.map(({ toolId }) => toolId))].slice(0, 3),
    pipelineIds: pipelines.slice(0, 2).map(({ id }) => id),
  }).map((item) => decode(favoriteCodec, item));
  if (favorites.length) {
    for (const item of favorites) composeRecord(favoriteCodec, item, records);
    write(local, '__favorites__', 'pinned', itemsToFavorites(favorites));
  }

  await seedHistory(dataset, toolIds, signal);
  signal.throwIfAborted();
  if (!records) local.setItem(SAMPLE_WORKBENCH_SEEDED, '1');
}

async function seedHistory(dataset: SampleDataset, toolIds: readonly string[], signal: AbortSignal): Promise<void> {
  if (!dataset.records.pipelines.length) return;
  const eligible = (await Promise.all(toolIds.map(async (id) => ({ id, step: await loadWorkspaceStep(id) }))))
    .filter(({ step }) => step?.historyEligible);
  if (!eligible.length) throw new Error('The sample tools do not support local history.');
  const referenceEnd = Date.parse(`${dataset.recipe.referenceDate}T23:59:59.999Z`);
  const repository = new IndexedDbHistoryRepository(WEB_HISTORY_RETENTION, () => referenceEnd);
  const entries = dataset.records.pipelines.map((record, index) => ({ record, toolId: eligible[index % eligible.length].id }))
    .filter(({ record }) => Date.parse(record.updatedAt) >= referenceEnd - WEB_HISTORY_RETENTION.maxAgeMs)
    .sort((a, b) => a.record.updatedAt.localeCompare(b.record.updatedAt));
  for (const { record, toolId } of entries) {
    signal.throwIfAborted();
    const entry = decode(historyEntryCodec, {
      id: record.id,
      schemaVersion: HISTORY_ENTRY_SCHEMA_VERSION,
      toolId,
      createdAt: record.updatedAt,
      summary: record.title,
      state: sampleWorkbenchHistoryState(toolId, record),
    });
    const result = await repository.add(entryToRecord(entry));
    if (!result.ok) throw new Error(`Sample history was not saved for ${record.title}.`);
  }
}
