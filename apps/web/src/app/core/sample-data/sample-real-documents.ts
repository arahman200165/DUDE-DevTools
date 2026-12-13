import * as Y from 'yjs';
import { SAVESPHERE_DOC_UPDATE_CEILING_BYTES } from '@dude-devtools/contracts/hub';
import type { DesktopSampleDocumentTarget, DesktopSampleDocumentUpdate } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SampleDataset, SampleRecord } from '@dude-devtools/sample-data';
import { BLOCK_ID_ATTR, contentFragment, INK_BLOCK_NODE_NAME, inkMapName, updateToBase64 } from '@dude-devtools/savesphere-doc';
import { InkStore, type PlacedStroke } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer, type Quad } from '@dude-devtools/savesphere-pdf/annotations';

function strokesFor(record: SampleRecord, projectY: (y: number) => number): PlacedStroke[] {
  return (record.ink ?? []).map(stroke => ({
    id: stroke.id, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: Date.parse(record.createdAt),
    points: stroke.points.map(point => ({ x: point.x, y: projectY(point.y), t: point.time, pressure: point.pressure, tilt: 0, orientation: 0 })),
  }));
}

export function addSampleNoteInk(doc: Y.Doc, record: SampleRecord): void {
  const id = 'sample-ink';
  const block = new Y.XmlElement(INK_BLOCK_NODE_NAME);
  block.setAttribute(BLOCK_ID_ATTR, id);
  block.setAttribute('height', 240 as unknown as string);
  block.setAttribute('paper', 'ruled');
  contentFragment(doc).push([block]);
  new InkStore(doc, { container: inkMapName(id) }).addMany(strokesFor(record, y => y));
}

export function addSamplePdfAnnotations(doc: Y.Doc, record: SampleRecord): void {
  const layer = new AnnotationLayer(doc, { newId: () => window.crypto.randomUUID() });
  layer.pageInk(0).addMany(strokesFor(record, y => 630 - y));
  const createdAt = Date.parse(record.updatedAt);
  for (const annotation of record.annotations ?? []) {
    const markupId = layer.addMarkup({ id: annotation.id, kind: 'highlight',
      anchor: { pageIndex: annotation.page, quads: [[...annotation.quad] as Quad], quote: { exact: annotation.quote, prefix: '', suffix: '' } },
      createdAt });
    if (annotation.text) {
      layer.addComment({ id: 'comment-' + annotation.id.slice(0, 28), pageIndex: annotation.page,
        text: annotation.text, target: { annotationId: markupId }, createdAt });
    }
  }
}

/** Build independent, additive updates so applying them preserves the Hub's captured Markdown and original PDF. */
export function prepareSampleDocumentUpdates(
  dataset: SampleDataset, targets: readonly DesktopSampleDocumentTarget[],
): DesktopSampleDocumentUpdate[] {
  const records = new Map(dataset.records.ink.map(record => [record.id, record]));
  return targets.map(target => {
    const record = records.get(target.recordId);
    if (!record || record.kind !== target.kind) throw new Error('The temporary Hub returned an unexpected sample document target.');
    const doc = new Y.Doc();
    try {
      if (target.kind === 'ink-note') addSampleNoteInk(doc, record);
      else addSamplePdfAnnotations(doc, record);
      const update = Y.encodeStateAsUpdate(doc);
      if (update.byteLength > SAVESPHERE_DOC_UPDATE_CEILING_BYTES) throw new Error('A sample document exceeds the Hub update limit.');
      return { recordId: target.recordId, update: updateToBase64(update) };
    } finally {
      doc.destroy();
    }
  });
}
