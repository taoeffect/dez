import { escapeMarkerAttribute } from '../../utils/markerAttribute'
import { codeRanges, inCode } from './codeRanges'
import { stripLiveSentinels } from './content'
import type { LinkedPathRule } from './images'

// The scan, the split, and the writer that the self-closing tags of one
// whole line share: the media tags (mediaTags.ts), the font tags
// (fontTags.ts), and the app tags (appTags.ts). Each tag module keeps its
// own reader of one line and its own attributes, so that it stays the one
// place that writes and recognizes its tag.

/** The range of a tag in a text: `from` is the offset of its `<`, and `to`
 *  the offset after its `>`, the end of its line. */
export interface LineTagRange {
  from: number
  to: number
}

/** A run of a text: plain text, or one tag of the piece kind `K`. */
export type LineTagPiece<K extends string, T> =
  | { kind: 'text'; text: string }
  | { kind: K; tag: T }

/** The text of the tag that starts with `start` (`<dez:font`), with these
 *  attributes in this order: one line. Live sentinels in doc text break the
 *  editor's section and pill scan, and a value can come from a provider or
 *  from a file of the user, so the writer removes them. */
export function lineTagText(start: string, attributes: Iterable<readonly [string, string]>): string {
  let tag = start
  for (const [name, value] of attributes) tag += ` ${name}="${escapeMarkerAttribute(stripLiveSentinels(value))}"`
  return `${tag}/>`
}

/** The tags of a text whose linked paths count by `rule` (the rule tells
 *  whether the text can hold Markdown code, codeRanges.ts), in order: each
 *  whole line that starts with `start`, at the text start or after `\n`,
 *  and that `read` takes. A tag in code is text, so it is not here, unless
 *  `options.inCode` is set. */
export function findLineTags<T extends object>(text: string, start: string, read: (line: string) => T | null, rule: LinkedPathRule, options: { inCode?: boolean } = {}): Array<T & LineTagRange> {
  const tags: Array<T & LineTagRange> = []
  for (let from = text.indexOf(start); from >= 0;) {
    if (from > 0 && text[from - 1] !== '\n') {
      from = text.indexOf(start, from + 1)
      continue
    }
    const lineEnd = text.indexOf('\n', from)
    const to = lineEnd < 0 ? text.length : lineEnd
    const tag = read(text.slice(from, to))
    if (tag) tags.push({ ...tag, from, to })
    // The rest of this line holds no line start.
    from = text.indexOf(start, to)
  }
  // In a text that is not a user text, a tag line is a line of Dez, which
  // no code holds (codeRanges.ts), so it needs no parse.
  if (tags.length === 0 || options.inCode || rule !== 'user') return tags
  const code = codeRanges(text, rule)
  return code.length === 0 ? tags : tags.filter((tag) => !inCode(code, tag.from))
}

/** `text` as its plain-text pieces and a piece of the kind `kind` for each
 *  of `tags` (of `findLineTags`, in order). Empty text pieces are left out;
 *  whitespace is kept. */
export function splitLineTags<K extends string, T extends LineTagRange>(text: string, kind: K, tags: readonly T[]): Array<LineTagPiece<K, T>> {
  const pieces: Array<LineTagPiece<K, T>> = []
  let start = 0
  for (const tag of tags) {
    if (tag.from > start) pieces.push({ kind: 'text', text: text.slice(start, tag.from) })
    pieces.push({ kind, tag })
    start = tag.to
  }
  if (start < text.length) pieces.push({ kind: 'text', text: text.slice(start) })
  return pieces
}
