/** A separate renderer keeps its sample identity in the outer URL across all router navigations. */
export const SAMPLE_SESSION_PARAM = 'dude-sample';
export const SAMPLE_LAUNCH_FRAGMENT = '#sample-launch=';

export function isSampleRenderer(): boolean {
  return typeof location !== 'undefined' && new URL(location.href).searchParams.has(SAMPLE_SESSION_PARAM);
}

export function isHubSampleRenderer(): boolean {
  return isSampleRenderer() && ['127.0.0.1', '[::1]'].includes(location.hostname)
    && new URL(location.href).searchParams.get('dude-sample-mode') === 'hub';
}

export function sampleSessionId(url: string = typeof location === 'undefined' ? '' : location.href): string | null {
  if (!url) return null;
  const id = new URL(url).searchParams.get(SAMPLE_SESSION_PARAM);
  return id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? id : null;
}
