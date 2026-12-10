import fontsManifest from '../../../src-tauri/fonts/manifest.json'
import { FONT_FILE_ENDINGS_TEXT, fontExtension, isFontFileName } from '../chat/fontTags'
import { IMAGE_ID_SOURCE } from '../chat/images'
import type { ConversationAssets } from '../streams/mediaRequest'
import type { AppsPath } from './appsTool'
import { argumentWords, unknownValuesText } from './arguments'
import { isWorkVirtualPath, WORK_VIRTUAL_ROOT } from './conversationWork'
import { tellUserConsole, workPath } from './programRuns'
import { assetText } from './toolInputs'
import { ToolError, type ToolArguments } from './types'

// The fonts of the text that an ffmpeg run of the `video` tool draws
// (videoTool.ts). The ffmpeg that Dez ships has no fontconfig, so a run
// sees no font of the system: only the fonts that Dez ships
// (src-tauri/fonts/, a resource of the bundle), the fonts that the user
// added to the conversation (font assets with an id, model/chat/fontTags.ts),
// and the font files of `/work`: a file that the code of a run wrote, or
// the copy of a font that the user added when a font was a data file (an
// old `/work/data-<n>.ttf`). A call names the fonts that it needs in its
// `fonts` parameter, and its run gets a copy of each one in the subfolder
// `fonts` of its run folder (controller/videoTool.ts).
//
// The checks of a call (`fontProblem`) refuse a font option that names
// another font or another folder before the run: drawtext fails with no
// font, and libass (the `subtitles` and `ass` filters) draws no text, with
// no error, when its folder has no font of the style's family.

/** A font that Dez ships, from src-tauri/fonts/manifest.json. */
export interface ShippedFont {
  /** The name of its file, in the fonts folder of the bundle and of a run. */
  file: string
  /** Its family (name ID 1), which a subtitle style names. */
  family: string
  /** Its style (name ID 2), as "Bold": the Help card names a font by its
   *  family and its style. */
  style: string
  /** Its CSS weight: `usWeightClass` of its OS/2 table. */
  weight: number
  /** The size of its file, in bytes. */
  size: number
  /** Set for a poster font (Anton, Bebas Neue, Montserrat ExtraBold,
   *  Montserrat Black), which no fallback list of text holds: a text draws
   *  with it only when it names it first. */
  display?: true
  /** The scripts that it draws. */
  scripts: string
}

/** The fonts that Dez ships, in the order of the manifest. */
export const SHIPPED_FONTS: readonly ShippedFont[] = Object.entries(fontsManifest.fonts)
  .map(([file, font]) => ({
    file,
    family: font.family,
    style: font.style,
    weight: font.weight,
    size: font.size,
    ...('display' in font && font.display && { display: true as const }),
    scripts: font.scripts,
  }))

/** The folder of the fonts: in the resource folder of the bundle, and in
 *  the run folder of an ffmpeg run. */
export const FONT_FOLDER = 'fonts'

const SHIPPED_NAMES = SHIPPED_FONTS.map(({ file }) => file).join(', ')

// The fonts that Dez ships by family, in the order of the manifest.
const FAMILIES = [...new Set(SHIPPED_FONTS.map(({ family }) => family))]
  .map((family) => SHIPPED_FONTS.filter((font) => font.family === family))

/** The fonts that Dez ships, for the help: each family, with its files and
 *  its scripts. A constant of the build, so the help keeps its bytes. */
export const SHIPPED_FONTS_TEXT = FAMILIES
  .map((fonts) => `"${fonts[0].family}" (${fonts.map(({ file }) => file).join(', ')}) for ${fonts[0].scripts}`)
  .join('; ')

/** The font families that Dez ships, each with its scripts, for the tools
 *  array entry of the `video` tool: a model then knows the fonts that it
 *  can draw text with, without a `help` call. A constant of the build, so
 *  the tools array keeps its bytes. */
export const SHIPPED_FAMILIES_TEXT = FAMILIES
  .map((fonts) => `"${fonts[0].family}" for ${fonts[0].scripts}`)
  .join('; ')

/** A font that an ffmpeg run gets in its fonts folder, as the copy `file`:
 *  a font that Dez ships, a font file of `/work` (`path`), whose copy
 *  keeps its name, or a font of the conversation with the id `id`, whose
 *  copy has the name `<id>.<ext>` and whose stored file is `path` (the
 *  `src` of its tag; null for a tag with no file). */
export type RunFont =
  | { kind: 'shipped', file: string }
  | { kind: 'work', file: string, path: AppsPath }
  | { kind: 'asset', file: string, id: string, path: string | null }

// The values that `fonts` takes, for the texts of a refusal.
const FONTS_VALUES_TEXT = `the file names, with no folder, of the fonts that Dez ships (${SHIPPED_NAMES}), `
  + 'the ids of the fonts of this conversation, as @g, '
  + `or the paths of font files of ${WORK_VIRTUAL_ROOT}, as ${WORK_VIRTUAL_ROOT}/data-1.ttf`

// A word of `fonts` that names an asset of the conversation: `@g`.
const ASSET_ID_WORD = new RegExp(`^@(${IMAGE_ID_SOURCE})$`)

// The font of the conversation that the word `@id` of `fonts` names. Its
// copy has the name `<id>.<ext>`, which no font that Dez ships has (an id
// is lower-case letters only).
function assetFont(id: string, assets: ConversationAssets, notDone: string): RunFont {
  const tag = assets.fonts.get(id)
  if (tag !== undefined) return { kind: 'asset', id, file: `${id}.${fontExtension(tag.type)}`, path: tag.src }
  const found = assets.found.get(id)
  if (found !== undefined) {
    throw new ToolError(`\`fonts\` names @${id}, which is ${assetText(found.kind === 'clip' ? found.clip : { id, kind: found.kind })}, not a font. `
      + `Name a font in \`fonts\`, and the clips and the images in \`arguments\`. ${notDone}`)
  }
  const fonts = Array.from(assets.fonts.keys(), (fontId) => `@${fontId}`)
  throw new ToolError(fonts.length === 0
    ? `\`fonts\` names @${id}, but this conversation has no font. ${notDone} Name a font that Dez ships, or ask the user to add the font (a drop or a paste of its file).`
    : `\`fonts\` names @${id}, which is no font of this conversation. ${notDone} Its fonts are ${fonts.join(', ')}: call again with one of these ids.`)
}

// The name of `font` in a text for the model.
function runFontText(font: RunFont): string {
  if (font.kind === 'work') return font.path.virtual
  return font.kind === 'asset' ? `@${font.id}` : font.file
}

// Whether `a` and `b` are one font of `fonts`.
function sameFont(a: RunFont, b: RunFont): boolean {
  if (a.kind === 'work' && b.kind === 'work') return a.path.virtual === b.path.virtual
  if (a.kind === 'asset' && b.kind === 'asset') return a.id === b.id
  return a.kind === b.kind && a.file === b.file
}

// The font file of `/work` that the word `word` of `fonts` names. Its copy
// keeps its name, so the name must be no name of a font that Dez ships:
// two copies cannot have one name, and a filter that names the copy must
// name one font.
function workFont(word: string, conversationId: string, notDone: string): RunFont {
  const path = workPath(word, 'fonts', conversationId, notDone)
  const file = path.names.at(-1)
  if (file === undefined) {
    throw new ToolError(`\`fonts\` names ${path.virtual}, the work folder itself. Name a font file of it by its path, as in "${WORK_VIRTUAL_ROOT}/data-1.ttf". ${notDone}`)
  }
  if (!isFontFileName(file)) {
    throw new ToolError(`\`fonts\` names ${path.virtual}, which is no font file: Dez gives a run a font file of ${WORK_VIRTUAL_ROOT} only when its name ends in ${FONT_FILE_ENDINGS_TEXT}. ${notDone}`)
  }
  const shipped = SHIPPED_FONTS.find((font) => font.file.toLowerCase() === file.toLowerCase())
  if (shipped !== undefined) {
    throw new ToolError(`\`fonts\` names ${path.virtual}, and Dez ships a font with the name ${shipped.file}: the fonts folder of the run cannot hold two files with one name. `
      + `Give the file another name with \`apps mv\`, and call again with its new path. ${notDone}`)
  }
  return { kind: 'work', file, path }
}

/** The fonts that the `fonts` argument of an ffmpeg call of the
 *  conversation `conversationId` names (its words, `argumentWords`), each
 *  one once, in the order of the call: a font that Dez ships by its file
 *  name, a font of the conversation (of `assets`) by its `@id`, or a font
 *  file of `/work` by its path. Throws a `ToolError` for any other word,
 *  for an id of no font, for a path of `/work` that names no font file,
 *  and for two fonts whose copies would have one name (in any case, as the
 *  files of macOS are); `notDone` tells what Dez did not do. */
export function fontsArgument(args: ToolArguments, conversationId: string, assets: ConversationAssets, notDone: string): RunFont[] {
  const words = argumentWords(args, 'fonts')
  const unknown = [...new Set(words.filter((word) => !isWorkVirtualPath(word) && !ASSET_ID_WORD.test(word) && !SHIPPED_FONTS.some(({ file }) => file === word)))]
  if (unknown.length > 0) throw new ToolError(`${unknownValuesText('fonts', unknown, FONTS_VALUES_TEXT)} ${notDone}`)
  const fonts: RunFont[] = []
  for (const word of words) {
    const id = ASSET_ID_WORD.exec(word)?.[1]
    const font: RunFont = id !== undefined
      ? assetFont(id, assets, notDone)
      : isWorkVirtualPath(word) ? workFont(word, conversationId, notDone) : { kind: 'shipped', file: word }
    const same = fonts.find(({ file }) => file.toLowerCase() === font.file.toLowerCase())
    if (same === undefined) {
      fonts.push(font)
    } else if (!sameFont(font, same)) {
      // Only a file of /work can take the name of another font: the
      // copies of the shipped fonts and of the font ids have names of
      // their own.
      throw new ToolError(`\`fonts\` names ${runFontText(same)} and ${runFontText(font)}, and the fonts folder of the run cannot hold two files with the one name ${font.file}. `
        + `Give ${runFontText(font.kind === 'work' ? font : same)} another name with \`apps mv\`, and call again. ${notDone}`)
    }
  }
  return fonts
}

/** The text of a run whose font Dez cannot find in its own install. */
export function fontNotFoundText(file: string, tool: string): string {
  return `Dez cannot find the font ${file}, which it ships with the app, so it did not run ffmpeg. The install of Dez lacks its fonts. ${tellUserConsole(tool)}`
}

// The chars of a name in an ffmpeg argument, as the inside of a character
// class (as in videoTool.ts).
const NAME_CHARS = 'A-Za-z0-9_'
// The end of a value of a filter's options: a separator of the options, or
// of the filter graph.
const VALUE_CHARS = String.raw`[^:,;[\]]`
// A value with no key of a filter's options. ffmpeg reads a key only when
// key chars, optional white space, and a `=` start the value (`get_key`,
// libavutil/opt.c), so `x y=z` is a value with no key. A filter takes values
// with no key only before its first key, in the order of its options.
const KEY_START = String.raw`\s*[A-Za-z0-9_./-]*\s*=`
const UNKEYED_VALUE = String.raw`(?!${KEY_START})${VALUE_CHARS}*`
// A file of the fonts folder, as `fonts/<file>`: at the start of the word
// or of a value, or after a `/` (`./fonts/x`). A name char, a `.`, or a `-`
// before it makes another folder (`my-fonts/x`). The case of the folder
// does not count here, so that a check can tell the right case: on Linux,
// `Fonts/` names no folder of the run.
const FONT_PATH = new RegExp(String.raw`(?:^|[^${NAME_CHARS}.-])(fonts)/([A-Za-z0-9._-]*)`, 'gi')
// The font of drawtext: the value of a `fontfile` key, or the first value
// with no key of drawtext, as `fontfile` is its first option. The filter
// can have an instance name (`drawtext@a=…`).
const FONT_FILE_VALUE = new RegExp(
  String.raw`(?:^|[^${NAME_CHARS}])fontfile\s*=(${VALUE_CHARS}*)`
    + String.raw`|(?:^|[^${NAME_CHARS}])drawtext(?:@[^=,;[]*)?\s*=(${UNKEYED_VALUE})`,
  'gi',
)
// The fonts folder of libass: the value of a `fontsdir` key, or the third
// value with no key of `subtitles` or `ass` (after the file name and
// `original_size`).
const FONTS_DIR_VALUE = new RegExp(
  String.raw`(?:^|[^${NAME_CHARS}])fontsdir\s*=(${VALUE_CHARS}*)`
    + String.raw`|(?:^|[^${NAME_CHARS}])(?:subtitles|ass)(?:@[^=,;[]*)?\s*=${UNKEYED_VALUE}:${UNKEYED_VALUE}:(${UNKEYED_VALUE})`,
  'gi',
)
// The forms of a font value that name the fonts folder of the run, and its
// files. The option parser of ffmpeg drops quotes and trims white space.
const FONT_FILE_FORM = new RegExp(String.raw`^(?:\./)?${FONT_FOLDER}/(.+)$`)
const FONTS_DIR_FORM = new RegExp(String.raw`^(?:\./)?${FONT_FOLDER}/?$`)

const ADD_TO_FONTS = 'Add it to the `fonts` parameter of the ffmpeg subcommand, so that the fonts folder of the run gets a copy of it.'
const FONTS_FOLDER_RULE = `The fonts folder of the run holds only the fonts of the \`fonts\` parameter of the ffmpeg subcommand: ${FONTS_VALUES_TEXT}. `
  + `The copy of a font id has the name <id>.ttf or <id>.otf, so a filter names @g as ${FONT_FOLDER}/g.ttf. `
  + `The copy of a file of ${WORK_VIRTUAL_ROOT} keeps the name of its file, so a filter names ${WORK_VIRTUAL_ROOT}/data-1.ttf as ${FONT_FOLDER}/data-1.ttf.`

// Why Dez refuses a word that names the font file `file` of the fonts
// folder, whose files are `fonts`; null for a font that the run gets.
function fontFileProblem(file: string, fonts: readonly string[]): string | null {
  if (fonts.includes(file)) return null
  if (SHIPPED_FONTS.some((font) => font.file === file)) return `it names the font ${file}, but \`fonts\` does not name it. ${ADD_TO_FONTS}`
  return `it names ${JSON.stringify(file)} in the fonts folder, and no font of \`fonts\` has that name. ${FONTS_FOLDER_RULE}`
}

/** Why Dez refuses a word of an ffmpeg or ffprobe command line for its
 *  fonts; null for a word that can go. `forms` are the forms of the word
 *  that the argument checks of videoTool.ts read (the word, without its
 *  quotes, and as the filter graph parser gives it), and `fonts` are the
 *  names of the files of the fonts folder of the run (`RunFont.file`;
 *  none for ffprobe). The text starts with "it", for the refusal text of
 *  the word. */
export function fontProblem(forms: readonly string[], fonts: readonly string[]): string | null {
  const values = (pattern: RegExp) => forms.flatMap((form) => [...form.matchAll(pattern)].map((match) => (match[1] ?? match[2]).replaceAll('\'', '').trim()))

  for (const value of values(FONT_FILE_VALUE)) {
    const file = FONT_FILE_FORM.exec(value)?.[1]
    if (file === undefined) {
      return 'its font is no file of the fonts folder. This ffmpeg has no font of the system: drawtext reads a font only from the fonts folder of the run. '
        + `Give the font as fontfile=${FONT_FOLDER}/<file>. ${FONTS_FOLDER_RULE}`
    }
    const problem = fontFileProblem(file, fonts)
    if (problem !== null) return problem
  }
  for (const value of values(FONTS_DIR_VALUE)) {
    // libass reads every file of its folder, and the run folder holds the
    // clips of the run.
    if (!FONTS_DIR_FORM.test(value)) {
      return 'its fonts folder is not the fonts folder of the run. libass reads every file of its folder: give fontsdir=fonts, and the fonts of the text in `fonts`.'
    }
    if (fonts.length === 0) {
      return 'it names the fonts folder, but `fonts` names no font, so the folder has none. Add the fonts of the text to the `fonts` parameter of the ffmpeg subcommand.'
    }
  }
  for (const form of forms) {
    for (const [, folder, file] of form.matchAll(FONT_PATH)) {
      if (folder !== FONT_FOLDER) return `it writes the fonts folder as "${folder}/". Write it as fonts/, in lower case.`
      const problem = file === '' ? null : fontFileProblem(file, fonts)
      if (problem !== null) return problem
    }
  }
  return null
}
