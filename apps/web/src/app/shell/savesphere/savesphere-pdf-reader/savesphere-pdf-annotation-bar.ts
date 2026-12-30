import { ChangeDetectionStrategy, Component, computed, effect, input, signal } from '@angular/core';
import {
  ANNOTATION_TOOLS, TOOL_LABELS, decideInkAvailability, isInkTool, toAnnotationColor, toolAvailability, toolShortcut,
  type AnnotationTools, type AnnotationToolName, type ToolsState,
} from '@dude-devtools/savesphere-pdf/viewer';
import type { InkToolSettings, InkToolState } from '@dude-devtools/savesphere-editor';
import type { LayerAnnotation } from '@dude-devtools/savesphere-pdf/annotations';
import { HIGHLIGHTER_SWATCHES, PEN_SWATCHES, WIDTH_LABELS, type InkSwatch } from '../../../core/savesphere/savesphere-ink-palette';
import type { AnnotationAvailability } from '../../../core/savesphere/pdf/savesphere-pdf-annotation-session';
import type { AnnotationSyncChip } from '../../../core/savesphere/pdf/savesphere-pdf-annotation-status';

const TOOL_GROUPS: ReadonlyArray<{ readonly label: string; readonly tools: readonly AnnotationToolName[] }> = [
  { label: 'Select and text', tools: ['select', 'highlight', 'underline', 'strikeout', 'note', 'textbox'] },
  { label: 'Ink', tools: ['pen', 'marker', 'eraser', 'lasso'] },
];

const NO_AUTO = PEN_SWATCHES.filter((s) => s.color !== 'auto');

/** The ink controller's tool for an annotation tool, or null for a tool that is not an ink tool (the ink tool state keeps what it had). */
export function inkToolFor(tool: AnnotationToolName): 'pen' | 'highlighter' | 'eraser' | 'lasso' | null {
  switch (tool) {
    case 'pen': return 'pen';
    case 'marker': return 'highlighter';
    case 'eraser': return 'eraser';
    case 'lasso': return 'lasso';
    default: return null;
  }
}

/**
 * The annotation tool bar of the PDF reader (32-SS4, Milestone 978, PD-221, PD-226). A thin view over the framework-free `AnnotationTools`: it renders the tool state, calls the tools' methods and holds no
 * annotation logic. Every button is labelled, shortcuts are in the tooltips (H highlight, U underline, S strike-out, N note, T text box, P pen, M marker, E eraser, L lasso, Esc select), and the ink tools say
 * why they are off when there is no pen (view-only) with the per-device "Draw with finger or mouse" toggle beside them. Swatch colours are annotation content (stored with the annotation), the same as the ink toolbar's.
 */
@Component({
  selector: 'app-savesphere-annotation-bar',
  templateUrl: './savesphere-pdf-annotation-bar.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SaveSphereAnnotationBar {
  readonly tools = input<AnnotationTools | null>(null);
  readonly inkTools = input<InkToolState | null>(null);
  readonly availability = input<AnnotationAvailability>({ kind: 'checking' });
  readonly chip = input<AnnotationSyncChip | null>(null);
  readonly layerNotice = input('');
  readonly notice = input<string | null>(null);

  protected readonly state = signal<ToolsState | null>(null);
  protected readonly canUndo = signal(false);
  protected readonly canRedo = signal(false);
  protected readonly selected = signal<readonly LayerAnnotation[]>([]);
  protected readonly inkSelection = signal(0);
  protected readonly ink = signal<InkToolSettings | null>(null);
  protected readonly widthLabels = WIDTH_LABELS;
  protected readonly groups = TOOL_GROUPS;

  protected readonly ready = computed(() => this.availability().kind === 'ready' && this.state() !== null);
  protected readonly unavailableMessage = computed(() => {
    const a = this.availability();
    return a.kind === 'unavailable' || a.kind === 'mismatch' || a.kind === 'failed' ? a.message : null;
  });
  protected readonly tool = computed<AnnotationToolName>(() => this.state()?.tool ?? 'select');
  protected readonly buttons = computed(() => {
    const s = this.state();
    return ANNOTATION_TOOLS.map((tool) => ({
      tool,
      label: TOOL_LABELS[tool],
      key: toolShortcut(tool),
      enabled: s === null ? false : toolAvailability(tool, s).enabled,
    }));
  });
  /** The sentence shown when freehand ink is off: there is no pen and the finger/mouse toggle is off (the layer itself is writable). */
  protected readonly viewOnlyMessage = computed(() => {
    const s = this.state();
    if (s === null || !s.writable) return null;
    const availability = decideInkAvailability(s);
    return availability.state === 'view-only' ? availability.message : null;
  });
  protected readonly swatches = computed<readonly InkSwatch[]>(() => {
    const tool = this.tool();
    if (tool === 'pen') return PEN_SWATCHES;
    if (tool === 'marker' || tool === 'highlight') return HIGHLIGHTER_SWATCHES;
    const selected = this.selected();
    if (tool === 'select' && selected.length > 0) return selected[0]!.kind === 'highlight' ? HIGHLIGHTER_SWATCHES : NO_AUTO;
    return tool === 'underline' || tool === 'strikeout' || tool === 'note' || tool === 'textbox' ? NO_AUTO : [];
  });
  protected readonly chosenColour = computed<string | null>(() => {
    const s = this.state();
    const tool = this.tool();
    if (tool === 'pen') return this.ink()?.pen.color ?? null;
    if (tool === 'marker') return this.ink()?.highlighter.color ?? null;
    const first = this.selected()[0];
    if (tool === 'select' && first?.color !== undefined) return first.color;
    return s !== null && (tool === 'highlight' || tool === 'underline' || tool === 'strikeout' || tool === 'note' || tool === 'textbox') ? s.colors[tool] : null;
  });
  protected readonly inkWidth = computed(() => {
    const tool = this.tool();
    const inkTools = this.inkTools();
    this.ink();
    return inkTools !== null && (tool === 'pen' || tool === 'marker') ? inkTools.widthIndex(tool === 'pen' ? 'pen' : 'highlighter') : -1;
  });
  protected readonly showFont = computed(() => this.tool() === 'textbox' || this.selected().some((a) => a.kind === 'textbox'));
  protected readonly selectionLabel = computed(() => {
    const selected = this.selected();
    if (selected.length === 0) return this.inkSelection() > 0 ? `${this.inkSelection()} ${this.inkSelection() === 1 ? 'stroke' : 'strokes'} selected` : null;
    const first = selected[0]!;
    const what = selected.length === 1 ? (first.kind === 'textbox' ? 'text box' : first.kind === 'strikeout' ? 'strike-out' : first.kind) : `${selected.length} annotations`;
    return `${what} selected on page ${first.pageIndex + 1}`;
  });
  protected readonly canComment = computed(() => {
    const selected = this.selected();
    return this.state()?.writable === true && selected.length === 1 && selected[0]!.kind !== 'comment' && selected[0]!.kind !== 'textbox';
  });
  protected readonly hasSelection = computed(() => this.selected().length > 0 || this.inkSelection() > 0);

  constructor() {
    effect((onCleanup) => {
      const tools = this.tools();
      if (tools === null) {
        this.state.set(null);
        return;
      }
      const sync = (): void => {
        this.state.set(tools.state.get());
        this.canUndo.set(tools.canUndo);
        this.canRedo.set(tools.canRedo);
        this.selected.set(tools.selectedAnnotations());
        this.inkSelection.set(tools.inkSelectionCount());
      };
      sync();
      onCleanup(tools.onChange(sync));
    });
    effect((onCleanup) => {
      const inkTools = this.inkTools();
      if (inkTools === null) {
        this.ink.set(null);
        return;
      }
      this.ink.set(inkTools.get());
      onCleanup(inkTools.subscribe((next) => this.ink.set(next)));
    });
  }

  protected isInk(tool: AnnotationToolName): boolean {
    return isInkTool(tool);
  }

  protected chooseTool(tool: AnnotationToolName): void {
    this.tools()?.chooseTool(tool);
  }

  protected chooseColour(swatch: InkSwatch): void {
    const tool = this.tool();
    const inkTools = this.inkTools();
    if (tool === 'pen') inkTools?.setColor('pen', swatch.color);
    else if (tool === 'marker') inkTools?.setColor('highlighter', swatch.color);
    else {
      const color = toAnnotationColor(swatch.color);
      if (color !== null) this.tools()?.setSelectedColor(color);
    }
  }

  protected setWidth(index: 0 | 1 | 2): void {
    const tool = this.tool();
    if (tool === 'pen') this.inkTools()?.setWidthIndex('pen', index);
    else if (tool === 'marker') this.inkTools()?.setWidthIndex('highlighter', index);
  }

  protected setFontSize(event: Event): void {
    this.tools()?.setFontSize(Number((event.target as HTMLInputElement).value));
  }

  protected toggleFinger(): void {
    const inkTools = this.inkTools();
    if (inkTools !== null) inkTools.setDrawWithFingerOrMouse(!inkTools.get().drawWithFingerOrMouse);
  }

  protected undo(): void { this.tools()?.undo(); }
  protected redo(): void { this.tools()?.redo(); }
  protected addComment(): void { this.tools()?.addCommentToSelection(); }
  protected deleteSelected(): void { this.tools()?.deleteSelection(); }
}
