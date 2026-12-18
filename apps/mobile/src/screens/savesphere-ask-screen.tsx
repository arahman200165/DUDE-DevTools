import { useState } from 'react';
import { Linking } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { handOff, parseAskItemParam, resolveAsk } from '../savesphere/ask-ui/ask-model';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';

/**
 * Ask on Android (32-SS5, Milestone 1042, PD-258). The Copilot runs on the Hub and answers in the Hub's web interface, which this app does not host and cannot sign in to (see `ask-model.ts`): this screen
 * says so and, for a Hub with a public certificate, opens it in the browser. It calls no Hub route, holds no question and shows nothing from the vault.
 */
export function SaveSphereAskScreen() {
  const { snapshot } = useWorkbench();
  const params = useLocalSearchParams<{ item?: string }>();
  const itemId = parseAskItemParam(params.item);
  const plan = resolveAsk(snapshot.connection, itemId);
  const [message, setMessage] = useState<string | null>(null);
  const open = async (url: string) => { setMessage((await handOff(plan, url, (target) => Linking.openURL(target))).message); };
  return <Screen>
    <Section title={plan.title}>
      <Label testID="ask-status">{plan.body}</Label>
      {plan.kind === 'browser' && <>
        {plan.itemAskUrl !== null && <Button testID="ask-open-item" title="Ask about this item in your Hub" hint={`Opens ${plan.domain} in your browser`} onPress={() => { void open(plan.itemAskUrl!); }} />}
        {plan.itemUrl !== null && <Button testID="ask-open-summary" title="Summary and related items in your Hub" hint={`Opens ${plan.domain} in your browser`} onPress={() => { void open(plan.itemUrl!); }} />}
        <Button testID="ask-open" title={plan.itemAskUrl !== null ? 'Ask about all your notes in your Hub' : 'Open Ask in your Hub'} hint={`Opens ${plan.domain} in your browser`} onPress={() => { void open(plan.askUrl); }} />
        <Label muted>Opens {plan.domain} in your browser. Only the address is used; no note text, title or question leaves this app.</Label>
      </>}
      {message !== null && <Label accessibilityRole="alert" testID="ask-open-failed">{message}</Label>}
    </Section>
  </Screen>;
}
