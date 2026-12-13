// Two independent tokenizers over the same vocab.txt: the HF `@huggingface/tokenizers` (Apache-2.0, zero dependencies) and a minimal BERT WordPiece
// (BasicTokenizer: clean, lowercase, strip accents, split on punctuation and CJK; then greedy longest-match WordPiece). They are compared in tokenizer-check.mjs.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';

export function loadHfTokenizer(dir) {
  const tj = JSON.parse(readFileSync(path.join(dir, 'tokenizer.json'), 'utf8'));
  const tc = JSON.parse(readFileSync(path.join(dir, 'tokenizer_config.json'), 'utf8'));
  return new Tokenizer(tj, tc);
}

const isPunct = (cp) => (cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126);
const isCjk = (cp) => (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x20000 && cp <= 0x2a6df) || (cp >= 0x2a700 && cp <= 0x2ebef) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x2f800 && cp <= 0x2fa1f);

export function loadMinimalWordPiece(dir, { maxChars = 100 } = {}) {
  const vocab = new Map();
  readFileSync(path.join(dir, 'vocab.txt'), 'utf8').split('\n').forEach((w, i) => { if (w !== '' || i < 30522) vocab.set(w.replace(/\r$/, ''), i); });
  const unk = vocab.get('[UNK]');
  const basic = (text) => {
    let out = '';
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp === 0 || cp === 0xfffd || (/\p{Cc}|\p{Cf}/u.test(ch) && !/[\t\n\r]/.test(ch))) continue;
      out += /\s/u.test(ch) ? ' ' : ch;
    }
    out = [...out].map((ch) => (isCjk(ch.codePointAt(0)) ? ` ${ch} ` : ch)).join('');
    out = out.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '');
    const words = [];
    for (const w of out.split(/ +/)) {
      if (!w) continue;
      let cur = '';
      for (const ch of w) {
        if (isPunct(ch.codePointAt(0)) || /\p{P}/u.test(ch)) { if (cur) words.push(cur); words.push(ch); cur = ''; } else cur += ch;
      }
      if (cur) words.push(cur);
    }
    return words;
  };
  const wordpiece = (w) => {
    const chars = [...w];
    if (chars.length > maxChars) return [unk];
    const ids = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length, found = null;
      while (start < end) {
        const sub = (start > 0 ? '##' : '') + chars.slice(start, end).join('');
        if (vocab.has(sub)) { found = vocab.get(sub); break; }
        end -= 1;
      }
      if (found === null) return [unk];
      ids.push(found);
      start = end;
    }
    return ids;
  };
  return {
    vocabSize: vocab.size,
    tokenize: (text) => basic(text).flatMap(wordpiece),
    encode(text, maxLen = 512) {
      const body = this.tokenize(text).slice(0, maxLen - 2);
      return [vocab.get('[CLS]'), ...body, vocab.get('[SEP]')];
    },
  };
}
