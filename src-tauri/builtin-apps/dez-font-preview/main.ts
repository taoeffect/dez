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
// - sample: the line of the card (SAMPLE_TEXT).
// - specimen: the lines of the zoom (SPECIMEN_TEXTS), in their order.
// Each line is { d, x, y, width, height }: `d` is the SVG path data of its
// glyphs, with the baseline at y 0, the line start at x 0, and y down. The
// other fields are the box that holds the advance of the line and the line
// box of the font (from its ascender to its descender), grown to hold each
// glyph: the viewBox of the line. A glyph that the font lacks draws as its
// .notdef glyph.
// A font that does not parse gets { error } in place of the preview, and
// the run goes on with the next font.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parse } from 'opentype.js'

export const APP = 'dez-font-preview'

// The texts of the previews. A change of a text needs a new version of the
// previews that Dez keeps (src/controller/fontPreviews.ts).
export const SAMPLE_TEXT = 'A quick brown fox jumped...'
// "jumps", not "jumped" as in the sample: "jumped" lacks the letter "s".
export const SPECIMEN_TEXTS = [
  'A quick brown fox jumps over the lazy dog',
  'A QUICK BROWN FOX JUMPS OVER THE LAZY DOG',
  '0123456789',
  '! ? & @ # $ % * ( ) [ ] { } . , ; : \' " - + = / \\ < > _ ~',
] as const

/** The em size of the lines: a size of 100 with two decimals keeps a
 *  point within a ten-thousandth of the em. */
export const PREVIEW_SIZE = 100

const RENDER_OPTIONS = { kerning: true }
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
type PathCommand = ReturnType<Font['getPath']>['commands'][number]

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

// One line of `text` in `font` at the em size PREVIEW_SIZE, with its box.
function previewLine(font: Font, text: string): PreviewLine {
  const path = font.getPath(text, 0, 0, PREVIEW_SIZE, RENDER_OPTIONS)
  const d = pathData(path.commands)
  // The box of the glyphs; (0, 0) for a line that draws nothing.
  const glyphs = path.getBoundingBox()
  const scale = PREVIEW_SIZE / font.unitsPerEm
  const left = Math.min(0, glyphs.x1)
  const right = Math.max(font.getAdvanceWidth(text, PREVIEW_SIZE, RENDER_OPTIONS), glyphs.x2)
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
    return { size: PREVIEW_SIZE, sample: previewLine(font, SAMPLE_TEXT), specimen: SPECIMEN_TEXTS.map((text) => previewLine(font, text)) }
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
      : `@${id}: the sample and ${SPECIMEN_TEXTS.length} specimen lines, in output/${file}.`)
  }
  return lines.join('\n')
}
