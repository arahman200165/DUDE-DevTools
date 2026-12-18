import { useRef, type PropsWithChildren } from 'react';
import { View } from 'react-native';
import { secureGateView, SECURE_SCREEN_FAILED_TEXT, SECURE_SCREEN_FAILED_TITLE } from '../savesphere/vault/secure-screen';
import { useSecureScreen } from '../savesphere/vault/use-secure-screen';
import { Label, Screen, Section } from './primitives';

/**
 * Wraps a vault screen (32-SS5, Milestone 1042, PD-261): the window is `FLAG_SECURE` while the screen is focused and the content is rendered ONLY once the native module has confirmed it (fail closed).
 * A screen that had been secure and is being re-confirmed (it came back into focus) stays mounted but hidden; one that failed shows the warning and mounts none of its content, so nothing is fetched or drawn.
 */
export function SecureScreenGate({ children }: PropsWithChildren) {
  const status = useSecureScreen();
  const wasSecure = useRef(false);
  if (status === 'secure') wasSecure.current = true;
  const view = secureGateView(status, wasSecure.current);
  if (view === 'content') return <>{children}</>;
  if (view === 'hidden') return <View style={{ flex: 1 }}><View style={{ display: 'none' }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>{children}</View></View>;
  if (view === 'warning') return <Screen><Section title={SECURE_SCREEN_FAILED_TITLE}><Label accessibilityRole="alert" testID="secure-screen-failed">{SECURE_SCREEN_FAILED_TEXT}</Label></Section></Screen>;
  return <Screen><Label muted accessibilityLiveRegion="polite" testID="secure-screen-securing">Securing the screen…</Label></Screen>;
}
