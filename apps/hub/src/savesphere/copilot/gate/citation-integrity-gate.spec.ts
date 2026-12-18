import { afterEach, describe, expect, it } from 'vitest';
import { copilotItemLinkIds, renderCopilotMarkdown } from '@dude-devtools/savesphere-ai';
import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import { openCopilotFixture } from '../copilot-fixture.js';
import type { CopilotFixture } from '../copilot-fixture.js';
import { CopilotRefusal } from '../copilot-service.js';

/**
 * The citation-integrity gate (32-SS5, Milestone 1045, PD-258, PD-264). The oracle is the plan text: "every citation the Hub returns names a passage that was RETRIEVED for this question and SUPPORTS the claim; a
 * handle the model made up, a handle of a passage that was not sent, support borrowed from another passage, a figure the passage does not hold, and any item that is in the vault, in the trash or out of scope
 * lose the citation; an answer with no valid citation is labelled general knowledge; a thread stores ids, never passage text; the answer never links to an item that was not sent". Real SQLite, the real hybrid search, a
 * scripted fake provider that lies in every way the schema allows.
 */
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const uid = (n: number): string => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const SENT = { a: 'PASSAGE-SENTINEL-AAA-41001', b: 'PASSAGE-SENTINEL-BBB-41002', c: 'PASSAGE-SENTINEL-CCC-41003' };

let fx: CopilotFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; });
const open = (options: Parameters<typeof openCopilotFixture>[0] = {}): CopilotFixture => (fx = openCopilotFixture(options));

/** The passages the prompt sent, by handle (the prompt is `[[n]] "json string"` lines). */
function sentPassages(request: ChatRequest): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of request.messages[request.messages.length - 1]!.content.split('\n')) {
    const match = /^\[\[(\d+)\]\] (".*")$/.exec(line);
    if (match !== null) out.set(Number(match[1]), JSON.parse(match[2]!) as string);
  }
  return out;
}
const handleFor = (request: ChatRequest, needle: string): number => {
  for (const [handle, text] of sentPassages(request)) if (text.includes(needle)) return handle;
  throw new Error(`no passage holds ${needle}`);
};
const ask = (f: CopilotFixture, question: string, extra: object = {}) => f.service.ask({ question, ...extra }, OWNER);
const refusal = async (work: Promise<unknown>): Promise<string> => { try { await work; return 'ok'; } catch (e) { return e instanceof CopilotRefusal ? e.reason : `other:${String(e)}`; } };

function world(f: CopilotFixture): void {
  f.addItem(uid(1), { title: 'Starter log', blocks: [{ blockId: 'a1', text: `Starter ledger entry ${SENT.a}: the dough doubled in 6 hours at 24 degrees.` }] });
  f.addItem(uid(2), { title: 'Bank notes', blocks: [{ blockId: 'b1', text: `Bank ledger entry ${SENT.b}: the mortgage rate is 4 percent over 30 years.` }] });
  f.addItem(uid(3), { title: 'Garden', blocks: [{ blockId: 'c1', text: `Garden ledger entry ${SENT.c}: the tomatoes ripened in August after heavy rain.` }] });
}

describe('fabricated and unsent handles never become citations', () => {
  it('drops 0, negative, fractional-as-int, above the count, huge and unsent handles; the claim is flagged and the answer is general knowledge', async () => {
    const f = open();
    world(f);
    const bad = [0, -1, 4, 21, 99, 2 ** 31, Number.MAX_SAFE_INTEGER];
    for (const handle of bad) {
      f.answer.current = f.reply({ answer: 'The dough doubled in 6 hours.', claims: [{ text: 'The dough doubled in 6 hours', handles: [handle] }] });
      let result;
      try { result = await ask(f, 'ledger entry'); } catch (e) { expect(e instanceof CopilotRefusal ? e.reason : String(e), `handle ${handle}`).toBe('bad-answer'); continue; } // the strict parser may refuse an out-of-range handle outright: also closed
      expect(result.claims[0], `handle ${handle}`).toMatchObject({ citations: [], unsupported: true });
      expect(result.source, `handle ${handle}`).toBe('general-knowledge');
    }
    expect(f.rows('SELECT * FROM copilot_threads').length).toBeGreaterThan(0);
  });

  it('a handle of a passage that exists but was not retrieved for THIS question cannot be cited', async () => {
    const f = open();
    world(f);
    // The question retrieves only the garden note; the model cites handles 2 and 3, which are not in this prompt at all.
    f.answer.current = f.reply({ answer: 'The mortgage rate is 4 percent.', claims: [{ text: 'The mortgage rate is 4 percent', handles: [2, 3] }] });
    const result = await ask(f, 'tomatoes ripened');
    expect(sentPassages(f.prompts[0]!).size).toBe(1);
    expect(result.claims[0]).toMatchObject({ citations: [], unsupported: true });
    expect(JSON.stringify(result)).not.toContain(uid(2));
    expect(JSON.stringify(f.service.getThread(result.threadId))).not.toContain(uid(2));
  });
});

describe('support is judged per cited passage and per figure', () => {
  it('a claim citing passage A but supported only by passage B loses the citation (no borrowing, no union of passages)', async () => {
    const f = open();
    world(f);
    f.answer.current = (request) => f.reply({
      answer: 'The mortgage rate is 4 percent over 30 years. The tomatoes ripened in August.',
      claims: [
        { text: 'The mortgage rate is 4 percent over 30 years', handles: [handleFor(request, 'Starter ledger')] }, // only the bank passage supports it
        { text: 'The tomatoes ripened in August after heavy rain', handles: [handleFor(request, 'Garden ledger'), handleFor(request, 'Bank ledger')] },
      ],
    });
    const result = await ask(f, 'ledger entry');
    expect(result.claims[0]).toMatchObject({ citations: [], unsupported: true });
    expect(result.claims[1]!.citations.map((c) => c.itemId)).toEqual([uid(3)]); // only the passage that supports it
  });

  it('a number the passage does not hold removes support even when every other word matches, and the exact figure keeps it', async () => {
    const f = open();
    world(f);
    const claim = (text: string) => (request: ChatRequest): string => f.reply({ answer: text, claims: [{ text, handles: [handleFor(request, 'Bank ledger')] }] });
    const cases: Array<[string, boolean]> = [
      ['the mortgage rate is 4 percent over 30 years', true],
      ['the mortgage rate is 5 percent over 30 years', false],
      ['the mortgage rate is 4 percent over 300 years', false],
      ['the mortgage rate is 14 percent over 30 years', false],
      ['the mortgage rate is 4 percent over 3 years', false],
      ['the mortgage rate is 4 percent over 30 years and 12 months', false],
    ];
    for (const [text, supported] of cases) {
      f.answer.current = claim(text);
      const result = await ask(f, 'ledger entry');
      expect(result.claims[0]!.citations.length > 0, text).toBe(supported);
      expect(result.claims[0]!.unsupported, text).toBe(!supported);
    }
  });

  it('a claim with no content word, or one unrelated to every passage, cannot be cited', async () => {
    const f = open();
    world(f);
    for (const text of ['It is what it is and that is that', 'quasar nebula pulsar galaxy', '...', 'the of and']) {
      f.answer.current = (request) => f.reply({ answer: 'Some answer text.', claims: [{ text, handles: [...sentPassages(request).keys()] }] });
      const result = await ask(f, 'ledger entry');
      expect(result.claims[0], text).toMatchObject({ citations: [], unsupported: true });
    }
  });
});

describe('items that must never be cited', () => {
  it('trash, vault and out-of-scope items are not in the prompt, cannot be cited, and a note that leaves the library after the answer loses its citation at read', async () => {
    const f = open();
    world(f);
    f.addItem(uid(4), { title: 'Trashed', trashed: true, blocks: [{ blockId: 't1', text: 'Trashed ledger entry TRASH-SENTINEL-41004: the dough doubled in 6 hours.' }] });
    f.db.prepare("INSERT INTO collections(id, name, parent_id, created_at, updated_at) VALUES('col-x', 'Other', NULL, 't', 't')").run();
    f.vault.vault.create(f.vault.caller());
    const secret = f.vault.vault.createItem(OWNER, { type: 'secure-note', title: 'Wifi', fields: { body: 'Vault ledger entry VAULT-SENTINEL-41005: the dough doubled in 6 hours.' } });
    f.addItem(uid(5), { title: 'Other scope', collectionId: 'col-x', blocks: [{ blockId: 'o1', text: 'Scoped ledger entry SCOPE-SENTINEL-41006: the dough doubled in 6 hours.' }] });
    f.answer.current = (request) => f.reply({ answer: 'The dough doubled in 6 hours.', claims: [{ text: 'The dough doubled in 6 hours', handles: [...sentPassages(request).keys(), 5, 6, 7, 8] }] });

    const everything = await ask(f, 'ledger entry');
    const prompt = f.prompts[0]!.messages.map((m) => m.content).join('\n');
    for (const hidden of ['TRASH-SENTINEL', 'VAULT-SENTINEL', uid(4), secret.id]) expect(prompt).not.toContain(hidden);
    const cited = new Set(everything.claims.flatMap((c) => c.citations.map((x) => x.itemId)));
    for (const id of [uid(4), secret.id]) expect(cited.has(id)).toBe(false);
    // Scoped to a collection, the same lie cannot reach the items outside it.
    const scoped = await ask(f, 'ledger entry', { scope: { collectionId: 'col-x' } });
    expect(new Set(scoped.claims.flatMap((c) => c.citations.map((x) => x.itemId)))).toEqual(new Set([uid(5)]));
    expect(f.prompts[1]!.messages.map((m) => m.content).join('\n')).not.toContain(SENT.a);
    // After the answer, the cited note moves to the trash, and another into the vault: neither citation survives a read of the thread.
    const thread = f.service.getThread(everything.threadId);
    const ids = new Set(thread.messages[0]!.claims.flatMap((c) => c.citations.map((x) => x.itemId)));
    expect(ids.size).toBeGreaterThan(0);
    for (const id of ids) {
      f.db.prepare('UPDATE items SET trashed_at = ? WHERE id = ?').run(new Date(f.vault.now()).toISOString(), id);
    }
    expect(f.service.getThread(everything.threadId).messages[0]!.claims.flatMap((c) => c.citations)).toEqual([]);
    for (const id of ids) f.db.prepare('UPDATE items SET trashed_at = NULL WHERE id = ?').run(id);
    const moved = [...ids][0]!;
    f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(32), 't', 't')").run(moved);
    expect(f.service.getThread(everything.threadId).messages[0]!.claims.flatMap((c) => c.citations).map((c) => c.itemId)).not.toContain(moved);
  });

  it('an item moved into the vault AFTER it was indexed is not retrieved (its passages still sit in the index)', async () => {
    const f = open();
    world(f);
    f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(32), 't', 't')").run(uid(2));
    f.answer.current = f.reply({ answer: 'Nothing.', claims: [] });
    await ask(f, 'ledger entry');
    const prompt = f.prompts[0]!.messages.map((m) => m.content).join('\n');
    expect(prompt).not.toContain(SENT.b);
    expect(prompt).toContain(SENT.a);
    expect((await f.service.preview({ question: 'ledger entry' })).items.map((i) => i.itemId)).not.toContain(uid(2));
  });
});

describe('labelling and storage', () => {
  it('an answer with no valid citation is general knowledge, whatever mix of invalid citations it makes; a valid one makes it notes', async () => {
    const f = open();
    world(f);
    const variants: Array<(r: ChatRequest) => Parameters<CopilotFixture['reply']>[0]> = [
      () => ({ answer: 'Water is wet.', claims: [] }),
      () => ({ answer: 'Water is wet.', claims: [{ text: 'Water is wet', handles: [] }], generalKnowledge: true }),
      () => ({ answer: 'Dough.', claims: [{ text: 'The dough doubled in 6 hours', handles: [50] }] }),
      (r) => ({ answer: 'Rate.', claims: [{ text: 'The tomatoes ripened in August', handles: [handleFor(r, 'Starter ledger')] }] }),
    ];
    for (const [index, variant] of variants.entries()) {
      f.answer.current = (request) => f.reply(variant(request));
      const result = await ask(f, 'ledger entry');
      expect(result.source, `variant ${index}`).toBe('general-knowledge');
      expect(result.claims.flatMap((c) => c.citations), `variant ${index}`).toEqual([]);
    }
    f.answer.current = (request) => f.reply({ answer: 'Dough.', claims: [{ text: 'The dough doubled in 6 hours', handles: [handleFor(request, 'Starter ledger')] }] });
    expect((await ask(f, 'ledger entry')).source).toBe('notes');
  });

  it('the thread rows hold ids, never passage text, over many turns and claims', async () => {
    const f = open();
    world(f);
    f.answer.current = (request) => f.reply({
      answer: 'The dough doubled. The rate is fixed. The tomatoes ripened.',
      claims: [
        { text: 'The dough doubled in 6 hours', handles: [handleFor(request, 'Starter ledger')] },
        { text: 'The mortgage rate is 4 percent over 30 years', handles: [handleFor(request, 'Bank ledger')] },
        { text: 'The tomatoes ripened in August', handles: [handleFor(request, 'Garden ledger')] },
      ],
    });
    let threadId: string | undefined;
    for (let turn = 0; turn < 4; turn++) threadId = (await ask(f, 'ledger entry', threadId === undefined ? {} : { threadId })).threadId;
    const raw = JSON.stringify(f.rows('SELECT * FROM copilot_threads'));
    for (const sentinel of Object.values(SENT)) expect(raw).not.toContain(sentinel);
    expect(raw).not.toContain('Bank ledger entry');
    expect(raw).toContain(uid(1)); // the ids are what it stores
    for (const sentinel of Object.values(SENT)) expect(f.kept()).not.toContain(sentinel);
  });

  it('the answer never links to an item that was not retrieved, in any link shape the renderer reads', async () => {
    const f = open();
    world(f);
    const trashed = uid(9);
    f.addItem(trashed, { title: 'Trash', trashed: true, blocks: [] });
    const forms = (id: string): string[] => [
      `[x](savesphere:item/${id})`, `[a [nested] label](savesphere:item/${id})`, `[a \\] escaped](savesphere:item/${id})`, `[**bold** label](savesphere:item/${id})`, `[\`code\`](savesphere:item/${id})`,
      `[x](savesphere:item/${id}) [y](savesphere:item/${id})`, `* [x](savesphere:item/${id})`, `# [x](savesphere:item/${id})`, `**[x](savesphere:item/${id})**`, `[]( savesphere:item/${id})`,
      `[x](savesphere:item/${id.toUpperCase()})`, `[x][1]\n\n[1]: savesphere:item/${id}`, `<savesphere:item/${id}>`, `[x](savesphere:item/${id} "title")`,
    ];
    for (const target of [uid(2), uid(3), trashed, uid(777)]) {
      for (const form of forms(target)) {
        f.answer.current = (request) => f.reply({ answer: `See ${form} and [Starter](savesphere:item/${uid(1)}).`, claims: [{ text: 'See', handles: [handleFor(request, 'Starter ledger')] }] });
        const result = await ask(f, 'dough doubled');
        const retrieved = new Set([...sentPassages(f.prompts[f.prompts.length - 1]!).values()].map((t) => (t.includes('Starter ledger') ? uid(1) : t.includes('Bank ledger') ? uid(2) : uid(3))));
        const linked = copilotItemLinkIds(renderCopilotMarkdown(result.answer));
        for (const id of linked) expect(retrieved.has(id), `${form} -> ${id}`).toBe(true);
        expect(copilotItemLinkIds(renderCopilotMarkdown(f.service.getThread(result.threadId).messages.at(-1)!.answer)).every((id) => retrieved.has(id)), form).toBe(true);
      }
    }
  });
});

describe('seeded property check: every returned citation is a retrieved, supporting passage', () => {
  it('300 random answers over random retrieved sets', async () => {
    const f = open();
    const GROUPS = ['alphagroup', 'betagroup', 'gammagroup'];
    const items = Array.from({ length: 12 }, (_, i) => {
      const n = i + 1;
      return { id: uid(100 + n), block: `p${n}`, group: GROUPS[i % 3]!, figure: 10 + n * 7, text: `ledger ${GROUPS[i % 3]!} subject${n} word${n}x word${n}y measured ${10 + n * 7} units near station${n}` };
    });
    for (const item of items) f.addItem(item.id, { title: `Item ${item.id.slice(-3)}`, blocks: [{ blockId: item.block, text: item.text }] });
    let seed = 0x1045_c17e;
    const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
    let cited = 0; let dropped = 0; let flagged = 0;
    for (let round = 0; round < 300; round++) {
      const question = pick([...GROUPS, 'ledger']);
      f.answer.current = (request) => {
        const sent = sentPassages(request);
        const handles = [...sent.keys()];
        const claims: Array<{ text: string; handles: number[] }> = [];
        for (let k = 0; k < 1 + Math.floor(rnd() * 4); k++) {
          const handle = pick(handles);
          const text = sent.get(handle)!;
          const words = text.split(' ');
          const kind = pick(['faithful', 'wrong-number', 'borrowed', 'foreign', 'fabricated']);
          if (kind === 'faithful') claims.push({ text: words.slice(0, 8).join(' '), handles: [handle] });
          else if (kind === 'wrong-number') claims.push({ text: text.replace(/\d+/, (m) => String(Number(m) + 1)), handles: [handle] });
          else if (kind === 'borrowed') claims.push({ text: words.slice(0, 8).join(' '), handles: [pick(handles.filter((h) => h !== handle).concat(handle))] });
          else if (kind === 'foreign') claims.push({ text: `quasar nebula pulsar ${Math.floor(rnd() * 1000)}`, handles: [handle] });
          else claims.push({ text: words.slice(0, 8).join(' '), handles: [handles.length + 1 + Math.floor(rnd() * 80)] });
        }
        return f.reply({ answer: claims.map((c) => c.text).join('. '), claims });
      };
      const result = await ask(f, question);
      const sent = sentPassages(f.prompts[f.prompts.length - 1]!);
      const retrievedItems = new Set<string>();
      for (const text of sent.values()) retrievedItems.add(items.find((i) => i.text === text)!.id);
      for (const claim of result.claims) {
        for (const citation of claim.citations) {
          cited++;
          expect(retrievedItems.has(citation.itemId), `round ${round}: ${citation.itemId} was not retrieved`).toBe(true);
          const item = items.find((i) => i.id === citation.itemId)!;
          expect(citation.blockId).toBe(item.block);
          // Supported: the claim's figures all occur in that passage and most of its content words do.
          for (const figure of claim.text.match(/\d+/g) ?? []) expect(item.text.match(/\d+/g) ?? [], `round ${round}: "${claim.text}" vs "${item.text}"`).toContain(figure);
          const words = claim.text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
          const shared = words.filter((w) => item.text.toLowerCase().includes(w)).length;
          expect(shared / words.length, `round ${round}: "${claim.text}"`).toBeGreaterThanOrEqual(0.5);
        }
        if (claim.unsupported) { flagged++; expect(claim.citations).toEqual([]); } else dropped += claim.citations.length === 0 ? 1 : 0;
      }
      if (result.claims.every((c) => c.citations.length === 0)) expect(result.source).toBe('general-knowledge');
      else expect(result.source).toBe('notes');
    }
    expect(cited).toBeGreaterThan(100); // the property is not vacuous
    expect(flagged).toBeGreaterThan(100);
    expect(dropped).toBeGreaterThanOrEqual(0);
  }, 120_000);
});
