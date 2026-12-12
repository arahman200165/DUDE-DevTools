/**
 * Pan and zoom input as a state machine over plain pointer samples (no DOM): a middle-button drag or primary drag while space is held pans, two fingers pan and pinch, one finger pans when the host
 * says so (a read-only view), and a pen never pans, so hovering with a pen or drawing with it is left to the tools. The wheel (and a trackpad pinch, which arrives as ctrl plus wheel) is
 * `wheelGesture` in `viewport.ts`. Releasing a pan reports the release velocity; the view decides whether to fling (reduced motion does not).
 */
import type { PointerDetail } from '../interaction/types.js';
import { applyPinch, pinchState, panBy, VelocityTracker, type Camera, type Fling, type PinchState } from './viewport.js';

export type PointerKind = 'mouse' | 'pen' | 'touch';

export interface PointerSample {
  type: 'down' | 'move' | 'up' | 'cancel';
  id: number;
  kind: PointerKind;
  /** CSS pixels inside the view. */
  x: number;
  y: number;
  /** `PointerEvent.button`: 0 primary, 1 middle. */
  button: number;
  /** `PointerEvent.buttons`: 0 while hovering. */
  buttons: number;
  /** Milliseconds (`event.timeStamp`). */
  time: number;
  /** Modifier keys, for the interaction layer (the pan and pinch tracker ignores them). */
  shift?: boolean;
  /** Control, or Command on a Mac. */
  mod?: boolean;
  alt?: boolean;
  /** The raw pointer data (pressure, tilt, coalesced and predicted events) for a pen tool; the tracker ignores it. */
  detail?: PointerDetail;
}

export interface GestureOptions {
  /** One finger pans (a read-only canvas). Default false: one finger is left to the tools, two fingers always pan and pinch. A function is asked at each touch-down (palm rejection: false while a pen is near). */
  oneFingerPan?: boolean | (() => boolean);
}

export interface GestureOutcome {
  camera: Camera;
  /** The sample belonged to a pan or pinch: capture the pointer and prevent the default action. */
  consumed: boolean;
  /** A pan ended with this velocity (pixels per second); the view may turn it into a fling. */
  release?: Fling;
}

interface Pan {
  id: number;
  x: number;
  y: number;
}

export class GestureTracker {
  private readonly touches = new Map<number, { x: number; y: number }>();
  private pan: Pan | null = null;
  private pinch: PinchState | null = null;
  private readonly velocity = new VelocityTracker();
  spaceHeld = false;

  private oneFingerPanSetting: boolean | (() => boolean);

  constructor(options: GestureOptions = {}) {
    this.oneFingerPanSetting = options.oneFingerPan ?? false;
  }

  private get oneFingerPan(): boolean {
    const v = this.oneFingerPanSetting;
    return typeof v === 'function' ? v() : v;
  }

  /** One finger pans (the PD-221 finger/mouse toggle, or a read-only view). Takes effect from the next touch. A function is asked at each touch-down. */
  setOneFingerPan(on: boolean | (() => boolean)): void {
    this.oneFingerPanSetting = on;
  }

  get panning(): boolean {
    return this.pan !== null;
  }

  get pinching(): boolean {
    return this.pinch !== null;
  }

  /** Forget everything (the view lost focus or was detached mid-gesture). */
  reset(): void {
    this.touches.clear();
    this.pan = null;
    this.pinch = null;
    this.velocity.reset();
  }

  private startPan(s: PointerSample): void {
    this.pan = { id: s.id, x: s.x, y: s.y };
    this.velocity.reset();
    this.velocity.push(s.time, s.x, s.y);
  }

  private firstTwo(): [{ x: number; y: number }, { x: number; y: number }] | null {
    const it = this.touches.values();
    const a = it.next().value;
    const b = it.next().value;
    return a && b ? [a, b] : null;
  }

  handle(s: PointerSample, cam: Camera): GestureOutcome {
    // A pen is for the tools: it never pans, and a hover is not even a gesture.
    if (s.kind === 'pen') return { camera: cam, consumed: false };
    if (s.type === 'down') return this.down(s, cam);
    if (s.type === 'move') return this.move(s, cam);
    return this.up(s, cam);
  }

  private down(s: PointerSample, cam: Camera): GestureOutcome {
    if (s.kind === 'touch') {
      this.touches.set(s.id, { x: s.x, y: s.y });
      if (this.touches.size >= 2) {
        const two = this.firstTwo();
        if (two && !this.pinch) this.pinch = pinchState([two[0].x, two[0].y], [two[1].x, two[1].y]);
        this.pan = null;
        this.velocity.reset();
        return { camera: cam, consumed: true };
      }
      if (this.oneFingerPan) {
        this.startPan(s);
        return { camera: cam, consumed: true };
      }
      return { camera: cam, consumed: false };
    }
    if (s.button === 1 || (s.button === 0 && this.spaceHeld)) {
      this.startPan(s);
      return { camera: cam, consumed: true };
    }
    return { camera: cam, consumed: false };
  }

  private move(s: PointerSample, cam: Camera): GestureOutcome {
    if (s.kind === 'touch') {
      const t = this.touches.get(s.id);
      if (t) {
        t.x = s.x;
        t.y = s.y;
      }
      if (this.pinch) {
        const two = this.firstTwo();
        if (!two) return { camera: cam, consumed: false };
        const next = pinchState([two[0].x, two[0].y], [two[1].x, two[1].y]);
        const camera = applyPinch(cam, this.pinch, next);
        this.pinch = next;
        return { camera, consumed: true };
      }
    }
    const pan = this.pan;
    if (!pan || pan.id !== s.id) return { camera: cam, consumed: false };
    // A mouse button released outside the window sends no `up`: a move with no button ends the drag.
    if (s.kind === 'mouse' && s.buttons === 0) {
      this.pan = null;
      return { camera: cam, consumed: false };
    }
    const camera = panBy(cam, s.x - pan.x, s.y - pan.y);
    pan.x = s.x;
    pan.y = s.y;
    this.velocity.push(s.time, s.x, s.y);
    return { camera, consumed: true };
  }

  private up(s: PointerSample, cam: Camera): GestureOutcome {
    let consumed = false;
    let release: Fling | undefined;
    if (s.kind === 'touch') {
      this.touches.delete(s.id);
      if (this.pinch && this.touches.size < 2) {
        this.pinch = null;
        consumed = true;
        // One finger is left: it carries on panning from where it is (no fling, no jump), when one finger may pan.
        const rest = this.touches.entries().next().value;
        if (rest && this.oneFingerPan) this.pan = { id: rest[0], x: rest[1].x, y: rest[1].y };
        this.velocity.reset();
      }
    }
    if (this.pan && this.pan.id === s.id) {
      consumed = true;
      if (s.type === 'up') {
        this.velocity.push(s.time, s.x, s.y);
        release = this.velocity.velocity(s.time);
      }
      this.pan = null;
      this.velocity.reset();
    }
    return release ? { camera: cam, consumed, release } : { camera: cam, consumed };
  }
}
