import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, PixelRatio, Pressable, ScrollView, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { PALETTE_TOOLS, INITIAL_PALETTE, WIDTH_LABELS, drawsInk, nativeInkProps, selectColour, selectTool, selectWidth, stopInking, swatchesFor, type PaletteState, type WidthIndex } from '../savesphere/editor-host/ink-palette';
import { InkContainer, inkHandoff, inkNativeAvailable } from '../savesphere/editor-host/ink-container';
import { createPdfHostController, type PdfHostController, type PdfHostState, type PdfInkState, type PdfLayerHub } from '../savesphere/pdf-host/controller';
import { PDF_HOST_SENTENCES } from '../savesphere/pdf-host/errors';
import { loadPdfHtml } from '../savesphere/pdf-host/load-bundle';
import { pdfNative } from '../savesphere/pdf-host/native';
import { PDF_WEBVIEW_NATIVE_ID, PDF_WEBVIEW_SECURITY_PROPS, allowPdfWebViewRequest, pdfHttpErrorAction, pdfSource, webViewTextZoom } from '../savesphere/pdf-host/security';
import type { PdfSource } from '../savesphere/pdf-host/source';
import type { MobileReplica } from '../savesphere/replica';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label } from './primitives';
import { toneColor } from './savesphere-parts';

/**
 * The SaveSphere PDF viewer on Android (32-SS4, Milestone 979, PD-225, PD-226): the bundled `savesphere-pdf` page (the M977 viewer core and annotation tools) in a locked-down WebView, with
 * `createPdfHostController` as its storage. The WebView gets the editor's lockdown props unchanged and may navigate nowhere but `about:blank`; the native `dude-devtools-pdf` module wraps its
 * `WebViewClient` (found by `nativeID`) so ONE synthetic URL answers with ranges of this PDF's private blob file and every other http(s) request is refused 403. The page is inside the native ink
 * container (`dude-devtools-ink`): a stylus stroke over the page under the pen is the wet layer, committed into the page's ink container in page space by the page itself.
 *
 * A separate `onHttpError` handler (`pdfHttpErrorAction`): the refused requests and the 416 at the end of a file are expected and ignored; only the page document failing is a failure.
 * On unmount the byte server is detached and the controller disposed (the page is destroyed with the WebView); the blob is the app's own stored file, served in place, so there is no cached copy to free.
 */
export interface SaveSpherePdfViewerProps {
  readonly source: PdfSource;
  readonly replica: Pick<MobileReplica, 'materializeDoc' | 'appendLocalUpdate' | 'applyDocSnapshot' | 'onChange'>;
  readonly hub: () => PdfLayerHub | null;
  readonly onBack: () => void;
  /** The page (0-based) to show once the document is open. */
  readonly initialPage?: number;
}

const TEXT_TOOLS = [
  { tool: 'highlight', label: 'Highlight' }, { tool: 'underline', label: 'Underline' }, { tool: 'strikeout', label: 'Strikethrough' }, { tool: 'note', label: 'Comment' }, { tool: 'textbox', label: 'Text box' },
] as const;

export function SaveSpherePdfViewer({ source, replica, hub, onBack, initialPage }: SaveSpherePdfViewerProps) {
  const { theme } = useWorkbench();
  const navigation = useNavigation();
  const webView = useRef<WebView>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [controller, setController] = useState<PdfHostController | null>(null);
  const [state, setState] = useState<PdfHostState | null>(null);
  const [ink, setInk] = useState<PdfInkState | null>(null);
  const [palette, setPalette] = useState<PaletteState>(INITIAL_PALETTE);
  const [finger, setFinger] = useState(false);
  const [panel, setPanel] = useState<'none' | 'find' | 'outline' | 'tools'>('none');
  const [query, setQuery] = useState('');
  const attached = useRef<Promise<boolean> | null>(null);
  const foreground = useRef(theme.colors.text);
  foreground.current = theme.colors.text;
  const themeColours = useRef(theme);
  themeColours.current = theme;

  useEffect(() => {
    let active = true;
    loadPdfHtml().then(text => { if (active) setHtml(text); }).catch(() => { if (active) setState(previous => ({ ...(previous ?? EMPTY_STATE), phase: 'unavailable', message: PDF_HOST_SENTENCES['asset-load-failed'] })); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const next = createPdfHostController({
      replica, source, hub,
      post: frame => webView.current?.postMessage(frame),
      ink: inkHandoff(), foregroundHex: () => foreground.current,
      theme: () => ({ background: themeColours.current.colors.panel, foreground: themeColours.current.colors.text, focus: themeColours.current.colors.accent, match: themeColours.current.status.warning, matchCurrent: themeColours.current.colors.accent }),
      onState: setState,
    });
    setController(next);
    setState(next.state());
    return () => {
      next.dispose();
      void pdfNative()?.detach(PDF_WEBVIEW_NATIVE_ID);
    };
  }, [replica, source, hub]);

  useEffect(() => {
    if (controller === null) return undefined;
    setInk(controller.ink());
    return controller.subscribeInk(setInk);
  }, [controller]);

  useEffect(() => { controller?.setPalette(palette); }, [controller, palette]);
  useEffect(() => { controller?.setFingerOrMouse(finger); }, [controller, finger]);
  // Once, when the pages are known: a comment's jump (Milestone 1083).
  const jumped = useRef(false);
  useEffect(() => {
    if (jumped.current || controller === null || initialPage === undefined || state?.phase !== 'open' || state.numPages === 0) return;
    jumped.current = true;
    controller.goToPage(Math.min(initialPage, state.numPages - 1));
  }, [controller, initialPage, state?.phase, state?.numPages]);

  // Whatever the page still holds in memory (at most the last 120 ms of annotating) is flushed before the screen is left.
  useEffect(() => {
    if (controller === null) return undefined;
    let leaving = false;
    return navigation.addListener('beforeRemove', event => {
      if (leaving || controller.state().layer !== 'ready') return;
      event.preventDefault();
      leaving = true;
      void controller.flush().finally(() => navigation.dispatch(event.data.action));
    });
  }, [controller, navigation]);

  /** The native byte server is attached once the WebView exists (first layout); the page's frames wait for it, because the page reads the PDF as soon as it is told to open. */
  const attach = (): void => {
    if (attached.current !== null) return;
    const native = pdfNative();
    attached.current = native === null ? Promise.resolve(false) : native.attach(PDF_WEBVIEW_NATIVE_ID, source.path).then(() => true, () => false);
    void attached.current.then(ok => { if (!ok) controller?.webViewFailed('attach-failed'); });
  };

  const unavailableMessage = state?.phase === 'unavailable' ? state.message : null;
  const layerNote = state?.layerNote ?? null;
  const gap = theme.metrics.spaceMicro;
  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap } as const;
  const writable = state?.layer === 'ready';
  const numPages = state?.numPages ?? 0;
  const page = state?.page ?? 0;

  const link = state?.pendingLink ?? null;
  return <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
    <View accessibilityLabel="PDF toolbar" style={{ gap, padding: theme.metrics.spaceNormal, backgroundColor: theme.colors.panel, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
      <View style={row}>
        <Button title="Back" onPress={onBack} />
        <Button title="Previous page" accessibilityLabel="Previous page" disabled={page <= 0} onPress={() => controller?.goToPage(page - 1)} />
        <Label accessibilityLiveRegion="polite" accessibilityLabel={`Page ${page + 1} of ${numPages}`}>{numPages > 0 ? `${page + 1} / ${numPages}` : '…'}</Label>
        <Button title="Next page" accessibilityLabel="Next page" disabled={numPages === 0 || page >= numPages - 1} onPress={() => controller?.goToPage(page + 1)} />
      </View>
      <View style={row}>
        <Button title="Zoom out" onPress={() => controller?.zoom('out')} />
        <Button title="Zoom in" onPress={() => controller?.zoom('in')} />
        <Button title="Fit width" onPress={() => controller?.zoom('fit-width')} />
        <Button title="Find" selected={panel === 'find'} onPress={() => setPanel(panel === 'find' ? 'none' : 'find')} />
        <Button title="Outline" selected={panel === 'outline'} onPress={() => setPanel(panel === 'outline' ? 'none' : 'outline')} />
        <Button title="Tools" selected={panel === 'tools'} disabled={!writable} hint={writable ? undefined : 'Annotations are not available for this PDF right now'} onPress={() => setPanel(panel === 'tools' ? 'none' : 'tools')} />
      </View>
      {panel === 'find' && <View style={{ gap }}>
        <Field label="Find in this PDF" value={query} onChangeText={setQuery} returnKeyType="search" autoCapitalize="none" autoCorrect={false}
          onSubmitEditing={() => controller?.find('query', query)} />
        <View style={row}>
          <Button title="Search" onPress={() => controller?.find('query', query)} />
          <Button title="Previous match" disabled={(state?.find?.count ?? 0) === 0} onPress={() => controller?.find('previous')} />
          <Button title="Next match" disabled={(state?.find?.count ?? 0) === 0} onPress={() => controller?.find('next')} />
          <Button title="Clear" onPress={() => { setQuery(''); controller?.find('clear'); }} />
        </View>
        {state?.find != null && <Label muted accessibilityLiveRegion="polite">{state.find.searching ? 'Searching…' : state.find.count === 0 ? 'No matches.' : `Match ${state.find.current} of ${state.find.count}${state.find.truncated ? ' (more not shown)' : ''}`}</Label>}
      </View>}
      {panel === 'outline' && <ScrollView accessibilityLabel="Outline and annotations" style={{ maxHeight: 220 }} contentContainerStyle={{ gap }}>
        {(state?.outline.length ?? 0) === 0 && (state?.markers.length ?? 0) === 0 && <Label muted>This PDF has no outline and no annotations yet.</Label>}
        {state?.outline.map((entry, index) => <Pressable key={`o${index}`} accessibilityRole="button" accessibilityLabel={`${entry.title}, page ${entry.pageIndex + 1}`} onPress={() => { controller?.goToPage(entry.pageIndex); setPanel('none'); }}
          style={{ minHeight: theme.metrics.touchMin, justifyContent: 'center', paddingLeft: entry.depth * theme.metrics.spacePanel }}><Label>{entry.title === '' ? `Page ${entry.pageIndex + 1}` : entry.title}</Label></Pressable>)}
        {(state?.markers.length ?? 0) > 0 && <Label style={{ fontWeight: '700' }}>Annotations</Label>}
        {state?.markers.map(marker => <Pressable key={marker.id} accessibilityRole="button" accessibilityLabel={`${marker.kind}: ${marker.label}, page ${marker.pageIndex + 1}`} onPress={() => { controller?.goToPage(marker.pageIndex); setPanel('none'); }}
          style={{ minHeight: theme.metrics.touchMin, justifyContent: 'center' }}><Label>{`p. ${marker.pageIndex + 1} · ${marker.kind}${marker.label === '' ? '' : ` · ${marker.label}`}`}</Label></Pressable>)}
      </ScrollView>}
      {panel === 'tools' && writable && <View accessibilityLabel="Annotation tools" style={{ gap }}>
        <View style={row}>
          <Button title="Select" selected={!palette.active && (state?.tools?.tool ?? 'select') === 'select'} onPress={() => { setPalette(stopInking); controller?.setTextTool('select'); }} />
          {TEXT_TOOLS.map(({ tool, label }) => <Button key={tool} title={label} selected={!palette.active && state?.tools?.tool === tool} onPress={() => { setPalette(stopInking); controller?.setTextTool(tool); }} />)}
        </View>
        {inkNativeAvailable() && <View style={row}>
          {PALETTE_TOOLS.map(({ tool, label }) => <Button key={tool} title={label} selected={palette.active && palette.tool === tool} onPress={() => setPalette(value => selectTool(value, tool))}
            hint={tool === 'eraser' ? 'Removes whole strokes' : tool === 'lasso' ? 'Select, move and delete strokes' : undefined} />)}
        </View>}
        {palette.active && drawsInk(palette.tool) && <View style={row}>
          {WIDTH_LABELS.map((label, index) => <Button key={label} title={label} selected={palette.widthIndex === index} onPress={() => setPalette(value => selectWidth(value, index as WidthIndex))} accessibilityLabel={`${label} line`} />)}
          {swatchesFor(palette.tool).map(({ colour, label }) => {
            const selected = colour === (palette.tool === 'highlighter' ? palette.highlighterColour : palette.penColour);
            return <Pressable key={colour} accessibilityRole="button" accessibilityLabel={`Colour: ${label}`} accessibilityState={{ selected }} onPress={() => setPalette(value => selectColour(value, colour))}
              style={{ minWidth: theme.metrics.touchMin, minHeight: theme.metrics.touchMin, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: colour === 'auto' ? theme.colors.text : colour, borderWidth: selected ? theme.metrics.focusWidth + 1 : 1, borderColor: selected ? theme.colors.accent : theme.colors.border }} />
            </Pressable>;
          })}
        </View>}
        <View style={row}>
          <Button title="Undo" disabled={state?.tools?.canUndo !== true} onPress={() => controller?.command('undo')} />
          <Button title="Redo" disabled={state?.tools?.canRedo !== true} onPress={() => controller?.command('redo')} />
          {(state?.tools?.tool === 'lasso' || palette.tool === 'lasso') && <Button title="Delete selection" onPress={() => controller?.command('delete-selection')} />}
          <Button title="Finger draws" selected={finger} hint="Ink with a finger as well as the pen" onPress={() => setFinger(value => !value)} />
        </View>
      </View>}
      {link !== null && <View accessibilityRole="alert" style={{ gap }}>
        <Label selectable>Open this link? {link}</Label>
        <View style={row}>
          <Button title="Open link" onPress={() => { void Linking.openURL(link).catch(() => undefined); controller?.dismissLink(); }} />
          <Button title="Cancel" onPress={() => controller?.dismissLink()} />
        </View>
      </View>}
      {layerNote !== null && <Label accessibilityLiveRegion="polite" style={{ color: toneColor(theme, writable ? 'warn' : 'off') }}>{layerNote}</Label>}
    </View>
    {unavailableMessage !== null
      ? <View accessibilityRole="alert" style={{ padding: theme.metrics.spacePanel, gap: theme.metrics.spaceNormal }}>
        <Label style={{ color: toneColor(theme, 'error') }}>! {unavailableMessage}</Label>
        <Button title="Back" onPress={onBack} />
      </View>
      : <View accessibilityLabel="PDF" style={{ flex: 1, backgroundColor: theme.colors.bg }}>
        {html === null || controller === null
          ? <ActivityIndicator accessibilityLabel="Loading the PDF viewer" color={theme.colors.accent} style={{ flex: 1 }} />
          : <InkContainer
            {...nativeInkProps(ink ?? controller.ink(), PixelRatio.get())}
            onStrokeFinished={event => controller.nativeStrokeFinished(event)}
            onStrokeCancelled={strokeId => controller.nativeStrokeCancelled(strokeId)}
            onEraserGesture={event => controller.nativeEraserGesture(event)}
            style={{ flex: 1 }}>
            <WebView
              ref={webView}
              nativeID={PDF_WEBVIEW_NATIVE_ID}
              {...PDF_WEBVIEW_SECURITY_PROPS}
              source={pdfSource(html)}
              textZoom={webViewTextZoom(PixelRatio.getFontScale())}
              nestedScrollEnabled
              style={{ flex: 1, backgroundColor: theme.colors.bg }}
              onLayout={attach}
              onShouldStartLoadWithRequest={allowPdfWebViewRequest}
              onOpenWindow={() => undefined}
              onMessage={(event: WebViewMessageEvent) => {
                const data = event.nativeEvent.data;
                // The page reads the PDF the moment it is told to open: the byte server must be attached first.
                void (attached.current ?? Promise.resolve(false)).then(ok => { if (ok) return controller.receive(data); return undefined; });
              }}
              onError={() => controller.webViewFailed('error')}
              onHttpError={event => { if (pdfHttpErrorAction(event.nativeEvent) === 'failed') controller.webViewFailed('error'); }}
              onRenderProcessGone={() => controller.webViewFailed('render-process-gone')}
              onContentProcessDidTerminate={() => controller.webViewFailed('render-process-gone')}
            />
          </InkContainer>}
      </View>}
  </View>;
}

const EMPTY_STATE: PdfHostState = { phase: 'waiting', message: null, numPages: 0, page: 0, zoom: null, rotation: 0, find: null, outline: [], markers: [], tools: null, layer: 'none', layerNote: null, pendingLink: null };
