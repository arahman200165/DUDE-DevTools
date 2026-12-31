import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { useWorkbench } from '../state/workbench-provider';
import { EyeToggle, useConcealWhenCleared } from '../ui/eye-toggle';
import { Button, Label } from '../ui/primitives';

/**
 * Single-line masked field for secrets: hidden by default, no autofill or suggestions, a show/hide eye and Clear. It is hidden again when cleared.
 * testIDs: `<testID>`, `<testID>-toggle`, `<testID>-clear`. The caller owns the value and the `show` state; this keeps no copy.
 * `compact` is the in-form variant: a plain (non-heading) label and a tighter gap, for a field among several others.
 */
export function SecretField({ label, value, onChangeText, testID, show, onToggleShow, compact = false }: {
  readonly label: string; readonly value: string; readonly onChangeText: (text: string) => void; readonly testID: string;
  readonly show: boolean; readonly onToggleShow: () => void; readonly compact?: boolean;
}) {
  const { theme } = useWorkbench();
  const [focused, setFocused] = useState(false);
  useConcealWhenCleared(value, show, onToggleShow);
  return <View style={{ gap: compact ? theme.metrics.spaceMicro : theme.metrics.spaceNormal }}>
    {compact ? <Label>{label}</Label> : <Label accessibilityRole="header" style={{ fontWeight: '700' }}>{label}</Label>}
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.metrics.spaceMicro }}>
      <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChangeText} secureTextEntry={!show}
        autoCorrect={false} autoCapitalize="none" autoComplete="off" spellCheck={false} importantForAutofill="no" allowFontScaling
        placeholderTextColor={theme.colors.textMuted} selectionColor={theme.colors.accent} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={{
          flex: 1, color: theme.colors.text, backgroundColor: theme.colors.panel, borderColor: focused ? theme.colors.accent : theme.colors.border,
          borderWidth: focused ? theme.metrics.focusWidth : 1, borderRadius: theme.metrics.radius, minHeight: theme.metrics.controlHeight,
          paddingHorizontal: theme.metrics.spaceNormal, fontSize: theme.metrics.textMono, fontFamily: theme.fonts.monoFamily,
        }} />
      <EyeToggle testID={`${testID}-toggle`} label={label} shown={show} onPress={onToggleShow} />
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.metrics.spaceNormal }}>
      <Button testID={`${testID}-clear`} title="Clear" disabled={!value} onPress={() => onChangeText('')} />
    </View>
  </View>;
}
