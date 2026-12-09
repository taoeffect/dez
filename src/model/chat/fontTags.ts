import { fileNameOf } from '../../utils/fileName'
import { MARKER_ATTRIBUTES, escapeMarkerAttribute, markerAttributes } from '../../utils/markerAttribute'
import { seriesText } from '../../utils/seriesText'
import { codeRanges, inCode } from './codeRanges'
import { stripLiveSentinels } from './content'
import { IMAGE_ID_SOURCE, KEPT_MARK_VALUE, type LinkedPathRule } from './images'
import { MEDIA_KEPT_ATTRIBUTE, type MediaTagAttribute } from './mediaTags'

// A font file that the user pasted or dropped is an asset, and plain text,
// as a clip is: no content node kind and no sentinel. It is one
// self-closing tag on a line of its own. Conversation files and clipboard
// text hold it as it is. This module is the one place that writes and
// recognizes it.
//
//   <dez:font id="f" type="font/ttf" src="/home/u/.config/dez/assets/fonts/k3x9.ttf" name="Foco Bold"/>
//
// - A tag is one whole line: it starts at the text start or after `\n`, and
//   ends at the text end or before `\n`. A tag with no valid `id`, or with a
//   `type` that is no font type, is plain text, so the user sees that it is
//   not valid.
// - Attributes (the grammar of markerAttribute.ts), written in this order:
//   - `id`: the font's short name in its conversation, from the one id
//     sequence of the images and the clips (mediaIds.ts). It never changes.
//   - `type`: `font/ttf` or `font/otf`, from the bytes of the file
//     (`fontTypeOfBytes`, fileSignatures.ts).
//   - `src`: the stored file, an absolute path directly in
//     `STORED_FONT_FOLDER` of the app folder. Dez copies each font that the
//     user adds, and links none. So a `src` that is no stored font of this
//     app folder (`storedFontFile`) names no font, and Dez reads no other
//     file through a font tag, also when a hand edit or a paste wrote it.
//   - `name`: the name of the font from its own tables (fontNames.ts),
//     never the name of the user's file. A font that tells none has no
//     `name`.
//   - Any other attribute is metadata that the tag code does not read, as
//     the mark of a compaction (`kept`). A rewrite (read a tag, change
//     fields, write it) keeps it, after the known attributes and in its
//     order.
// - A tag in Markdown code (codeRanges.ts) is text: no card, and no font
//   for a run. Only a user text can hold one: in any other text, a tag line
//   is a line of Dez, which ends code. The id sequence still reads it, so
//   that its id stays taken.
// - Answer text from a model is escaped (`ModelTextEscaper`, toolBlocks.ts),
//   so a model cannot write a tag. No Dez tool makes a font.
// - A provider gets only the request form (`fontTagRequestText`): the id,
//   the type, and the name. They never change for one tag, so an earlier
//   message keeps its bytes (prompt cache). A tag in code goes in its
//   request form too: it is text, but its whole text holds the path of the
//   file.
// - Before fonts were assets, a dropped font was a data file of the work
//   folder (dataFiles.ts), and the text held the path of its copy, as
//   `/work/data-2.ttf`. Such a path stays plain text: no tag, no id, and
//   no card. `video ffmpeg` still takes it in `fonts` (videoFonts.ts), as
//   it takes a font file that the code of a run wrote.

/** The name of the tag, for the escape of model text. */
export const FONT_TAG_NAME = 'dez:font'

/** The types of the font files that Dez stores: a single TrueType or
 *  OpenType font (`fontTypeOfBytes`, fileSignatures.ts). */
export const FONT_TYPES = ['font/ttf', 'font/otf'] as const

export type FontType = typeof FONT_TYPES[number]

/** The folder of the stored fonts, relative to the app folder. The path
 *  regex below is built from this name, so nothing else spells it. */
export const STORED_FONT_FOLDER = 'assets/fonts'

/** The endings of the font files that a paste or a drop stores as fonts.
 *  Either ending takes either kind of font: the stored copy gets the
 *  ending of the type of its bytes (`fontExtension`). */
export const FONT_FILE_EXTENSIONS = ['ttf', 'otf'] as const

export type FontFileExtension = typeof FONT_FILE_EXTENSIONS[number]

/** The endings of the font files, for a text: ".ttf or .otf". */
export const FONT_FILE_ENDINGS_TEXT = seriesText(FONT_FILE_EXTENSIONS.map((extension) => `.${extension}`), 'or')

/** The largest font file that a paste or a drop stores. A larger file is
 *  left out without being read. */
export const MAX_FONT_FILE_BYTES = 50 * 1024 ** 2

/** Whether the name `fileName` ends as a font file, in any case. */
export function isFontFileName(fileName: string): boolean {
  const extension = /\.([A-Za-z0-9]+)$/.exec(fileName)?.[1].toLowerCase()
  return FONT_FILE_EXTENSIONS.some((known) => known === extension)
}

/** Regex source of the end of every stored font's path: the font folder
 *  and a stored file name with any extension. No capture groups. The
 *  folder name holds only letters and `/`, which a regex takes as they
 *  are. */
export const STORED_FONT_PATH_END_SOURCE = String.raw`${STORED_FONT_FOLDER}\/[A-Za-z0-9_-]+\.[A-Za-z0-9]+`

// An absolute path, on one line, that ends with a stored font's path.
const STORED_FONT_PATH = new RegExp(String.raw`^\/(?:[^\r\n]*\/)?${STORED_FONT_PATH_END_SOURCE}$`)

/** The app-file path (`assets/fonts/<file>`, relative to the app folder) of
 *  a path that is directly in the font folder of the app folder `appDir`.
 *  Null for any other path, such as a tag copied from another home: a file
 *  of that name in this folder is another font, so Dez must neither read
 *  nor delete it for that tag. */
export function storedFontFile(path: string, appDir: string): string | null {
  if (!STORED_FONT_PATH.test(path)) return null
  const file = `${STORED_FONT_FOLDER}/${fileNameOf(path)}`
  return path === `${appDir}/${file}` ? file : null
}

/** The extension of the stored file of a font of the type `type`. */
export function fontExtension(type: FontType): FontFileExtension {
  return type === 'font/otf' ? 'otf' : 'ttf'
}

/** What a font card shows of the stored file of its font
 *  (`dez.controller/fonts/facts`): the size of the file, in bytes. */
export interface StoredFontFacts {
  bytes: number
}

/** One font, as a tag holds it. A field that is null has no attribute. */
export interface FontTagData {
  id: string
  type: FontType
  src: string | null
  name: string | null
  /** The other attributes, in text order. A name must fit the attribute
   *  grammar (markerAttribute.ts); one with the name of a field above is
   *  not written. */
  other: readonly MediaTagAttribute[]
}

/** One tag in a text. */
export interface FontTag extends FontTagData {
  /** Offset of the `<`. */
  from: number
  /** Offset after the `>`. */
  to: number
}

/** A run of a text: plain text, or one font tag. */
export type FontTextPiece =
  | { kind: 'text'; text: string }
  | { kind: 'font'; tag: FontTag }

const TAG_START = `<${FONT_TAG_NAME}`
// Tested on one line only, so the `\s` of the attribute rule cannot cross a
// line break. The group holds the attributes. The attribute rule needs a
// space after the tag name, so a longer name (`dez:fonts`) is no tag.
const TAG_LINE = new RegExp(String.raw`^${TAG_START}(${MARKER_ATTRIBUTES})\/>$`)
const FONT_ID = new RegExp(`^${IMAGE_ID_SOURCE}$`)
// The attributes of the fields, in the order of a written tag.
const FIELD_ATTRIBUTES: readonly string[] = ['id', 'type', 'src', 'name']

function isFontType(type: string | undefined): type is FontType {
  return FONT_TYPES.some((known) => known === type)
}

// The text of a tag with these attributes, in this order. Live sentinels in
// doc text break the editor's section and pill scan, and the name comes
// from a file of the user, so the writer removes them.
function tagText(attributes: Iterable<readonly [string, string]>): string {
  let tag = TAG_START
  for (const [name, value] of attributes) tag += ` ${name}="${escapeMarkerAttribute(stripLiveSentinels(value))}"`
  return `${tag}/>`
}

/** The text of a tag: one line, with live sentinels removed from every
 *  value. */
export function fontTagText(tag: FontTagData): string {
  // A Map keeps the first position of a name, and the fields come first.
  const attributes = new Map<string, string>([['id', tag.id], ['type', tag.type]])
  if (tag.src !== null) attributes.set('src', tag.src)
  if (tag.name !== null) attributes.set('name', tag.name)
  for (const { name, value } of tag.other) {
    if (!FIELD_ATTRIBUTES.includes(name)) attributes.set(name, value)
  }
  return tagText(attributes)
}

/** The text of `tag` with the kept mark of a compaction
 *  (`MEDIA_KEPT_ATTRIBUTE`, as for a clip), or with none. Its other
 *  attributes stay, in their order. */
export function fontTagTextWithKeptMark(tag: FontTagData, kept: boolean): string {
  const others = tag.other.filter((attribute) => attribute.name !== MEDIA_KEPT_ATTRIBUTE)
  return fontTagText({ ...tag, other: kept ? [...others, { name: MEDIA_KEPT_ATTRIBUTE, value: KEPT_MARK_VALUE }] : others })
}

/** A tag as a provider gets it: only its `id`, its `type`, and its `name`.
 *  The path of the file holds the user's name and folders, and a mark that
 *  a tag gets later (`kept`) must not change the bytes of an earlier
 *  message (prompt cache). */
export function fontTagRequestText(tag: Pick<FontTagData, 'id' | 'type' | 'name'>): string {
  const attributes: [string, string][] = [['id', tag.id], ['type', tag.type]]
  if (tag.name !== null) attributes.push(['name', tag.name])
  return tagText(attributes)
}

// The tag that is the whole of `line`; null when the line is not a tag. An
// attribute with an empty value reads as one that is not there.
function readTag(line: string): FontTagData | null {
  const match = TAG_LINE.exec(line)
  if (!match) return null
  const attributes = markerAttributes(match[1])
  const id = attributes.get('id')
  const type = attributes.get('type')
  if (id === undefined || !FONT_ID.test(id) || !isFontType(type)) return null
  const other: MediaTagAttribute[] = []
  for (const [name, value] of attributes) {
    if (!FIELD_ATTRIBUTES.includes(name)) other.push({ name, value })
  }
  return { id, type, src: attributes.get('src') || null, name: attributes.get('name') || null, other }
}

/** The font tags in a text whose linked paths count by `rule` (the rule
 *  tells whether the text can hold Markdown code, codeRanges.ts), in
 *  order. A tag in code is text, so it is not here, unless
 *  `options.inCode` is set (see the top of this file). */
export function findFontTags(text: string, rule: LinkedPathRule, options: { inCode?: boolean } = {}): FontTag[] {
  const tags: FontTag[] = []
  for (let from = text.indexOf(TAG_START); from >= 0;) {
    if (from > 0 && text[from - 1] !== '\n') {
      from = text.indexOf(TAG_START, from + 1)
      continue
    }
    const lineEnd = text.indexOf('\n', from)
    const to = lineEnd < 0 ? text.length : lineEnd
    const tag = readTag(text.slice(from, to))
    if (tag) tags.push({ ...tag, from, to })
    // The rest of this line holds no line start.
    from = text.indexOf(TAG_START, to)
  }
  // In a text that is not a user text, a tag line is a line of Dez, which
  // no code holds (codeRanges.ts), so it needs no parse.
  if (tags.length === 0 || options.inCode || rule !== 'user') return tags
  const code = codeRanges(text, rule)
  return code.length === 0 ? tags : tags.filter((tag) => !inCode(code, tag.from))
}

/** A text as its plain-text and font tag pieces, in order, with the tags
 *  of `findFontTags`. Empty text pieces are left out; whitespace is
 *  kept. */
export function splitFontTags(text: string, rule: LinkedPathRule, options: { inCode?: boolean } = {}): FontTextPiece[] {
  const pieces: FontTextPiece[] = []
  let start = 0
  for (const tag of findFontTags(text, rule, options)) {
    if (tag.from > start) pieces.push({ kind: 'text', text: text.slice(start, tag.from) })
    pieces.push({ kind: 'font', tag })
    start = tag.to
  }
  if (start < text.length) pieces.push({ kind: 'text', text: text.slice(start) })
  return pieces
}

/** A text as a provider gets it: each font tag in its request form
 *  (`fontTagRequestText`), also a tag in code (see the top of this file),
 *  and the rest as it is. Give it the whole text of a section: a tag
 *  counts only at a line start of that text. */
export function fontTagsForRequest(text: string): string {
  return splitFontTags(text, 'user', { inCode: true }).map((piece) => (piece.kind === 'text' ? piece.text : fontTagRequestText(piece.tag))).join('')
}

/** The text that stands for a font in history previews and Markdown text:
 *  `[font Foco Bold]`, or `[font]` for a font with no name. */
export function fontTagLabel(name: string | null): string {
  return name === null ? '[font]' : `[font ${name}]`
}

/** A text whose linked paths count by `rule`, with each font tag replaced
 *  by the text that `label` gives for it: the label of its name when there
 *  is none. A tag in code stays as its text. */
export function labelFontTags(text: string, rule: LinkedPathRule, label: (tag: FontTag) => string = (tag) => fontTagLabel(tag.name)): string {
  return splitFontTags(text, rule).map((piece) => (piece.kind === 'text' ? piece.text : label(piece.tag))).join('')
}
