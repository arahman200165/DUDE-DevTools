import type { SaveSphereVaultFile } from '@dude-devtools/contracts/hub';
import type { Bearer, HubClient } from './client.js';

/** Adds a file to a vault item (Milestone 1088): announce, send chunk by chunk, complete. `slice` answers the plaintext bytes from `start` to `end`; only one chunk is held at a time. */
export async function uploadVaultFile(
  client: HubClient, auth: Bearer, itemId: string,
  file: { name: string; type: string; size: number; slice: (start: number, end: number) => Promise<Uint8Array> },
  onProgress?: (sent: number, total: number) => void,
): Promise<SaveSphereVaultFile> {
  const begun = await client.saveSphereVaultBeginFile(auth, itemId, { name: file.name, type: file.type, size: file.size });
  for (let index = 0; index < begun.chunkCount; index += 1) {
    const start = index * begun.chunkBytes;
    const end = Math.min(file.size, start + begun.chunkBytes);
    await client.saveSphereVaultPutFileChunk(auth, itemId, begun.fileId, index, await file.slice(start, end));
    onProgress?.(end, file.size);
  }
  return client.saveSphereVaultCompleteFile(auth, itemId, begun.fileId);
}

/** Hands every chunk of a listed file to `write` in order; throws when the bytes do not add up to the file's size. */
export async function downloadVaultFile(
  client: HubClient, auth: Bearer, itemId: string, file: Pick<SaveSphereVaultFile, 'id' | 'size' | 'chunkCount'>,
  write: (chunk: Uint8Array) => void | Promise<void>,
): Promise<void> {
  let received = 0;
  for (let index = 0; index < file.chunkCount; index += 1) {
    const chunk = await client.saveSphereVaultGetFileChunk(auth, itemId, file.id, index);
    received += chunk.length;
    await write(chunk);
  }
  if (received !== file.size) throw new Error('The file arrived incomplete.');
}
