import type { SampleGroup, SampleRecord } from './contracts.js';
import { ARCHITECTURE_QUOTE, architecturePdf, ocrScanImage, releaseAttachment, statusImage } from './media.js';
import { SAMPLE_MAX_OCR_SCANS } from './recipe.js';

interface Story {
  title: string;
  project: string;
  tag: string;
  observation: string;
  next: string;
}

const STORIES: readonly Story[] = [
  { title: 'ADR 014 — preserve Atlas event order', project: 'Atlas API', tag: 'architecture', observation: 'Atlas API receives replayed release events when a staging connection drops. Store the last accepted sequence next to the request key so a retry returns the original receipt.', next: 'Replay 12 payloads in reverse order, then inspect the queue for duplicate keys.' },
  { title: 'Incident review — stale deployment dashboard', project: 'Atlas Dashboard', tag: 'incident', observation: 'The staging dashboard kept its cached release summary after a second deployment. A stale ETag allowed the view to reuse the previous aggregate.', next: 'Verify that the cache key includes the deployment revision and region.' },
  { title: 'Release notes — Atlas 2.8', project: 'Release Toolkit', tag: 'release', observation: 'Atlas 2.8 adds event receipts, clearer staging rollbacks, and a dashboard indicator for the latest accepted sequence.', next: 'Publish the operator notes after the staging rollback drill.' },
  { title: 'Debugging — missing correlation ID', project: 'Atlas API', tag: 'debugging', observation: 'The retry worker logged a request receipt before copying its correlation ID. The receipt was correct but tracing could not join it to the upstream span.', next: 'Keep the receipt and trace key in the same retry fixture.' },
  { title: 'Accessibility review — release summary', project: 'Atlas Dashboard', tag: 'design', observation: 'The candidate dashboard includes a short status label beside each timing bar. The summary needs a clear reading order at narrow widths.', next: 'Review queued, failed, and recovered rows with keyboard navigation.' },
  { title: 'On-call handoff — staging rollback drill', project: 'Release Toolkit', tag: 'operations', observation: 'The staging rollback restored the previous operator view while keeping the event queue intact. The next handoff will compare the queue depth before and after.', next: 'Record the start and end sequence numbers on the checklist.' },
  { title: 'Testing — regional rollout matrix', project: 'Atlas API', tag: 'testing', observation: 'The team runs regional replay fixtures before enabling the feature flag. Regional status can differ while the release artifacts stay identical.', next: 'Run the same fixture with all three regional flag combinations.' },
  { title: 'Runbook — reconcile event receipts', project: 'Release Toolkit', tag: 'documentation', observation: 'The operator runbook cross-checks queue position and receipt count after a rolling deploy. A zero difference signals that all replayed events were reconciled.', next: 'Add the dashboard screenshot and the rollback confirmation to the runbook.' },
];

const PROJECTS = ['Atlas API', 'Atlas Dashboard', 'Release Toolkit', 'Atlas Test Harness', 'Atlas Documentation', 'Staging Diagnostics', 'Rollout Monitoring', 'Event Replay Lab'];
const PIPELINES = ['Normalize API response', 'Format release metadata', 'Inspect event receipts', 'Prepare rollback checklist', 'Clean staging logs'];
const WORKSPACES = ['Inspect a replay request', 'Compare deploy payloads', 'Validate release tags'];
const STATES = ['queued', 'ready', 'processing', 'needs-review', 'failed'] as const;

type Content = Pick<SampleRecord, 'kind' | 'title' | 'text' | 'url' | 'media' | 'annotations' | 'ink' | 'state' | 'expectedText' | 'simulated'>;

const OCR_FIXTURES = ['ATLAS RELEASE 2.8 READY', 'ROLLBACK DRILL PASSED', 'REPLAY COUNT 12 MATCHES', 'EVENT ORDER PRESERVED'] as const;

function seriesTitle(title: string, index: number, period: number): string {
  return index < period ? title : `${title} · follow-up ${Math.floor(index / period) + 1}`;
}

function noteBody(story: Story, serial: number): string {
  return [
    `## ${story.project} release preparation`, '', story.observation, '',
    '### Verification', '', `- [x] Save fixture AT-${serial}`, `- [ ] ${story.next}`, '',
    '| Gate | Evidence |', '| --- | --- |', '| Replay | Accepted sequence is stable |', '| Rollback | Prior release remains available |', '',
    '```json', JSON.stringify({ project: story.project, sequence: serial, environment: 'staging', replayed: false }, null, 2), '```',
  ].join('\n');
}

function releaseInk(id: string, offset: number): NonNullable<SampleRecord['ink']> {
  const paths = [
    [[48, 42], [48, 62], [48, 78], [60, 77], [76, 77]],
    [[91, 77], [91, 56], [92, 42], [106, 41], [112, 50], [105, 57], [91, 57], [103, 60], [112, 69], [115, 77]],
    [[128, 77], [137, 42], [150, 77]], [[133, 62], [145, 62]],
    [[165, 42], [186, 77]], [[186, 42], [165, 77]],
    [[44, 88], [81, 90], [123, 89], [158, 90], [190, 88]],
  ];
  return paths.map((path, stroke) => ({
    id: `${id}-${stroke + 1}`,
    points: path.map(([x, y], index) => ({ x: x + offset, y, time: index * 12, pressure: 0.4 + (index % 4) / 10 })),
  }));
}

function noteContent(index: number, story: Story, serial: number, edge: boolean): Content {
  const note = { kind: 'note' as const, title: seriesTitle(story.title, index, STORIES.length), text: noteBody(story, serial) };
  if (!edge || index >= 8) return note;
  switch (index) {
    case 0: return { ...note, title: 'Atlas release readiness — '.padEnd(300, 'A') };
    case 1: return { ...note, title: 'مراجعة الإصدار · Atlas 2.8', text: `## مراجعة الإصدار\n\nتحقّق من ترتيب الأحداث قبل نشر الإصدار.\n\n${note.text}` };
    case 2: return { ...note, title: 'Atlas 🧪 — 変更履歴 — café', text: `Résumé de mise en production\n\n公開前にイベントの並び順を確認する。👩🏽‍💻\n\n${note.text}` };
    case 3:
    case 4: return { ...note, title: 'Atlas shared release checklist' };
    case 5: return { ...note, title: 'Atlas replay audit — large note', text: `${note.text}\n\n${Array.from({ length: 128 }, (_, entry) => `### Replay block ${entry + 1}\n\n${story.observation}\n\n${story.next}`).join('\n\n')}` };
    case 6: return { ...note, title: 'Atlas capture — empty body', text: '' };
    default: return { ...note, title: 'Atlas review — connected records' };
  }
}

export function storyFor(groupIndex: number, shift: number): Story {
  return STORIES[(groupIndex + shift) % STORIES.length];
}

const EDGE_SHARED_TITLE = 'Atlas shared release item';

/** Unusual-but-valid names and bodies for the first eight records of workbench, project and capture groups. */
function edgeContent(group: SampleGroup, index: number, base: Content): Content {
  const long = (prefix: string, length: number): string => prefix.padEnd(length, 'A');
  const emoji = 'Atlas 🧪 — 変更履歴 — café';
  const rtl = 'مراجعة الإصدار · Atlas 2.8';
  const rtlBody = 'تحقّق من ترتيب الأحداث قبل نشر الإصدار.';
  switch (group) {
    case 'workbench':
      switch (index) {
        case 0: return { ...base, title: long('Atlas deployment trace — ', 120) };
        case 1: return { ...base, title: 'قائمة نشر Atlas', text: `- [x] ${rtlBody}\n- [ ] 公開前に確認する 👩🏽‍💻` };
        case 2:
        case 7: return { ...base, title: emoji };
        case 3:
        case 4: return { ...base, title: EDGE_SHARED_TITLE };
        case 5: return { ...base, title: rtl };
        case 6: return { ...base, text: '' };
      }
      return base;
    case 'projects':
      switch (index) {
        case 0: return { ...base, title: long('Atlas release readiness — ', 120) };
        case 1: return { ...base, title: 'مشروع أطلس — واجهة الإصدار', text: rtlBody };
        case 2: return { ...base, title: emoji };
        case 3:
        case 4: return { ...base, title: EDGE_SHARED_TITLE };
        case 5: return { ...base, text: '' };
      }
      return base;
    case 'captures':
      switch (index) {
        case 0: return { ...base, title: long('Atlas reference — ', 300) };
        case 1: return { ...base, title: rtl, text: rtlBody };
        case 2: return { ...base, title: emoji, text: `Résumé de mise en production 👩🏽‍💻\n\n${base.text}` };
        case 3:
        case 5: return { ...base, title: EDGE_SHARED_TITLE };
        case 4:
        case 7: return { ...base, text: '' };
        case 6: return { ...base, title: rtl, text: rtlBody };
      }
      return base;
    default:
      return base;
  }
}

export function sampleContent(group: SampleGroup, index: number, id: string, story: Story, serial: number, edge: boolean): Content {
  const content = baseContent(group, index, id, story, serial, edge);
  return edge && index < 8 ? edgeContent(group, index, content) : content;
}

function baseContent(group: SampleGroup, index: number, id: string, story: Story, serial: number, edge: boolean): Content {
  switch (group) {
    case 'workbench': {
      const variant = index % 5;
      if (variant === 1) return { kind: 'scratchpad', title: seriesTitle('Staging deployment checklist', index, 5), text: `- [x] Confirm Atlas staging is healthy\n- [ ] ${story.next}\n\n${story.observation}` };
      if (variant === 2) return { kind: 'saved-workspace', title: seriesTitle(WORKSPACES[Math.floor(index / 5) % WORKSPACES.length], index, 5), text: story.next };
      return { kind: 'tool-activity', title: seriesTitle(story.title, index, STORIES.length), text: JSON.stringify({ project: story.project, sequence: serial, status: 'staging', replayed: variant === 4 }, null, 2) };
    }
    case 'projects': return { kind: 'project', title: seriesTitle(PROJECTS[index % PROJECTS.length], index, PROJECTS.length), text: story.observation };
    case 'pipelines': return { kind: 'pipeline', title: seriesTitle(PIPELINES[index % PIPELINES.length], index, PIPELINES.length), text: story.next };
    case 'notes': return noteContent(index, story, serial, edge);
    case 'captures': return index % 2 === 0
      ? { kind: 'bookmark', title: seriesTitle(`Reference — ${story.title}`, index, STORIES.length), text: story.observation, url: `https://atlas.example/docs/atlas-release-${serial}` }
      : { kind: 'capture', title: seriesTitle(`Inbox — ${story.title}`, index, STORIES.length), text: `${story.observation}\n\n${story.next}` };
    case 'files': {
      const suffix = `-${index + 1}`;
      if (index % 3 === 0) return { kind: 'pdf', title: seriesTitle('Atlas architecture specification', index, 3), text: ARCHITECTURE_QUOTE, media: architecturePdf(`atlas-architecture${suffix}.pdf`, serial) };
      if (index % 3 === 1) return { kind: 'image', title: seriesTitle('Staging replay status chart', index, 3), text: 'Replay receipts by staging batch.', media: statusImage(`atlas-replay${suffix}.png`) };
      return { kind: 'attachment', title: seriesTitle('Rollback handoff attachment', index, 3), text: story.next, media: releaseAttachment(`atlas-handoff${suffix}.txt`, serial) };
    }
    case 'ink': {
      if (index % 2 === 0) return { kind: 'ink-note', title: seriesTitle('Atlas handwritten release notes', index, 2), text: `## Release planning\n\n${story.next}`, ink: releaseInk(id, index % 7) };
      return {
        kind: 'annotated-pdf', title: seriesTitle('Atlas annotated specification', index, 2), text: ARCHITECTURE_QUOTE,
        media: architecturePdf(`atlas-annotation-${index + 1}.pdf`, serial),
        annotations: [{ id: `${id}-a`, page: 0, quote: ARCHITECTURE_QUOTE, text: 'Compare the accepted sequence with the release checklist.', quad: [64, 685, 284, 685, 64, 668, 284, 668] }],
        ink: releaseInk(id, index % 7),
      };
    }
    case 'processing': {
      const state = STATES[index % STATES.length];
      const descriptions: Record<typeof state, string> = {
        queued: 'The Atlas source is queued for extraction.',
        processing: 'Extraction has started and the Atlas source is still processing.',
        ready: `Extracted result — ${story.observation}`,
        failed: 'The synthetic OCR example could not recognize this page. Retrying will use the original source.',
        'needs-review': `The page is legible, but the extracted reference needs review. ${story.next}`,
      };
      const title = seriesTitle(`Atlas ${state} fixture`, index, STATES.length);
      const scan = index % STATES.length === 1 ? Math.floor(index / STATES.length) : -1;
      if (scan >= 0 && scan < SAMPLE_MAX_OCR_SCANS) {
        const expectedText = OCR_FIXTURES[scan % OCR_FIXTURES.length];
        return {
          kind: 'processing', title: `${title} · OCR scan`, text: `Extracted result — ${expectedText}`, state,
          media: ocrScanImage(`atlas-scan-${scan + 1}.png`, expectedText), expectedText, simulated: true,
        };
      }
      return { kind: 'processing', title, text: descriptions[state], state };
    }
  }
}
