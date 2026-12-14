/**
 * Media names of an `.apkg` (32-SS5, Milestone 1019, PD-250). The name in the package's media list is hostile text: it becomes a DISPLAY name only (an attachment's name), never a path; the staged file is always named by
 * the reader's own index. `safeMediaName` cleans controls, bidi and zero-width characters, path separators, `:` and the other Windows-reserved characters, leading and trailing dots and spaces and the reserved device
 * names, and clips to 120 characters; a name that is empty after cleaning is `null` (the entry is ignored).
 */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf',
};
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MEDIA_NAME_MAX = 120;

export function safeMediaName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let name = raw.normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_');
  name = name.replace(/^[.\s]+|[.\s]+$/g, '');
  if (name.length > MEDIA_NAME_MAX) name = name.slice(0, MEDIA_NAME_MAX);
  if (name === '' || name === '..') return null;
  if (RESERVED.test(name)) name = `_${name}`;
  return name;
}

/** The media type a name suggests. Only an extension; the bytes are never sniffed or rendered here. */
export function mediaTypeOfName(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot < 0 ? undefined : MEDIA_TYPES[name.slice(dot + 1).toLowerCase()]) ?? 'application/octet-stream';
}
