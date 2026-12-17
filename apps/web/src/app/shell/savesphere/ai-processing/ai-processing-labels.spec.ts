import { describe, expect, it } from 'vitest';
import { SAVESPHERE_AI_JOB_KINDS, SAVESPHERE_AI_PIPELINE_CODES, SAVESPHERE_CLOUD_REFUSALS } from '@dude-devtools/contracts/hub';
import { CLOUD_REFUSAL_LABELS, artifactKindLabel, cloudRefusalLabel, backfillSummary, errorMessage, formatWhen, isUnavailableCode, kindLabel, processorLabel, taskStateLabel, formatBytes, modelStateLabel, refusalLabel } from './ai-processing-labels';

describe('ai-processing-labels', () => {
  it('names every job kind with a human label and falls back to the id for an unknown one', () => {
    expect(SAVESPHERE_AI_JOB_KINDS.map(kindLabel)).toEqual(['Embeddings', 'Transcription', 'Organization', 'Summaries', 'Cloud text recognition', 'Resurfacing rank']);
    expect(kindLabel('ai.future')).toBe('ai.future');
  });

  it('words every closed failure code, and shows an unknown code as itself', () => {
    for (const code of SAVESPHERE_AI_PIPELINE_CODES) expect(errorMessage(code)).not.toBe(code);
    expect(errorMessage('something-new')).toBe('something-new');
  });

  it('words every closed cloud refusal (the list is the contract one, which the Hub slot holds equal) and shows an unknown code as itself', () => {
    expect(Object.keys(CLOUD_REFUSAL_LABELS)).toEqual([...SAVESPHERE_CLOUD_REFUSALS]);
    for (const code of SAVESPHERE_CLOUD_REFUSALS) expect(cloudRefusalLabel(code)).not.toBe(code);
    expect(cloudRefusalLabel('something-new')).toBe('something-new');
  });

  it('summarizes a backfill and says nothing without one', () => {
    expect(backfillSummary(null)).toBe('');
    expect(backfillSummary({ state: 'running', scanned: 120, queued: 8, startedAt: null, completedAt: null })).toBe('Running: 120 scanned, 8 queued');
  });

  it('labels the processor, the task state and artifact kinds', () => {
    expect(processorLabel('embed@1', 'ready')).toBe('embed@1');
    expect(processorLabel(null, 'ready')).toBe('None');
    expect(processorLabel('embed@1', 'missing')).toBe('Not installed yet');
    expect(taskStateLabel('paused')).toBe('Paused');
    expect(taskStateLabel('odd')).toBe('odd');
    expect(artifactKindLabel('proposal')).toBe('Organization proposal');
    expect(artifactKindLabel('odd')).toBe('odd');
  });

  it('treats unavailable and conflict as "not on this Hub" and leaves an unparseable time as it came', () => {
    expect(isUnavailableCode('unavailable')).toBe(true);
    expect(isUnavailableCode('conflict')).toBe(true);
    expect(isUnavailableCode('network')).toBe(false);
    expect(formatWhen('not a time')).toBe('not a time');
    expect(formatWhen('2026-12-17T10:00:00Z')).not.toBe('2026-12-17T10:00:00Z');
  });

  it('words the transcription model states, refusals and sizes, and names every new closed failure code (Milestone 1030)', () => {
    expect(modelStateLabel('ready')).toBe('Installed');
    expect(modelStateLabel('corrupt')).toBe('Damaged: install again');
    expect(modelStateLabel('odd')).toBe('odd');
    expect(refusalLabel('container')).toBe('Cannot run in a container');
    expect(refusalLabel('low-memory')).toBe('Needs 3 GiB or more of memory');
    expect(formatBytes(487_614_201)).toBe('488 MB');
    expect(formatBytes(59_721_011)).toBe('60 MB');
    expect(formatBytes(500)).toBe('1 kB');
    for (const code of ['sidecar-missing', 'needs-audio-extraction', 'too-large', 'cancelled']) expect(errorMessage(code), code).not.toBe(code);
  });
});
