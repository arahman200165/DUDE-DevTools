import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempRoot } from '../backup/backup-fixture.js';
import { AI_PROVIDER_KEYS_PURPOSE, createAiProviderKeys } from './ai-provider-keys.js';
import { createSecretStore } from './secret-store.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function open() {
  const root = tempRoot('ai-keys');
  roots.push(root);
  const secretsDir = path.join(root, 'config', 'secrets');
  mkdirSync(secretsDir, { recursive: true });
  const store = createSecretStore({ secretsDir, platform: 'linux' });
  return { secretsDir, store, keys: createAiProviderKeys(store) };
}

const KEY = 'sk-test-NOT-A-REAL-KEY-1234567890';

describe('the AI provider key adapter (Milestone 1025)', () => {
  it('keeps every provider key in ONE secret purpose as one protected map and deletes the purpose with the last key', () => {
    const { secretsDir, keys, store } = open();
    expect(keys.get('anthropic')).toBeNull();
    expect(keys.has('anthropic')).toBe(false);
    keys.put('anthropic', KEY);
    keys.put('lan-1', `${KEY}-2`);
    expect(keys.get('anthropic')).toBe(KEY);
    expect(keys.has('lan-1')).toBe(true);
    expect(store.status()[AI_PROVIDER_KEYS_PURPOSE].present).toBe(true);
    expect(readdirSync(secretsDir).filter((f) => f.includes('ai.providerKeys'))).toHaveLength(1);
    expect(keys.delete('anthropic')).toBe(true);
    expect(keys.delete('anthropic')).toBe(false);
    expect(keys.delete('lan-1')).toBe(true);
    expect(store.status()[AI_PROVIDER_KEYS_PURPOSE].present).toBe(false);
  });

  it('refuses a short, over-long, control-character or badly named key and keeps the old one', () => {
    const { keys } = open();
    keys.put('p1', KEY);
    for (const bad of ['', 'short', 'new\nline-1234567', 'a'.repeat(513)]) expect(() => keys.put('p1', bad)).toThrow(/not valid/);
    expect(() => keys.put('Bad Id', KEY)).toThrow(/not valid/);
    expect(keys.get('p1')).toBe(KEY);
  });

  it('reports a corrupt map with a value-free error and never stores the key under a readable name', () => {
    const { secretsDir, keys, store } = open();
    store.put(AI_PROVIDER_KEYS_PURPOSE, JSON.stringify({ v: 2, keys: {} }));
    expect(() => keys.get('p1')).toThrow(/unreadable or corrupt/);
    store.delete(AI_PROVIDER_KEYS_PURPOSE);
    keys.put('p1', KEY);
    const files = readdirSync(secretsDir);
    expect(files.join(' ')).not.toContain(KEY);
    expect(readFileSync(path.join(secretsDir, files[0]!)).length).toBeGreaterThan(0);
  });
});
