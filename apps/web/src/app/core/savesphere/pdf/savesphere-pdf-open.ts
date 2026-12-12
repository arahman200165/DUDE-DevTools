import type { AttachmentRowModel } from '../savesphere-attachments';

/**
 * Where a PDF opens (32-SS4, Milestone 977, PD-225): PDF `file` items and PDF attachments of notes both open in the viewer at `/savesphere/:itemId/pdf/:attachmentId`. The download link (and the desktop
 * copy's Save) stay beside it. Pure, so the list rows, the detail card and the route agree on what "a PDF" is.
 */
export const isPdfMediaType = (mediaType: string): boolean => /^application\/(?:x-)?pdf$/i.test(mediaType.split(';')[0].trim());

/** The router commands of the viewer page for one attachment. */
export const pdfViewerRoute = (itemId: string, attachmentId: string): string[] => ['/savesphere', itemId, 'pdf', attachmentId];

/**
 * Whether a row can be opened in the viewer now: it is a PDF, it is not removed (a removed file is never loaded just by opening a page), and its bytes are reachable (a Hub link, or a file the desktop
 * copy can open). Vault items are never `file` items, so no vault file reaches this (the vault is a separate store with its own rules).
 */
export const canOpenInPdfViewer = (row: Pick<AttachmentRowModel, 'mediaType' | 'trashed' | 'local' | 'downloadHref'>): boolean =>
  isPdfMediaType(row.mediaType) && !row.trashed && (row.local === null ? row.downloadHref !== null : row.local.canOpen);

/** Where a search result opens the viewer (Milestone 988, PD-232): a 1-based page and, for an annotation hit, the annotation to select (outline) once the layer is open. */
export interface PdfJump {
  readonly page: number;
  readonly annotationId: string | null;
}

const JUMP_PAGE_RE = /^[1-9][0-9]{0,4}$/;
const JUMP_ANNOTATION_RE = /^[A-Za-z0-9_-]{1,40}$/;

/** The viewer URL's query for a jump: `?page=<n>` and `&annotation=<id>`. Never carries text, only a number and an opaque ID. */
export const pdfJumpQuery = (jump: PdfJump): Record<string, string> => ({ page: String(jump.page), ...(jump.annotationId === null ? {} : { annotation: jump.annotationId }) });

/** Reads a jump from the viewer URL's query, strictly: a page that is not a plain whole number from 1 and an annotation ID that is not a plain identifier are ignored (the PDF just opens at its start). */
export function pdfJumpFromQuery(get: (name: string) => string | null): PdfJump | null {
  const page = get('page');
  if (page === null || !JUMP_PAGE_RE.test(page)) return null;
  const annotation = get('annotation');
  return { page: Number(page), annotationId: annotation !== null && JUMP_ANNOTATION_RE.test(annotation) ? annotation : null };
}
