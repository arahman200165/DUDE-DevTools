import { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';
import { errorText } from '../savesphere/structure-ui/errors';
import { useWorkbench } from '../state/workbench-provider';
import { Label } from './primitives';

/** Shared pieces of the Android structure screens (32-SS5, Milestone 1021). A state is a WORD first; colour is never the only cue. */

/** The one status line of a structure screen: an error is an alert with a leading mark, anything else a polite live announcement. */
export function StatusLine({ error, message }: { readonly error?: string | null; readonly message?: string | null }) {
  const { theme } = useWorkbench();
  if (error) return <Label accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ color: theme.status.error }}>! {error}</Label>;
  return <Label muted accessibilityLiveRegion="polite">{message ?? ''}</Label>;
}

/** Runs async actions one at a time and keeps the last refusal as a fixed sentence. */
export function useAction(): { readonly busy: boolean; readonly error: string | null; readonly clear: () => void; readonly run: <T>(work: () => Promise<T>) => Promise<T | undefined> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true; setBusy(true); setError(null);
    try { return await work(); } catch (issue) { setError(errorText(issue)); return undefined; } finally { running.current = false; setBusy(false); }
  }, []);
  return { busy, error, clear: () => setError(null), run };
}

export function Row({ children }: { readonly children: React.ReactNode }) {
  const { theme } = useWorkbench();
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.metrics.spaceNormal, alignItems: 'center' }}>{children}</View>;
}
