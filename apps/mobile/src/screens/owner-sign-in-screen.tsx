import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { usePhoneOwner } from '../savesphere/owner/use-phone-owner';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label, Screen, Section } from '../ui/primitives';

/**
 * Settings > Owner sign-in (32-SS6, Milestone 1082, PD-283). The password is typed here, on a screen the owner opened from Settings (no link or notification leads here), sent once, and the
 * field is cleared before the call. It is never stored or logged.
 */
export function OwnerSignInScreen() {
  const { theme } = useWorkbench();
  const { owner, view } = usePhoneOwner();
  const [password, setPassword] = useState('');
  useEffect(() => { void owner?.refresh(); }, [owner]);
  useEffect(() => () => { setPassword(''); }, []);

  if (owner === null || view === null || view.state === 'unavailable') return <Screen><Label muted>Owner sign-in is not available in this build.</Label></Screen>;
  const submit = async () => {
    if (view.busy || password === '') return;
    const typed = password;
    setPassword('');
    await (view.state === 'signed-in' ? owner.stepUp(typed) : owner.signIn(typed));
  };
  const headline = view.state === 'signed-in' ? 'Signed in as the Hub owner.' : view.state === 'stored' ? 'This phone can sign in with your biometrics.' : 'Not signed in.';
  return <Screen>
    <Section title="Owner sign-in">
      <Label testID="owner-sign-in-state" accessibilityLiveRegion="polite" style={{ fontWeight: '700' }}>{headline}</Label>
      <Label muted>Signing in lets this phone manage sharing and comments, change notification settings and use the Copilot and summaries. It does not unlock the vault. You can end it here, or under Devices on your Hub.</Label>
      {view.credentialExpiresAt !== null && <Label muted>Your password is asked again after {view.credentialExpiresAt.slice(0, 10)}.</Label>}
      {view.message !== null && <Label accessibilityRole="alert" testID="owner-sign-in-message">{view.message}</Label>}
      {view.state === 'stored' && <Button testID="owner-sign-in-biometric" title={view.busy ? 'Signing in…' : 'Sign in with biometrics'} selected disabled={view.busy} onPress={() => { void owner.unlock(); }} />}
    </Section>
    <Section title={view.state === 'signed-in' ? 'Confirm your password' : 'Sign in with your password'}>
      <View accessible accessibilityRole="alert" style={{ borderWidth: 1, borderColor: theme.status.warning, borderRadius: theme.metrics.radius, padding: theme.metrics.spaceNormal }}>
        <Label style={{ fontWeight: '700' }}>Only enter your password here if you opened this screen yourself in DUDE-DevTools.</Label>
      </View>
      {view.state === 'signed-in' && <Label muted>{view.steppedUpUntil === null ? 'Sharing something or giving anyone more access needs your password from the last 5 minutes.' : 'Password confirmed: you can share and give access for a few minutes.'}</Label>}
      <Field label="Hub password" testID="owner-sign-in-password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" spellCheck={false} contextMenuHidden editable={!view.busy} onSubmitEditing={() => { void submit(); }} returnKeyType="go" />
      <Button testID="owner-sign-in-submit" title={view.busy ? 'Checking…' : view.state === 'signed-in' ? 'Confirm password' : 'Sign in'} disabled={view.busy || password === ''} onPress={() => { void submit(); }} />
    </Section>
    {view.state !== 'signed-out' && <Section title="End the sign-in"><Button testID="owner-sign-out" title="Sign out on this phone" disabled={view.busy} onPress={() => { void owner.signOut(); }} /></Section>}
  </Screen>;
}
