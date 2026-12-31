import type { HubBackupS3Destination } from '../../../config/hub-config.js';
import { parseS3Endpoint, parseS3Prefix } from '../../../config/hub-config.js';

/** Where a bucket repository is: the non-secret half of an S3 destination. */
export type S3Location = Pick<HubBackupS3Destination, 'endpoint' | 'region' | 'bucket' | 'prefix' | 'forcePathStyle' | 'allowPrivateNetwork'>;

/** Validates the location fields the CLI or the admin pipe sends; a string is the sentence that refuses them. */
export function parseS3Location(input: Record<string, unknown>): S3Location | string {
  for (const name of ['forcePathStyle', 'allowPrivateNetwork']) {
    if (input[name] !== undefined && typeof input[name] !== 'boolean') return `${name} must be true or false.`;
  }
  const forcePathStyle = input['forcePathStyle'] as boolean | undefined;
  const allowPrivateNetwork = input['allowPrivateNetwork'] === true;
  const endpoint = parseS3Endpoint(input['endpoint'], allowPrivateNetwork);
  if ('error' in endpoint) return `endpoint ${endpoint.error}.`;
  const region = input['region'];
  if (typeof region !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(region)) return 'region must be 1 to 32 lower-case letters, digits or hyphens.';
  const bucket = input['bucket'];
  if (typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return 'bucket must be 3 to 63 lower-case letters, digits, dots or hyphens.';
  const prefix = parseS3Prefix(input['prefix']);
  if ('error' in prefix) return `prefix ${prefix.error}.`;
  return {
    endpoint: endpoint.origin, region, bucket,
    ...(prefix.prefix !== undefined ? { prefix: prefix.prefix } : {}), ...(forcePathStyle !== undefined ? { forcePathStyle } : {}), ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
  };
}
