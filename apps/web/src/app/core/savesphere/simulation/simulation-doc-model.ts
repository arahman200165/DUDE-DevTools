import * as Y from 'yjs';
import { BLOCK_ID_ATTR, contentFragment, extractFromDoc, extractUnresolvedLinks, IMAGE_NODE_NAME } from '@dude-devtools/savesphere-doc';
import { markdownToDoc } from '@dude-devtools/savesphere-doc/markdown-to-doc';
import { isElement, WIKILINK_NODE_NAME } from '@dude-devtools/savesphere-doc';
import { annotationPassages, annotationPassageBlockId } from '@dude-devtools/savesphere-pdf/annotations';
import { addSampleNoteInk, addSamplePdfAnnotations } from '../../sample-data/sample-real-documents';
import { fromBase64, now, toBase64, type SimulationDoc, type SimulationState } from './simulation-state';

export function noteDocument(markdown: string): Y.Doc {
  let index = 0;
  return markdownToDoc(markdown, { makeId: () => 'sample-' + index++ }).doc;
}

export function openDocument(state: SimulationState, itemId: string, key: string): Y.Doc {
  const stored = state.journal.docs[key];
  if (stored) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fromBase64(stored.state));
    return doc;
  }
  const record = state.records.get(itemId);
  if (key !== itemId) {
    const doc = new Y.Doc();
    const originalId = 'attachment-' + itemId;
    if (record && key.startsWith('pdf-annotations:' + originalId + ':')) addSamplePdfAnnotations(doc, record);
    return doc;
  }

  const doc = noteDocument(state.source(itemId));
  const fragment = contentFragment(doc);
  const byTitle = new Map((record?.linkIds ?? []).map(id => state.items.get(id))
    .filter(item => item !== undefined).map(item => [item.title, item.id]));
  if (byTitle.size) {
    doc.transact(() => {
      const visit = (children: ReturnType<typeof fragment.toArray>): void => {
        for (const child of children) {
          if (!isElement(child)) continue;
          if (child.nodeName === WIKILINK_NODE_NAME) {
            const title = child.getAttribute('targetText');
            const id = title === undefined ? undefined : byTitle.get(title);
            if (id !== undefined) {
              // A link by ID stores no title (PD-273).
              child.setAttribute('targetItemId', id);
              child.removeAttribute('targetText');
            }
          }
          visit(child.toArray());
        }
      };
      visit(fragment.toArray());
    });
  }
  const image = state.attachments.get('attachment-' + itemId);
  if (image?.mediaType.startsWith('image/')) {
    const node = new Y.XmlElement(IMAGE_NODE_NAME);
    node.setAttribute(BLOCK_ID_ATTR, 'sample-image');
    node.setAttribute('sha256', image.sha256);
    node.setAttribute('alt', image.name);
    node.setAttribute('width', 480 as unknown as string);
    fragment.push([node]);
  }
  if (record?.ink?.length) addSampleNoteInk(doc, record);
  return doc;
}

export function documentState(state: SimulationState, doc: Y.Doc, itemId: string, key: string, seq: number): SimulationDoc {
  const snapshot = toBase64(Y.encodeStateAsUpdate(doc));
  if (key !== itemId) {
    const attachmentId = key.split(':')[1];
    return { state: snapshot, seq, links: [], passages: annotationPassages(doc).map(passage =>
      ({ blockId: annotationPassageBlockId(passage), kind: 'annotation', text: passage.text, attachmentId })) };
  }
  const extracted = extractFromDoc(doc);
  const unresolved = extractUnresolvedLinks(doc);
  return {
    state: snapshot, seq,
    passages: extracted.passages.map(passage => ({ blockId: passage.blockId, kind: passage.fieldKind, text: passage.text })),
    links: [...extracted.links, ...unresolved.map(link => ({
      ...link, targetItemId: [...state.items.values()].find(item => !item.trashedAt && item.title.toLowerCase() === link.targetText.toLowerCase())?.id ?? null,
    }))].map((link, index) => ({
      id: 'wiki-' + itemId + '-' + index, kind: 'wikilink', source: 'wikilink', fromItemId: itemId, fromBlockId: link.blockId,
      toItemId: link.targetItemId, toBlockId: link.targetBlockId ?? null, label: link.label ?? null,
      targetText: 'targetText' in link ? link.targetText : state.items.get(link.targetItemId ?? '')?.title ?? null, createdAt: state.items.get(itemId)?.updatedAt ?? now(),
    })),
  };
}
