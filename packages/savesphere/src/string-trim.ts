/**
 * Linear-time trimming and run-collapsing for the path and file-name code.
 *
 * The regex forms (`/[-. ]+$/`, `/ {2,}/g`) are quadratic on a long run of the trimmed character that is *not* at the
 * end of the string ("a" + " ".repeat(n) + "b" rescans the run from every start), which CodeQL reports as
 * `js/polynomial-redos` because file names arrive from imports and synced documents. These walk the string once.
 */

/** Removes every leading character that is in `chars` (a plain list of single UTF-16 characters). */
export function trimStartChars(text: string, chars: string): string {
  let i = 0;
  while (i < text.length && chars.includes(text[i]!)) i++;
  return i === 0 ? text : text.slice(i);
}

/** Removes every trailing character that is in `chars` (a plain list of single UTF-16 characters). */
export function trimEndChars(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1]!)) end--;
  return end === text.length ? text : text.slice(0, end);
}

/** Replaces each run of two or more `char` with a single one. `char` is one UTF-16 character. */
export function collapseRuns(text: string, char: string): string {
  let out = '';
  let prev = '';
  for (const ch of text) {
    if (ch === char && prev === char) continue;
    out += ch;
    prev = ch;
  }
  return out;
}
