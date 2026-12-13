import { canvasReadyFrame, createCanvasHost, type CanvasHost } from './canvas-host.js';

interface ReactNativeWebViewBridge {
  postMessage(message: string): void;
}

declare global {
  interface Window {
    ReactNativeWebView?: ReactNativeWebViewBridge;
    /** Exposed so a Node proof and the Android instrumentation can drive the host. */
    saveSphereCanvasHost?: CanvasHost;
  }
}

/**
 * The canvas WebView entry (32-SS4, Milestone 994 part B). It mounts the canvas host on `#canvas`, posts `ready` and feeds every `message` event to the host. React Native WebView delivers frames on
 * `document` on Android and on `window` elsewhere, so it listens on both. A theme change (the system light or dark setting) re-reads the page's colours.
 */
const element = document.getElementById('canvas');
if (element) {
  const post = (frame: string): void => window.ReactNativeWebView?.postMessage(frame);
  const host = createCanvasHost({ element, post });
  window.saveSphereCanvasHost = host;
  const onMessage = (event: Event): void => host.receive((event as MessageEvent).data);
  window.addEventListener('message', onMessage);
  document.addEventListener('message', onMessage);
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => host.refreshColors());
  post(canvasReadyFrame());
}
