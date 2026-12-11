import sbp from '@sbp/sbp'
import { ClipReadError } from '../model/chat/mediaFiles'
import { assetProbeArgs, clipProbeFacts } from '../model/tools/assetFacts'
import { withoutLocalPaths } from '../model/tools/localPaths'
import { ToolError } from '../model/tools/types'
import { FFPROBE_OUTPUT_BYTES, FFPROBE_TIMEOUT_MS } from '../model/tools/videoTool'
import { untilAborted } from '../utils/abort'
import { rawErrorText } from '../utils/errorText'
import { fileExtensionOf } from '../utils/fileName'
import { Turns } from '../utils/turns'
import { copyInputClip, errorOutputEnd, inWorkFolder, runProgram } from './programRuns'

// The lengths of local clips for the view: `dez.controller/media/clipLength`
// has the bundled ffprobe read the length of one clip, as `asset_info` does
// (assetInfo.ts). The filters of the kept assets of a compaction (the
// assets chip, view/editor/compactionChip.ts) need the length of each kept
// clip, and a clip tag holds none: a player learns it only when it loads
// its clip, and the long list of the kept assets draws only the rows near
// its view.
//
// At most `CLIP_LENGTH_RUNS_AT_ONCE` runs go at one time, of all calls, so
// that a list of a hundred clips does not start a hundred programs. The
// memo of this module keeps the length that a run gave for the rest of the
// session, so that a second call for the clip (a new editor state, the
// type of the filter chosen again) makes no run. Its key is the `src` of
// the clip, and the size of the file tells a changed linked file. It holds
// only a size and a number for each clip, so it needs no cap.
//
// Nothing of a run goes to a model or to the user: an error goes only to
// `console.error`, with no path, and the clip has no length.

/** The most ffprobe runs of clip lengths at one time. */
export const CLIP_LENGTH_RUNS_AT_ONCE = 3

// The name of the runs in the texts of `runProgram`, which go nowhere.
const RUN_NAME = 'clip length'

// The most characters that Dez keeps of the end of the error output of a
// run, for the log.
const ERROR_END_CHARS = 1000

const LOG_START = 'Failed to read the length of a clip:'

// The lengths that the runs of this session gave, by the `src` of the
// clip: the size of its file at the run, and the length in seconds (null:
// ffprobe could not tell it, or the run failed, which a later call does
// not try again).
const lengths = new Map<string, { size: number, seconds: number | null }>()

const runs = new Turns(CLIP_LENGTH_RUNS_AT_ONCE)

// The size of the file at `src`; null for a file that is gone, or that Dez
// may not read.
async function readableSize(src: string): Promise<number | null> {
  try {
    return await sbp('dez.controller/images/fileSize', src) as number | null
  } catch (error) {
    console.error(`${LOG_START} Dez could not read the size of its file.`, withoutLocalPaths(rawErrorText(error)))
    return null
  }
}

// One ffprobe run that reads the length of the clip whose file is `src`,
// on its copy in a new work folder. Rust copies the file into the folder,
// so the bytes of the clip never come into the webview, and a linked file
// keeps its cap (`copyInputClip`). The clip has no `url`, so the copy
// never downloads. Null when ffprobe could not tell the length (logged).
// Rejects only with the stop of `signal`.
async function lengthRun(src: string, signal: AbortSignal): Promise<number | null> {
  const name = `clip_input.${fileExtensionOf(src) ?? 'bin'}`
  try {
    return await inWorkFolder(async (folder): Promise<number | null> => {
      const input = await copyInputClip({ name, clip: { src, url: null, expires: null } }, folder, signal)
      let output = ''
      const errors = errorOutputEnd(ERROR_END_CHARS)
      const run = { args: assetProbeArgs(name), folder, inputs: input ? [input] : [], timeoutMs: FFPROBE_TIMEOUT_MS, maxOutputBytes: FFPROBE_OUTPUT_BYTES }
      const end = await runProgram('ffprobe', RUN_NAME, run, signal, ({ stream, text }) => {
        if (stream === 'stdout') output += text
        else errors.add(text)
      })
      const facts = end.kind === 'exited' && end.code === 0 ? clipProbeFacts(output) : null
      if (facts === null) {
        // The error output can name a path that the data of the file holds.
        console.error(`${LOG_START} ffprobe could not read it.`, end, withoutLocalPaths(errors.text()))
        return null
      }
      return facts.seconds
    })
  } catch (error) {
    signal.throwIfAborted()
    // `runProgram` logged the native error of a run that did not start.
    if (error instanceof ToolError) console.error(`${LOG_START} ffprobe did not start.`)
    else if (error instanceof ClipReadError) console.error(`${LOG_START} Dez could not read its file (${error.problem}).`)
    else console.error(LOG_START, withoutLocalPaths(rawErrorText(error)))
    return null
  }
}

export default sbp('sbp/selectors/register', {
  // The length in seconds of the local clip whose file is `src`; null when
  // Dez cannot tell it: the file is gone, or ffprobe could not read it (the
  // log tells why). The caller gives only a `src` that the place of its tag
  // lets Dez read (`clipSourceKind`, view/media/clipState.ts: a saved file,
  // a temp copy, or a linked file where its path counts): this selector
  // cannot tell a linked path that does not count. A length that the memo
  // holds for the same size of the file comes at once; else the run waits
  // for its turn. A stop of `signal` rejects at once with the stop: it
  // stops a run, and a call that waits for its turn then starts none. Two
  // calls for one clip at one time make two runs: ask once for each `src`.
  async 'dez.controller/media/clipLength' ({ src }: { src: string }, { signal }: { signal: AbortSignal }): Promise<number | null> {
    signal.throwIfAborted()
    const size = await readableSize(src)
    signal.throwIfAborted()
    if (size === null) return null
    const known = lengths.get(src)
    if (known?.size === size) return known.seconds
    const seconds = await untilAborted(() => runs.take(() => !signal.aborted, () => lengthRun(src, signal)), signal)
    // `take` gives no result only to a call that was stopped before its
    // turn, and `untilAborted` rejected that one at the stop.
    if (seconds === undefined) throw signal.reason
    lengths.set(src, { size, seconds })
    return seconds
  },
})
