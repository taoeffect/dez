import { regExpSource } from '../../utils/regExpSource'
import { sameItems } from '../../utils/sameItems'
import { assetTextPieces } from '../chat/assetMentions'
import { countingMarks, markText, type NotesMark } from '../chat/compactionNotes'
import type { LinkedPathRule } from '../chat/images'
import type { CompactionScope, KeptMessage } from './compactionAssets'
import type { AnswerBlock, CompactionAnswer } from './compactionRequest'

// Which messages of the user the notes of a compaction quote, and which of
// their words leave (`messageCuts`). The model names the words of a block
// (compactionRequest.ts) by their first and last words; Dez finds them in
// the text of the message and puts a mark of Dez (`markText`) in their
// place, so the words of the user stay as the user wrote them, or leave
// whole.
//
// - Matching: a run of whitespace in a quote matches any run of
//   whitespace, line breaks too, and straight and curly quote marks match
//   each other. `from` must match one time only, and so must a `to` that
//   starts at or after the start of `from` and ends at or after its end.
//   A quote that does not match gets one more try with no quote marks
//   around it.
// - Order: the blocks go in the order of their sources (the cuts, with no
//   source, first), and the blocks of one source in the order of the
//   answer. So the order of the answer does not matter, and a newer
//   message always wins.
// - A block that Dez cannot apply safely is refused, and the notes keep
//   the words: a name that names no message of the scope, a source that
//   is not newer than its target, the final message as a target, a target
//   that a block before replaced whole, words that are not found one time
//   only, a part that cuts into a mark, a replacement (of a part or of
//   the whole message) that takes a mark of a newer message than its
//   source, a cut that takes a mark of a replacement, and a part that
//   takes an image, a clip, a font, or an app.
// - A part that covers the whole message replaces it whole (for a cut: it
//   reads as a drop line). The two forms of a whole replacement get the
//   same check of the marks.
// - Which messages stay: the final message; the source of each block,
//   refused or not, so that the newer words of the user are never lost;
//   each message that a mark names; and a message that no line names. A
//   message that a newer one replaced whole leaves, unless a keep line
//   names it, and the marks that named it name the newer one. A message
//   that only marks named, and no mark names now, leaves: newer messages
//   replaced all the words that it gave.
// All pure: the result tells what Dez did not follow of the answer
// (`MessageCuts.problems`), and the caller logs it.

/** The result of `messageCuts`. */
export interface MessageCuts {
  /** The messages that the notes quote, in the order of their numbers:
   *  the earlier messages that stay, each with the marks of Dez in its
   *  text, and the final message. `section`, `from`, and `to` still tell
   *  the place of the whole message in its section. */
  quoted: KeptMessage[]
  /** What Dez did not follow of the answer: one text for each refused
   *  block, and one for each `drop` line that it read as `keep`. No text
   *  holds words of the user. The caller logs them. */
  problems: string[]
}

// A block of the answer with its names read: the number of its source (0
// for a cut) and of its target. With no `from`, it replaces its target
// whole.
interface ResolvedBlock {
  kind: 'replace' | 'cut'
  source: number
  target: number
  from: string | null
  to: string | null
}

/** The messages of `scope` that the notes quote after the blocks and the
 *  lines of `answer`, with their cut texts. `historyNumber` is the number
 *  of the saved text of this compaction, which the marks name; null when
 *  Dez saved none (or for a caller that needs only which messages stay). */
export function messageCuts(scope: CompactionScope, answer: CompactionAnswer, historyNumber: number | null): MessageCuts {
  const final = scope.final
  if (final === null) return { quoted: [], problems: [] }
  const messages = new Map([...scope.earlier, final].map((message) => [message.number, message]))
  const known = new Set(messages.keys())
  const problems: string[] = []
  // Tells why Dez refused a block: the reason only, with no text of the user.
  const refuse = (reason: string) => {
    problems.push(`Dez refused a block of a compaction answer: ${reason}. The notes keep the words.`)
  }
  const sources = new Set<number>()
  const blocks: ResolvedBlock[] = []
  for (const block of answer.blocks) {
    const source = block.source === 'final' ? final.number : block.source
    // The source of a block stays, refused or not.
    if (source !== null && known.has(source)) sources.add(source)
    const resolved = resolvedBlock(block, source, final.number, known)
    if (typeof resolved === 'string') refuse(resolved)
    else blocks.push(resolved)
  }
  // A stable sort: the blocks of one source keep the order of the answer.
  blocks.sort((a, b) => a.source - b.source)

  const texts = new Map([...messages].map(([number, message]) => [number, message.text]))
  const wholeReplaced = new Map<number, number>()
  const coverCuts = new Set<number>()
  for (const block of blocks) {
    const message = messages.get(block.target)!
    const text = texts.get(block.target)!
    if (wholeReplaced.has(block.target)) {
      refuse('a block before it replaced its target whole')
      continue
    }
    // A block that replaces its target whole is the part that is all of
    // the text: it takes every mark of its target, so it gets the mark
    // check of a part too.
    const range = block.from === null ? { from: 0, to: text.length } : partRange(text, block.from, block.to)
    if (typeof range === 'string') {
      refuse(range)
      continue
    }
    const problem = markProblem(block, range, countingMarks(text, block.target, known))
    if (problem !== null) {
      refuse(problem)
      continue
    }
    if (text.slice(0, range.from).trim() === '' && text.slice(range.to).trim() === '') {
      if (block.kind === 'replace') wholeReplaced.set(block.target, block.source)
      else coverCuts.add(block.target)
      continue
    }
    const cut = text.slice(0, range.from) + markText({ source: block.kind === 'cut' ? null : block.source, compaction: historyNumber }) + text.slice(range.to)
    if (!sameItems(assetPieces(text, message.rule), assetPieces(cut, message.rule), (a, b) => a === b)) {
      refuse('its part holds an image, a clip, a font, or an app')
      continue
    }
    texts.set(block.target, cut)
  }

  const lines = new Map(answer.messages.map((line) => [line.number, line.decision]))
  const namedBefore = new Set(scope.earlier.flatMap(({ number, text }) => countingMarks(text, number, known).map((mark) => mark.source)))
  const staying: number[] = []
  for (const { number } of scope.earlier) {
    const line = lines.get(number)
    const newer = wholeReplaced.get(number)
    if (newer !== undefined) {
      if (line === 'keep') staying.push(number)
      else for (const holder of staying) texts.set(holder, withRenamedMarks(texts.get(holder)!, holder, known, number, newer))
      continue
    }
    const named = staying.some((holder) => countingMarks(texts.get(holder)!, holder, known).some((mark) => mark.source === number))
    if (sources.has(number) || line === 'keep' || named) {
      if (line === 'drop') problems.push('A compaction answer dropped a user message that gives the new words of a block, or that a mark names. Dez keeps it.')
      staying.push(number)
      continue
    }
    if (line === 'drop' || coverCuts.has(number) || namedBefore.has(number)) continue
    staying.push(number)
  }
  return {
    quoted: [...staying, final.number].map((number) => ({ ...messages.get(number)!, text: texts.get(number)! })),
    problems,
  }
}

// `block`, whose source is the message `source` (null for a cut), with
// its names read (`ResolvedBlock`), with `final` for the number of the
// final message; a string that tells why Dez refuses it.
function resolvedBlock(block: AnswerBlock, source: number | null, final: number, known: ReadonlySet<number>): ResolvedBlock | string {
  const target = block.target === 'final' ? final : block.target
  if (block.kind === 'replace' && (source === null || !known.has(source))) return 'its source names no message of the conversation'
  if (!known.has(target)) return 'its target names no message of the conversation'
  if (target === final) return 'its target is the final message'
  if (source !== null && source <= target) return 'its source is not newer than its target'
  if (block.from === null && (block.part || block.kind === 'cut')) return 'it names a part with no from line'
  return { kind: block.kind, source: source ?? 0, target, from: block.from, to: block.to }
}

// Why the part `range` of `block` cannot take the marks `marks` of its
// target; null when it can. A part takes whole marks only. A cut takes no
// mark of a replacement: that mark names the message that holds the new
// words. A replacement takes no mark of a newer message than its source:
// older words never win over newer ones. That is so for a replacement of
// the whole target too: when the target leaves, no mark names the newer
// message any more, and that message would leave the notes with it.
function markProblem(block: ResolvedBlock, range: TextRange, marks: readonly NotesMark[]): string | null {
  for (const mark of marks) {
    if (mark.to <= range.from || mark.from >= range.to) continue
    if (mark.from < range.from || mark.to > range.to) return 'its part cuts into a mark of Dez'
    if (block.kind === 'cut' && mark.source !== null) return 'its part takes a mark of a replacement'
    if (block.kind === 'replace' && mark.source !== null && mark.source > block.source) return 'it takes a mark of a newer message than its source'
  }
  return null
}

// `text`, the text of the message `holder`, with each counting mark that
// names the message `gone` naming the message `newer` in its place, with
// the same saved text.
function withRenamedMarks(text: string, holder: number, known: ReadonlySet<number>, gone: number, newer: number): string {
  let result = text
  for (const mark of countingMarks(text, holder, known).filter((found) => found.source === gone).reverse()) {
    result = result.slice(0, mark.from) + markText({ source: newer, compaction: mark.compaction }) + result.slice(mark.to)
  }
  return result
}

// The kind and the text of each image reference, media tag, font tag, and
// app tag of `text`, in order: a cut must not change them.
function assetPieces(text: string, rule: LinkedPathRule): string[] {
  return assetTextPieces(text, rule).flatMap((piece) => {
    if (piece.kind === 'reference') return [`reference ${text.slice(piece.from, piece.to)}`]
    if (piece.kind === 'media' || piece.kind === 'font' || piece.kind === 'app') return [`${piece.kind} ${text.slice(piece.tag.from, piece.tag.to)}`]
    return []
  })
}

interface TextRange {
  from: number
  to: number
}

// The part of `text` from the words `from` to the words `to` (both in), or
// the words `from` alone when `to` is null; a string that tells why there
// is no such part.
function partRange(text: string, from: string, to: string | null): TextRange | string {
  const starts = quoteMatches(text, from)
  if (starts.length !== 1) return starts.length === 0 ? 'its from words are not in its target' : 'its from words are in its target more than one time'
  const [start] = starts
  if (to === null) return start
  const ends = quoteMatches(text, to).filter((end) => end.from >= start.from && end.to >= start.to)
  if (ends.length !== 1) return ends.length === 0 ? 'its to words are not in its target after its from words' : 'its to words are in its target more than one time after its from words'
  return { from: start.from, to: ends[0].to }
}

// Each place of the quote `quote` in `text`, also places that overlap.
// When the quote is not in the text, the quote with no pair of quote
// marks around it: a model can put the words in quotes.
function quoteMatches(text: string, quote: string): TextRange[] {
  const found = allMatches(text, quote.trim())
  if (found.length > 0) return found
  const unquoted = withoutQuotePair(quote.trim())
  return unquoted === null ? [] : allMatches(text, unquoted)
}

// The quote marks that match each other (`quoteSource`).
const DOUBLE_QUOTES = '"“”'
const SINGLE_QUOTES = '\'‘’'

function allMatches(text: string, quote: string): TextRange[] {
  const words = quote.split(/\s+/).filter((word) => word !== '')
  if (words.length === 0) return []
  const pattern = new RegExp(words.map((word) => [...word].map(quoteSource).join('')).join('\\s+'), 'g')
  const found: TextRange[] = []
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    found.push({ from: match.index, to: match.index + match[0].length })
    pattern.lastIndex = match.index + 1
  }
  return found
}

// The regular expression source of the character `char` of a quote.
function quoteSource(char: string): string {
  if (DOUBLE_QUOTES.includes(char)) return `[${DOUBLE_QUOTES}]`
  if (SINGLE_QUOTES.includes(char)) return `[${SINGLE_QUOTES}]`
  return regExpSource(char)
}

// `quote` with no pair of quote marks or backticks around it; null when it
// has none, or nothing between them.
function withoutQuotePair(quote: string): string | null {
  if (quote.length < 3) return null
  const [first, last] = [quote[0], quote[quote.length - 1]]
  const pair = [DOUBLE_QUOTES, SINGLE_QUOTES, '`'].some((marks) => marks.includes(first) && marks.includes(last))
  const inner = quote.slice(1, -1).trim()
  return pair && inner !== '' ? inner : null
}
