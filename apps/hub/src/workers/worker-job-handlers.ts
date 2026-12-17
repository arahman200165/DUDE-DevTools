import { EMBED_WORKER_KIND } from '../savesphere/ai/embeddings/embed-constants.js';
import { embedWorker } from '../savesphere/ai/embeddings/embed-worker.js';
import { OCR_WORKER_KIND, ocrWorker } from '../savesphere/recognition/ocr-worker.js';
import { INK_RECOVERY_WORKER_KIND, inkRecoveryWorker } from '../savesphere/recognition/samsung/ink-recovery-worker.js';
import { PDF_RENDER_WORKER_KIND, pdfRenderWorker } from '../savesphere/recognition/pdf-render-worker.js';
import { IMPORT_PARSE_WORKER_KIND, importParseWorker } from '../savesphere/import/import-parse-worker.js';
import { APKG_WORKER_KIND, apkgImportWorker } from '../savesphere/srs/anki/apkg-worker.js';
import { DKIM_WORKER_KIND, dkimWorker } from '../savesphere/mail/dkim-worker.js';
import { MAIL_WORKER_KIND, mailParseWorker } from '../savesphere/mail/mail-worker.js';
import { DOCUMENT_WORKER_KIND, documentExtractWorker } from '../savesphere/processing/document-worker.js';
import { EXPORT_WORKER_KIND, pdfExportWorker } from '../savesphere/pdf-export/export-worker.js';
import { READABLE_WORKER_KIND, readableExtractWorker } from '../savesphere/processing/readable-worker.js';
import type { WorkerJobImplementations } from './job-worker-host.js';

/**
 * The code a job worker process runs, keyed by job kind (32-SS1, Milestone 834). A later SaveSphere phase registers its `worker` kinds here (text extraction, OCR, embedding, import
 * parsing) next to a `WorkerJobHandler` declaration for the same kind in the Hub's handler map where the queue runs it directly. Code in this map runs without a database handle, Hub
 * secrets or a network policy beyond the operating system's, and receives file paths or a payload, never a connection.
 *
 * 32-SS3 (Milestone 896 part B): `capture.extract-readable`, the readable-text extraction. It is NOT a queue kind (no job of that kind is ever enqueued): the `capture.readable-text` job runs
 * in the Hub (it needs the database, the blob store and the fetcher) and hands the HTML to this implementation through the worker pool (`savesphere/processing/extraction-runner.ts`).
 *
 * 32-SS3 (Milestone 905): `mail.parse`, the parse of ONE raw mail message (`postal-mime` and the allowlist HTML-to-Markdown converter). Like the readable-text kind it is not a queue kind: the mail pipeline
 * (`savesphere/mail/mail-parser.ts`) hands it a file and reads the result files back, at most two at a time.
 *
 * 32-SS3 (Milestone 906): `mail.dkim`, the DKIM verification of ONE raw message (`mailauth` strict behind `dkim-verify.ts`; the child has no network, the Hub passes it the key records). Also not a queue
 * kind; `savesphere/mail/dkim-verifier.ts` runs it under the SAME slots as `mail.parse`, so the two together stay within the mail concurrency cap.
 *
 * 32-SS3 (Milestone 912): `import.parse-worker`, the parse of ONE import archive by an importer plugin (`savesphere/import/import-parse-worker.ts`: the archive safety layer plus the registered importer, staging output
 * as files). Not a queue kind either: the `import.parse` job runs in the Hub (it needs the database and the blob store) and hands the archive to this implementation through the worker pool.
 *
 * 32-SS3 (Milestone 917): `capture.extract-document`, the text extraction of ONE original (`pdfjs-dist` for a PDF text layer, the readable and mail paths for HTML and eml, a decoder for Markdown, text and code;
 * `savesphere/processing/document-extract.ts`). Not a queue kind either: the `capture.extract-text` job runs in the Hub (it needs the database and the blob store) and hands the original to this implementation
 * through the worker pool (`savesphere/processing/document-extractor.ts`).
 *
 * 32-SS4 (Milestone 980): `pdf.export-document`, the annotated copy of ONE PDF (`@cantoo/pdf-lib`, the only place it runs: `savesphere/pdf-export/export-engine.ts`). Not a queue kind either: the `pdf.export-annotated` job runs in the Hub
 * (it needs the database, the blob store and the document store), builds the plan from the annotation layer and hands the original and the plan to this implementation through the worker pool (`savesphere/pdf-export/export-runner.ts`).
 *
 * 32-SS4 (Milestone 985): `ocr.recognize-images`, Tesseract on up to 10 images in ONE child (`tesseract.js-core` `simd-lstm` with the `tessdata_fast` English model, both embedded in the bundle and loaded only in this child). The 512 MB worker class: it sets
 * `--wasm-max-mem-pages` before the core starts and ends after at most 10 pages (`savesphere/recognition/ocr-worker.ts`). Not a queue kind either: the `ocr.image` job runs in the Hub (it needs the database and the blob store) and hands the image to
 * this implementation through the worker pool (`savesphere/recognition/ocr-runner.ts`).
 *
 * 32-SS4 (Milestone 986): `ocr.render-pdf-page`, ONE PDF page to a PNG (pdf.js; a scanned page from its decoded pixels, any other page on `@napi-rs/canvas`, which this child loads itself from a directory the Hub names).
 * A different child from the OCR one, so the canvas is released before Tesseract starts. Not a queue kind either: the `ocr.page` job runs in the Hub and hands the PDF to this implementation
 * (`savesphere/recognition/pdf-page-renderer.ts`).
 *
 * 32-SS4 (Milestone 987): `samsung.recover-pdf-page`, the vector ink of ONE PDF page recovered into strokes (the pdf.js operator list, no canvas, bounded: `savesphere/recognition/samsung/ink-recoverer.ts`). Not a queue kind either: the
 * `samsung.recover-ink` job runs in the Hub and hands the PDF to this implementation through the worker pool.
 *
 * 32-SS5 (Milestone 1019): `srs.apkg-import`, the staging and parse of ONE Anki `.apkg`/`.colpkg` (the central-directory pre-check, bounded zip and zstd extraction, a read-only authorized `node:sqlite` open and the portable mapping layer;
 * `savesphere/srs/anki/apkg-worker.ts`). Not a queue kind either: the Anki import run runs in the Hub (it needs the database and the blob store) and hands the package to this implementation through the worker pool, with
 * `APKG_WORKER_MEMORY_MB` of heap and a wall-clock kill.
 *
 * 32-SS5 (Milestone 1028): `embed.passages`, the local embedding engine: up to 48 passages tokenized, windowed at 400 to 510 tokens and embedded at batch size 1 by `onnxruntime-node` (loaded in the child from the `ort-native/` side folder or `node_modules`;
 * the model is passed BY FILE PATH; 2 to 4 threads), the vectors written to a file. The 384 MB worker class (`EMBED_WORKER_MEMORY_MB`), one embed child at a time (`savesphere/ai/embeddings/embed-runner.ts`). Not a queue kind: the `ai.embed` job runs in the Hub
 * (it needs the database and the vector store) and hands the passage texts to this implementation through the worker pool.
 */
export const PRODUCTION_WORKER_JOB_HANDLERS: WorkerJobImplementations = {
  [READABLE_WORKER_KIND]: readableExtractWorker,
  [DOCUMENT_WORKER_KIND]: documentExtractWorker,
  [MAIL_WORKER_KIND]: mailParseWorker,
  [DKIM_WORKER_KIND]: dkimWorker,
  [IMPORT_PARSE_WORKER_KIND]: importParseWorker,
  [EXPORT_WORKER_KIND]: pdfExportWorker,
  [OCR_WORKER_KIND]: ocrWorker,
  [PDF_RENDER_WORKER_KIND]: pdfRenderWorker,
  [INK_RECOVERY_WORKER_KIND]: inkRecoveryWorker,
  [APKG_WORKER_KIND]: apkgImportWorker,
  [EMBED_WORKER_KIND]: embedWorker,
};
