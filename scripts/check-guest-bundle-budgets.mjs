// The guest app's bundle budget (32-SS6, Milestone 1063, PD-278): the `guest` build target's initial JavaScript plus its stylesheet, warning over 450 kB and failing over 550 kB (raw bytes), and the
// modules the guest graph must never hold (owner stores, the tool registry, the owner transports, the IndexedDB cache and capture queue). Milestone 1064 adds the lazy route and PDF worker ceilings.
//
// Usage: node scripts/check-guest-bundle-budgets.mjs [distDir]   (run by `npm run check:guest-bundle`, part of both postbuild chains; also imported by check-guest-bundle-budgets.spec.mjs)

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { initialClosure } from './check-savesphere-bundle-budgets.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

export const GUEST_INITIAL_WARNING = 450_000;
export const GUEST_INITIAL_ERROR = 550_000;

/**
 * The lazy routes (spike 1051): what a route adds to the initial closure, as the static closure of the chunks that hold its `markers` (raw bytes). KaTeX is a dynamic import of its own and is not
 * counted. The PDF route names pdf.js as a marker because the reader imports it on demand; the worker is its own file with its own ceiling. `forbidden` is what a route must not drag in.
 */
export const GUEST_ROUTES = [
  { id: 'note', markers: ['app/guest/guest-item-page.ts', 'app/guest/readers/guest-note-view.ts'], warning: 950_000, error: 1_100_000 },
  { id: 'note-edit', markers: ['app/guest/guest-item-page.ts', 'app/guest/edit/guest-note-editor.ts'], warning: 950_000, error: 1_100_000, forbidden: /node_modules\/pdfjs-dist\/|packages\/savesphere-pdf\// },
  { id: 'pdf', markers: ['app/guest/readers/guest-pdf-page.ts', 'pdfjs-dist/legacy/build/pdf.mjs'], warning: 1_200_000, error: 1_400_000, forbidden: /node_modules\/(@tiptap|rbush)\/|packages\/savesphere-(canvas|editor)\// },
  { id: 'canvas', markers: ['app/guest/readers/guest-canvas-page.ts'], warning: 1_200_000, error: 1_400_000, forbidden: /node_modules\/(@tiptap|pdfjs-dist)\/|packages\/savesphere-pdf\// },
  // The editors a guest with `edit` gets on the same pages (Milestone 1071), under the same ceilings.
  { id: 'pdf-edit', markers: ['app/guest/readers/guest-pdf-page.ts', 'app/guest/edit/guest-pdf-annotator.ts', 'pdfjs-dist/legacy/build/pdf.mjs'], warning: 1_200_000, error: 1_400_000, forbidden: /node_modules\/rbush\/|packages\/savesphere-canvas\// },
  { id: 'canvas-edit', markers: ['app/guest/readers/guest-canvas-page.ts', 'app/guest/edit/guest-canvas-editor.ts'], warning: 1_200_000, error: 1_400_000, forbidden: /node_modules\/pdfjs-dist\/|packages\/savesphere-pdf\// },
];

export const GUEST_WORKER_ERROR = 1_700_000;

/** Never in ANY guest chunk, lazy ones included. */
export const GUEST_FORBIDDEN = /packages\/tool-registry\/|app\/core\/(registry|hub-web)\/|app\/tools\/|savesphere\.store|hub-web-savesphere|desktop-savesphere|savesphere-cache|savesphere-capture/;
/** Never in the initial closure: the readers' libraries load lazily, and no schema library or contracts barrel at all. */
export const GUEST_FORBIDDEN_INITIAL = /node_modules\/(pdfjs-dist|yjs|lib0|rbush|typebox|@tiptap|tiptap-markdown|y-protocols)\/|packages\/savesphere-(canvas|pdf|ink|editor|doc|formula)\/dist\/|packages\/contracts\/dist\/hub\/index\.js/;

const posix = (value) => value.replaceAll('\\', '/');

/** The chunks a route loads beyond `initial`: each marker's chunk and everything it imports statically. Null when a marker is in no chunk. */
function routeClosure(outputs, markers, initial) {
  const queue = [];
  for (const marker of markers) {
    const hit = Object.keys(outputs).find((key) => key.endsWith('.js') && Object.keys(outputs[key].inputs ?? {}).some((input) => posix(input).endsWith(marker)));
    if (hit === undefined) return null;
    queue.push(hit);
  }
  const seen = new Set();
  while (queue.length) {
    const key = queue.pop();
    if (seen.has(key) || initial.has(key)) continue;
    seen.add(key);
    for (const imp of outputs[key].imports ?? []) if (imp.kind === 'import-statement' && outputs[imp.path]) queue.push(imp.path);
  }
  return seen;
}

/** @returns {{ problems: string[], warnings: string[], initialJsBytes: number, initialCssBytes: number, initialTotalBytes: number, routes: Array<{ id: string, bytes: number }> }} */
export function evaluateGuestBuild(stats, routeSpecs = GUEST_ROUTES) {
  const outputs = stats.outputs;
  const problems = [];
  const warnings = [];
  const { files } = initialClosure(outputs);
  let initialJsBytes = 0;
  let initialCssBytes = 0;
  for (const [key, out] of Object.entries(outputs)) {
    if (/^styles-[A-Za-z0-9_-]+\.css$/.test(key.split('/').pop())) initialCssBytes += out.bytes;
    for (const input of Object.keys(out.inputs ?? {}).map(posix)) {
      if (GUEST_FORBIDDEN.test(input)) problems.push(`${key} holds ${input}: the guest app takes no owner store, registry or transport`);
      else if (files.has(key) && GUEST_FORBIDDEN_INITIAL.test(input)) problems.push(`the initial closure (${key}) holds ${input}`);
    }
  }
  for (const key of files) initialJsBytes += outputs[key].bytes;
  if (initialCssBytes === 0) problems.push('no styles-*.css output in the build stats');
  const initialTotalBytes = initialJsBytes + initialCssBytes;
  if (initialTotalBytes > GUEST_INITIAL_ERROR) problems.push(`the initial total is ${initialTotalBytes} bytes, over ${GUEST_INITIAL_ERROR}`);
  else if (initialTotalBytes > GUEST_INITIAL_WARNING) warnings.push(`the initial total is ${initialTotalBytes} bytes, over the ${GUEST_INITIAL_WARNING} warning`);
  const routes = [];
  for (const spec of routeSpecs) {
    const closure = routeClosure(outputs, spec.markers, files);
    if (closure === null) {
      problems.push(`lazy route ${spec.id}: no chunk holds one of ${spec.markers.join(', ')}`);
      continue;
    }
    const bytes = [...closure].reduce((sum, key) => sum + outputs[key].bytes, 0);
    routes.push({ id: spec.id, bytes });
    const dragged = [...closure].flatMap((key) => Object.keys(outputs[key].inputs ?? {}).map(posix)).find((input) => spec.forbidden?.test(input));
    if (dragged !== undefined) problems.push(`lazy route ${spec.id} holds ${dragged}`);
    if (bytes > spec.error) problems.push(`lazy route ${spec.id} adds ${bytes} bytes, over ${spec.error}`);
    else if (bytes > spec.warning) warnings.push(`lazy route ${spec.id} adds ${bytes} bytes, over the ${spec.warning} warning`);
  }
  for (const [key, out] of Object.entries(outputs)) {
    if (/^worker-[A-Za-z0-9_-]+\.js$/.test(key.split('/').pop()) && out.bytes > GUEST_WORKER_ERROR) problems.push(`the worker ${key} is ${out.bytes} bytes, over ${GUEST_WORKER_ERROR}`);
  }
  return { problems, warnings, initialJsBytes, initialCssBytes, initialTotalBytes, routes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const statsFile = path.join(path.resolve(ROOT, process.argv[2] ?? 'dist/guest'), 'browser-stats.json');
  if (!existsSync(statsFile)) {
    console.error(`ERROR: ${path.relative(ROOT, statsFile)} is missing. Run "npm run build:guest" first.`);
    process.exit(1);
  }
  const result = evaluateGuestBuild(JSON.parse(readFileSync(statsFile, 'utf8')));
  const kb = (n) => `${(n / 1000).toFixed(1)} kB`;
  console.log(`Guest app: ${kb(result.initialJsBytes)} of initial JavaScript and ${kb(result.initialCssBytes)} of CSS, ${kb(result.initialTotalBytes)} in all (warning ${kb(GUEST_INITIAL_WARNING)}, error ${kb(GUEST_INITIAL_ERROR)}).`);
  for (const route of result.routes) console.log(`  lazy route ${route.id}: ${kb(route.bytes)}`);
  for (const warning of result.warnings) console.warn(`WARNING: ${warning}`);
  if (result.problems.length) {
    console.error(`\nERROR: ${result.problems.length} guest bundle problem(s):\n${result.problems.map((p) => `  ${p}`).join('\n')}`);
    process.exit(1);
  }
}
