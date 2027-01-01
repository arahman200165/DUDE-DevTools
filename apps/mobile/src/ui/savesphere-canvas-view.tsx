import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, AppState, PixelRatio, ScrollView, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { canvasReadOnlyNote, canvasToolbarView, inkPaletteShouldStop } from '../savesphere/editor-host/canvas-toolbar';
import { createEditorHostController, type CanvasToolbarState, type EditorHostController, type EditorHostReplica, type EditorHostStatus, type EditorInkState } from '../savesphere/editor-host/controller';
import type { CardPreviewDeps } from '../savesphere/editor-host/card-previews';
import { handwritingServiceFor } from '../savesphere/editor-host/handwriting-runtime';
import { InkContainer, handwritingNative, inkHandoff, inkNativeAvailable } from '../savesphere/editor-host/ink-container';
import { INITIAL_PALETTE, nativeInkProps, paletteToolSettings, selectColour, selectTool, selectWidth, stopInking, type PaletteState } from '../savesphere/editor-host/ink-palette';
import type { ImageSourceDeps } from '../savesphere/editor-host/image-source';
import { loadCanvasHtml } from '../savesphere/canvas-host/load-bundle';
import { WEBVIEW_SECURITY_PROPS, allowWebViewRequest, editorSource, webViewTextZoom } from '../savesphere/editor-host/security';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label } from './primitives';
import { SaveSphereHandwritingConsent } from './savesphere-handwriting-consent';
import { SaveSphereInkPalette } from './savesphere-ink-palette';
import { toneColor } from './savesphere-parts';

/**
 * The SaveSphere canvas on Android (32-SS4, Milestone 994 part B, PD-233, PD-222): the bundled `savesphere-canvas` page (the canvas engine, interaction layer, ink tool and text editor) in the editor's locked-down
 * WebView, with `createEditorHostController({ containerKind: 'canvas' })` as its storage: the canvas document goes through the replica by its own `canvas:<itemId>` document id, offline, and syncs by the existing
 * document update queue. The tool bar is native (`canvas-toolbar.ts`): each button sends a `canvas-command` and the page's `canvas-state` says what is selected. The WebView sits inside the native ink container, which
 * draws the wet stroke over the canvas at screen scale and hands the finished stroke back; the page converts it with the camera it reported. A tapped card opens its item. The page has no network: card previews and
 * pictures are answered over the bridge from the replica.
 *
 * Without the ink module the palette is not shown and the pen is plain input. When the canvas cannot be opened (not on the device, too large, a render process lost) `onUnavailable` fires with the reason.
 */
export interface SaveSphereCanvasViewProps {
  readonly itemId: string;
  /** The element a search result jumped to: once the canvas is open the page centres and selects it. */
  readonly focusElementId?: string;
  /** The replica: the canvas document and the item rows, and the card previews' reads. */
  readonly replica: EditorHostReplica & CardPreviewDeps['replica'];
  readonly openItem: (itemId: string) => void;
  /** The pictures of this canvas's `image` elements (its own attachments only); absent: placeholders. */
  readonly images?: ImageSourceDeps;
  readonly onUnavailable: (reason: string) => void;
}

export function SaveSphereCanvasView({ itemId, focusElementId, replica, openItem, images, onUnavailable }: SaveSphereCanvasViewProps) {
  const { theme, deviceSettings } = useWorkbench();
  const navigation = useNavigation();
  const webView = useRef<WebView>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [controller, setController] = useState<EditorHostController | null>(null);
  const [status, setStatus] = useState<EditorHostStatus | null>(null);
  const [ink, setInk] = useState<EditorInkState | null>(null);
  const [toolbar, setToolbar] = useState<CanvasToolbarState | null>(null);
  const [palette, setPalette] = useState<PaletteState>(INITIAL_PALETTE);
  const foreground = useRef(theme.colors.text);
  foreground.current = theme.colors.text;
  const callbacks = useRef({ openItem, onUnavailable, images });
  callbacks.current = { openItem, onUnavailable, images };

  useEffect(() => {
    let active = true;
    loadCanvasHtml().then(text => { if (active) setHtml(text); }).catch(() => { if (active) callbacks.current.onUnavailable('asset-load-failed'); });
    return () => { active = false; };
  }, []);

  // "Convert to text" reads the selected ink with the same on-device recognizer and consent as the note editor.
  const handwriting = useMemo(() => handwritingServiceFor(deviceSettings, handwritingNative()), [deviceSettings]);
  const consentPrompt = useSyncExternalStore(
    listener => handwriting?.subscribePrompt(listener) ?? (() => undefined),
    () => handwriting?.promptVisible() ?? false,
  );
  useEffect(() => () => { handwriting?.dismissPrompt(); }, [handwriting]);

  useEffect(() => {
    const next = createEditorHostController({
      replica, itemId, snapshotTimeoutMs: 1500, containerKind: 'canvas',
      ...(focusElementId === undefined ? {} : { focusBlockId: focusElementId }),
      post: frame => webView.current?.postMessage(frame),
      ink: inkHandoff(), foregroundHex: () => foreground.current,
      cards: { replica },
      ...(handwriting === null ? {} : { handwriting }),
      ...(callbacks.current.images === undefined ? {} : { images: callbacks.current.images }),
      openItem: id => callbacks.current.openItem(id),
      onStatus: value => {
        setStatus(value);
        if (value.phase === 'unavailable') callbacks.current.onUnavailable(value.unavailable ?? 'unavailable');
      },
    });
    setController(next);
    setStatus(next.status());
    return () => { next.dispose(); };
  }, [replica, itemId, focusElementId, handwriting]);

  useEffect(() => {
    if (controller === null) return undefined;
    setInk(controller.ink());
    setToolbar(controller.canvasState());
    const stopInk = controller.subscribeInk(setInk);
    const stopToolbar = controller.subscribeCanvas(setToolbar);
    return () => { stopInk(); stopToolbar(); };
  }, [controller]);

  useEffect(() => { controller?.setInkTool(paletteToolSettings(palette)); }, [controller, palette, theme.colors.text]);
  // Any other tool turns the palette off (the page itself leaves the ink tool after Escape or a finished gesture)
  useEffect(() => { if (inkPaletteShouldStop(palette.active, toolbar?.tool ?? null)) setPalette(stopInking); }, [toolbar?.tool, palette.active]);

  // Whatever the page still holds in memory (at most the last 120 ms of editing) is flushed before the app leaves the foreground or the screen is left.
  useEffect(() => {
    if (controller === null) return undefined;
    const app = AppState.addEventListener('change', state => { if (state !== 'active') void controller.requestSnapshot(); });
    let leaving = false;
    const stop = navigation.addListener('beforeRemove', event => {
      const current = controller.status();
      if (leaving || current.phase !== 'open' || !current.editable) return;
      event.preventDefault();
      leaving = true;
      void controller.requestSnapshot().finally(() => navigation.dispatch(event.data.action));
    });
    return () => { app.remove(); stop(); };
  }, [controller, navigation]);

  const open = status?.phase === 'open';
  const editable = open && status?.editable === true;
  const view = useMemo(() => canvasToolbarView(toolbar, editable), [toolbar, editable]);
  const banner = status?.banner ?? null;
  const note = open && !editable && banner === null ? canvasReadOnlyNote(status?.readOnlyReason ?? null) : null;
  const gap = theme.metrics.spaceMicro;
  const row = { flexDirection: 'row', alignItems: 'center', gap } as const;
  return <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
    <View accessibilityLabel="Canvas tools" style={{ gap, padding: theme.metrics.spaceNormal, backgroundColor: theme.colors.panel, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={row}>
        {view.tools.map(button => <Button key={button.tool} title={button.label} selected={button.selected} disabled={button.disabled}
          onPress={() => {
            controller?.canvasCommand(`tool-${button.tool}`);
            // the ink tool turns the palette on; every other tool turns it off
            setPalette(state => button.tool === 'ink' ? selectTool(state, state.active ? state.tool : 'pen') : stopInking(state));
          }} />)}
      </ScrollView>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={row}>
        {view.actions.map(button => <Button key={button.command} title={button.label} disabled={button.disabled} onPress={() => controller?.canvasCommand(button.command)} />)}
        <Label muted accessibilityLiveRegion="polite" accessibilityLabel={`Zoom ${view.zoomLabel}. ${view.selectionLabel}`}>{view.zoomLabel} · {view.selectionLabel}</Label>
      </ScrollView>
      {controller !== null && editable && toolbar?.tool === 'ink' && inkNativeAvailable() && <SaveSphereInkPalette
        variant="canvas"
        state={palette}
        onTool={tool => setPalette(state => selectTool(state, tool))}
        onStop={() => setPalette(stopInking)}
        onWidth={index => setPalette(state => selectWidth(state, index))}
        onColour={colour => setPalette(state => selectColour(state, colour))}
        onPaper={() => undefined}
        onCommand={command => controller.inkCommand(command)} />}
    </View>
    {handwriting !== null && <SaveSphereHandwritingConsent visible={consentPrompt} onAccept={() => handwriting.accept()} onDecline={() => handwriting.decline()} onDismiss={() => handwriting.dismissPrompt()} />}
    {status?.notice != null && <Label muted accessibilityLiveRegion="polite" style={{ padding: theme.metrics.spaceNormal }}>{status.notice}</Label>}
    {banner !== null && <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ gap: theme.metrics.spaceNormal, padding: theme.metrics.spaceNormal }}>
      <Label style={{ color: toneColor(theme, banner.code === 'read-only' || banner.code === 'malformed-frame' ? 'warn' : 'error') }}>! {banner.message}</Label>
      {banner.blocking && controller !== null && <Button title="Discard the change and reload" onPress={() => { void controller.discard(); }} />}
    </View>}
    {note !== null && <Label muted accessibilityLiveRegion="polite" style={{ padding: theme.metrics.spaceNormal }}>{note}</Label>}
    <View accessibilityLabel="Canvas" style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      {html === null || controller === null
        ? <ActivityIndicator accessibilityLabel="Loading the canvas" color={theme.colors.accent} style={{ flex: 1 }} />
        : <InkContainer
          {...nativeInkProps(ink ?? controller.ink(), PixelRatio.get())}
          onStrokeFinished={event => controller.nativeStrokeFinished(event)}
          onStrokeCancelled={strokeId => controller.nativeStrokeCancelled(strokeId)}
          onEraserGesture={event => controller.nativeEraserGesture(event)}
          style={{ flex: 1 }}>
          <WebView
            ref={webView}
            {...WEBVIEW_SECURITY_PROPS}
            source={editorSource(html)}
            textZoom={webViewTextZoom(PixelRatio.getFontScale())}
            style={{ flex: 1, backgroundColor: theme.colors.bg }}
            onShouldStartLoadWithRequest={allowWebViewRequest}
            onOpenWindow={() => undefined}
            onMessage={(event: WebViewMessageEvent) => { void controller.receive(event.nativeEvent.data); }}
            onError={() => controller.webViewFailed('error')}
            onHttpError={() => controller.webViewFailed('http-error')}
            onRenderProcessGone={() => controller.webViewFailed('render-process-gone')}
            onContentProcessDidTerminate={() => controller.webViewFailed('render-process-gone')}
          />
        </InkContainer>}
    </View>
  </View>;
}
