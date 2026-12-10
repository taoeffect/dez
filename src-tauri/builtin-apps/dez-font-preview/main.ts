// dez-font-preview: the pictures of the font cards of Dez, as SVG path
// data. Dez runs it for the fonts that wait for a card
// (src/controller/fontPreviews.ts); a model can run it too, but has no
// use for it.
//
// Why a script app: Dez parses a font of the user only here, in the
// confined Deno run, and never gives it to the font parser of the webview.
// Dez checks each number and each path command of the files before it
// draws them.
//
// Inputs: one or more fonts. Parameters: none.
//
// For each font it writes output/<id>.json, with the fields:
// - size: the em size of the lines, in the units of the paths.
// - sample: the line of the card.
// - specimen: the lines of the zoom, 1 to 4, in their order.
// A font that has each character of the Latin texts, the space too, gets
// them: SAMPLE_TEXT, and the two SPECIMEN_PANGRAMS, SPECIMEN_DIGITS, and
// the SPECIMEN_SIGNS that it has. Another font (Hebrew, Arabic, symbols)
// gets its own characters in their place (`ownCharacters`), and the digits
// when it has all ten; a font with no space glyph gets a gap for each space
// between its characters. So no line draws the .notdef box of a character
// that the font lacks.
// Each line is { d, x, y, width, height }: `d` is the SVG path data of its
// glyphs, with the baseline at y 0, the line start at x 0, and y down. The
// other fields are the box that holds the advance of the line and the line
// box of the font (from its ascender to its descender), grown to hold each
// glyph: the viewBox of the line.
// `d` holds the plain outlines of the glyphs, as Dez draws a line in one
// color: a color font (COLR layers, SVG glyphs) gets them too.
// A font that does not parse gets { error } in place of the preview, and
// the run goes on with the next font.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parse, Path, type Glyph } from 'opentype.js'

export const APP = 'dez-font-preview'

// The texts of the previews. A change of a text, or of the way that the app
// picks and draws the lines, needs a new version of the previews that Dez
// keeps (FONT_PREVIEW_VERSION, src/model/chat/fontPreviews.ts).
export const SAMPLE_TEXT = 'A quick brown fox jumped...'
// "jumps", not "jumped" as in the sample: "jumped" lacks the letter "s".
export const SPECIMEN_PANGRAMS = [
  'A quick brown fox jumps over the lazy dog',
  'A QUICK BROWN FOX JUMPS OVER THE LAZY DOG',
] as const
export const SPECIMEN_DIGITS = '0123456789'
export const SPECIMEN_SIGNS = '! ? & @ # $ % * ( ) [ ] { } . , ; : \' " - + = / \\ < > _ ~'

// The most characters of a font in its sample, and in each of its specimen
// lines, when it shows its own characters; and the most such lines.
const SAMPLE_CHARACTERS = 16
const SPECIMEN_CHARACTERS = 22
const SPECIMEN_CHARACTER_LINES = 2
// The kinds of the characters that stand in for the Latin texts, in order: a
// font shows the first kind that it has. Letters, but no modifier letter
// (such as "ʼ", which looks like a sign); then symbols, for a font of
// symbols; then digits and punctuation.
const OWN_CHARACTER_KINDS = [/[\p{Lu}\p{Ll}\p{Lt}\p{Lo}]/u, /\p{S}/u, /[\p{N}\p{P}]/u]
// The scripts that run from right to left.
const RIGHT_TO_LEFT = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u
// opentype.js has no code yet for some lookups of the layout features
// (JetBrains Mono, Noto Sans Arabic). It throws on them with any options,
// and its error text says so.
const UNKNOWN_LOOKUP = / not (?:yet )?supported/

/** The em size of the lines: a size of 100 with two decimals keeps a
 *  point within a ten-thousandth of the em. */
export const PREVIEW_SIZE = 100

// Plain outlines only: the preview is a one-color mask. opentype.js puts a
// color glyph (COLR) into layers that `path.commands` lacks, and draws the
// SVG glyph of a font with `DOMParser`, which Deno lacks: that promise
// rejects with no handler, and Deno ends the run.
const GLYPH_OPTIONS = { drawLayers: false, drawSVG: false }
const RENDER_OPTIONS = { kerning: true, ...GLYPH_OPTIONS }
const ERROR_TEXT_LENGTH = 300

/** What a run gives the code (only the parts that this app reads). */
interface Dez {
  inputs: readonly { id: string, kind: string, path: string }[]
  outputFolder: string
}

/** A line of a preview, as the file of a font holds it. */
export interface PreviewLine {
  d: string
  x: number
  y: number
  width: number
  height: number
}

export type FontPreviewFile = { size: number, sample: PreviewLine, specimen: PreviewLine[] } | { error: string }

type Font = ReturnType<typeof parse>
type FontGlyph = InstanceType<typeof Glyph>
type LinePath = ReturnType<Font['getPath']>
type PathCommand = LinePath['commands'][number]

/** The text of a line, and whether it is drawn with the layout features
 *  and the kerning of the font (`linePath`). */
export interface LineText {
  text: string
  shaped: boolean
}

const rounded = (value: number) => Math.round(value * 100) / 100

function finite(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('the font gives a glyph a point that is no finite number')
  return value
}

// The numbers of one path command, as SVG path data writes them: two
// decimals, and no space before a minus sign.
function numbersText(values: readonly number[]): string {
  let text = ''
  for (const [index, value] of values.entries()) {
    const shown = rounded(finite(value))
    text += (index > 0 && shown >= 0 ? ' ' : '') + String(shown)
  }
  return text
}

// The SVG path data of the commands of a path. Dez's own writer, not
// `Path.toPathData` of opentype.js: that writes "NaN" for a number whose
// fraction JavaScript prints with an exponent (its `roundDecimal`).
function pathData(commands: readonly PathCommand[]): string {
  let d = ''
  for (const command of commands) {
    if (command.type === 'M' || command.type === 'L') d += command.type + numbersText([command.x, command.y])
    else if (command.type === 'Q') d += `Q${numbersText([command.x1, command.y1, command.x, command.y])}`
    else if (command.type === 'C') d += `C${numbersText([command.x1, command.y1, command.x2, command.y2, command.x, command.y])}`
    else if (command.type === 'Z') d += 'Z'
    else throw new RangeError(`the font gives a glyph the path command ${JSON.stringify(command.type)}`)
  }
  return d
}

// Whether the font has a glyph for each character of `text`, the spaces
// too: a shaped line draws the .notdef glyph for a space that it lacks.
function hasEach(font: Font, text: string): boolean {
  for (const char of text) if (!font.hasChar(char)) return false
  return true
}

// The first `count` characters of the font, in the order of their code
// points, of the first kind of OWN_CHARACTER_KINDS that it has; none for a
// font that maps no such character. A compatibility form (an Arabic or
// Hebrew presentation form, a ligature such as "ﬁ", a full-width letter) is
// left out: its plain character is in the list.
function ownCharacters(font: Font, count: number): string[] {
  const glyphIndexMap: Record<number, number> = font.tables.cmap.glyphIndexMap
  const codes = Object.keys(glyphIndexMap).map(Number).filter((code) => code <= 0x10ffff && glyphIndexMap[code] > 0).sort((a, b) => a - b)
  const found: string[][] = OWN_CHARACTER_KINDS.map(() => [])
  for (const code of codes) {
    const char = String.fromCodePoint(code)
    if (char.normalize('NFKC') !== char) continue
    const kind = OWN_CHARACTER_KINDS.findIndex((pattern) => pattern.test(char))
    if (kind < 0 || found[kind].length === count) continue
    found[kind].push(char)
    if (kind === 0 && found[0].length === count) break
  }
  return found.find((chars) => chars.length > 0) ?? []
}

// The characters `chars` of a font as lines of at most `perLine`, spaced,
// and at most `lines` lines. The characters of a script that runs from
// right to left go so, as a browser shows them: the app draws such a line
// glyph by glyph, with no bidi of opentype.js.
function characterLines(chars: readonly string[], perLine: number, lines: number): LineText[] {
  const rightToLeft = RIGHT_TO_LEFT.test(chars[0])
  const result: LineText[] = []
  for (let start = 0; start < chars.length && result.length < lines; start += perLine) {
    const line = chars.slice(start, start + perLine)
    result.push({ text: (rightToLeft ? line.reverse() : line).join(' '), shaped: false })
  }
  return result
}

// The lines of the sample and of the specimen of a font (see the top of
// this file).
export function previewTexts(font: Font): { sample: LineText, specimen: LineText[] } {
  const shaped = (text: string): LineText => ({ text, shaped: true })
  const digits = hasEach(font, SPECIMEN_DIGITS) ? [shaped(SPECIMEN_DIGITS)] : []
  if ([SAMPLE_TEXT, ...SPECIMEN_PANGRAMS].every((text) => hasEach(font, text))) {
    const signs = SPECIMEN_SIGNS.split(' ').filter((sign) => font.hasChar(sign)).join(' ')
    return { sample: shaped(SAMPLE_TEXT), specimen: [...SPECIMEN_PANGRAMS.map(shaped), ...digits, ...(signs ? [shaped(signs)] : [])] }
  }
  const chars = ownCharacters(font, SPECIMEN_CHARACTERS * SPECIMEN_CHARACTER_LINES)
  if (chars.length === 0) throw new RangeError('the font maps no letter, digit, sign, or symbol to a glyph')
  return {
    sample: characterLines(chars.slice(0, SAMPLE_CHARACTERS), SAMPLE_CHARACTERS, 1)[0],
    specimen: [...characterLines(chars, SPECIMEN_CHARACTERS, SPECIMEN_CHARACTER_LINES), ...digits],
  }
}

// The path of a line, and its advance, at the em size PREVIEW_SIZE. A shaped
// line gets the layout features and the kerning of the font. A line that is
// not shaped, or whose features opentype.js cannot apply (UNKNOWN_LOOKUP),
// gets the glyph of each character after the advance of the one before, and
// a gap for a space that the font lacks.
function linePath(font: Font, { text, shaped }: LineText): { path: LinePath, advance: number } {
  if (shaped) {
    try {
      // One `forEachGlyph` gives both: `getPath` and `getAdvanceWidth` of
      // opentype.js would each shape the line again.
      const path = new Path()
      const advance = font.forEachGlyph(text, 0, 0, PREVIEW_SIZE, RENDER_OPTIONS, (glyph: FontGlyph, x: number, y: number, size: number) => {
        path.extend(glyph.getPath(x, y, size, RENDER_OPTIONS, font))
      })
      return { path, advance }
    } catch (error) {
      if (!(error instanceof Error && UNKNOWN_LOOKUP.test(error.message))) throw error
    }
  }
  const scale = PREVIEW_SIZE / font.unitsPerEm
  const path = new Path()
  const hasSpace = font.hasChar(' ')
  let advance = 0
  for (const char of text) {
    // A quarter of the em: about the space of a text font.
    if (char === ' ' && !hasSpace) {
      advance += PREVIEW_SIZE / 4
      continue
    }
    const glyph = font.charToGlyph(char)
    path.extend(glyph.getPath(advance, 0, PREVIEW_SIZE, GLYPH_OPTIONS, font))
    advance += (glyph.advanceWidth ?? 0) * scale
  }
  return { path, advance }
}

// One line of a font at the em size PREVIEW_SIZE, with its box.
function previewLine(font: Font, line: LineText): PreviewLine {
  const { path, advance } = linePath(font, line)
  const d = pathData(path.commands)
  // The box of the glyphs; (0, 0) for a line that draws nothing.
  const glyphs = path.getBoundingBox()
  const scale = PREVIEW_SIZE / font.unitsPerEm
  const left = Math.min(0, glyphs.x1)
  const right = Math.max(advance, glyphs.x2)
  // The ascender is above the baseline and the descender below it, so a
  // font that gives either the other sign gets its line box from the
  // glyphs alone.
  const top = Math.min(-Math.max(0, font.ascender) * scale, glyphs.y1)
  const bottom = Math.max(-Math.min(0, font.descender) * scale, glyphs.y2)
  // Rounded as the points of `d` are, to a hundredth: a glyph can pass the
  // box by that much, which is far less than a pixel at the sizes of Dez.
  return {
    d,
    x: rounded(finite(left)),
    y: rounded(finite(top)),
    width: rounded(finite(right - left)),
    height: rounded(finite(bottom - top)),
  }
}

// The text of the error of a font, on one line, for Dez's log: the error of
// opentype.js for bytes that are no font holds those bytes.
function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const text = message.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return text.length > ERROR_TEXT_LENGTH ? `${text.slice(0, ERROR_TEXT_LENGTH - 1)}…` : text || 'an unknown error'
}

async function fontPreview(path: string): Promise<FontPreviewFile> {
  try {
    const bytes = await readFile(path)
    // lowMemory: opentype.js reads a glyph only when a line draws it. A
    // CJK font parsed in full takes about 250 MB of the 512 MB heap of a
    // run.
    const font = parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { lowMemory: true })
    const { sample, specimen } = previewTexts(font)
    return { size: PREVIEW_SIZE, sample: previewLine(font, sample), specimen: specimen.map((line) => previewLine(font, line)) }
  } catch (error) {
    return { error: errorText(error) }
  }
}

export default async function main(parameters: Record<string, unknown>, dez: Dez): Promise<string> {
  if (Object.keys(parameters).length > 0) throw new RangeError(`${APP} takes no parameter: give only the ids of fonts in \`inputs\`, as in "@f".`)
  if (dez.inputs.length === 0) throw new RangeError(`${APP} needs one or more fonts: give their ids in \`inputs\`, as in "@f".`)
  const notFont = dez.inputs.find(({ kind }) => kind !== 'font')
  if (notFont) throw new RangeError(`${APP} takes only fonts, and @${notFont.id} is no font: give only the ids of fonts in \`inputs\`.`)

  await mkdir(dez.outputFolder, { recursive: true })
  const lines = []
  for (const { id, path } of dez.inputs) {
    const preview = await fontPreview(path)
    const file = `${id}.json`
    await writeFile(`${dez.outputFolder}/${file}`, JSON.stringify(preview))
    lines.push('error' in preview
      ? `@${id}: no preview (${preview.error}), in output/${file}.`
      : `@${id}: the sample and ${preview.specimen.length} specimen line${preview.specimen.length === 1 ? '' : 's'}, in output/${file}.`)
  }
  return lines.join('\n')
}
