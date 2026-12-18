import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { createSecureScreenSession, type SecureScreenPort, type SecureScreenStatus } from './secure-screen';
import { nativeSecureScreen } from './secure-screen-native';

let counter = 0;

/**
 * Keeps `FLAG_SECURE` on the window while this screen is focused (acquired on focus, released a moment after blur or unmount) and reports whether it is confirmed. Every call site is one OWNER, so a vault
 * screen pushed above another does not clear the one below it. It confirms again whenever the app returns to the foreground. `port` is for tests; production uses the native module.
 */
export function useSecureScreen(port: SecureScreenPort | null = nativeSecureScreen()): SecureScreenStatus {
  const [status, setStatus] = useState<SecureScreenStatus>('securing');
  const owner = useRef(`screen:${++counter}`);
  const session = useMemo(() => createSecureScreenSession(port, owner.current, setStatus), [port]);
  useFocusEffect(useCallback(() => { session.start(); return () => { session.stop(); }; }, [session]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => { if (next === 'active') session.refresh(); });
    return () => { subscription.remove(); };
  }, [session]);
  return status;
}
