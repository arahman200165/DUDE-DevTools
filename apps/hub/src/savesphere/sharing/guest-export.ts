import { Readable, pipeline } from 'node:stream';
import { createGzip } from 'node:zlib';
import { createExportPathAllocator, markdownStemOf, originalNameParts, tarEnd, tarHeader, tarPadding } from '@dude-devtools/savesphere';
import { CanvasStore, canvasPassages, canvasSnapshot, canvasSvg } from '@dude-devtools/savesphere-canvas';
import { inkSidecarsOf, noteToMarkdown } from '@dude-devtools/savesphere-doc';
import { annotationPassages } from '@dude-devtools/savesphere-pdf/annotations';
import { SAVESPHERE_GUEST_EXPORT_MAX_ITEMS } from '@dude-devtools/contracts/hub';
import type { SaveSphereGuestProperty } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../../blobs/blob-store.js';
import { getBlobRow } from '../../blobs/registry.js';
import { liveLayers, ownDocOf, storedGuestCopy } from './guest-copy.js';
import { guestFiles } from './guest-files.js';
import { GuestStreamStopped, currentAccess, guardGuestStream, stillAllowed } from './guest-stream.js';
import type { GuestStreamLimits } from './guest-stream.js';
import { createGrantResolver } from './grant-resolver.js';
import type { GuestAccess } from './grant-resolver.js';
import { createGuestItemRelations } from './guest-item-relations.js';
import { describeGuestItem } from './guest-read-model.js';
import type { ReachEngine } from './target-reach.js';

/**
 * A guest's export (32-SS6, Milestone 1058, PD-272, PD-273): a `.tar.gz` of readable copies, for the items the guest may download. It is built ONLY from what a guest is answered elsewhere: the item as the
 * read model describes it, prepared throwaway copies of its documents (`guest-copy.ts`), and its live attachments. A link or card to anything the guest was not given reads "Private item"; a stored card title
 * is never used. No Yjs state, ids of other people's things, shares, guests or owner fields are written.
 *
 * The archive is read lazily, so access is asked again as it goes (Milestone 1060): the caller's `live` (session and sharing) and `download` on the item (and, for a share, on the share) before each item,
 * each file and each chunk of a file. When the answer is no, or the stream stalls or runs too long, it is cut.
 *
 * ```
 * items/<title>.md            front matter, the text, the annotations, the file list
 * items/<title>.ink/<id>.svg  the handwriting of a note
 * items/<title>.svg           the drawing of a canvas
 * originals/<name>            the attached files
 * ```
 */
export interface GuestArchive {
  fileName: string;
  /** How many items it holds. */
  items: number;
  stream: Readable;
}

export interface GuestExport {
  /** Null when the guest may not download this item (or it does not exist). `live` answers whether the requesting session and sharing still stand. */
  item(guestId: string, itemId: string, live: () => boolean): GuestArchive | null;
  /** Null when the share is not this guest's or may not be downloaded; `too-large` past `SAVESPHERE_GUEST_EXPORT_MAX_ITEMS`. */
  share(guestId: string, shareId: string, live: () => boolean): GuestArchive | null | 'too-large';
}

const PRIVATE = 'Private item';
const PENDING = '_This document is still being saved. Export it again shortly._\n';
const json = (value: unknown): string => JSON.stringify(value);
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, ' ');
const linkText = (text: string): string => oneLine(text).replace(/[\\[\]]/g, '\\$&');
const linkPath = (path: string): string => path.split('/').map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const propertyValue = (property: SaveSphereGuestProperty): unknown =>
  property.private ? 'Private' : property.related === undefined ? property.value : property.related.map((ref) => ('private' in ref ? PRIVATE : ref.title));

export function createGuestExport(options: { db: Db; blobs: () => BlobStore | undefined; now?: () => number; engine?: () => ReachEngine | undefined; limits?: Partial<GuestStreamLimits> | undefined }): GuestExport {
  const { db } = options;
  const now = options.now ?? Date.now;
  const resolver = createGrantResolver(options);
  const relations = createGuestItemRelations(options);

  type Entry = { path: string; bytes: Uint8Array } | { path: string; size: number; sha: string };

  /** The entries of one item: its attachments first named, then the Markdown that links them. */
  function entriesOf(access: GuestAccess, itemId: string, paths: ReturnType<typeof createExportPathAllocator>): Entry[] {
    const described = describeGuestItem(db, access, itemId);
    if (described === null) return [];
    const { item, allowed } = described;
    const entries: Entry[] = [];
    const text = (path: string, value: string): void => void entries.push({ path, bytes: Buffer.from(value, 'utf8') });
    const markdownPath = paths.claim('items', markdownStemOf(item.title), '.md');
    const stem = baseName(markdownPath).replace(/\.md$/, '');

    const originalBySha = new Map<string, string>();
    const files = guestFiles(db, itemId).map((file) => {
      const blob = getBlobRow(db, file.sha256);
      if (options.blobs() === undefined || blob?.state !== 'ok') return { file, path: undefined };
      const parts = originalNameParts(file.name);
      const path = paths.claim('originals', parts.stem, parts.ext);
      entries.push({ path, size: blob.size, sha: file.sha256 });
      originalBySha.set(file.sha256, path);
      return { file, path };
    });

    let body = '';
    const own = ownDocOf(item.type, itemId);
    const copy = own === undefined ? undefined : storedGuestCopy(db, itemId, own.docId, own.kind);
    if (copy === null) body = PENDING;
    else if (copy !== undefined && own?.kind === 'note-body') {
      const sidecars = inkSidecarsOf(copy);
      const inkDir = sidecars.length === 0 ? undefined : paths.claim('items', stem, '.ink');
      body = noteToMarkdown(copy, {
        titleOf: (target) => describeGuestItem(db, access, target)?.item.title ?? PRIVATE,
        ...(inkDir === undefined ? {} : { inkSidecarDir: baseName(inkDir) }),
        imageHref: (sha) => { const path = originalBySha.get(sha); return path === undefined ? `sha256:${sha}` : `../${path}`; },
      });
      for (const sidecar of sidecars) text(`${inkDir!}/${sidecar.fileName}`, sidecar.svg);
      copy.destroy();
    } else if (copy !== undefined && own !== undefined) {
      const store = new CanvasStore(copy);
      const drawing = canvasSvg(canvasSnapshot(store), { cardTitle: (target) => describeGuestItem(db, access, target)?.item.title ?? PRIVATE });
      const svgPath = paths.claim('items', stem, '.svg');
      text(svgPath, drawing.svg);
      body = [`![canvas](${linkPath(baseName(svgPath))})`, ...canvasPassages(copy).map((passage) => passage.text)].join('\n\n') + '\n';
      store.dispose();
      copy.destroy();
    }

    const notes: string[] = [];
    for (const layer of liveLayers(db, itemId)) {
      const annotated = storedGuestCopy(db, itemId, layer.docId, 'pdf-annotations');
      if (annotated === undefined || annotated === null) continue;
      const name = files.find((entry) => entry.file.id === layer.attachmentId)?.file.name ?? 'PDF';
      for (const passage of annotationPassages(annotated)) notes.push(`- ${linkText(name)}, page ${passage.pageIndex + 1}: ${oneLine(passage.text)}`);
      annotated.destroy();
    }

    const front = ['---', `id: ${json(item.id)}`, `type: ${item.type}`, `title: ${json(item.title)}`, `created: ${json(item.createdAt)}`, `updated: ${json(item.updatedAt)}`];
    const tags = (db.prepare('SELECT t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ? ORDER BY t.name COLLATE NOCASE').all(itemId) as unknown as Array<{ name: string }>).map((tag) => tag.name);
    if (tags.length > 0) front.push(`tags: ${json(tags)}`);
    if (allowed.notebooks.length > 0) front.push(`notebooks: ${json(allowed.notebooks.map((notebook) => notebook.name))}`);
    const properties = relations(access, itemId).properties;
    if (properties.length > 0) front.push('properties:', ...properties.map((property) => `  ${json(property.name)}: ${json(propertyValue(property))}`));
    front.push('---', '');

    const sections = [front.join('\n')];
    if (body !== '') sections.push(body.replace(/\n+$/, ''));
    if (notes.length > 0) sections.push(`## Annotations\n\n${notes.join('\n')}`);
    if (files.length > 0) {
      sections.push(`## Files\n\n${files.map(({ file, path }) => (path === undefined ? `- ${linkText(file.name)} (not available)` : `- [${linkText(file.name)}](../${linkPath(path)})`)).join('\n')}`);
    }
    text(markdownPath, `${sections.join('\n\n')}\n`);
    return entries;
  }

  interface Request { guestId: string; shareId?: string; live: () => boolean }

  async function* tar(request: Request, ids: readonly string[]): AsyncGenerator<Uint8Array> {
    const paths = createExportPathAllocator();
    const mtime = Math.floor(now() / 1000);
    const current = currentAccess({ db, resolve: () => resolver.access(request.guestId), now, accessMs: options.limits?.accessMs });
    /** The access as of now, or the end of the archive. */
    const permitted = (itemId: string): GuestAccess => {
      let access: GuestAccess | undefined;
      const yes = stillAllowed(() => {
        if (!request.live()) return false;
        access = current();
        return access.can(itemId, 'download') && (request.shareId === undefined || access.share(request.shareId)?.capabilities.includes('download') === true);
      });
      if (!yes) throw new GuestStreamStopped('access');
      return access!;
    };
    for (const id of ids) {
      for (const entry of entriesOf(permitted(id), id, paths)) {
        permitted(id);
        const size = 'bytes' in entry ? entry.bytes.length : entry.size;
        yield tarHeader(entry.path, size, mtime);
        if ('bytes' in entry) yield entry.bytes;
        else {
          let seen = 0;
          for await (const chunk of await options.blobs()!.open(entry.sha)) {
            permitted(id);
            seen += (chunk as Uint8Array).length;
            yield chunk as Uint8Array;
          }
          if (seen !== size) throw new Error('export-entry-size-mismatch');
        }
        if (tarPadding(size) > 0) yield new Uint8Array(tarPadding(size));
      }
      // Other requests run between items.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    yield tarEnd();
  }

  const archive = (request: Request, ids: readonly string[], name: string): GuestArchive => ({
    fileName: `${markdownStemOf(name)}.tar.gz`,
    items: ids.length,
    // A failure part way (access gone, a file lost on disk) destroys the stream: the download is cut short, never completed with something else.
    stream: guardGuestStream(pipeline(Readable.from(tar(request, ids), { objectMode: false }), createGzip({ level: 6 }), () => undefined), { allowed: request.live, limits: options.limits }),
  });

  return {
    item(guestId, itemId, live) {
      const access = resolver.access(guestId);
      const described = access.can(itemId, 'download') ? describeGuestItem(db, access, itemId) : null;
      return described === null ? null : archive({ guestId, live }, [itemId], described.item.title);
    },
    share(guestId, shareId, live) {
      const access = resolver.access(guestId);
      const share = access.share(shareId);
      if (share === undefined || !share.capabilities.includes('download')) return null;
      const page = access.itemIds({ shareId, limit: SAVESPHERE_GUEST_EXPORT_MAX_ITEMS });
      if (page === null) return null;
      if (page.next !== null) return 'too-large';
      return archive({ guestId, shareId, live }, page.ids.filter((id) => access.can(id, 'download')), share.title);
    },
  };
}
