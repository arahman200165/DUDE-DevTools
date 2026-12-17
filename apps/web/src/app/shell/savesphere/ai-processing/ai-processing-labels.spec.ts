import { describe, expect, it } from 'vitest';
import { SAVESPHERE_AI_JOB_KINDS, SAVESPHERE_AI_PIPELINE_CODES } from '@dude-devtools/contracts/hub';
import { artifactKindLabel, backfillSummary, errorMessage, formatWhen, isUnavailableCode, kindLabel, processorLabel, taskStateLabel } from './ai-processing-labels';

describe('ai-processing-labels', () => {
  it('names every job kind with a human label and falls back to the id for an unknown one', () => {
    expect(SAVESPHERE_AI_JOB_KINDS.map(kindLabel)).toEqual(['Embeddings', 'Transcription', 'Organization', 'Summaries', 'Cloud text recognition', 'Resurfacing rank']);
    expect(kindLabel('ai.future')).toBe('ai.future');
  });

  it('words every closed failure code, and shows an unknown code as itself', () => {
    for (const code of SAVESPHERE_AI_PIPELINE_CODES) expect(errorMessage(code)).not.toBe(code);
    expect(errorMessage('something-new')).toBe('something-new');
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
});
