import { VaultFileError, type VaultDeviceFiles, type VaultSaveTarget } from './files';

/**
 * The Storage Access Framework behind `VaultDeviceFiles` (Milestone 1088). No permission. The picker is asked for the document itself (`copyToCacheDirectory: false`), so no plaintext copy
 * is made in the app; a save creates a document in the picked folder (Android's provider renames on a clash) and removes it again on any failure. The only file module of the vault: it
 * writes nowhere but into that new document. The native modules load lazily.
 */
const UNREADABLE = 'That file could not be read from where it is stored. Save it to the phone first and try again.';
const UNWRITABLE = 'The file could not be saved to that folder.';
/** One plain file name: no path, no control or reserved characters, not hidden. The extension is kept as it is. */
export const safeVaultFileName = (name: string): string =>
  (name.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().replace(/^\.+/, '').replace(/[. ]+$/, '').slice(-200) || 'vault-file';
const cancelled = (error: unknown): boolean => /cancel/i.test(String((error as { code?: unknown } | null)?.code ?? '') + String((error as { message?: unknown } | null)?.message ?? ''));

export const expoVaultFiles: VaultDeviceFiles = {
  async pick() {
    const [picker, system] = await Promise.all([import('expo-document-picker'), import('expo-file-system')]);
    const result = await picker.getDocumentAsync({ type: '*/*', multiple: false, copyToCacheDirectory: false });
    const asset = result.canceled ? undefined : result.assets[0];
    if (asset === undefined) return null;
    try {
      const source = new system.File(asset.uri);
      const size = asset.size ?? source.size;
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new VaultFileError(UNREADABLE);
      const handle = source.open(system.FileMode.ReadOnly);
      return {
        name: asset.name, type: asset.mimeType ?? '', size,
        read(length) {
          let bytes: Uint8Array;
          try { bytes = length === 0 ? new Uint8Array(0) : handle.readBytes(length); } catch { throw new VaultFileError(UNREADABLE); }
          if (bytes.length !== length) throw new VaultFileError(UNREADABLE);
          return bytes;
        },
        close() { try { handle.close(); } catch { /* already closed */ } },
      };
    } catch (error) {
      throw error instanceof VaultFileError ? error : new VaultFileError(UNREADABLE);
    }
  },

  async pickFolder() {
    const system = await import('expo-file-system');
    let directory: import('expo-file-system').Directory;
    try { directory = await system.Directory.pickDirectoryAsync(); } catch (error) {
      if (cancelled(error)) return null;
      throw error;
    }
    return {
      create(name): VaultSaveTarget {
        let file: import('expo-file-system').File;
        let handle: import('expo-file-system').FileHandle;
        try {
          // `octet-stream` keeps the name as it is: the provider adds no extension and the file is saved, never opened.
          file = directory.createFile(safeVaultFileName(name), 'application/octet-stream');
        } catch { throw new VaultFileError(UNWRITABLE); }
        // Only an empty, just-created document may be written to or removed.
        if ((file.size ?? 0) > 0) throw new VaultFileError(UNWRITABLE);
        const discard = (): boolean => {
          try { handle?.close(); } catch { /* already closed */ }
          try { file.delete(); return true; } catch { return false; }
        };
        try { handle = file.open(system.FileMode.WriteOnly); } catch { discard(); throw new VaultFileError(UNWRITABLE); }
        return {
          name: file.name || name,
          write(chunk) { try { handle.writeBytes(chunk); } catch { throw new VaultFileError(UNWRITABLE); } },
          done() { try { handle.close(); } catch { throw new VaultFileError(UNWRITABLE); } },
          discard,
        };
      },
    };
  },
};
