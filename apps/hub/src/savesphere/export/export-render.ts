/**
 * The Markdown file of one exported item (Milestone 885, PD-179): a YAML front matter block (every value a JSON scalar, which is valid YAML) with the item's
 * id, type, title, timestamps, tags, notebook path and flags, then the note body (`noteStateToMarkdown`), then a list of its attachments with relative links
 * to the originals. Pure; no host access. A note's exact content is the Yjs state part, not this text.
 */
import type { ItemBaseKind } from '@dude-devtools/savesphere';

export interface RenderAttachment { name: string; path: string; trashed: boolean }

export interface RenderItemInput {
  id: string;
  type: ItemBaseKind;
  title: string;
  createdAt: string;
  updatedAt: string;
  pinned: boolean;
  archived: boolean;
  trashedAt: string | null;
  needsReview: boolean;
  conflictOf: string | null;
  tags: readonly string[];
  /** Full notebook paths, `Notebook / Sub collection`. */
  collections: readonly string[];
  /** The note body Markdown (empty for a file). */
  body: string;
  attachments: readonly RenderAttachment[];
}

const json = (value: unknown): string => JSON.stringify(value);
const encodeLinkPath = (path: string): string => path.split('/').map((part) => encodeURIComponent(part).replace(/[()]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
const linkText = (text: string): string => text.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]+/g, ' ');

export function renderItemMarkdown(item: RenderItemInput): string {
  const lines = ['---', `id: ${json(item.id)}`, `type: ${item.type}`, `title: ${json(item.title)}`, `created: ${json(item.createdAt)}`, `updated: ${json(item.updatedAt)}`];
  if (item.tags.length > 0) lines.push(`tags: ${json(item.tags)}`);
  if (item.collections.length > 0) lines.push(`collections: ${json(item.collections)}`);
  if (item.pinned) lines.push('pinned: true');
  if (item.archived) lines.push('archived: true');
  if (item.trashedAt !== null) lines.push(`trashed: ${json(item.trashedAt)}`);
  if (item.needsReview) lines.push('needs_review: true');
  if (item.conflictOf !== null) lines.push(`conflict_of: ${json(item.conflictOf)}`);
  lines.push('---', '');
  let out = `${lines.join('\n')}\n`;
  if (item.body.length > 0) out += `${item.body}`;
  if (item.attachments.length > 0) {
    if (!out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n';
    out += `${item.type === 'file' ? '## File' : '## Attachments'}\n\n`;
    for (const attachment of item.attachments) out += `- [${linkText(attachment.name)}](../${encodeLinkPath(attachment.path)})${attachment.trashed ? ' (in the trash)' : ''}\n`;
  }
  return out.endsWith('\n') ? out : `${out}\n`;
}

/** The notebook path of a collection id (`Notebook / Sub`), following `parentId` up with a cycle guard. */
export function collectionPathOf(id: string, byId: ReadonlyMap<string, { name: string; parentId: string | null }>): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let cursor: string | null = id; cursor !== null && !seen.has(cursor);) {
    seen.add(cursor);
    const node = byId.get(cursor);
    if (node === undefined) break;
    names.unshift(node.name);
    cursor = node.parentId;
  }
  return names.join(' / ');
}
