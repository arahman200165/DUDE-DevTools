import { InkToolState, type BrushedTool } from '@dude-devtools/savesphere-editor/canvas-ink';
import type { InkWidthIndex } from '@dude-devtools/persistence';
import type { SaveSphereInkSettings } from '../../../core/savesphere/savesphere-ink-settings.service';

/**
 * One `InkToolState` for one editor instance (Milestone 970), seeded from the stored preferences through its own validating setters (default tool and colour, the stock width index of each brush,
 * this device's "Draw with finger or mouse" toggle). The finger toggle is the one choice written back when it changes, so it follows the device; the toolbar's tool, colour and width
 * choices last for the open note (the stored ones are defaults, edited in Settings > SaveSphere). `dispose` stops the write-back.
 */
export function createInkToolState(settings: SaveSphereInkSettings): { readonly toolState: InkToolState; readonly dispose: () => void } {
  const toolState = new InkToolState();
  toolState.setTool(settings.defaultTool());
  toolState.setColor('pen', settings.defaultColour());
  const widths: ReadonlyArray<readonly [BrushedTool, InkWidthIndex]> = [['pen', settings.penWidthIndex()], ['highlighter', settings.highlighterWidthIndex()]];
  for (const [tool, index] of widths) toolState.setWidthIndex(tool, index);
  toolState.setDrawWithFingerOrMouse(settings.drawWithFingerOrMouse());
  const unsubscribe = toolState.subscribe((next, previous) => {
    if (next.drawWithFingerOrMouse !== previous.drawWithFingerOrMouse) settings.drawWithFingerOrMouse.set(next.drawWithFingerOrMouse);
  });
  return { toolState, dispose: unsubscribe };
}
