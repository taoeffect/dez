import { oneLineCut } from '../../utils/oneLineCut'
import { fontTypeOfBytes } from './fileSignatures'

// The names of a font file (an sfnt: TrueType or OpenType) from its `name`
// table, and its glyph count from its `maxp` table. Dez reads them when the
// user adds a font (the `name` of its tag, fontTags.ts), and for
// `asset_info`. This small reader is the only code of the webview that
// reads the bytes of a font of the user: the webview never parses one
// (no `FontFace`). It follows only offsets that are inside the bytes, and a
// broken table gives no name, never a throw.
//
// A name never comes from the name of the user's file, which can hold
// private words: a request holds the name of a font as its maker wrote it.
//
// The layout of the tables:
// https://learn.microsoft.com/en-us/typography/opentype/spec/name
// https://learn.microsoft.com/en-us/typography/opentype/spec/maxp

/** The facts that the tables of a font file tell; null for a fact that the
 *  file does not tell. */
export interface FontNameFacts {
  /** The full name for people, as "Foco Bold". */
  name: string | null
  /** The family, as "Foco": the typographic family, else the family. */
  family: string | null
  /** The style in the family, as "Bold": the typographic style, else the
   *  style. */
  style: string | null
  glyphCount: number | null
}

/** The longest name that Dez keeps, in code points. */
export const MAX_FONT_NAME_LENGTH = 100

// The name ids that Dez reads.
const FAMILY = 1
const STYLE = 2
const FULL_NAME = 4
const TYPOGRAPHIC_FAMILY = 16
const TYPOGRAPHIC_STYLE = 17
const READ_NAME_IDS: ReadonlySet<number> = new Set([FAMILY, STYLE, FULL_NAME, TYPOGRAPHIC_FAMILY, TYPOGRAPHIC_STYLE])

// The sizes of the parts of the tables: the table directory (a header, then
// one record a table), and the `name` table (a header, then one record a
// name, then the texts).
const DIRECTORY_HEADER_BYTES = 12
const TABLE_RECORD_BYTES = 16
const NAME_HEADER_BYTES = 6
const NAME_RECORD_BYTES = 12

const WINDOWS_PLATFORM = 3
const MAC_PLATFORM = 1
const UNICODE_PLATFORM = 0
const US_ENGLISH = 0x409
const MAC_ROMAN = 0
const MAC_ENGLISH = 0

// The rank of a name record by its platform, encoding, and language: 0 is
// the best. Null for a record whose text Dez does not decode.
// - Windows: the symbol (0), BMP (1), and full (10) encodings, in UTF-16BE.
//   US English first.
// - Macintosh, the Roman encoding: in Mac Roman. English first.
// - Unicode: in UTF-16BE.
function recordRank(platform: number, encoding: number, language: number): number | null {
  if (platform === WINDOWS_PLATFORM && (encoding === 0 || encoding === 1 || encoding === 10)) return language === US_ENGLISH ? 0 : 3
  if (platform === MAC_PLATFORM && encoding === MAC_ROMAN) return language === MAC_ENGLISH ? 1 : 4
  if (platform === UNICODE_PLATFORM) return 2
  return null
}

function utf16Text(bytes: Uint8Array): string {
  let text = ''
  for (let index = 0; index + 1 < bytes.length; index += 2) text += String.fromCharCode((bytes[index] << 8) | bytes[index + 1])
  return text
}

// Made on the first Mac name: most fonts have Windows names.
let macRomanDecoder: TextDecoder | undefined

function macRomanText(bytes: Uint8Array): string {
  macRomanDecoder ??= new TextDecoder('macintosh')
  return macRomanDecoder.decode(bytes)
}

// A control char or a line break, which becomes a space.
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]/gu
// An editor sentinel (content.ts; U+001E is a control char above), or a
// half of a surrogate pair, which is no text. No `u` flag, so that the
// class takes the halves one by one.
const NOT_TEXT = /[\uE000-\uE003]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

// A name as Dez shows it and writes it into a tag: on one line, with only
// text chars, cut at `MAX_FONT_NAME_LENGTH`. Null for a name with nothing
// left.
function cleanName(text: string): string | null {
  return oneLineCut(text.replace(BREAKS, ' ').replace(NOT_TEXT, ''), MAX_FONT_NAME_LENGTH) || null
}

function tagAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
}

// The range of the table `tag`, when the whole table is inside the bytes.
// `fontTypeOfBytes` checked that the table directory is.
function tableRange(bytes: Uint8Array, view: DataView, tag: string): { from: number, to: number } | null {
  const count = view.getUint16(4)
  for (let index = 0; index < count; index++) {
    const record = DIRECTORY_HEADER_BYTES + TABLE_RECORD_BYTES * index
    if (tagAt(bytes, record) !== tag) continue
    const from = view.getUint32(record + 8)
    const to = from + view.getUint32(record + 12)
    return to <= bytes.length ? { from, to } : null
  }
  return null
}

// The best text of each name id of `READ_NAME_IDS` that the `name` table
// holds (`recordRank`), cleaned. A record whose text is not inside the
// table, or is empty once cleaned, does not count.
function nameTexts(bytes: Uint8Array, view: DataView): Map<number, string> {
  const texts = new Map<number, { rank: number, text: string }>()
  const table = tableRange(bytes, view, 'name')
  if (table === null || table.to - table.from < NAME_HEADER_BYTES) return new Map()
  const fittingRecords = Math.floor((table.to - table.from - NAME_HEADER_BYTES) / NAME_RECORD_BYTES)
  const count = Math.min(view.getUint16(table.from + 2), fittingRecords)
  const textsFrom = table.from + view.getUint16(table.from + 4)
  for (let index = 0; index < count; index++) {
    const record = table.from + NAME_HEADER_BYTES + NAME_RECORD_BYTES * index
    const platform = view.getUint16(record)
    const nameId = view.getUint16(record + 6)
    const rank = recordRank(platform, view.getUint16(record + 2), view.getUint16(record + 4))
    if (!READ_NAME_IDS.has(nameId) || rank === null || rank >= (texts.get(nameId)?.rank ?? Infinity)) continue
    const from = textsFrom + view.getUint16(record + 10)
    const to = from + view.getUint16(record + 8)
    if (to > table.to) continue
    const raw = bytes.subarray(from, to)
    const text = cleanName(platform === MAC_PLATFORM ? macRomanText(raw) : utf16Text(raw))
    if (text !== null) texts.set(nameId, { rank, text })
  }
  return new Map([...texts].map(([nameId, { text }]) => [nameId, text]))
}

// The number of glyphs of the `maxp` table: its second field.
function glyphCount(bytes: Uint8Array, view: DataView): number | null {
  const table = tableRange(bytes, view, 'maxp')
  return table === null || table.to - table.from < 6 ? null : view.getUint16(table.from + 4)
}

/** The names and the glyph count of the font file `bytes`. The full name
 *  is the one of the font (name id 4), else its family and its style. All
 *  facts are null for bytes that are no single font file
 *  (`fontTypeOfBytes`). */
export function fontNameFacts(bytes: Uint8Array): FontNameFacts {
  if (fontTypeOfBytes(bytes) === null) return { name: null, family: null, style: null, glyphCount: null }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const names = nameTexts(bytes, view)
  const family = names.get(TYPOGRAPHIC_FAMILY) ?? names.get(FAMILY) ?? null
  const style = names.get(TYPOGRAPHIC_STYLE) ?? names.get(STYLE) ?? null
  return {
    name: names.get(FULL_NAME) ?? (family === null ? null : cleanName(style === null ? family : `${family} ${style}`)),
    family,
    style,
    glyphCount: glyphCount(bytes, view),
  }
}
