import { byteSizeText } from '../../utils/byteSize'
import { MAX_SAVED_CLIP_BYTES, mediaFileExtension } from '../chat/mediaFiles'
import type { MediaTagKind } from '../chat/mediaTags'
import type { ClipAttachment } from '../providers/clipInputs'
import { APPS_INVOKE, APPS_TOOL, appsPath, type AppsPath } from './appsTool'
import { conversationWorkFolder, WORK_VIRTUAL_ROOT } from './conversationWork'
import type { JobAssetKind } from './jobs'
import { JS_EVAL_TOOL } from './jsEval'
import { ToolError } from './types'

// What the tools that run a program that Dez ships (src-tauri/binaries/)
// share about a run: its input clips, its end, the new files that Dez
// keeps, and the texts of the failures that are the same for every tool.
// controller/programRuns.ts does the work.
//
// Every text here is a tool result: it goes to the chat provider.

/** A program that Dez ships. */
export type ShippedProgram = 'ffmpeg' | 'ffprobe' | 'deno'

/** A clip of a call, as the program gets it. */
export interface ClipInput {
  kind: MediaTagKind
  id: string
  /** The name of its copy in the work folder. */
  name: string
  clip: ClipAttachment
}

/** `clip` as the input of a program. The name of the copy is the id and
 *  the extension of the file's type, so it tells nothing of the user's
 *  file name. ffmpeg finds the format in the bytes, so a clip of a type
 *  that Dez does not know still reads (`.bin`). */
export function clipInput(clip: ClipAttachment): ClipInput {
  return { kind: clip.kind, id: clip.id, name: `${clip.id}.${mediaFileExtension(clip.type, clip.url) ?? 'bin'}`, clip }
}

/** How a program run ended by itself or by a limit (`BundledToolEnd`
 *  without the cancel). */
export type ProgramEnd =
  | { kind: 'exited', code: number | null }
  | { kind: 'timedOut' }
  | { kind: 'outputTooLarge' }

/** A new file of a run that Dez keeps: an image or a clip of a type that
 *  it stores. `extension` is the one of its stored file. */
export interface KeptFile {
  name: string
  kind: JobAssetKind
  type: string
  extension: string
}

/** What the model must do after a failure of the tool `tool` that is a
 *  fault of Dez or of the computer, and whose cause is only in the log
 *  (it can hold a path). */
export function tellUserConsole(tool: string): string {
  return `This is not a fault of the call. Tell the user that the ${tool} tool failed and that Help › Developer Console shows why, `
    + `and call the ${tool} tool again only when the user asks for it.`
}

/** The path of `/work` of the conversation `conversationId` that `text`
 *  names, by the path rule of the apps tool (`appsPath`), for a value of
 *  the parameter `parameter` of a call of a tool that runs a program, with
 *  the text of `notDone` after the text of each refusal. */
export function workPath(text: string, parameter: string, conversationId: string, notDone: string): AppsPath {
  // Only a hand edit of app_state.json gives a conversation an id that can
  // name no folder.
  if (conversationWorkFolder(conversationId) === null) {
    throw new ToolError(`This conversation has no ${WORK_VIRTUAL_ROOT} folder, as its id can name no folder. This is a fault of Dez, not of your call: tell the user. ${notDone}`)
  }
  try {
    return appsPath(text, parameter, conversationId)
  } catch (error) {
    if (error instanceof ToolError) throw new ToolError(`${error.explanation} ${notDone}`, error.details, { cause: error })
    throw error
  }
}

/** The error result of a run for the tool `tool` that did not start: the
 *  program is missing, or the system did not let Dez make the work folder
 *  or copy an input file. */
export function programNotStartedText(program: ShippedProgram, tool: string): string {
  return `Dez could not start ${program} on this computer. ${tellUserConsole(tool)}`
}

/** The error result of a run of `program` that Dez refused: the program
 *  must run confined, and the system of this computer cannot confine a
 *  program. No other run of it can go either. Rust refuses only a program
 *  that runs code of a model (Deno), so the text names the calls that run
 *  Deno, and tells that the other calls of their tools still work: a model
 *  that reads that a whole tool cannot run stops using all of it. The
 *  subcommands of `audio` and `video` that run a built-in app are those of
 *  appAliases.ts, which this module does not import: it imports this one
 *  through videoFonts.ts. programRuns.test.ts checks the list. */
export function programNotConfinedText(program: ShippedProgram): string {
  return `Dez did not start ${program}: the system of this computer cannot keep a program inside its own folders, and Dez does not run ${program} without that guard. `
    + `This is not a fault of the call. No call that runs ${program} can run on this computer: ${JS_EVAL_TOOL.name}, ${APPS_TOOL.name} ${APPS_INVOKE} of a script app, `
    + 'and each subcommand of audio and video that runs a built-in app (audio beats, onsets, and align; video cuts, sync, and title). '
    + `The other calls of these tools still work, also ${APPS_TOOL.name} ${APPS_INVOKE} of a UI app and the other subcommands of audio and video. `
    + `Tell the user that Dez cannot run ${program} here and that Help › Developer Console shows why, and do the work without the calls that run ${program}.`
}

/** The state of a job before its program runs. */
export const PROGRAM_READS_INPUTS = 'Dez gets the input files ready.'

/** The details of a clip that Dez does not give to the program because its
 *  file is too large. */
export const INPUT_CLIP_TOO_LARGE = `The file of the clip is larger than ${byteSizeText(MAX_SAVED_CLIP_BYTES)}, the most that Dez gives to a tool.`

/** The details of an error result for an ffmpeg run that failed: how it
 *  ended, and `errorEnd`, the end of its error output. `outputBytes` is
 *  the most output of the run. The caller takes the local paths out of it
 *  (`withoutLocalPaths`). */
export function ffmpegRunDetails(end: Exclude<ProgramEnd, { kind: 'timedOut' }>, errorEnd: string, outputBytes: number): string {
  const how = end.kind === 'outputTooLarge'
    ? `Dez stopped ffmpeg: it wrote more than ${byteSizeText(outputBytes)} of output.`
    : end.code === null ? 'The system ended ffmpeg.' : `ffmpeg ended with the error code ${end.code}.`
  const written = errorEnd.trim()
  return written === '' ? how : `${how} The end of its error output:\n${written}`
}

/** The error result of a run for the tool `tool` whose new files Dez could
 *  not move into the Dez folder. */
export function outputNotStoredText(tool: string): string {
  return `The program made its files, but Dez could not move them into the Dez folder, so it kept none. ${tellUserConsole(tool)}`
}
