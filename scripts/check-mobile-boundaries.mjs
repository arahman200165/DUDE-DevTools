import { readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { imports } from './phase31a-inventory.mjs';

const nodeModules = new Set(builtinModules.map(name => name.replace(/^node:/, '')));
const hostWorkspaces = new Set(['web', 'desktop', 'hub', 'device-agent', 'sqlite-store', 'agent-pipe', 'collab-relay', 'collab-protocol', 'collab-doc', 'savesphere-doc', 'savesphere-ink', 'savesphere-pdf', 'savesphere-canvas', 'savesphere-editor']);
const hostGlobals = new Set(['window', 'document', 'localStorage', 'sessionStorage', 'indexedDB', 'DOMParser', 'HTMLElement', 'HTMLCanvasElement', 'OffscreenCanvas', 'FileReader', 'XMLSerializer', 'Worker', 'process', 'Buffer', '__dirname', '__filename']);
const searchExport = '@dude-devtools/tool-engine/core/registry/tool-search';
const pasteExport = '@dude-devtools/tool-engine/core/paste-detect/paste-detect';
// Share-to-DUDE (src/share, app/share.tsx) loads the curated detector list lazily with import(); it must not be a static shell import.
const pasteDetectorsExport = '@dude-devtools/tool-engine/core/paste-detect/paste-detectors';
const shellEngineExports = new Set([searchExport, pasteExport, pasteDetectorsExport]);
const cryptoHost = '@dude-devtools/crypto/host';
// The one build-time constant Expo inlines for the measurement harness (EXPO_PUBLIC_DUDE_MEASURE); any other `process` access stays forbidden.
const isMeasureFlag = node => node.text === 'process' && node.parent?.parent?.getText?.() === 'process.env.EXPO_PUBLIC_DUDE_MEASURE';

/** shell: everything outside src/tools and src/engine-host; tools: lazily bound tool screens; host: the engine-host adapter. */
export function mobileRegion(file, mobileRoot = 'apps/mobile') {
  const relative = path.relative(path.resolve(mobileRoot), path.resolve(file)).replaceAll('\\', '/');
  if (relative.startsWith('src/tools/')) return 'tools';
  if (relative.startsWith('src/engine-host/')) return 'host';
  return 'shell';
}
const packageName = name => name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0];

export function mobileBoundaryFailures(file, text, manifest, mobileRoot = 'apps/mobile') {
  const failures = [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const region = mobileRegion(file, mobileRoot);
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  for (const imp of imports(sf)) {
    const name = packageName(imp.text);
    if (imp.text.startsWith('.')) {
      const relative = path.relative(path.resolve(mobileRoot), path.resolve(path.dirname(file), imp.text));
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) failures.push(`${file}: mobile sources must consume package exports, not ${imp.text}`);
      continue;
    }
    if (imp.text.startsWith('node:') || nodeModules.has(imp.text)) failures.push(`${file}: Node-only import ${imp.text}`);
    else if (!declared[name] && name !== manifest.name) failures.push(`${file}: undeclared mobile dependency ${name}`);
    if (name.startsWith('@angular/') || name === 'electron' || name.startsWith('electron-') || name === 'ws' || name === 'better-sqlite3' || hostWorkspaces.has(name.replace('@dude-devtools/', ''))) failures.push(`${file}: forbidden mobile host dependency ${imp.text}`);
    if (name === '@dude-devtools/tool-engine') {
      if (region === 'shell' && !shellEngineExports.has(imp.text)) failures.push(`${file}: shell code may import only ${searchExport} and ${pasteExport} from the tool engine (${imp.text}); tool engines load only from lazily bound apps/mobile/src/tools/** modules`);
      else if (region === 'tools' && !/^@dude-devtools\/tool-engine\/(?:tools|shared)\/.+/.test(imp.text) && !shellEngineExports.has(imp.text)) failures.push(`${file}: tool screens may import only @dude-devtools/tool-engine/tools/**, @dude-devtools/tool-engine/shared/** and the search/paste-detect subpaths (${imp.text})`);
      else if (region === 'host') failures.push(`${file}: the engine host must not import tool engines (${imp.text})`);
    }
    if (name === '@dude-devtools/crypto') {
      if (region === 'shell') failures.push(`${file}: shell code cannot import ${imp.text}; crypto helpers load only from lazily bound tool screens and the engine host`);
      else if (region === 'host' && imp.text !== cryptoHost) failures.push(`${file}: the engine host may import only ${cryptoHost} (${imp.text})`);
      else if (region === 'tools' && imp.text === '@dude-devtools/crypto') failures.push(`${file}: import a specific @dude-devtools/crypto subpath, not the barrel`);
    }
    if (imp.text.startsWith('@dude-devtools/') && /\/(src|dist)(\/|$)/.test(imp.text)) failures.push(`${file}: use the public package export (${imp.text})`);
  }
  function visit(node) {
    if (ts.isElementAccessExpression(node) && ['globalThis', 'global', 'self'].includes(node.expression.getText(sf)) && ts.isStringLiteral(node.argumentExpression) && hostGlobals.has(node.argumentExpression.text)) failures.push(`${file}: host global ${node.argumentExpression.text} is unavailable in mobile source`);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      if (!node.arguments[0] || !ts.isStringLiteral(node.arguments[0])) failures.push(`${file}: nonliteral module loading cannot be boundary checked`);
      if (ts.isIdentifier(node.expression)) failures.push(`${file}: Node require is unavailable in mobile source`);
    }
    if (ts.isIdentifier(node) && hostGlobals.has(node.text) && !isMeasureFlag(node)) {
      const parent = node.parent;
      const propertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node && !['globalThis', 'global', 'self'].includes(parent.expression.getText(sf))) || ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent)) && parent.name === node);
      if (!propertyName) failures.push(`${file}: host global ${node.text} is unavailable in mobile source`);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return [...new Set(failures)];
}

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (['node_modules', 'android', '.expo', 'dist', 'plugins'].includes(entry.name)) return [];
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(file) : /\.tsx?$/.test(file) && !/\.spec\.tsx?$/.test(file) ? [file] : [];
  });
}

export function checkMobileBoundaries(root = 'apps/mobile') {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const failures = sourceFiles(root).flatMap(file => mobileBoundaryFailures(file, readFileSync(file, 'utf8'), manifest, root));
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (name.startsWith('@angular/') || name === 'electron' || hostWorkspaces.has(name.replace('@dude-devtools/', '')) || nodeModules.has(name)) failures.push(`${root}/package.json: forbidden mobile dependency ${name}`);
  }
  const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
  if (Object.keys(config.compilerOptions?.paths ?? {}).length) failures.push(`${root}/tsconfig.json: consume compiled package exports without source aliases`);
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const failures = checkMobileBoundaries();
  if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
  else console.log('Mobile TypeScript/TSX dependency, host and compiled-package boundaries pass.');
}
