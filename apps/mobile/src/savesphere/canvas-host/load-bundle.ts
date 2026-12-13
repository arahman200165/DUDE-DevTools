/**
 * Reads the bundled canvas page (`assets/savesphere-canvas/index.html`, built by `npm run build:canvas-webview -w @dude-devtools/savesphere-editor` and checked by `check:canvas-webview`) as text, like the
 * editor and PDF pages: Metro treats `.html` as an asset, `expo-asset` copies it to the cache and `expo-file-system` reads it, so the WebView loads it inline with the blank origin and needs no file access.
 * The canvas is its own bundle (Milestone 994 part B) because the engine and the text editor together would put the note editor's bundle over its size budget. Loaded lazily and once.
 */
let cached: Promise<string> | null = null;

export function loadCanvasHtml(): Promise<string> {
  cached ??= (async () => {
    const [{ Asset }, system, module] = await Promise.all([import('expo-asset'), import('expo-file-system'), import('../../../assets/savesphere-canvas/index.html')]);
    const asset = Asset.fromModule(module.default);
    await asset.downloadAsync();
    const uri = asset.localUri ?? asset.uri;
    const html = await new system.File(uri).text();
    if (!html.includes('<div id="canvas">')) throw new Error('The canvas page is missing or damaged.');
    return html;
  })().catch((error: unknown) => {
    cached = null;
    throw error;
  });
  return cached;
}
