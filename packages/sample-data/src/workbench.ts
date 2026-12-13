import type { SampleRecord } from './contracts.js';

export const SAMPLE_WORKBENCH_TOOLS = ['json', 'regex', 'base64', 'url-encode'] as const;

const BASE64_RECEIPT = 'eyJldmVudCI6ImF0bGFzLnJlcGxheSIsInNlcXVlbmNlIjo0Mn0=';

function receipt(record: SampleRecord): string {
  return record.kind === 'tool-activity' ? record.text : JSON.stringify({ event: 'atlas.replay', fixture: record.title, status: 'staging' });
}

/** Full state for the owning tool's workspace restore adapter. */
export function sampleWorkbenchHistoryState(toolId: string, record: SampleRecord): Readonly<Record<string, unknown>> {
  const input = sampleWorkbenchInput(toolId, record);
  switch (toolId) {
    case 'json':
      return { ...input, mode: 'pretty', indent: 2, view: 'text', compareRight: '' };
    case 'regex':
      return { ...input, flags: 'g', mode: 'match', replacement: '', flavor: 'js' };
    case 'base64':
      return { ...input, mode: 'encode' };
    case 'url-encode':
      return { ...input, operation: 'encode', variant: 'component' };
    default:
      return input;
  }
}

/** Synthetic inputs keyed by the owning tool's persisted input field. */
export function sampleWorkbenchInput(toolId: string, record: SampleRecord): Readonly<Record<string, string>> {
  switch (toolId) {
    case 'json':
      return { input: receipt(record) };
    case 'regex':
      return { pattern: '\\b(?:accepted|queued|retrying)\\b', testText: 'AT-042 accepted\nAT-043 queued\nAT-044 retrying' };
    case 'base64':
      return { input: record.title };
    case 'url-encode':
      return { input: 'https://atlas.example/events?label=staging replay&region=canada' };
    default:
      return {};
  }
}

export const SAMPLE_PIPELINE_FIXTURES = [
  { toolIds: ['json'], input: '{"event":"atlas.replay","sequence":42,"status":"accepted"}' },
  { toolIds: ['base64', 'json'], input: BASE64_RECEIPT },
  { toolIds: ['url-encode', 'json'], input: encodeURIComponent('{"event":"atlas.release","status":"staging"}') },
  { toolIds: ['json', 'json'], input: '{"rollback":{"revision":"atlas-2.8","available":true}}' },
  { toolIds: ['url-encode', 'base64', 'json'], input: encodeURIComponent(BASE64_RECEIPT) },
] as const;
