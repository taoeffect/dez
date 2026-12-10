import sbp from '@sbp/sbp'
import { debounce } from 'turtledash'
import {
  FONT_PREVIEW_MAX_BYTES,
  checkedFontPreview,
  fontPreviewCachePath,
  type FontPreview,
  type FontPreviewResult,
  type FontPreviewSource,
} from '../model/chat/fontPreviews'
import { FONT_TYPES, fontExtension, storedFontFile, type FontType } from '../model/chat/fontTags'
import { APP_OUTPUT_FOLDER, appRunDescription, type AppFontInput } from '../model/tools/appInvoke'
import { BUILT_IN_APPS_FOLDER } from '../model/tools/appsTool'
import { endedRun, JsEvalOutput } from '../model/tools/jsEval'
import type { ProgramEnd } from '../model/tools/programRuns'
import { ToolError } from '../model/tools/types'
import { FONT_FOLDER, SHIPPED_FONTS } from '../model/tools/videoFonts'
import { longDuration } from '../utils/durationText'
import { REPORT_ADVICE, errorText, rawErrorText } from '../utils/errorText'
import { endOf, startOf } from '../utils/textCut'
import { moduleRun, writeRunFiles } from './appInvoke'
import type { BundledToolInput, FileTree } from './nativeTypes'
import { fontInputFile, inWorkFolder, isNotConfined, runProgram, shippedFontSource } from './programRuns'

// The previews of the fonts (src/model/chat/fontPreviews.ts), for the font
// cards and the zoom: `dez.controller/fonts/preview`. A font is a stored
// font of a conversation, or a font that Dez ships (the Fonts page of
// Help). A preview comes from the memory of this session, else (a stored
// font only) from the kept preview in Dez's cache folder, else from a run
// of the built-in app dez-font-preview in the bundled Deno. The run gets
// copies of the font files (Rust copies them: the bytes never come into
// the webview), and has no conversation, no tab job, no model, and no
// money limit: it is local and free.
//
// One run takes all the fonts that wait, at most `FONT_PREVIEW_BATCH`: a
// start of Deno costs more than the preview of one font. The runs take
// turns on an event queue, and the requests that come during a run go into
// the next one. Stored and shipped fonts can share a run.
//
// A run that fails shows no toast: the card tells it, with the reason in
// its tooltip, and the log has the rest. The result stays for the session,
// also a failure, so a card that CodeMirror draws again runs nothing; a
// later start of Dez tries again.
//
// A run of more than one font that fails as a whole (it runs too long,
// crashes, or writes too much: `runEndFailure`) can come from one font
// that makes the app hang or crash. So each font of that run runs again
// alone (`batchResults`), and only a font that fails alone keeps such a
// failure. The other fonts get their previews, and a stored font keeps its
// preview in the cache folder, so a later start does not run it with the
// bad font again.

const QUEUE = 'dez.controller/fontPreviews'

/** The most fonts of one run. */
export const FONT_PREVIEW_BATCH = 16

/** The time limit of one run: a large font (a CJK font of 24 MB) takes
 *  less than a second. */
export const FONT_PREVIEW_TIMEOUT_MS = 60_000

// The name of the work for the texts of the run helpers
// (`programNotStartedText`); the user sees the texts here instead.
const TOOL_NAME = 'font preview'
const PREVIEW_APP = 'dez-font-preview'
// The most characters of the details of a reason: the end of a log, which
// tells the last error.
const DETAILS_LENGTH = 600
// A run of the previews has no stop: the quit of Dez stops its program.
const NO_STOP = new AbortController().signal

const RESTART_ADVICE = 'Restart Dez to try again.'
const NOT_CONFINED = 'Dez shows no preview of this font: the system of this computer cannot keep a program inside its own folders, '
  + 'and Dez reads a font only in a program with that guard. This is not a fault of the font. Help › Developer Console shows why.'
const NOT_STARTED = `Dez could not start the program that draws the previews of fonts. ${RESTART_ADVICE} ${REPORT_ADVICE}`
const RUN_FAILED = `The program that draws the previews of fonts failed. ${RESTART_ADVICE} ${REPORT_ADVICE}`
const TIMED_OUT = `The program that draws the previews of fonts ran longer than ${longDuration(FONT_PREVIEW_TIMEOUT_MS)}, so Dez stopped it. ${RESTART_ADVICE}`
const BAD_PREVIEW = `Dez did not accept the preview that its program drew for this font. ${RESTART_ADVICE} ${REPORT_ADVICE}`
const NOT_A_FONT = 'Dez cannot draw this font: its file is damaged, or it holds a kind of font that Dez cannot read. Try another copy of the font.'
const SHIPPED_FONT_NOT_FOUND = 'Dez cannot find this font, which it ships with the app: the install of Dez lacks its fonts. Install Dez again.'

const MISSING: FontPreviewResult = { kind: 'missing' }

// The font of a request: a stored font file (from the app folder,
// `storedFontFile`) with the `src` of its tag, or a font that Dez ships by
// its file name.
type PreviewFont =
  | { kind: 'stored', file: string, src: string }
  | { kind: 'shipped', file: string }

// One font that waits for its preview.
interface PreviewRequest {
  // The key of the font in `previews` and `waiting` (`fontKey`).
  key: string
  font: PreviewFont
  type: FontType
  // The promise that the memory holds while the request is current.
  result: Promise<FontPreviewResult>
  resolve: (result: FontPreviewResult) => void
}

// The previews of this session by font key: a promise while the preview
// is on its way, and also a failure. A missing font is not kept: Dez reads
// it again at the next request.
const previews = new Map<string, Promise<FontPreviewResult>>()
// The fonts for the next run, in the order of their requests.
const waiting = new Map<string, PreviewRequest>()

// The key of `font` in `previews` and `waiting`: the stored font file
// (`assets/fonts/<name>`), or the file name of a shipped font after a
// prefix that no stored font file has.
function fontKey(font: Pick<PreviewFont, 'kind' | 'file'>): string {
  return font.kind === 'stored' ? font.file : `shipped:${font.file}`
}

function failed(explanation: string, details: string): FontPreviewResult {
  return { kind: 'failed', reason: errorText(explanation, endOf(details.trim(), DETAILS_LENGTH)) }
}

// Gives `request` its result, and keeps in the memory only what is for
// the session: a missing font goes out of it. A preview of a run of a
// stored font goes into the cache folder, unless the trash of the font
// came during the run.
function settle(request: PreviewRequest, result: FontPreviewResult, fromRun: boolean): void {
  const current = previews.get(request.key) === request.result
  if (result.kind === 'missing' && current) previews.delete(request.key)
  if (result.kind === 'ready' && fromRun && current && request.font.kind === 'stored') {
    sbp('dez.native/saveAppFile', fontPreviewCachePath(request.font.file), JSON.stringify(result.preview), 'cache').catch((error: unknown) => {
      console.error('Failed to keep the preview of a font:', error)
    })
  }
  request.resolve(result)
}

// The bytes of the preview file at `path` in the cache folder; null when
// nothing is there. Throws for an entry that is no file or that is too
// large, before a read.
async function previewFileBytes(path: string): Promise<Uint8Array | null> {
  const tree = await sbp('dez.native/listFileTree', path, 0, 'cache') as FileTree
  if (tree.kind === 'missing') return null
  if (tree.kind !== 'file') throw new Error(`The preview is no file but a ${tree.kind}.`)
  if (tree.size > FONT_PREVIEW_MAX_BYTES) throw new Error(`The preview file has ${tree.size} bytes; the most is ${FONT_PREVIEW_MAX_BYTES}.`)
  return await sbp('dez.native/loadAppFileBytes', path, 'cache') as Uint8Array
}

// The kept preview of the font file `file`; null for none. A kept preview
// that Dez cannot read or that does not pass the check is logged, and a
// run makes it again.
async function keptPreview(file: string): Promise<FontPreview | null> {
  try {
    const bytes = await previewFileBytes(fontPreviewCachePath(file))
    if (bytes === null) return null
    const kept = checkedFontPreview(bytes)
    if ('error' in kept) throw new Error('A kept preview holds an error.')
    return kept
  } catch (error) {
    console.error('Dez does not use the kept preview of a font, and makes it again:', error)
    return null
  }
}

// The preview of the run at the output file `path`.
async function outputPreview(path: string): Promise<FontPreviewResult> {
  try {
    const bytes = await previewFileBytes(path)
    if (bytes === null) throw new Error('The program wrote no preview file for the font.')
    const output = checkedFontPreview(bytes)
    if (!('error' in output)) return { kind: 'ready', preview: output }
    console.error('A font of a preview did not parse:', output.error)
    return failed(NOT_A_FONT, output.error)
  } catch (error) {
    console.error('Dez did not accept the preview of a font:', error)
    return failed(BAD_PREVIEW, rawErrorText(error))
  }
}

// The result of every font of a run that ended with `end` and wrote
// `output`; null for a run whose app ended with its result, whose output
// files tell the result of each font. The details are the console output,
// then the error of the app (its start, which holds its message) or how
// the program ended: `failed` keeps the end of the details, so the error
// goes last.
function runEndFailure(end: ProgramEnd, output: JsEvalOutput): FontPreviewResult | null {
  if (end.kind === 'timedOut') {
    console.error(`The run of the previews of fonts ran longer than ${FONT_PREVIEW_TIMEOUT_MS} ms.`)
    return failed(TIMED_OUT, '')
  }
  const { line, log } = endedRun(end, output)
  if (line?.type === 'result') return null
  const what = line?.text ?? (end.kind === 'outputTooLarge' ? 'The program wrote too much output.' : `The program ended with the code ${end.code ?? 'none'}.`)
  console.error('The run of the previews of fonts failed:', what, log)
  const error = startOf(what, DETAILS_LENGTH).trim()
  return failed(RUN_FAILED, log.trim() === '' ? error : `${log.trim()}\n${error}`)
}

// The type of a font file by its extension (`fontExtension`); null for
// an extension that Dez gives no stored font, which only a hand edit of a
// tag can name.
function fontFileType(file: string): FontType | null {
  return FONT_TYPES.find((type) => file.endsWith(`.${fontExtension(type)}`)) ?? null
}

// The file of the font of `request`, which the run copies as `name`; else
// the result of a font that cannot go: `missing` for a stored font whose
// file is gone, and `failed` for a shipped font that Dez cannot find (an
// install that lacks it).
async function runInputFile(request: PreviewRequest, id: string, name: string): Promise<BundledToolInput | FontPreviewResult> {
  const { font } = request
  if (font.kind === 'stored') {
    try {
      return await fontInputFile({ id, name, path: font.src })
    } catch (error) {
      console.error('A font of a preview is gone:', error)
      return MISSING
    }
  }
  const source = await shippedFontSource(font.file)
  return source === null
    ? failed(SHIPPED_FONT_NOT_FOUND, `The install of Dez has no file ${FONT_FOLDER}/${font.file}.`)
    : { name, source }
}

// The results of one run of dez-font-preview (`previewRun`).
interface PreviewRun {
  // The result of each font of the batch.
  results: Map<PreviewRequest, FontPreviewResult>
  // The fonts that the run took, when it failed as a whole
  // (`runEndFailure`): each has the failure of the run. Empty for a run
  // whose app ended with its result.
  failedTogether: PreviewRequest[]
}

// One run of dez-font-preview for the fonts of `batch`. A font that
// cannot go gets its result (`runInputFile`), and the run goes without it.
// Throws for a run that did not start: a native error, or the `ToolError`
// of a run helper, whose `cause` is the native error.
function previewRun(batch: readonly PreviewRequest[]): Promise<PreviewRun> {
  return inWorkFolder(async (folder) => {
    const results = new Map<PreviewRequest, FontPreviewResult>()
    const sent: { request: PreviewRequest, id: string }[] = []
    const inputs: AppFontInput[] = []
    const files: BundledToolInput[] = []
    for (const request of batch) {
      // An id of the run only: the app names its output file by it.
      const id = `f${sent.length + 1}`
      const name = `${id}.${fontExtension(request.type)}`
      const file = await runInputFile(request, id, name)
      if ('kind' in file) {
        results.set(request, file)
        continue
      }
      files.push(file)
      inputs.push({ kind: 'font', id, name, path: file.source, type: request.type })
      sent.push({ request, id })
    }
    if (sent.length === 0) return { results, failedTogether: [] }

    // The first write of the run: it makes the run folder for the user
    // only. No text of this run goes to a model, so the description takes
    // the joined paths, with no real path (`folderPathForms`).
    await sbp('dez.native/createFolder', `${folder}/${APP_OUTPUT_FOLDER}`, 'cache')
    const [cacheDir, resourceDir] = await Promise.all([
      sbp('dez.native/getAppDir', 'cache'),
      sbp('dez.native/getAppDir', 'resource'),
    ]) as [string, string]
    const description = appRunDescription({ parameters: {}, inputs }, {
      run: `${cacheDir}/${folder}`,
      fonts: `${resourceDir}/${FONT_FOLDER}`,
      app: `${resourceDir}/${BUILT_IN_APPS_FOLDER}/${PREVIEW_APP}`,
    })
    await writeRunFiles(folder, description, [], NO_STOP, TOOL_NAME)

    const output = new JsEvalOutput()
    const program = { ...moduleRun(folder, FONT_PREVIEW_TIMEOUT_MS), inputs: files, builtInApp: PREVIEW_APP }
    const end = await runProgram('deno', TOOL_NAME, program, NO_STOP, ({ stream, text }) => {
      output.add(stream, text)
    })
    const failure = runEndFailure(end, output)
    for (const { request, id } of sent) {
      results.set(request, failure ?? await outputPreview(`${folder}/${APP_OUTPUT_FOLDER}/${id}.json`))
    }
    return { results, failedTogether: failure === null ? [] : sent.map(({ request }) => request) }
  })
}

// The result of every font of a run that did not start (`previewRun`): the
// reason tells the native error.
function startFailure(error: unknown): FontPreviewResult {
  console.error('Failed to start the previews of fonts:', error)
  const cause = error instanceof ToolError && error.cause !== undefined ? error.cause : error
  return isNotConfined(cause) ? failed(NOT_CONFINED, rawErrorText(cause)) : failed(NOT_STARTED, rawErrorText(cause))
}

// The result of each font of `batch`. A run that did not start fails
// every font: no font causes that. A run of more than one font that failed
// as a whole runs each of its fonts again alone.
async function batchResults(batch: readonly PreviewRequest[]): Promise<Map<PreviewRequest, FontPreviewResult>> {
  let run: PreviewRun
  try {
    run = await previewRun(batch)
  } catch (error) {
    const failure = startFailure(error)
    return new Map(batch.map((request) => [request, failure]))
  }
  if (run.failedTogether.length > 1) {
    for (const request of run.failedTogether) {
      const alone = await batchResults([request])
      run.results.set(request, alone.get(request) ?? MISSING)
    }
  }
  return run.results
}

// Runs the fonts that wait, in batches, until none waits.
async function runWaiting(): Promise<void> {
  while (waiting.size > 0) {
    const batch = [...waiting.values()].slice(0, FONT_PREVIEW_BATCH)
    for (const request of batch) waiting.delete(request.key)
    const results = await batchResults(batch)
    for (const request of batch) settle(request, results.get(request) ?? MISSING, true)
  }
}

// Starts a run a moment after the last request: the cards of a
// conversation that opens ask one at a time, as CodeMirror draws them, and
// this puts them into one run.
const runWaitingSoon = debounce(() => {
  sbp('okTurtles.eventQueue/queueEvent', QUEUE, runWaiting).catch((error: unknown) => {
    console.error('The previews of fonts failed:', error)
  })
}, 40)

// A new request for the preview of `font` of the type `type`: the kept
// preview of a stored font, else a place in the next run.
function newRequest(font: PreviewFont, type: FontType): Promise<FontPreviewResult> {
  let resolve!: (result: FontPreviewResult) => void
  const result = new Promise<FontPreviewResult>((settled) => {
    resolve = settled
  })
  const key = fontKey(font)
  const request: PreviewRequest = { key, font, type, result, resolve }
  previews.set(key, result)
  const waitForRun = () => {
    waiting.set(key, request)
    runWaitingSoon()
  }
  if (font.kind === 'shipped') waitForRun()
  else {
    void keptPreview(font.file).then((kept) => {
      if (kept !== null) settle(request, { kind: 'ready', preview: kept }, false)
      else if (previews.get(key) !== result) settle(request, MISSING, false)
      else waitForRun()
    })
  }
  return result
}

/** Forgets the preview of the stored font file `file` (from the app
 *  folder, `storedFontFile`), and deletes its kept preview: the trash of
 *  its font (`dez.controller/fonts/delete`). A request that waits for a
 *  run gets `missing`. A delete that fails is only logged: Delete
 *  Unreferenced Files takes the file later, as no text names its font. */
export async function deleteFontPreview(file: string): Promise<void> {
  const key = fontKey({ kind: 'stored', file })
  previews.delete(key)
  const request = waiting.get(key)
  if (request) {
    waiting.delete(key)
    request.resolve(MISSING)
  }
  try {
    await sbp('dez.native/deleteAppFile', fontPreviewCachePath(file), 'cache')
  } catch (error) {
    console.error('Failed to delete the kept preview of a font:', error)
  }
}

export default sbp('sbp/selectors/register', {
  // The preview of a stored font (by the `src` of its tag) or of a font
  // that Dez ships (`FontPreviewResult`). It never rejects for a run that
  // failed: the result tells why.
  async 'dez.controller/fonts/preview' (source: FontPreviewSource): Promise<FontPreviewResult> {
    if (source.kind === 'shipped') {
      const type = fontFileType(source.file)
      // Only a file of the manifest: the name goes into a resource path.
      if (type === null || !SHIPPED_FONTS.some(({ file }) => file === source.file)) {
        return failed(SHIPPED_FONT_NOT_FOUND, `The install of Dez has no font ${source.file}.`)
      }
      return previews.get(fontKey(source)) ?? newRequest(source, type)
    }
    const file = storedFontFile(source.src, await sbp('dez.native/getAppDir') as string)
    const type = file === null ? null : fontFileType(file)
    if (file === null || type === null) return MISSING
    const font: PreviewFont = { kind: 'stored', file, src: source.src }
    return previews.get(fontKey(font)) ?? newRequest(font, type)
  },
})
