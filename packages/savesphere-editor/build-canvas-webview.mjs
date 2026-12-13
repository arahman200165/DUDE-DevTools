import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const packageDir = import.meta.dirname;
const root = path.resolve(packageDir, '..', '..');
const output = path.join(root, 'apps', 'mobile', 'assets', 'savesphere-canvas', 'index.html');

/**
 * The canvas page's CSP (32-SS4, Milestone 994 part B): exactly the note editor's lockdown. Nothing loads, scripts only by hash, fonts and images only as data or blob, no connections: card previews and
 * images come from native over the bridge.
 */
const csp = script =>
  `default-src 'none'; script-src 'sha256-${script}'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'`;

export async function buildCanvasWebviewHtml() {
  const result = await build({
    entryPoints: [path.join(packageDir, 'src', 'canvas-webview-entry.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['chrome100'],
    minify: true,
    legalComments: 'none',
    charset: 'ascii',
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  // `</script` inside the bundle would end the inline script.
  const js = result.outputFiles[0].text.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
  const hash = createHash('sha256').update(js).digest('base64');
  const css = readFileSync(path.join(packageDir, 'src', 'canvas-webview.css'), 'utf8').trim();
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">',
    `<meta http-equiv="Content-Security-Policy" content="${csp(hash)}">`,
    '<title>SaveSphere canvas</title>',
    `<style>${css}</style>`,
    '</head>',
    '<body>',
    '<div id="canvas"></div>',
    `<script>${js}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const html = await buildCanvasWebviewHtml();
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(output, 'utf8');
    } catch {}
    if (current !== html) throw new Error('apps/mobile/assets/savesphere-canvas/index.html is stale; run npm run build:canvas-webview -w @dude-devtools/savesphere-editor and commit it.');
    console.log('SaveSphere canvas WebView bundle is fresh.');
  } else {
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(output, html);
    const raw = Buffer.byteLength(html);
    console.log(`SaveSphere canvas WebView bundle: ${raw} bytes raw, ${gzipSync(html, { level: 9 }).length} bytes gzip -> ${path.relative(root, output)}`);
  }
}
