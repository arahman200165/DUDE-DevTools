import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSampleRecipe, generateSampleDataset, SAMPLE_WORKBENCH_TOOLS } from '@dude-devtools/sample-data';
import { buildStorageKey } from '@dude-devtools/tool-engine/core/persistence/persistence-keys';
import { clearAllEntries, listRecent } from '../history/history-db';
import { loadWorkspaceStep } from '../workspace/workspace-step-loader';
import { seedSampleWorkbench } from './sample-workbench';

describe('sample workbench', () => {
  const read = (storage: Storage, namespace: string, key: string): unknown =>
    JSON.parse(storage.getItem(buildStorageKey(namespace, key)) ?? 'null');
  const start = () => new AbortController().signal;

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await clearAllEntries();
  });

  it('materializes the normal stores and restores history through each tool’s workspace adapter', async () => {
    const recipe = createSampleRecipe('new-user');
    const dataset = generateSampleDataset({ ...recipe, quantities: { ...recipe.quantities, pipelines: 5 } });
    await seedSampleWorkbench(localStorage, sessionStorage, dataset, start());

    expect(read(localStorage, '__usage__', 'activity')).toMatchObject({ schemaVersion: 2, dailyBuckets: expect.any(Array) });
    expect(read(localStorage, '__favorites__', 'pinned')).toMatchObject({ toolIds: expect.arrayContaining([SAMPLE_WORKBENCH_TOOLS[0]]) });
    expect(read(localStorage, '__projects__', 'projects')).toMatchObject({ projects: [{ name: 'Atlas API' }] });
    expect(read(localStorage, '__workspace__', 'layout')).toMatchObject({ panelTree: { kind: 'split' } });
    expect(read(localStorage, '__workspace-templates__', 'userTemplates')).toMatchObject({ userTemplates: [{ name: expect.any(String) }] });
    expect(read(localStorage, '__home-layout__', 'layout')).toMatchObject({ customized: true, narrowCustomized: true });
    expect(read(localStorage, '__workspace__', 'scratchpad')).toMatchObject({
      snippets: expect.arrayContaining([expect.objectContaining({ title: 'Pipeline input · Normalize API response' })]),
    });
    expect(read(localStorage, '__pipelines__', 'saved')).toMatchObject({
      pipelines: expect.arrayContaining([expect.objectContaining({ name: 'Normalize API response', lastRunStatus: 'succeeded' })]),
    });

    const entries = await listRecent(10);
    expect(entries).toHaveLength(5);
    for (const entry of entries) {
      const workspace = await loadWorkspaceStep(entry.toolId);
      expect(workspace?.historyEligible).toBe(true);
      workspace?.restore(entry.state);
      expect(workspace?.snapshot()?.state).toEqual(entry.state);
    }
  });

  it('preserves edited or deleted fixtures across boot', async () => {
    const dataset = generateSampleDataset(createSampleRecipe('new-user'));
    await seedSampleWorkbench(localStorage, sessionStorage, dataset, start());
    const projectKey = buildStorageKey('__projects__', 'projects');
    localStorage.setItem(projectKey, '{"schemaVersion":1,"projects":[]}');
    sessionStorage.clear();
    await clearAllEntries();

    await seedSampleWorkbench(localStorage, sessionStorage, dataset, start());
    expect(read(localStorage, '__projects__', 'projects')).toEqual({ schemaVersion: 1, projects: [] });
    expect(sessionStorage.length).toBe(0);
    expect(await listRecent(10)).toEqual([]);
  });
});
