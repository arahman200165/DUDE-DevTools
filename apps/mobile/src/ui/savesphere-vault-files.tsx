import { useEffect } from 'react';
import { View } from 'react-native';
import type { VaultController } from '../savesphere/vault/controller';
import type { VaultView } from '../savesphere/vault/model';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Section } from './primitives';

/**
 * The files of an open vault item (Milestone 1088): list, add, save and delete (preview, then confirm). Inline only, no dialog, so FLAG_SECURE of the screen's gate covers every name.
 * Leaving the screen drops the names and stops a transfer.
 */
export function VaultFilesSection({ vault, view, itemId, trashed }: { readonly vault: VaultController; readonly view: VaultView; readonly itemId: string; readonly trashed: boolean }) {
  const { theme } = useWorkbench();
  const files = view.files;
  const current = files.itemId === itemId;

  useEffect(() => { if (!current) void vault.loadFiles(itemId); }, [vault, itemId, current]);
  useEffect(() => () => { vault.closeFiles(); }, [vault]);

  const { progress, pendingDelete, busy } = files;
  return <Section title="Files">
    <Label muted>Files are encrypted in the vault. Saving one writes a plain, unencrypted copy into the folder you pick.</Label>
    {files.problem !== null && <Label testID="vault-files-problem" accessibilityRole="alert" style={{ color: theme.status.error }}>! {files.problem}</Label>}
    <Label muted accessibilityLiveRegion="polite">{progress === null ? files.message ?? '' : `${progress.kind === 'upload' ? 'Adding' : 'Saving'} ${progress.name}: ${progress.total === 0 ? 100 : Math.floor((progress.done / progress.total) * 100)}%`}</Label>
    {!current || files.rows === null
      ? (current && !busy ? <Button title="Load the files again" onPress={() => { void vault.loadFiles(itemId); }} /> : <Label muted>Loading the files…</Label>)
      : files.rows.length === 0 ? <Label muted>No files.</Label>
        : files.rows.map(file => <View key={file.id} style={{ gap: theme.metrics.spaceMicro }}>
          <Label>{file.name} · {file.sizeLabel}</Label>
          {pendingDelete?.fileId === file.id
            ? <>
              <Label accessibilityRole="alert" style={{ color: theme.status.warning }}>Deleting removes this file from the item permanently. It cannot be undone. Older Hub backups keep their encrypted copy until they expire.</Label>
              <Button testID="vault-file-delete-confirm" title="Delete permanently" accessibilityLabel={`Delete ${file.name} permanently`} disabled={busy} onPress={() => { void vault.confirmFileDelete(); }} />
              <Button title="Keep the file" disabled={busy} onPress={() => vault.cancelFileDelete()} />
            </>
            : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.metrics.spaceNormal }}>
              <Button testID="vault-file-save" title="Save to a folder" accessibilityLabel={`Save ${file.name} to a folder`} disabled={busy} onPress={() => { void vault.saveFile(file.id); }} />
              <Button testID="vault-file-delete" title="Delete…" accessibilityLabel={`Delete ${file.name}`} disabled={busy} onPress={() => { void vault.previewFileDelete(file.id); }} />
            </View>}
        </View>)}
    {!trashed && current && files.rows !== null && <Button testID="vault-file-add" title="Add a file" disabled={busy} onPress={() => { void vault.addFile(); }} />}
  </Section>;
}
