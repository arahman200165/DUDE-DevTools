import { Pressable, View } from 'react-native';
import type { BridgeInkCommand, BridgeInkPaper } from '@dude-devtools/savesphere/bridge/index';
import {
  PALETTE_TOOLS, PAPERS, WIDTH_LABELS, drawsInk, swatchesFor, type PaletteState, type PaletteTool, type WidthIndex,
} from '../savesphere/editor-host/ink-palette';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label } from './primitives';

/**
 * The ink tool palette of the Android note editor (32-SS4, Milestone 971, PD-221): pen, highlighter, stroke eraser, lasso, three widths, colours (`auto` first), undo, redo, "Insert ink block" and
 * the paper of the block the pen is over. It is only buttons: the choices live in `PaletteState` (`ink-palette.ts`, pinned by a spec) and every action goes to the editor WebView through the
 * controller. A swatch is ink content data (an explicit colour renders as stored), not a theme colour; `auto` is drawn with the theme text colour because that is what it follows.
 */
export interface SaveSphereInkPaletteProps {
  readonly state: PaletteState;
  readonly onTool: (tool: PaletteTool) => void;
  readonly onStop: () => void;
  readonly onWidth: (index: WidthIndex) => void;
  readonly onColour: (colour: string) => void;
  readonly onPaper: (paper: BridgeInkPaper) => void;
  readonly onCommand: (command: BridgeInkCommand) => void;
  /** `canvas` (Milestone 994 part B): no ink block to insert and no paper (the canvas tool bar has its own undo and redo). Default `note`. */
  readonly variant?: 'note' | 'canvas';
}

export function SaveSphereInkPalette({ state, onTool, onStop, onWidth, onColour, onPaper, onCommand, variant = 'note' }: SaveSphereInkPaletteProps) {
  const canvas = variant === 'canvas';
  const { theme } = useWorkbench();
  const gap = theme.metrics.spaceMicro;
  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap } as const;
  const swatches = swatchesFor(state.tool);
  const selectedColour = state.tool === 'highlighter' ? state.highlighterColour : state.penColour;
  return <View accessibilityLabel="Ink tools" style={{ gap, padding: theme.metrics.spaceNormal, backgroundColor: theme.colors.panel, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.metrics.radius }}>
    <View style={row}>
      {PALETTE_TOOLS.map(({ tool, label }) => <Button key={tool} title={label} selected={state.active && state.tool === tool} onPress={() => onTool(tool)} hint={tool === 'eraser' ? 'Removes whole strokes' : tool === 'lasso' ? 'Select, move and delete strokes' : undefined} />)}
      {!canvas && <Button title="Type" selected={!state.active} onPress={onStop} hint="Ink off: the pen types and scrolls like a finger" />}
    </View>
    {state.active && drawsInk(state.tool) && <View style={row}>
      {WIDTH_LABELS.map((label, index) => <Button key={label} title={label} selected={state.widthIndex === index} onPress={() => onWidth(index as WidthIndex)} accessibilityLabel={`${label} line`} />)}
      {swatches.map(({ colour, label }) => {
        const selected = colour === selectedColour;
        return <Pressable key={colour} accessibilityRole="button" accessibilityLabel={`Colour: ${label}`} accessibilityState={{ selected }} onPress={() => onColour(colour)}
          style={{ minWidth: theme.metrics.touchMin, minHeight: theme.metrics.touchMin, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: colour === 'auto' ? theme.colors.text : colour, borderWidth: selected ? theme.metrics.focusWidth + 1 : 1, borderColor: selected ? theme.colors.accent : theme.colors.border }} />
        </Pressable>;
      })}
    </View>}
    {!canvas && <View style={row}>
      <Button title="Undo" onPress={() => onCommand('undo')} />
      <Button title="Redo" onPress={() => onCommand('redo')} />
      {state.active && state.tool === 'lasso' && <Button title="Delete selection" onPress={() => onCommand('delete-selection')} />}
      {state.active && state.tool === 'lasso' && <Button title="Convert to text" hint="Replaces the selected handwriting with typed text. Undo restores it" onPress={() => onCommand('convert-to-text')} />}
      <Button title="Insert ink block" onPress={() => onCommand('insert-block')} />
    </View>}
    {canvas && state.active && state.tool === 'lasso' && <View style={row}><Button title="Delete selection" onPress={() => onCommand('delete-selection')} /></View>}
    {!canvas && <View style={row}>
      <Label muted>Paper</Label>
      {PAPERS.map(({ paper, label }) => <Button key={paper} title={label} selected={state.paper === paper} onPress={() => onPaper(paper)} accessibilityLabel={`Paper: ${label}`} />)}
    </View>}
  </View>;
}
