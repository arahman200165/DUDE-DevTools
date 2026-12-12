import { describe, expect, it } from 'vitest';
import { parsePushPayload } from './mirror-validation';
import { ITEM1, createEngineKit, createIncomingKit, payload, sha } from './mirror-test-kit';

/** A canvas item in the mirror (32-SS4, Milestone 990, PD-233): `<title> [<id>].canvas.svg` and `.canvas.json`, read-only toward the document. */
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"></svg>\n';
const JSON_TEXT = '{\n  "format": "dude-savesphere-canvas-mirror"\n}\n';
const canvas = (over: Record<string, unknown> = {}) => payload({ type: 'canvas', title: 'Board', body: '', tags: [], canvas: { svg: SVG, json: JSON_TEXT }, ...over });
const canvasFiles = (kit: ReturnType<typeof createEngineKit>): string[] => kit.mem.files().filter((f) => /\.canvas\.(svg|json)$/.test(f));

describe('mirror engine: canvas items', () => {
  it('writes the SVG and the JSON sidecar with the same stem, journals the SVG and writes no Markdown', async () => {
    const kit = createEngineKit();
    expect(await kit.engine.push(kit.grant, canvas())).toMatchObject({ outcome: 'written' });
    const files = canvasFiles(kit);
    expect(files).toHaveLength(2);
    const svg = files.find((f) => f.endsWith('.canvas.svg'))!;
    const json = files.find((f) => f.endsWith('.canvas.json'))!;
    expect(svg).toMatch(/^Work\/Board \[[0-9a-f]{8}\]\.canvas\.svg$/);
    expect(json).toBe(svg.replace(/\.svg$/, '.json'));
    expect(kit.mem.text(svg)).toBe(SVG);
    expect(kit.mem.text(json)).toBe(JSON_TEXT);
    expect(kit.mem.files().some((f) => f.endsWith('.md'))).toBe(false);
    expect(kit.journal.row(kit.grant.id, ITEM1)).toMatchObject({ path: svg, state: 'written', textHash: sha(SVG) });
  });

  it('leaves identical files alone on the next push (change detection) and rewrites only what changed', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, canvas());
    const before = kit.mem.calls.length;
    expect(await kit.engine.push(kit.grant, canvas())).toEqual({ outcome: 'unchanged' });
    expect(kit.mem.calls.slice(before).filter((c) => /^(writeTemp|writeNew|rename)/.test(c))).toEqual([]);
    const next = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>\n';
    expect(await kit.engine.push(kit.grant, canvas({ canvas: { svg: next, json: JSON_TEXT } }))).toMatchObject({ outcome: 'written' });
    expect(kit.mem.text(canvasFiles(kit).find((f) => f.endsWith('.svg'))!)).toBe(next);
  });

  it('puts back an edited file: an outside edit is never read and the canvas version wins', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, canvas());
    const [json] = canvasFiles(kit).filter((f) => f.endsWith('.json'));
    kit.mem.put(json!, '{"edited":true}');
    await kit.engine.push(kit.grant, canvas({ updated: '2026-12-10T10:00:00.000Z' }));
    expect(kit.mem.text(json!)).toBe(JSON_TEXT);
  });

  it('moves both files together when the canvas is renamed', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, canvas());
    expect(await kit.engine.push(kit.grant, canvas({ title: 'Roadmap' }))).toMatchObject({ outcome: 'moved' });
    const files = canvasFiles(kit);
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.startsWith('Work/Roadmap ['))).toBe(true);
    expect(kit.journal.row(kit.grant.id, ITEM1)!.path).toMatch(/^Work\/Roadmap \[[0-9a-f]{8}\]\.canvas\.svg$/);
  });

  it('keeps the files where they are and flags the item when a rename target is taken', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, canvas());
    const original = canvasFiles(kit);
    const stem = (p: string) => p.replace(/\.canvas\.(svg|json)$/, '');
    const dir = original[0]!.split('/')[0]!;
    // the target stem of the rename: whatever a canvas called "Roadmap" would get; occupy its JSON name
    const target = `${dir}/Roadmap [${stem(original[0]!).match(/\[([0-9a-f]{8})\]/)![1]}].canvas.json`;
    kit.mem.put(target, 'something else');
    const result = await kit.engine.push(kit.grant, canvas({ title: 'Roadmap' }));
    expect(result).toMatchObject({ outcome: 'needs-attention', reason: 'move-blocked' });
    expect(canvasFiles(kit).filter((f) => original.includes(f))).toHaveLength(2);
    expect(kit.mem.text(target)).toBe('something else');
  });

  it('sends both files to the Recycle Bin when the canvas is trashed, and writes them again when restored', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, canvas());
    expect(await kit.engine.push(kit.grant, canvas({ trashed: true, canvas: undefined }))).toEqual({ outcome: 'recycled' });
    expect(canvasFiles(kit)).toEqual([]);
    expect(kit.trash.trashed).toHaveLength(2);
    expect(await kit.engine.push(kit.grant, canvas())).toMatchObject({ outcome: 'written' });
    expect(canvasFiles(kit)).toHaveLength(2);
  });

  it('refuses a canvas push with no files and leaves a link in the way alone', async () => {
    const kit = createEngineKit();
    expect(await kit.engine.push(kit.grant, canvas({ canvas: undefined }))).toEqual({ outcome: 'refused', reason: 'invalid' });
    await kit.engine.push(kit.grant, canvas());
    const svg = canvasFiles(kit).find((f) => f.endsWith('.svg'))!;
    kit.mem.put(svg, '', 'link');
    expect(await kit.engine.push(kit.grant, canvas({ canvas: { svg: `${SVG}<!-- new -->`, json: JSON_TEXT } }))).toMatchObject({ outcome: 'needs-attention', reason: 'path-occupied' });
  });

  it('a canvas and a note with the same title get different names', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload({ title: 'Board' }));
    await kit.engine.push(kit.grant, canvas({ itemId: 'item-00000002' }));
    expect(kit.mem.files().filter((f) => !f.startsWith('.savesphere/')).length).toBe(3);
  });
});

describe('mirror incoming: canvas files are read-only', () => {
  it('an edit to either file is skipped and queues nothing', async () => {
    const kit = createIncomingKit();
    await kit.engine.push(kit.grant, canvas());
    for (const file of canvasFiles(kit)) {
      kit.mem.put(file, 'edited');
      expect(await kit.incoming.processPath(kit.grant, file)).toEqual({ kind: 'skipped', reason: 'read-only-sidecar' });
    }
    expect(kit.events).toEqual([]);
  });

  it('a deleted canvas file is never read as the owner deleting the canvas', async () => {
    const kit = createIncomingKit();
    await kit.engine.push(kit.grant, canvas());
    await kit.pushNote({ itemId: 'item-00000002', title: 'Stays' }); // the walk must see a file, or it marks nothing gone
    for (const file of canvasFiles(kit)) kit.mem.entries.delete(kit.mem.abs(file));
    const summary = await kit.incoming.scan(kit.grant, { signal: new AbortController().signal }, null);
    expect(summary.complete).toBe(true);
    expect(kit.events.filter((e) => e.kind === 'gone')).toEqual([]);
    expect(kit.journal.row(kit.grant.id, ITEM1)?.state).toBe('written');
    // and the next push writes both files again
    expect(await kit.engine.push(kit.grant, canvas())).toMatchObject({ outcome: 'written' });
    expect(canvasFiles(kit)).toHaveLength(2);
  });
});

describe('mirror push payload validation: canvas', () => {
  const wire = (over: Record<string, unknown> = {}) => ({ ...canvas(), ...over });
  it('accepts a canvas with its two files and a trashed one without', () => {
    expect(parsePushPayload(wire())?.canvas).toEqual({ svg: SVG, json: JSON_TEXT });
    expect(parsePushPayload(wire({ trashed: true, canvas: undefined }))?.canvas).toBeUndefined();
  });
  it('refuses a live canvas without files, files on another type, a body, unknown keys and hostile files', () => {
    expect(parsePushPayload(wire({ canvas: undefined }))).toBeNull();
    expect(parsePushPayload({ ...payload(), canvas: { svg: SVG, json: JSON_TEXT } })).toBeNull();
    expect(parsePushPayload(wire({ body: 'text' }))).toBeNull();
    expect(parsePushPayload(wire({ canvas: { svg: SVG, json: JSON_TEXT, extra: 1 } }))).toBeNull();
    expect(parsePushPayload(wire({ canvas: { svg: '<html></html>', json: JSON_TEXT } }))).toBeNull();
    expect(parsePushPayload(wire({ canvas: { svg: SVG, json: '[]' } }))).toBeNull();
    expect(parsePushPayload(wire({ canvas: { svg: SVG } }))).toBeNull();
    expect(parsePushPayload(wire({ canvas: { svg: `<svg ${'x'.repeat(8 * 1024 * 1024)}`, json: JSON_TEXT } }))).toBeNull();
  });
});
