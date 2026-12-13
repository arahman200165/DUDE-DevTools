/**
 * The confirmation boundary shared by the two previewed-and-confirmed structure changes of Milestone 1009 (the property kind change and the move of items between types; PD-243, PD-244; the
 * Destructive-Action Contract in `docs/architecture/SECURITY_ARCHITECTURE.md`): nothing is applied unless a preview of EXACTLY this request has arrived, is younger than 60 seconds (counted from its arrival on
 * this page, so clock skew cannot matter), carries a token, and, where the preview says values are lost, the owner ticked the acknowledgement. The request is frozen at preview time and the apply sends
 * that same request with the preview's single-use token; a refused or failed apply never keeps the token (the owner previews again). Pure: no signal, no Hub, no clock of its own.
 */
export const CONFIRM_TTL_MS = 60_000;

export type TwoStepPhase = 'idle' | 'previewing' | 'ready' | 'applying' | 'done' | 'failed';

export interface TwoStepState<Req, Prev, Res> {
  readonly phase: TwoStepPhase;
  /** The request exactly as previewed; the apply sends this, never what the form shows now. */
  readonly request: Req | null;
  readonly preview: Prev | null;
  readonly token: string | null;
  readonly arrivedAt: number | null;
  readonly acknowledged: boolean;
  readonly result: Res | null;
  /** A fixed sentence (never Hub text), or null. */
  readonly error: string | null;
}

export const idleFlow = <Req, Prev, Res>(): TwoStepState<Req, Prev, Res> => ({ phase: 'idle', request: null, preview: null, token: null, arrivedAt: null, acknowledged: false, result: null, error: null });

/** Asking for a preview: allowed from idle, failed or done (a new look at the same or another request); never while one is previewing or applying. */
export function beginPreview<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, request: Req): TwoStepState<Req, Prev, Res> {
  if (state.phase === 'previewing' || state.phase === 'applying') return state;
  return { ...idleFlow<Req, Prev, Res>(), phase: 'previewing', request };
}

export function previewArrived<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, preview: Prev, token: string, now: number): TwoStepState<Req, Prev, Res> {
  if (state.phase !== 'previewing') return state;
  return { ...state, phase: 'ready', preview, token, arrivedAt: now, error: null };
}

export function previewFailed<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, message: string): TwoStepState<Req, Prev, Res> {
  if (state.phase !== 'previewing') return state;
  return { ...idleFlow<Req, Prev, Res>(), phase: 'failed', error: message };
}

export function setAcknowledged<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, acknowledged: boolean): TwoStepState<Req, Prev, Res> {
  return state.phase === 'ready' ? { ...state, acknowledged } : state;
}

/** Whether the preview is old enough that the apply must not be sent (the single-use confirmation would only be refused). */
export const previewExpired = (state: Pick<TwoStepState<unknown, unknown, unknown>, 'arrivedAt'>, now: number): boolean => state.arrivedAt === null || now - state.arrivedAt >= CONFIRM_TTL_MS;

/** The Confirm button's enabled state. `needsAcknowledgement` is true when the preview says values change or are removed. */
export function canConfirm<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, now: number, needsAcknowledgement: boolean): boolean {
  return state.phase === 'ready' && state.token !== null && state.request !== null && !previewExpired(state, now) && (!needsAcknowledgement || state.acknowledged);
}

export interface ApplyPlan<Req> { readonly request: Req; readonly token: string }

/** Starting the apply: null (and nothing changes) unless `canConfirm`; otherwise the frozen request and the token, and the state moves to `applying`. */
export function beginApply<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, now: number, needsAcknowledgement: boolean): { state: TwoStepState<Req, Prev, Res>; plan: ApplyPlan<Req> } | null {
  if (!canConfirm(state, now, needsAcknowledgement)) return null;
  return { state: { ...state, phase: 'applying', error: null }, plan: { request: state.request as Req, token: state.token as string } };
}

export function applyDone<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, result: Res): TwoStepState<Req, Prev, Res> {
  if (state.phase !== 'applying') return state;
  return { ...state, phase: 'done', token: null, result, error: null };
}

/** An apply that failed or was refused: the token is spent either way, so the owner previews again. */
export function applyFailed<Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>, message: string): TwoStepState<Req, Prev, Res> {
  if (state.phase !== 'applying') return state;
  return { ...state, phase: 'failed', token: null, preview: null, arrivedAt: null, acknowledged: false, error: message };
}

/** Cancel or close: allowed except mid-apply. */
export const closeFlow = <Req, Prev, Res>(state: TwoStepState<Req, Prev, Res>): TwoStepState<Req, Prev, Res> => (state.phase === 'applying' ? state : idleFlow<Req, Prev, Res>());
