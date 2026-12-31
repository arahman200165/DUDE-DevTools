import { useState } from 'react';
import { Linking } from 'react-native';
import { handOff, type AskConnection } from '../savesphere/ask-ui/ask-model';
import { TRANSFER_OPEN_LABEL, TRANSFER_TEXT, TRANSFER_TITLE, transferView } from '../savesphere/transfer-ui/transfer-model';
import { Button, Label, Section } from './primitives';

export function SaveSphereTransferSection({ connection }: { readonly connection: AskConnection }) {
  const [message, setMessage] = useState<string | null>(null);
  const view = transferView(connection);
  const open = async (url: string) => { setMessage((await handOff(view.plan, url, (target) => Linking.openURL(target))).message); };
  return <Section title={TRANSFER_TITLE}>
    <Label>{TRANSFER_TEXT}</Label>
    <Label muted>{view.note}</Label>
    {view.url !== null && <Button title={TRANSFER_OPEN_LABEL} onPress={() => { void open(view.url!); }} />}
    {message !== null && <Label accessibilityRole="alert">{message}</Label>}
  </Section>;
}
