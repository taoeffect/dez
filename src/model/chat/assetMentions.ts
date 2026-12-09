import { findAppTags, type AppTag } from './appTags'
import { codeRanges, inCode } from './codeRanges'
import { linkedRuleParts, partsFontTags, partsImageReferences, partsMediaTags, type LinkedRulePart } from './compaction'
import { findFontTags, type FontTag } from './fontTags'
import { findAssetMentions, type AssetMention } from './imageMentions'
import { findImageReferences, isKeptImage, type LinkedPathRule } from './images'
import { findMediaTags, type MediaTag, type MediaTagKind } from './mediaTags'
import { withoutStoredFilePaths } from './storedFilePaths'
import type { Role } from './types'

// Where a section's text can hold an `@id` mention (imageMentions.ts), and
// which image, clip, or font a mention names. Two readers need it: the
// request builder (streams/messages.ts), which sends the image of each
// mention of a user message (one time in a chat request) and the clip of
// each mention of the newest user message of a media request, and the
// editor (view/editor/mentions.ts), which shows each mention that names
// something as a chip. A chip must be true: it shows where a request takes
// a mention. So both split a text with `assetTextPieces`, and
// `namedMentions` follows the rules of the request builder
// (`sectionsToStreamMessages`, `messageClips`); a test ties the two. A
// request sends no file for a font mention: the mention and the request
// form of the font tag are text.

/** A run of a section's text: a media tag, a font tag (fontTags.ts), an
 *  app tag (appTags.ts), an image reference, a run of Markdown code
 *  (codeRanges.ts), or other text between them (a gap). `from` and `to`
 *  are offsets in that text. `kept` tells whether a reference has the kept
 *  mark of a compaction (`IMAGE_KEPT_KEY`, images.ts). A media tag or a
 *  font tag in code is text, but a request still sends it in its request
 *  form (its `src` is a path), so it is a piece of its own (`codeTag`,
 *  `codeFont`): a reader that looks for `media` or `font` never takes it
 *  for an asset. An app tag in code is a part of its code piece: it goes
 *  as it is. */
export type AssetTextPiece =
  | { kind: 'media', tag: MediaTag }
  | { kind: 'codeTag', tag: MediaTag }
  | { kind: 'font', tag: FontTag }
  | { kind: 'codeFont', tag: FontTag }
  | { kind: 'app', tag: AppTag }
  | { kind: 'reference', from: number, to: number, path: string, kept: boolean }
  | { kind: 'gap', from: number, to: number }
  | { kind: 'code', from: number, to: number }

type TagPiece = Extract<AssetTextPiece, { tag: unknown }>

/** The pieces of a section's text, in order, with no empty gap and no
 *  empty code. References are read in the text outside the tags, with
 *  `rule` (where a linked reference counts, images.ts). A reference in
 *  code is a part of its code piece. Mentions count only in a gap: the
 *  path and the metadata of a reference, the attributes of a tag, and code
 *  can hold an `@`. */
export function assetTextPieces(text: string, rule: LinkedPathRule): AssetTextPiece[] {
  const pieces: AssetTextPiece[] = []
  const code = codeRanges(text, rule)
  const add = (kind: 'gap' | 'code', from: number, to: number) => {
    if (from < to) pieces.push({ kind, from, to })
  }
  // A run of text with no tag and no reference: its code, and the gaps
  // around it. The runs come in text order, so `next` only goes forward;
  // one code range can span runs (a fence that holds a tag).
  let next = 0
  const addRun = (from: number, to: number) => {
    while (next < code.length && code[next].to <= from) next++
    let end = from
    for (let index = next; index < code.length && code[index].from < to; index++) {
      const codeFrom = Math.max(code[index].from, from)
      add('gap', end, codeFrom)
      end = Math.min(code[index].to, to)
      add('code', codeFrom, end)
    }
    add('gap', end, to)
  }
  // The text between two tags: its references, and the runs around them.
  const addText = (from: number, to: number) => {
    let end = from
    for (const reference of findImageReferences(text.slice(from, to), rule, { inCode: true })) {
      if (inCode(code, from + reference.from)) continue
      addRun(end, from + reference.from)
      end = from + reference.to
      pieces.push({ kind: 'reference', from: from + reference.from, to: end, path: reference.path, kept: isKeptImage(reference) })
    }
    addRun(end, to)
  }
  // The tag lines. A tag is a whole line, so no two tags share text, and
  // the kinds sort into text order by their starts.
  const tags: TagPiece[] = findMediaTags(text, rule, { inCode: true }).map((tag) => ({ kind: inCode(code, tag.from) ? 'codeTag' : 'media', tag }))
  const fonts = findFontTags(text, rule, { inCode: true })
  const apps = findAppTags(text, rule, { inCode: true }).filter((tag) => !inCode(code, tag.from))
  if (fonts.length > 0 || apps.length > 0) {
    for (const tag of fonts) tags.push({ kind: inCode(code, tag.from) ? 'codeFont' : 'font', tag })
    for (const tag of apps) tags.push({ kind: 'app', tag })
    tags.sort((a, b) => a.tag.from - b.tag.from)
  }
  let start = 0
  for (const piece of tags) {
    addText(start, piece.tag.from)
    pieces.push(piece)
    start = piece.tag.to
  }
  addText(start, text.length)
  return pieces
}

/** What an `@id` mention names. */
export type AssetKind = 'image' | MediaTagKind | 'font'

/** A mention that names an image, a clip, or a font of its conversation. */
export interface NamedMention extends AssetMention {
  kind: AssetKind
}

/** A section as the mention rules read it: its role and its whole text
 *  (`sectionPlainText`, content.ts).
 *
 *  `namedMentions` keeps what it reads from one section alone by the
 *  object of that section (`sectionFacts`). A caller that gives the same
 *  object again while a section stays as it is (the editor does) pays only
 *  for the sections that changed. So never change a section object after
 *  a call. */
export interface MentionSection {
  readonly role: Role
  readonly text: string
}

// Whether a request sends the line of `gap` that holds the mention at
// `from`–`to` as it is: the line holds no path that the scrub takes out.
// The scrub never reads across a line break, so one line tells it.
function requestKeepsLine(gap: string, from: number, to: number): boolean {
  // The mention starts with `@`, so the search finds the break before it.
  const lineFrom = gap.lastIndexOf('\n', from) + 1
  const lineEnd = gap.indexOf('\n', to)
  const line = gap.slice(lineFrom, lineEnd < 0 ? gap.length : lineEnd)
  return withoutStoredFilePaths(line) === line
}

/** A mention word of a gap of a section's text (`assetTextPieces`), with
 *  offsets in that text. */
interface GapMention extends AssetMention {
  gap: string
  /** The offset of `gap` in the text of the section. */
  gapFrom: number
  /** `requestKeepsLine` of the word. Null until a call asks: most `@`
   *  words name nothing (an e-mail address), and the scrub is slow. */
  keepsLine: boolean | null
}

/** What `namedMentions` reads from one section alone. */
interface SectionFacts {
  /** Whether the section was read as the first one of its conversation:
   *  only there can it be the compaction section (`linkedRuleParts`). */
  first: boolean
  parts: readonly LinkedRulePart[]
  /** The ids of its images. */
  imageIds: readonly string[]
  /** The id and the kind of each of its clips, in text order. */
  clips: ReadonlyArray<readonly [id: string, kind: MediaTagKind]>
  /** The ids of its fonts. */
  fontIds: readonly string[]
  /** The mention words of its gaps, in text order. Null until a call asks:
   *  no word names something while the conversation has no asset. */
  words: readonly GapMention[] | null
}

const NO_WORDS: readonly GapMention[] = []
const NO_MENTIONS: readonly NamedMention[] = []

const factsBySection = new WeakMap<MentionSection, SectionFacts>()

// The facts of `section`, section `index` of a conversation: read one time
// for a section object, and again only when the object comes at the other
// kind of place (first, or not first).
function sectionFacts(section: MentionSection, index: number): SectionFacts {
  const first = index === 0
  const kept = factsBySection.get(section)
  if (kept?.first === first) return kept
  const parts = linkedRuleParts(section.role, section.text, index)
  const imageIds: string[] = []
  for (const { id } of partsImageReferences(parts)) {
    if (id !== null) imageIds.push(id)
  }
  const facts: SectionFacts = {
    first,
    parts,
    imageIds,
    clips: partsMediaTags(parts).map(({ tag }) => [tag.id, tag.kind]),
    fontIds: partsFontTags(parts).map((tag) => tag.id),
    words: section.text.includes('@') ? null : NO_WORDS,
  }
  factsBySection.set(section, facts)
  return facts
}

function gapMentions(parts: readonly LinkedRulePart[]): GapMention[] {
  const words: GapMention[] = []
  for (const part of parts) {
    for (const piece of assetTextPieces(part.text, part.rule)) {
      if (piece.kind !== 'gap') continue
      const gap = part.text.slice(piece.from, piece.to)
      const gapFrom = part.from + piece.from
      for (const { from, to, id } of findAssetMentions(gap)) {
        words.push({ from: gapFrom + from, to: gapFrom + to, id, gap, gapFrom, keepsLine: null })
      }
    }
  }
  return words
}

/** For each of `sections` (a conversation, in order), the mentions of its
 *  text that name an image, a clip, or a font, in text order, with offsets
 *  in that text. The rules are the ones of a request:
 *  - A mention names the image, the clip, or the font that has its id in
 *    its own section or in a section before it, user or agent. A later
 *    section is never read. An id that more than one kind has (a hand
 *    edit) names the image, else the clip, else the font; of two clips
 *    with one id, it names the last one. An asset in code is text, and
 *    names nothing.
 *  - A mention counts only in a gap of `assetTextPieces`, so never in
 *    code.
 *  - A request reads the mentions of a gap after the path scrub
 *    (`withoutStoredFilePaths`). On a line that the scrub changes (a bare
 *    path of a stored file, a broken reference or tag), the offsets are
 *    others after it, and a word in the path is gone. So a mention on such
 *    a line is left out here.
 *
 *  So each mention here is one that a request takes when its section is
 *  the newest user message (`RequestMessages.newestUserMessage`, where no
 *  earlier message carries an image first), and only a line that the scrub
 *  changes can hold a mention of a request that is not here.
 *
 *  A call reads the text of a section only when it did not see the object
 *  of that section before (`MentionSection`). The rest is one pass over
 *  the kept ids and words, as an asset names the mentions of each section
 *  after its own. */
export function namedMentions(sections: readonly MentionSection[]): Array<readonly NamedMention[]> {
  const imageIds = new Set<string>()
  const clipKinds = new Map<string, MediaTagKind>()
  const fontIds = new Set<string>()
  return sections.map((section, index) => {
    const facts = sectionFacts(section, index)
    for (const id of facts.imageIds) imageIds.add(id)
    for (const [id, kind] of facts.clips) clipKinds.set(id, kind)
    for (const id of facts.fontIds) fontIds.add(id)
    if (imageIds.size === 0 && clipKinds.size === 0 && fontIds.size === 0) return NO_MENTIONS
    const words = facts.words ??= gapMentions(facts.parts)
    if (words.length === 0) return NO_MENTIONS

    const mentions: NamedMention[] = []
    for (const word of words) {
      const kind: AssetKind | undefined = imageIds.has(word.id) ? 'image' : (clipKinds.get(word.id) ?? (fontIds.has(word.id) ? 'font' : undefined))
      if (kind === undefined) continue
      word.keepsLine ??= requestKeepsLine(word.gap, word.from - word.gapFrom, word.to - word.gapFrom)
      if (word.keepsLine) mentions.push({ from: word.from, to: word.to, id: word.id, kind })
    }
    return mentions
  })
}
