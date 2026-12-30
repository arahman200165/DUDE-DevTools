import type { PhoneOwnerController } from '../owner/phone-owner';
import { describeSharingError } from './sharing-errors';

/**
 * The small observable and action runner of the sharing screens (32-SS6, Milestone 1083). One action at a time; a refusal that only a password can pass (step-up, or no usable token) keeps the action and asks
 * for the password, then runs it again. The password is only a parameter: it is never put in the state.
 */

export interface Notice { readonly kind: 'info' | 'error'; readonly text: string }
export interface ActionState {
  readonly busy: boolean;
  readonly notice: Notice | null;
  readonly passwordAsked: boolean;
}

export const IDLE: ActionState = { busy: false, notice: null, passwordAsked: false };

export interface Store<S> {
  get(): S;
  merge(patch: Partial<S>): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    merge(patch) { state = { ...state, ...patch }; for (const listener of listeners) listener(); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export interface ActionRunner {
  /** True when the work ran to the end. */
  run(work: () => Promise<void>): Promise<boolean>;
  /** A password entry, then the action that needed it. */
  confirmPassword(password: string): Promise<void>;
  cancelPassword(): void;
}

export function createActionRunner<S extends ActionState>(store: Store<S>, owner: Pick<PhoneOwnerController, 'stepUp' | 'view'>, onStale: () => Promise<void> = async () => undefined): ActionRunner {
  let pending: (() => Promise<void>) | null = null;
  const patch = (value: Partial<ActionState>): void => store.merge(value as Partial<S>);

  const run = async (work: () => Promise<void>): Promise<boolean> => {
    if (store.get().busy) return false;
    patch({ busy: true, notice: null, passwordAsked: false });
    pending = null;
    try {
      await work();
      return true;
    } catch (error) {
      const failure = describeSharingError(error);
      if (failure.stale) await onStale().catch(() => undefined);
      if (failure.passwordNeeded) pending = work;
      patch({ notice: { kind: 'error', text: failure.message }, passwordAsked: failure.passwordNeeded });
      return false;
    } finally {
      patch({ busy: false });
    }
  };

  return {
    run,
    async confirmPassword(password) {
      const work = pending;
      if (work === null || password === '' || store.get().busy) return;
      patch({ busy: true, notice: null });
      let ok = false;
      let problem: string | null = null;
      try {
        ok = await owner.stepUp(password);
        if (!ok) problem = owner.view().message;
      } catch (error) {
        problem = describeSharingError(error).message;
      }
      patch({ busy: false });
      if (!ok) { patch({ notice: { kind: 'error', text: problem ?? 'That did not work. Try again.' } }); return; }
      await run(work);
    },
    cancelPassword() { pending = null; patch({ passwordAsked: false, notice: null }); },
  };
}
