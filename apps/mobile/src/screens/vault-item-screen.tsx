import { useEffect } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useVault } from '../savesphere/vault/use-vault';
import { useWorkbench } from '../state/workbench-provider';
import { ActionButton, Button, Label, Screen, Section } from '../ui/primitives';
import { VaultFieldRow, VaultStatusLine } from '../ui/savesphere-parts';
import { VaultFilesSection } from '../ui/savesphere-vault-files';

/**
 * One vault item (Milestone 884). Secrets (a password, an ID number) are bullets until Reveal, then hide again after 30 seconds; Copy asks the Hub for that one field and the
 * clipboard is cleared after 30 seconds if it still holds it. `?revision=N` shows an earlier stored state read-only. Leaving the unlocked state sends the screen back to the Vault.
 */
export function VaultItemScreen() {
  const { id, revision } = useLocalSearchParams<{ id: string; revision?: string }>();
  const { theme } = useWorkbench();
  const router = useRouter();
  const { vault, view } = useVault();
  const unlocked = view?.state === 'unlocked';
  const wanted = revision === undefined ? null : Number(revision);
  const item = view?.item ?? null;

  useEffect(() => {
    if (!unlocked || vault === null || !id) return;
    if (wanted !== null && Number.isInteger(wanted)) { if (item?.id !== id || item.viewingRevision !== wanted) void vault.openRevision(id, wanted); }
    else if (item?.id !== id || item.viewingRevision !== null) void vault.openItem(id);
  }, [vault, unlocked, id, wanted, item?.id, item?.viewingRevision]);
  useEffect(() => { if (view !== null && !unlocked) router.dismissTo('/vault'); }, [view, unlocked, router]);

  if (vault === null || view === null || !unlocked) return <Screen><Label muted>The vault is locked.</Label></Screen>;
  if (item === null || item.id !== id) return <Screen><VaultStatusLine notice={view.notice} announcement={view.announcement} /><Label muted accessibilityLiveRegion="polite">Opening…</Label></Screen>;
  const editable = vault.startEdit() !== null;
  return <Screen>
    <Section title={item.title}>
      <Label muted>{item.typeLabel}{item.trashed ? ' · In trash' : ''} · version {item.revision}</Label>
      {item.viewingRevision !== null && <>
        <Label accessibilityRole="alert" style={{ color: theme.status.warning }}>Viewing version {item.viewingRevision}, read-only.</Label>
        <Button title="Back to the current version" onPress={() => router.replace(`/vault/item/${encodeURIComponent(item.id)}`)} />
      </>}
      <VaultStatusLine notice={view.notice} announcement={view.announcement} />
    </Section>
    <Section title="Details">
      {item.fields.map(field => <VaultFieldRow key={field.name} field={field} onReveal={() => { vault.reveal(field.name); }} onHide={() => vault.hide(field.name)} onCopy={() => { void vault.copy(field.name); }} />)}
    </Section>
    {item.viewingRevision === null && <VaultFilesSection vault={vault} view={view} itemId={item.id} trashed={item.trashed} />}
    <View style={{ gap: theme.metrics.spaceNormal }}>
      {editable && <Button testID="vault-edit" title="Edit" onPress={() => router.push({ pathname: '/vault/edit', params: { id: item.id } })} />}
      {item.viewingRevision === null && <Button testID="vault-history" title="History" onPress={() => router.push(`/vault/history/${encodeURIComponent(item.id)}`)} />}
      {item.viewingRevision === null && (item.trashed
        ? <ActionButton title="Restore from trash" onPress={async () => { const result = await vault.restore(item.id); if (result.ok) router.back(); return result.ok ? { ok: true, value: undefined } : { ok: false, reason: result.message }; }} />
        : <ActionButton title="Move to trash" onPress={async () => { const result = await vault.trash(item.id); if (result.ok) router.back(); return result.ok ? { ok: true, value: undefined } : { ok: false, reason: result.message }; }} />)}
      <Button testID="vault-lock-item" title="Lock on this phone" onPress={() => { void vault.lock(); }} />
    </View>
  </Screen>;
}
