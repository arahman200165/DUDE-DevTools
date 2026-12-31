/**
 * What the vault controller needs from the phone to move files (Milestone 1088), without any platform import. Decrypted bytes pass through memory only: an upload is read straight from
 * the picked document (no cache copy), and a download is written into a NEW document in a folder the owner picks, so nothing existing is ever written over.
 */

/** A local file problem, with a fixed sentence for the screen. */
export class VaultFileError extends Error {}

export interface VaultPickedFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  /** The next `length` bytes, in order. */
  read(length: number): Uint8Array;
  close(): void;
}

export interface VaultSaveTarget {
  /** The name the new document got. */
  readonly name: string;
  write(chunk: Uint8Array): void;
  done(): void;
  /** Removes the new document; false when it could not be removed. */
  discard(): boolean;
}

export interface VaultDeviceFiles {
  /** Null when the owner cancelled. */
  pick(): Promise<VaultPickedFile | null>;
  /** Null when the owner cancelled. */
  pickFolder(): Promise<{ create(name: string): VaultSaveTarget } | null>;
}
