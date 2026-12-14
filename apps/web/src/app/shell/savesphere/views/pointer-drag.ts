/**
 * A small pointer-based drag (32-SS5, Milestone 1012; PD-246) shared by the board (a card to a column) and the calendar (an item to a day). It uses pointer events on the window, so a mouse, a pen and a finger on a
 * drag handle all work; a press that moves less than the threshold stays a click. The drop target is found by asking `targetAt` what is under the pointer (the components mark their columns and days with a data
 * attribute), so no DOM id is invented here. After a real drag the click that follows the release is swallowed (a card's link must not open when the card was dropped). Escape or a cancelled pointer ends the
 * drag with no drop. Every drag has a keyboard alternative in the components; this only adds the pointer way.
 */

export const DRAG_THRESHOLD_PX = 5;

export interface DragState<T> {
  readonly payload: T;
  /** The pointer's distance from where it went down. */
  readonly dx: number;
  readonly dy: number;
  /** The key of the target under the pointer, or null. */
  readonly target: string | null;
}

export interface PointerDragOptions<T> {
  /** What is under a point: the target's key, or null for no target. */
  readonly targetAt: (x: number, y: number) => string | null;
  /** The drag changed (`null` once it ended); the components keep this in a signal to draw the dragged card and the highlighted target. */
  readonly onChange: (state: DragState<T> | null) => void;
  /** The pointer was released over `target` (null when over none) after a real drag. */
  readonly onDrop: (payload: T, target: string | null) => void;
  readonly threshold?: number;
  /** The window the listeners go on (a seam for specs). */
  readonly host?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

export class PointerDragController<T> {
  private readonly threshold: number;
  private readonly host: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  private payload: T | null = null;
  private pointerId = -1;
  private startX = 0;
  private startY = 0;
  private active = false;
  private target: string | null = null;

  constructor(private readonly options: PointerDragOptions<T>) {
    this.threshold = options.threshold ?? DRAG_THRESHOLD_PX;
    this.host = options.host ?? window;
  }

  /** Call from `pointerdown`. Only the primary button of a mouse, or a touch or pen contact, starts one. */
  begin(event: Pick<PointerEvent, 'button' | 'pointerId' | 'clientX' | 'clientY' | 'isPrimary'>, payload: T): void {
    if (this.payload !== null || event.button > 0 || event.isPrimary === false) return;
    this.payload = payload;
    this.pointerId = event.pointerId;
    this.startX = event.clientX;
    this.startY = event.clientY;
    this.active = false;
    this.target = null;
    this.host.addEventListener('pointermove', this.move as EventListener);
    this.host.addEventListener('pointerup', this.up as EventListener);
    this.host.addEventListener('pointercancel', this.cancel as EventListener);
    this.host.addEventListener('keydown', this.key as EventListener);
  }

  get dragging(): boolean {
    return this.active;
  }

  /** Ends any drag without a drop (a component being destroyed). */
  abort(): void {
    this.finish(false);
  }

  private readonly move = (event: PointerEvent): void => {
    if (this.payload === null || event.pointerId !== this.pointerId) return;
    const dx = event.clientX - this.startX;
    const dy = event.clientY - this.startY;
    if (!this.active && Math.hypot(dx, dy) < this.threshold) return;
    this.active = true;
    this.target = this.options.targetAt(event.clientX, event.clientY);
    this.options.onChange({ payload: this.payload, dx, dy, target: this.target });
  };

  private readonly up = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    if (this.active) this.target = this.options.targetAt(event.clientX, event.clientY);
    this.finish(true);
  };

  private readonly cancel = (event: PointerEvent): void => {
    if (event.pointerId === this.pointerId) this.finish(false);
  };

  private readonly key = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.active) this.finish(false);
  };

  private finish(drop: boolean): void {
    const payload = this.payload;
    const wasActive = this.active;
    const target = this.target;
    this.host.removeEventListener('pointermove', this.move as EventListener);
    this.host.removeEventListener('pointerup', this.up as EventListener);
    this.host.removeEventListener('pointercancel', this.cancel as EventListener);
    this.host.removeEventListener('keydown', this.key as EventListener);
    this.payload = null;
    this.active = false;
    this.target = null;
    if (payload === null || !wasActive) return;
    this.options.onChange(null);
    this.swallowNextClick();
    if (drop) this.options.onDrop(payload, target);
  }

  /** The click a release produces after a drag is not a click on the card. */
  private swallowNextClick(): void {
    if (typeof document === 'undefined') return;
    const stop = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', stop, { capture: true }), 0);
  }
}
