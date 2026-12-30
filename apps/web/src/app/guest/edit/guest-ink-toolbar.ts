import { ChangeDetectionStrategy, Component, computed, effect, input, signal } from '@angular/core';
import { DEFAULT_TOOL_SETTINGS, type InkAuthoringRegistry, type InkToolName, type InkToolSettings, type InkToolState } from '@dude-devtools/savesphere-editor';
import { INK_TOOL_BUTTONS, WIDTH_LABELS, isBrushedTool, swatchesFor, type InkSwatch } from '../../shell/savesphere/editor/ink-toolbar/ink-toolbar-model';

/**
 * The ink tools of a guest's note (32-SS6, Milestone 1071): tool, width, colour, undo, redo, delete of a lasso selection and "Finger or mouse", over the editor package's shared tool state. No
 * "Convert to text" (a guest writes no recognition records), and nothing is remembered on this device.
 */
@Component({
  selector: 'guest-ink-toolbar',
  template: `
    <div role="toolbar" aria-label="Ink tools" class="flex flex-wrap items-center gap-1 text-xs">
      @for (item of tools; track item.tool) {
        <button type="button" class="dude-chip" [class]="settings().tool === item.tool ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="settings().tool === item.tool" [attr.aria-label]="item.label" [attr.title]="item.label" [disabled]="!editable()" (mousedown)="$event.preventDefault()" (click)="choose(item.tool)">{{ item.text }}</button>
      }
      @if (brushed()) {
        @for (label of widths; track label; let index = $index) {
          <button type="button" class="dude-chip" [class]="width() === index ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="width() === index" [attr.aria-label]="label + ' width'" [disabled]="!editable()" (mousedown)="$event.preventDefault()" (click)="setWidth(index)">{{ label }}</button>
        }
        @for (swatch of swatches(); track swatch.color) {
          <button type="button" class="inline-flex h-5 w-5 items-center justify-center rounded-sm border border-border text-text" [class.ring-2]="colour() === swatch.color" [class.ring-accent]="colour() === swatch.color" [class.bg-panel-elevated]="swatch.color === 'auto'" [style.background-color]="swatch.color === 'auto' ? null : swatch.color" [attr.aria-pressed]="colour() === swatch.color" [attr.aria-label]="swatch.label" [attr.title]="swatch.label" [disabled]="!editable()" (mousedown)="$event.preventDefault()" (click)="setColour(swatch)">
            @if (swatch.color === 'auto') {<span aria-hidden="true">A</span>}
          </button>
        }
      }
      @if (settings().tool === 'lasso') {
        <button type="button" class="dude-chip dude-chip-off" [disabled]="!editable() || active().selectionCount === 0" (mousedown)="$event.preventDefault()" (click)="registry().deleteSelection()">Delete strokes</button>
      }
      <button type="button" class="dude-chip dude-chip-off" aria-label="Undo ink" [disabled]="!editable() || !active().canUndo" (mousedown)="$event.preventDefault()" (click)="registry().undo()">Undo</button>
      <button type="button" class="dude-chip dude-chip-off" aria-label="Redo ink" [disabled]="!editable() || !active().canRedo" (mousedown)="$event.preventDefault()" (click)="registry().redo()">Redo</button>
      <button type="button" class="dude-chip" [class]="settings().drawWithFingerOrMouse ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="settings().drawWithFingerOrMouse" title="Draw with finger or mouse. A pen always draws." (click)="toggleFinger()">Draw with finger or mouse</button>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestInkToolbar {
  readonly toolState = input.required<InkToolState>();
  readonly registry = input.required<InkAuthoringRegistry>();
  readonly editable = input(false);

  protected readonly tools = INK_TOOL_BUTTONS;
  protected readonly widths = WIDTH_LABELS;
  protected readonly settings = signal<InkToolSettings>(DEFAULT_TOOL_SETTINGS);
  protected readonly active = signal({ canUndo: false, canRedo: false, selectionCount: 0 });
  protected readonly brushed = computed(() => isBrushedTool(this.settings().tool));
  protected readonly swatches = computed(() => swatchesFor(this.settings().tool));
  protected readonly colour = computed(() => {
    const settings = this.settings();
    return isBrushedTool(settings.tool) ? settings[settings.tool].color : null;
  });
  protected readonly width = computed(() => {
    const settings = this.settings();
    return isBrushedTool(settings.tool) ? this.toolState().widthIndex(settings.tool) : -1;
  });

  constructor() {
    effect((onCleanup) => {
      const state = this.toolState();
      this.settings.set(state.get());
      onCleanup(state.subscribe((next) => this.settings.set(next)));
    });
    effect((onCleanup) => {
      const registry = this.registry();
      const read = (): void => this.active.set(registry.state());
      read();
      onCleanup(registry.subscribe(read));
    });
  }

  protected choose(tool: InkToolName): void {
    this.toolState().setTool(tool);
  }

  protected setWidth(index: number): void {
    const tool = this.settings().tool;
    if (isBrushedTool(tool)) this.toolState().setWidthIndex(tool, index === 0 ? 0 : index === 1 ? 1 : 2);
  }

  protected setColour(swatch: InkSwatch): void {
    const tool = this.settings().tool;
    if (isBrushedTool(tool)) this.toolState().setColor(tool, swatch.color);
  }

  protected toggleFinger(): void {
    this.toolState().setDrawWithFingerOrMouse(!this.settings().drawWithFingerOrMouse);
  }
}
