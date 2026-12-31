import { useEffect, useRef, useState } from 'react';
import { Pressable } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useWorkbench } from '../state/workbench-provider';

/** Runs `conceal` when a revealed value is cleared (by the user, a Clear button or a submit), so the next entry starts masked. */
export function useConcealWhenCleared(value: string | undefined, shown: boolean, conceal: () => void) {
  const previous = useRef(value);
  useEffect(() => {
    if (shown && value === '' && previous.current !== '') conceal();
    previous.current = value;
  }, [value, shown, conceal]);
}

/** Reveal state for one masked field: hidden by default, hidden again when the value is cleared. */
export function useReveal(value: string | undefined) {
  const [shown, setShown] = useState(false);
  const hide = () => setShown(false);
  useConcealWhenCleared(value, shown, hide);
  return { shown, toggle: () => setShown(current => !current), hide };
}

/** The show/hide eye button beside a masked field. The name stays "Show <label>"; the checked state says whether it is shown. */
export function EyeToggle({ label, shown, onPress, testID }: { readonly label: string; readonly shown: boolean; readonly onPress: () => void; readonly testID?: string }) {
  const { theme } = useWorkbench();
  const [focused, setFocused] = useState(false);
  return <Pressable testID={testID} accessibilityRole="togglebutton" accessibilityLabel={`Show ${label}`} accessibilityState={{ checked: shown }} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} style={({ pressed }) => ({
      minHeight: theme.metrics.touchMin, minWidth: theme.metrics.touchMin, alignItems: 'center', justifyContent: 'center', borderRadius: theme.metrics.radius,
      borderWidth: focused ? theme.metrics.focusWidth : 1, borderColor: focused ? theme.colors.accent : theme.colors.border,
      backgroundColor: pressed ? theme.colors.panelElevated : theme.colors.panel,
    })}>
    <Svg width={20} height={20} viewBox="0 0 16 16" fill="none" stroke={theme.colors.textMuted} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M1.25 8S3.75 3.5 8 3.5 14.75 8 14.75 8 12.25 12.5 8 12.5 1.25 8 1.25 8Z" />
      <Circle cx={8} cy={8} r={2} />
      {shown && <Path d="M2.5 13.5l11-11" />}
    </Svg>
  </Pressable>;
}
