import { requireNativeModule } from 'expo-modules-core';
import type { HubRequest, HubTransport, UploadSource } from '@dude-devtools/api-client';
import { MobileHubError, type MobileHubTarget, type MobileSigner } from './types';
import { PUBLIC_CA_UNTRUSTED, publicCaDomainOf, publicCaUntrustedMessage } from './trust';
import type { PhoneOwnerNativeResult, PhoneOwnerPort } from '../savesphere/owner/phone-owner';

export type NativeSocketEvent = { readonly id: string; readonly kind: 'open' | 'message' | 'close' | 'failure'; readonly text?: string; readonly code?: number; readonly error?: string };
interface NativeHubModule {
  prepareKey(environmentId: string, installId: string): Promise<string>;
  publicKey(keyRef: string): Promise<string>;
  signEnrollment(keyRef: string, hubInstanceId: string, pairingCode: string, deviceId: string): Promise<string>;
  signChallenge(keyRef: string, hubInstanceId: string, nonce: string, deviceId: string): Promise<string>;
  deleteKey(keyRef: string): Promise<void>;
  randomBytes(length: number): Promise<string>;
  randomBytesSync(length: number): string;
  certificatePin(pem: string): Promise<string>;
  request(origin: string, pins: readonly string[], method: string, path: string, headers: Record<string, string>, body: string | null, publicCaDomain: string | null): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  /** Streams ONE byte range of an app-private file as a raw octet-stream PUT (32-SS3, PD-186): the bridge carries a path, an offset and a length, never bytes. */
  putFileRange(origin: string, pins: readonly string[], path: string, token: string, filePath: string, range: readonly [offset: number, length: number], sha256: string | null, publicCaDomain: string | null): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  sha256Range(filePath: string, offset: number, length: number): Promise<string>;
  /** `dude-uploader/target.json` for the background uploader (no secret in it): written after enrollment and every pin refresh, cleared on disconnect. */
  setCaptureUploadTarget(json: string): Promise<void>;
  clearCaptureUploadTarget(): Promise<void>;
  /**
   * The capture upload job (32-SS3, Milestone 903, PD-186): a native WorkManager job with no JavaScript in it. `scheduleCaptureUpload` starts an immediate run (or nudges the one that is
   * running); `captureUploadStatus` answers `{ scheduled, running, foreground, lastRun }` (closed words and counts only); the foreground drain takes the queue with
   * `beginCaptureForegroundUpload` (false while the job holds it) and gives it back with `endCaptureForegroundUpload`, so the job and the drain are never both uploading.
   */
  scheduleCaptureUpload(): Promise<void>;
  cancelCaptureUpload(): Promise<void>;
  captureUploadStatus(): Promise<unknown>;
  beginCaptureForegroundUpload(): Promise<boolean>;
  endCaptureForegroundUpload(): Promise<void>;
  openSocket(id: string, origin: string, pins: readonly string[], token: string, publicCaDomain: string | null): Promise<void>;
  sendSocket(id: string, text: string): Promise<boolean>;
  closeSocket(id: string): Promise<void>;
  /** The owner sign-in (PD-283): the native side keeps the 30-day secret behind a biometric and answers without it. */
  phoneOwnerStatus(): Promise<Awaited<ReturnType<PhoneOwnerPort['status']>>>;
  phoneOwnerSignIn(origin: string, pins: readonly string[], publicCaDomain: string | null, deviceId: string, deviceToken: string, password: string): Promise<PhoneOwnerNativeResult>;
  phoneOwnerToken(origin: string, pins: readonly string[], publicCaDomain: string | null, deviceId: string, deviceToken: string): Promise<PhoneOwnerNativeResult>;
  phoneOwnerForget(): Promise<void>;
  addListener(name: 'socket', listener: (event: NativeSocketEvent) => void): { remove(): void };
}
// Resolve lazily: importing pure orchestration never requires an Android bridge or silently falls back to fetch.
const native = (): NativeHubModule => requireNativeModule<NativeHubModule>('DudeDevToolsHub');
async function identityCall<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ERR_KEY_UNAVAILABLE') throw new MobileHubError('key-unavailable', 'The Android signing key is unavailable. Review a new pairing to repair this device.');
    throw new MobileHubError('invalid-pairing', 'The native identity proof could not be prepared.');
  }
}
export const androidSigner: MobileSigner = {
  prepareKey: scope => identityCall(() => native().prepareKey(scope.environmentId, scope.installId)),
  publicKey: ref => identityCall(() => native().publicKey(ref)),
  signEnrollment: (ref, hub, code, device) => identityCall(() => native().signEnrollment(ref, hub, code, device)),
  signChallenge: (ref, hub, nonce, device) => identityCall(() => native().signChallenge(ref, hub, nonce, device)),
  deleteKey: ref => identityCall(() => native().deleteKey(ref)),
  randomBytes: length => native().randomBytes(length),
};
export const androidCertificatePin = (pem: string): Promise<string> => native().certificatePin(pem);
/** Public CSPRNG bytes for UUIDv7 ids, never signing material. The native port enforces 1..128 bytes. */
export function androidRandomBytes(length: number): Uint8Array {
  const encoded = native().randomBytesSync(length);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  if (!Number.isInteger(length) || length < 1 || length > 128 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Invalid native randomness.');
  const bytes: number[] = []; let bits = 0; let value = 0;
  for (const char of encoded) {
    value = (value << 6) | alphabet.indexOf(char); bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((value >> bits) & 255); }
  }
  if (bytes.length !== length) throw new Error('Native randomness has an invalid length.');
  return Uint8Array.from(bytes);
}

/**
 * Binary request bodies by design (32-SS3, Milestone 902, PD-186 "Binary transport"). `HubRequest.rawBody` is a `Uint8Array` and bytes never cross the bridge. A file range is an EMPTY
 * `Uint8Array` registered in a `WeakMap`, so the portable `uploadFileResumable` runs UNCHANGED: its `UploadSource.read` returns the registered marker, its `sha256Hex` option is
 * `fileRangeSha256`, and `androidHubTransport` turns the marker into ONE native streaming PUT. A real byte array is still refused, and so is every marker that is not a `PUT` with a
 * `ddt_` device bearer. The native side repeats every check (it canonicalises the path and admits only the capture queue, the document-scan copies of `dude-devtools-scanner` and the cache folder).
 */
interface FileRange { readonly path: string; readonly offset: number; readonly length: number }
const FILE_RANGES = new WeakMap<Uint8Array, FileRange>();
/** The Hub's largest negotiable upload chunk (`UPLOAD_CHUNK_SIZE_MAX`): the most one range may span. */
export const FILE_RANGE_MAX_BYTES = 32 * 1024 * 1024;
const DEVICE_BEARER = /^Bearer (ddt_[A-Za-z0-9_-]{43})$/;
/** A `file://` URI (what `expo-file-system` hands out) or an absolute path, as the plain path the native side canonicalises. Anything that cannot be a private file path throws. */
export function nativeFilePath(pathOrUri: string): string {
  let path = pathOrUri;
  if (path.startsWith('file://')) {
    try { path = decodeURIComponent(path.slice('file://'.length)); } catch { throw new Error('A file range needs a file path.'); }
  }
  if (path.length === 0 || path.length > 4096 || !path.startsWith('/') || path.includes('\0') || path.split('/').includes('..')) throw new Error('A file range needs an absolute file path inside the app.');
  return path;
}
/** An `UploadSource` over one private file: `read` returns a marker, never bytes. */
export function fileRangeSource(pathOrUri: string, size: number): UploadSource {
  const path = nativeFilePath(pathOrUri);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('A file range source needs the file size.');
  return {
    size,
    read: async (offset, length) => {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1 || length > FILE_RANGE_MAX_BYTES || offset + length > size) throw new Error('Invalid file range.');
      const marker = new Uint8Array(0);
      FILE_RANGES.set(marker, { path, offset, length });
      return marker;
    },
  };
}
/** The `sha256Hex` option for `uploadFileResumable` with a [fileRangeSource]: hashes the range natively (streamed), never in JavaScript. */
export async function fileRangeSha256(bytes: Uint8Array): Promise<string> {
  const range = FILE_RANGES.get(bytes);
  if (!range) throw new Error('Only file ranges can be hashed on Android.');
  return native().sha256Range(range.path, range.offset, range.length);
}
/** The SHA-256 (lower-case hex) of a whole private file of at most [FILE_RANGE_MAX_BYTES], natively. A larger file has no whole-file hash here (the per-chunk hashes still protect the upload). */
export async function sha256OfSmallFile(pathOrUri: string, size: number): Promise<string | null> {
  if (size < 1 || size > FILE_RANGE_MAX_BYTES) return null;
  return native().sha256Range(nativeFilePath(pathOrUri), 0, size);
}
/** Writes the file the background uploader reads. `json` is built by `src/savesphere/capture/target-file.ts`, which owns its fields (all public; no secret). */
export const setCaptureUploadTarget = (json: string): Promise<void> => native().setCaptureUploadTarget(json);
export const clearCaptureUploadTarget = (): Promise<void> => native().clearCaptureUploadTarget();
/** The native capture upload job (`src/savesphere/capture/upload-job.ts` owns the rules). Each call throws when the native module is missing; the job wrapper treats that as "no job". */
export const scheduleCaptureUpload = (): Promise<void> => native().scheduleCaptureUpload();
export const cancelCaptureUpload = (): Promise<void> => native().cancelCaptureUpload();
export const captureUploadStatus = (): Promise<unknown> => native().captureUploadStatus();
export const beginCaptureForegroundUpload = (): Promise<boolean> => native().beginCaptureForegroundUpload();
export const endCaptureForegroundUpload = (): Promise<void> => native().endCaptureForegroundUpload();
export const androidPhoneOwner: PhoneOwnerPort = {
  status: () => native().phoneOwnerStatus(),
  signIn: (target, password) => native().phoneOwnerSignIn(target.hubUrl, target.pins, target.publicCaDomain, target.deviceId, target.deviceToken, password),
  exchange: (target) => native().phoneOwnerToken(target.hubUrl, target.pins, target.publicCaDomain, target.deviceId, target.deviceToken),
  forget: () => native().phoneOwnerForget(),
};
export function androidHubTransport(target: MobileHubTarget): HubTransport {
  return { request: async (req: HubRequest) => {
    // The trust is selected from the STORED target here, and a public-CA origin that is not exactly the stored domain is refused before any native call.
    const publicCaDomain = publicCaDomainOf(target);
    try {
      if (req.rawBody !== undefined) {
        const range = FILE_RANGES.get(req.rawBody);
        const token = DEVICE_BEARER.exec(req.headers?.authorization ?? req.headers?.Authorization ?? '')?.[1];
        if (req.method !== 'PUT' || req.body !== undefined || !range || !token) throw new Error('Only file-range PUT bodies with a device bearer cross the mobile Hub bridge.');
        const streamed = await native().putFileRange(target.hubUrl, target.pins, req.path, token, range.path, [range.offset, range.length], req.headers?.['x-chunk-sha256'] ?? null, publicCaDomain);
        return { ...streamed, body: JSON.parse(streamed.body) as unknown };
      }
      const response = await native().request(target.hubUrl, target.pins, req.method, req.path, req.headers ?? {}, req.body === undefined ? null : JSON.stringify(req.body), publicCaDomain);
      return { ...response, body: JSON.parse(response.body) as unknown };
    } catch (error) {
      if (error instanceof Error && error.message.includes('tls-pin-mismatch')) throw new MobileHubError('pin-mismatch', 'The Hub certificate does not match its pinned identity.');
      if (publicCaDomain !== null && error instanceof Error && error.message.includes(PUBLIC_CA_UNTRUSTED)) throw new MobileHubError('tls-untrusted', publicCaUntrustedMessage(publicCaDomain));
      throw new Error(publicCaDomain === null ? 'The pinned Hub request could not be completed.' : 'The Hub request could not be completed.');
    }
  } };
}
export interface MobileRealtimeSocket { send(text: string): Promise<boolean>; close(): Promise<void> }
export interface MobileRealtimePort {
  open(id: string, target: MobileHubTarget, token: string, listener: (event: NativeSocketEvent) => void): Promise<MobileRealtimeSocket>;
}
export const androidRealtime: MobileRealtimePort = {
  open: async (id, target, token, listener) => {
    const publicCaDomain = publicCaDomainOf(target);
    const bridge = native();
    const subscription = bridge.addListener('socket', event => { if (event.id === id) listener(event); });
    try { await bridge.openSocket(id, target.hubUrl, target.pins, token, publicCaDomain); }
    catch (error) { subscription.remove(); throw error; }
    return { send: text => bridge.sendSocket(id, text), close: async () => { subscription.remove(); await bridge.closeSocket(id); } };
  },
};
