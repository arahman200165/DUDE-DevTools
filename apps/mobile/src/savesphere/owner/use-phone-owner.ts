import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useWorkbench } from '../../state/workbench-provider';
import type { PhoneOwnerController, PhoneOwnerView } from './phone-owner';

const NO_SUBSCRIBE = (): (() => void) => () => undefined;

/** The owner sign-in controller and its view (null without a SaveSphere runtime). */
export function usePhoneOwner(): { readonly owner: PhoneOwnerController | null; readonly view: PhoneOwnerView | null } {
  const owner = useWorkbench().saveSphere?.owner ?? null;
  const view = useSyncExternalStore(owner === null ? NO_SUBSCRIBE : owner.subscribe, () => owner?.view() ?? null);
  return { owner, view };
}

/** Mounted once at the app root: the owner token does not survive the app leaving the foreground (PD-283). */
export function usePhoneOwnerLifecycle(): void {
  const owner = useWorkbench().saveSphere?.owner ?? null;
  useEffect(() => {
    if (owner === null) return undefined;
    const subscription = AppState.addEventListener('change', (next) => { if (next === 'background') owner.drop(); });
    return () => { subscription.remove(); };
  }, [owner]);
}
