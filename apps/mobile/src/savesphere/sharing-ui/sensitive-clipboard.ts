import { requireOptionalNativeModule } from 'expo-modules-core';

interface NativeSensitiveClipboard {
  copySensitive(text: string): Promise<boolean>;
}

/**
 * Copies a one-time invite or public link marked sensitive (`dude-devtools-secure-screen`, 32-SS6, Milestone 1085; `expo-clipboard` cannot set the mark). Rejects where it could not be copied, never
 * falling back to an unmarked copy.
 */
export async function copySensitiveText(text: string): Promise<void> {
  const native = requireOptionalNativeModule<NativeSensitiveClipboard>('DudeDevToolsSecureScreen');
  if (native === null || !await native.copySensitive(text)) throw new Error('The clipboard is not available.');
}
