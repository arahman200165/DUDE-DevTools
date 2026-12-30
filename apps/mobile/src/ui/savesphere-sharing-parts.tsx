import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';
import type { MarkChip } from '../savesphere/sharing-ui/marks-model';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label } from './primitives';
import { Row } from './structure-parts';

/** Shared pieces of the Android sharing screens (32-SS6, Milestone 1083). A state is a WORD first; colour is never the only cue. */

export function useController<S>(controller: { state(): S; subscribe(listener: () => void): () => void }): S {
  return useSyncExternalStore(controller.subscribe, controller.state);
}

export function useBoxStyle() {
  const { theme } = useWorkbench();
  return { gap: theme.metrics.spaceNormal, padding: theme.metrics.spaceNormal, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.metrics.radius } as const;
}

export function Warning({ children, testID }: { readonly children: React.ReactNode; readonly testID?: string }) {
  const { theme } = useWorkbench();
  return <View testID={testID} accessible accessibilityRole="alert" style={{ borderWidth: 1, borderColor: theme.status.warning, borderRadius: theme.metrics.radius, padding: theme.metrics.spaceNormal }}>
    <Label>! {children}</Label>
  </View>;
}

/** A checkbox or radio row: the state is in the role and in the mark, not in colour. */
export function Choice({ label, checked, onPress, radio, disabled, testID }: {
  readonly label: string; readonly checked: boolean; readonly onPress: () => void; readonly radio?: boolean; readonly disabled?: boolean; readonly testID?: string;
}) {
  const { theme } = useWorkbench();
  const [focused, setFocused] = useState(false);
  return <Pressable testID={testID} accessibilityRole={radio ? 'radio' : 'checkbox'} accessibilityLabel={label} accessibilityState={{ checked, disabled: !!disabled }} disabled={disabled} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={{ minHeight: theme.metrics.touchMin, flexDirection: 'row', alignItems: 'center', gap: theme.metrics.spaceNormal, borderWidth: focused ? theme.metrics.focusWidth : 0, borderColor: theme.colors.accent, borderRadius: theme.metrics.radius }}>
    <Label mono>{radio ? (checked ? '(•)' : '( )') : checked ? '[x]' : '[ ]'}</Label>
    <Label style={{ flex: 1 }}>{label}</Label>
  </Pressable>;
}

/** A change that ends access is two presses; Cancel is the first of the two buttons offered. It is inline, never a dialog window (a Modal would not be screenshot-protected). */
export function Confirm({ label, question, describe, disabled, onConfirm, testID }: {
  readonly label: string; readonly question: string; readonly describe?: string; readonly disabled?: boolean; readonly onConfirm: () => void; readonly testID?: string;
}) {
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (disabled) setAsking(false); }, [disabled]);
  if (!asking) return <Button testID={testID} title={label} accessibilityLabel={describe ?? label} disabled={disabled} onPress={() => setAsking(true)} />;
  return <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
    <Label>{question}</Label>
    <Row>
      <Button title="Cancel" onPress={() => setAsking(false)} />
      <Button testID={testID === undefined ? undefined : `${testID}-confirm`} title={label} accessibilityLabel={`Confirm: ${describe ?? label}`} disabled={disabled} onPress={() => { setAsking(false); onConfirm(); }} />
    </Row>
  </View>;
}

export function MarkChips({ chips }: { readonly chips: readonly MarkChip[] }) {
  const { theme } = useWorkbench();
  if (chips.length === 0) return null;
  return <Row>{chips.map(chip => <View key={chip.id} accessible accessibilityLabel={`${chip.label}. ${chip.hint}`} style={{ borderWidth: 1, borderColor: chip.id === 'link' ? theme.status.warning : theme.colors.border, borderRadius: theme.metrics.radius, paddingHorizontal: theme.metrics.spaceNormal, paddingVertical: theme.metrics.spaceMicro }}>
    <Label style={{ fontSize: theme.metrics.textUiSm }}>{chip.label}</Label>
  </View>)}</Row>;
}

/**
 * The password step (PD-279, PD-283): creating an invite or a public link needs the password from the last 5 minutes. It is asked only on a screen the owner opened inside the app, sent once, never stored, and
 * the field is cleared before the call.
 */
export function PasswordPrompt({ busy, onSubmit, onCancel }: { readonly busy: boolean; readonly onSubmit: (password: string) => void; readonly onCancel: () => void }) {
  const box = useBoxStyle();
  const [password, setPassword] = useState('');
  useEffect(() => () => { setPassword(''); }, []);
  const submit = () => {
    if (busy || password === '') return;
    const typed = password;
    setPassword('');
    onSubmit(typed);
  };
  return <View style={box} testID="sharing-password-prompt">
    <Label accessibilityRole="header" style={{ fontWeight: '700' }}>Confirm your password</Label>
    <Warning>Only enter your password here if you opened this screen yourself in DUDE-DevTools.</Warning>
    <Field label="Hub password" testID="sharing-password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" spellCheck={false} contextMenuHidden editable={!busy} onSubmitEditing={submit} returnKeyType="go" />
    <Row>
      <Button title="Cancel" accessibilityLabel="Cancel the password step" onPress={onCancel} />
      <Button testID="sharing-password-submit" title={busy ? 'Checking…' : 'Confirm'} disabled={busy || password === ''} onPress={submit} />
    </Row>
  </View>;
}
