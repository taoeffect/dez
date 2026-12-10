import * as z from 'zod'
import { fileNameOf } from '../../utils/fileName'

// The previews of a font: the sample line of its card and the specimen
// lines of its zoom, as SVG path data. A font is a stored font
// (fontTags.ts), or a font that Dez ships (the Fonts page of Help). The
// built-in app dez-font-preview writes them in a confined Deno run
// (src-tauri/builtin-apps/dez-font-preview/main.ts), and
// `dez.controller/fonts/preview` (controller/fontPreviews.ts) runs it. Dez
// parses a font only there, never in the webview, so the page gets only
// what passes the check here: numbers in a range, and path data with only
// the commands, digits, and signs that the app writes. The SVG text of a
// view is made here from these checked parts alone.
//
// The preview of a stored font is kept in Dez's folder in the OS cache,
// one file for each stored font (`fontPreviewCachePath`), so that a later
// start of Dez does not run Deno again. Delete Unreferenced Files deletes
// a preview whose font file name no text holds, or of an old version
// (unusedFiles.ts); the trash of a font deletes its preview
// (`dez.controller/fonts/delete`). The preview of a shipped font is kept
// in memory only: a kept file would need a cleanup rule of its own, and
// the names of the shipped fonts are of the form of the kept previews
// (`CACHE_FILE_NAME`), so the cleanup would take them for stored fonts.

/** The version of the previews that Dez keeps. A change of the app or of
 *  its texts (`SAMPLE_TEXT`, `SPECIMEN_PANGRAMS`, … of the app) raises it,
 *  so that each font gets a new preview. Version 2: a font that lacks the
 *  Latin texts shows its own characters. Version 3: a color font shows its
 *  plain outlines (version 2 kept a blank preview of a COLR font). Version
 *  4: a font with no space glyph draws no .notdef box for its spaces. */
export const FONT_PREVIEW_VERSION = 4

/** The folder of the kept previews, in Dez's folder in the OS cache. */
export const FONT_PREVIEW_CACHE_FOLDER = 'font-previews'

/** The font of a preview: a stored font by the `src` of its tag, or a
 *  font that Dez ships by its file name (a key of
 *  `src-tauri/fonts/manifest.json`). */
export type FontPreviewSource =
  | { kind: 'stored', src: string }
  | { kind: 'shipped', file: string }

/** The most bytes of a preview file that Dez reads: a detailed font gives
 *  long path data (Foco Bold gives 81 KB). */
export const FONT_PREVIEW_MAX_BYTES = 4 * 1024 ** 2

// The most specimen lines: the two pangrams, the digits, and the signs. A
// font that lacks some of them has fewer (see the app).
const FONT_SPECIMEN_MAX_LINES = 4

// The most characters of the error text of a font that did not parse (the
// app cuts its texts to 300).
const MAX_ERROR_LENGTH = 300
// The largest number of a box. The em size is 100, so a real font is far
// inside it.
const MAX_COORDINATE = 1e6
// The path data that the app writes: the commands M, L, Q, C, and Z, and
// numbers with no exponent, split by spaces and minus signs. Nothing else
// may reach the SVG text, which `fontPreviewSvg` joins from it.
const PATH_DATA = /^[MLQCZ0-9. -]*$/

const coordinate = z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE)
const length = z.number().positive().max(MAX_COORDINATE)
const lineSchema = z.strictObject({
  d: z.string().regex(PATH_DATA),
  x: coordinate,
  y: coordinate,
  width: length,
  height: length,
})
const previewSchema = z.strictObject({
  size: length,
  sample: lineSchema,
  specimen: z.array(lineSchema).min(1).max(FONT_SPECIMEN_MAX_LINES),
})
const outputSchema = z.union([previewSchema, z.strictObject({ error: z.string().max(MAX_ERROR_LENGTH) })])

/** One line of a preview: its path data `d`, with the baseline at y 0 and
 *  y down, and its box, the viewBox of the line. */
export type FontPreviewLine = z.infer<typeof lineSchema>

/** The checked preview of a font: the em size of its lines, the sample
 *  line of the card, and the specimen lines of the zoom. */
export type FontPreview = z.infer<typeof previewSchema>

/** What the app wrote for one font: its preview, or the error of a font
 *  that did not parse. */
export type FontPreviewOutput = z.infer<typeof outputSchema>

/** What a view gets for the preview of a font
 *  (`dez.controller/fonts/preview`): the checked preview; `missing` for a
 *  stored font whose file is gone or is no stored font of this Dez folder;
 *  or `failed`, with the text that tells the user why there is no preview
 *  (`errorText`, for a tooltip). A shipped font is never `missing`: one
 *  that Dez cannot find is `failed`. */
export type FontPreviewResult =
  | { kind: 'ready', preview: FontPreview }
  | { kind: 'missing' }
  | { kind: 'failed', reason: string }

/** The checked content of the preview file `bytes` (a file of the app, or
 *  a kept preview). Throws an error that tells what is wrong for a file
 *  that is too large, is no JSON, or does not pass the check. */
export function checkedFontPreview(bytes: Uint8Array): FontPreviewOutput {
  if (bytes.length > FONT_PREVIEW_MAX_BYTES) throw new Error(`The preview file has ${bytes.length} bytes; the most is ${FONT_PREVIEW_MAX_BYTES}.`)
  const checked = outputSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)))
  if (!checked.success) throw new Error(`The preview file is not of the form that Dez reads:\n${z.prettifyError(checked.error)}`)
  return checked.data
}

/** The path of the kept preview of the stored font file `fontFile` (its
 *  app-file path or its name), relative to Dez's cache folder. */
export function fontPreviewCachePath(fontFile: string): string {
  return `${FONT_PREVIEW_CACHE_FOLDER}/${fileNameOf(fontFile)}.v${FONT_PREVIEW_VERSION}.json`
}

// The name of a kept preview: the name of the stored font file (as
// `STORED_FONT_PATH_END_SOURCE` of fontTags.ts), and the version.
const CACHE_FILE_NAME = /^([A-Za-z0-9_-]+\.[A-Za-z0-9]+)\.v(\d+)\.json$/

/** The font of the kept preview with the file name `name`: the name of
 *  its stored font file, and whether the preview is of the version of
 *  this Dez. Null for a name that no kept preview has. */
export function fontPreviewCacheFont(name: string): { fontFileName: string, current: boolean } | null {
  const match = CACHE_FILE_NAME.exec(name)
  return match ? { fontFileName: match[1], current: Number(match[2]) === FONT_PREVIEW_VERSION } : null
}

/** The part of a preview that a view draws: the sample line of the card,
 *  or the specimen lines of the zoom. */
export type FontPreviewPart = 'sample' | 'specimen'

// The space between two specimen lines, in ems: the box of a line holds
// the line box of its font already.
const SPECIMEN_LINE_GAP = 0.3

// A number of the SVG with at most two decimals, as the app writes them,
// so that a sum of boxes adds no long tail.
function rounded(value: number): number {
  return Math.round(value * 100) / 100
}

/** The SVG text of the part `part` of a checked preview, and its size in
 *  the units of the paths (the em size is `preview.size`). The glyphs are
 *  black on nothing, so a view can use the picture as a mask and paint it
 *  in the color of its theme. The specimen has its lines one under the
 *  other, each at the left; its width is that of its widest line. */
export function fontPreviewSvg(preview: FontPreview, part: FontPreviewPart): { svg: string, width: number, height: number } {
  const lines = part === 'sample' ? [preview.sample] : preview.specimen
  const gap = SPECIMEN_LINE_GAP * preview.size
  const paths: string[] = []
  let top = 0
  for (const line of lines) {
    if (paths.length > 0) top += gap
    // Moves the box of the line to x 0 and to the bottom of the lines
    // above it.
    paths.push(`<path transform="translate(${rounded(-line.x)} ${rounded(top - line.y)})" d="${line.d}"/>`)
    top += line.height
  }
  const width = rounded(Math.max(...lines.map((line) => line.width)))
  const height = rounded(top)
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" fill="#000">${paths.join('')}</svg>`,
    width,
    height,
  }
}
