export function sampleReferenceDate(now = new window.Date()): string {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

export function randomSampleSeed(): number {
  return window.crypto.getRandomValues(new Uint32Array(1))[0];
}
