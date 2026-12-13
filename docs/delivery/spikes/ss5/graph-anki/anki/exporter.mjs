// Anki exporter prototype (32-SS5 spike 1005, PD-250 "Anki export"): a deck of flashcard records (the parser's record shape) -> .apkg in the 2.1.50+ default format ('latest') or the
// legacy formats, with basic / reversed / cloze note types, media, and the review history as revlog. Markdown goes to the small HTML subset the importer reads back (**bold**, *italic*, links,
// hard breaks, images and audio as the media references of the importer); the result is round-trip tested through the parser. A real Anki desktop open is an OWED-LIVE-PASS.
import { buildPackage } from './fixtures.mjs';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unesc = (s) => s.replace(/\\([\\`*_{}\[\]()#+\-.!|<>~])/g, '$1');

/** Markdown (the importer's subset) -> Anki field HTML. `mediaNames` maps a source media index to its file name. */
export function markdownToAnkiHtml(md) {
  if (md === '') return '';
  let h = esc(unesc(md));
  h = h.replace(/\[image: ([^\]]*)\]\(media:(\d+)\)/g, (_m, name) => `<img src="${name.replace(/"/g, '&quot;')}">`);
  h = h.replace(/\[audio: ([^\]]*)\]\(media:(\d+)\)/g, (_m, name) => `[sound:${name}]`);
  h = h.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, t, u) => `<a href="${u}">${t}</a>`);
  h = h.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
  h = h.replace(/ {2}\n/g, '<br>').replace(/\n\n/g, '<br><br>').replace(/\n/g, '<br>');
  return h;
}

const NOTETYPES = {
  basic: { id: 1001, name: 'Basic', kind: 0, css: '', fields: ['Front', 'Back'], templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }] },
  reversed: { id: 1002, name: 'Basic (and reversed card)', kind: 0, css: '', fields: ['Front', 'Back'], templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }, { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr id=answer>{{Front}}' }] },
  cloze: { id: 1003, name: 'Cloze', kind: 1, css: '', fields: ['Text', 'Back Extra'], templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Back Extra}}' }] },
};
const STATE_TYPE = { new: 0, learning: 1, review: 2, relearning: 3 };
const KIND_TYPE = { learning: 0, review: 1, relearning: 2, filtered: 3 };

/**
 * @param records parser records
 * @param media Map<number, { name: string, bytes: Buffer }> the bytes of every media index the records reference
 * @param opts { format: 'latest'|'legacy1'|'legacy2', crt: collection creation (unix seconds, a day boundary) }
 */
export function exportApkg(records, media, { format = 'latest', crt = 1_700_006_400, dbPath } = {}) {
  const deckIds = new Map([['Default', 1]]); const deckId = (path) => { const n = path.join('::'); if (!deckIds.has(n)) deckIds.set(n, 2001 + deckIds.size); return deckIds.get(n); };
  const notes = [], cards = [], revlog = []; const mediaOut = new Map(); let nid = 1_700_000_000_000, cid = 1_700_000_100_000; const seenRev = new Set();
  const mediaRef = /\(media:(\d+)\)/g;
  for (const r of records) {
    const t = NOTETYPES[r.kind]; if (!t) throw new Error('unknown kind ' + r.kind);
    for (const m of (r.front + '\n' + r.back).matchAll(mediaRef)) { const info = media.get(Number(m[1])); if (info) mediaOut.set(info.name, info.bytes); }
    notes.push({ id: ++nid, guid: r.sourceId, mid: t.id, mod: 1_700_000_000, tags: r.tags.length ? ` ${r.tags.join(' ')} ` : '', fields: [markdownToAnkiHtml(r.front), markdownToAnkiHtml(r.back)] });
    for (const c of r.cards) {
      const lg = c.legacy; const id = ++cid; let due = 0;
      if (lg.dueAt) due = lg.state === 'review' ? Math.round((Date.parse(lg.dueAt) - crt * 1000) / 86_400_000) : Math.round(Date.parse(lg.dueAt) / 1000);
      cards.push({ id, nid, did: deckId(c.deck), ord: c.ord, type: STATE_TYPE[lg.state] ?? 0, queue: lg.suspended ? -1 : lg.buried ? -2 : lg.state === 'review' ? 2 : lg.state === 'learning' ? 1 : lg.state === 'relearning' ? 1 : 0, due, ivl: lg.intervalDays ?? 0, factor: lg.easePermille ?? 0, reps: lg.reps, lapses: lg.lapses, odid: 0 });
      for (const rv of c.reviews) { let rid = Date.parse(rv.at); while (seenRev.has(rid)) rid++; seenRev.add(rid); revlog.push({ id: rid, cid: id, ease: rv.rating, ivl: rv.intervalDays ?? (rv.intervalSeconds ? -rv.intervalSeconds : 0), lastIvl: rv.lastIntervalDays ?? 0, factor: rv.easePermille ?? 0, time: rv.durationMs, type: KIND_TYPE[rv.kind] ?? 1 }); }
    }
  }
  const used = new Set(records.map((r) => r.kind)); const data = { notetypes: Object.values(NOTETYPES).filter((t) => used.has(Object.keys(NOTETYPES).find((k) => NOTETYPES[k] === t))), decks: [...deckIds].map(([name, id]) => ({ id, name })), crt, notes, cards, revlog: revlog.sort((a, b) => a.id - b.id), media: [...mediaOut].map(([name, bytes]) => ({ name, bytes })) };
  return buildPackage(format, data, { dbPath });
}
