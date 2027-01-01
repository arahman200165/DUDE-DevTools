import { Extension } from '@tiptap/core';
import type { Node as ProseNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * Code block highlighting (32-SS6, Milestone 1096): a small tokenizer, not a grammar, so every editor (web, guest and the single-file Android WebView) gets it without a new dependency or a parser table in
 * the bundle. It marks comments, strings, numbers, keywords and markup tags; a language it does not know stays plain. Colours are the host stylesheet's (`tok-*` classes). Decorations only: the document
 * never changes. Every pattern is linear: a guest's code block is drawn by the owner's editor.
 */
export type CodeTokenKind = 'comment' | 'string' | 'number' | 'keyword' | 'tag';

export interface CodeToken {
  readonly from: number;
  readonly to: number;
  readonly kind: CodeTokenKind;
}

/** Longer blocks stay plain. */
export const HIGHLIGHT_MAX_LENGTH = 50_000;

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '));

const C_WORDS = words(
  'abstract as async await break case catch chan char class const continue crate def default defer delete do double else enum export extends extern false final finally float fn for from func function go goto if impl implements import in instanceof int interface internal let long match mod mut namespace new nil null override package private protected pub public readonly return self short signed sizeof static struct super switch template this throw throws trait true try type typedef typeof undefined union unsigned use using val var virtual void volatile where while with yield',
);
const HASH_WORDS = words(
  'False None True alias and as assert async await begin break case class continue declare def del do done echo elif else elsif end esac except exit export false fi finally for from function global if import in is lambda local module nil nonlocal not null or param pass raise readonly require return self set shift source then true try unless until when while with yield',
);
const SQL_WORDS = words(
  'add all alter and as asc begin between by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full group having in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then union unique update values view when where with',
);
const JSON_WORDS = words('true false null');

interface Family {
  readonly pattern: RegExp;
  readonly keywords: ReadonlySet<string>;
  /** SQL keywords match in any case. */
  readonly anyCase?: boolean;
}

const DOUBLE = String.raw`"(?:\\.|[^"\\\n])*"?`;
const SINGLE = String.raw`'(?:\\.|[^'\\\n])*'?`;
const NUMBER = String.raw`\b\d[\w.]*`;
const WORD = String.raw`[A-Za-z_$@][\w$-]*`;
const BLOCK_COMMENT = String.raw`/\*[\s\S]*?(?:\*/|$)`;

/** Groups, in order: comment, string, number, word, tag. */
const family = (comment: string, string: string, keywords: ReadonlySet<string>, word = WORD, tag = '(?!)', anyCase = false): Family => ({
  pattern: new RegExp(`(${comment})|(${string})|(${NUMBER})|(${word})|(${tag})`, 'g'),
  keywords,
  anyCase,
});

const C_LIKE = family(`//[^\\n]*|${BLOCK_COMMENT}`, `${DOUBLE}|${SINGLE}|\`(?:\\\\[\\s\\S]|[^\`\\\\])*\`?`, C_WORDS, String.raw`[A-Za-z_$][\w$]*`);
const HASH = family(String.raw`(?<![\w$\\{])#[^\n]*`, String.raw`"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|` + `${DOUBLE}|${SINGLE}`, HASH_WORDS, String.raw`[A-Za-z_][\w]*`);
const SQL = family(`--[^\\n]*|${BLOCK_COMMENT}`, `${DOUBLE}|${SINGLE}`, SQL_WORDS, String.raw`[A-Za-z_][\w]*`, '(?!)', true);
const JSON_FAMILY = family('(?!)', DOUBLE, JSON_WORDS, String.raw`[A-Za-z_]+`);
const MARKUP = family(String.raw`<!--[\s\S]*?(?:-->|$)`, `${DOUBLE}|${SINGLE}`, new Set(), String.raw`[A-Za-z_][\w:.-]*`, String.raw`</?[A-Za-z][\w:.-]*|/?>`);
const CSS = family(BLOCK_COMMENT, `${DOUBLE}|${SINGLE}`, words('@media @import @supports @font-face @keyframes @layer important'));

const FAMILIES = new Map<string, Family>();
for (const [names, value] of [
  ['c c++ cpp cs csharp dart go golang java javascript js jsx kotlin kt php rs rust scala swift ts tsx typescript', C_LIKE],
  ['bash conf dockerfile ini makefile perl powershell ps1 py python r rb ruby sh shell toml yaml yml zsh', HASH],
  ['mysql postgres postgresql sql sqlite', SQL],
  ['json json5 jsonc', JSON_FAMILY],
  ['html svg vue xml', MARKUP],
  ['css less scss', CSS],
] as const) {
  for (const name of names.split(' ')) FAMILIES.set(name, value);
}

export function highlightCode(code: string, language: string | null | undefined): CodeToken[] {
  const rules = language ? FAMILIES.get(language.toLowerCase()) : undefined;
  if (!rules || code.length > HIGHLIGHT_MAX_LENGTH) return [];
  const tokens: CodeToken[] = [];
  for (const match of code.matchAll(rules.pattern)) {
    const [text, comment, string, number, word, tag] = match;
    if (text.length === 0) continue;
    const kind: CodeTokenKind | null = comment ? 'comment' : string ? 'string' : number ? 'number' : tag ? 'tag'
      : word && rules.keywords.has(rules.anyCase ? word.toLowerCase() : word) ? 'keyword' : null;
    if (kind) tokens.push({ from: match.index, to: match.index + text.length, kind });
  }
  return tokens;
}

function decorate(doc: ProseNode, cache: WeakMap<ProseNode, CodeToken[]>): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return true;
    let tokens = cache.get(node);
    if (!tokens) cache.set(node, (tokens = highlightCode(node.textBetween(0, node.content.size, '\n', '\n'), node.attrs['language'] as string | null)));
    for (const token of tokens) decorations.push(Decoration.inline(pos + 1 + token.from, pos + 1 + token.to, { class: `tok-${token.kind}` }));
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

export const CodeHighlight = Extension.create({
  name: 'codeHighlight',
  addProseMirrorPlugins() {
    const cache = new WeakMap<ProseNode, CodeToken[]>();
    return [
      new Plugin<DecorationSet>({
        key: new PluginKey('dudeCodeHighlight'),
        state: {
          init: (_config, state) => decorate(state.doc, cache),
          apply: (transaction, previous) => (transaction.docChanged ? decorate(transaction.doc, cache) : previous),
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ];
  },
});
