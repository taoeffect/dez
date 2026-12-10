import sbp from '@sbp/sbp'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { DrawnImage, DrawnMediaType, ImageDrawing, ImageSize } from '../model/chat/imageDrawing'
import { MAX_SAVED_CLIP_BYTES } from '../model/chat/mediaFiles'
import { mediaTagText, type MediaTagData } from '../model/chat/mediaTags'
import type { Section } from '../model/chat/types'
import { reply, user } from '../model/streams/testing'
import { unreadableImageText } from '../model/tools/imageTool'
import { jobTimedOutText } from '../model/tools/jobs'
import { INPUT_CLIP_TOO_LARGE, outputNotStoredText, PROGRAM_READS_INPUTS, programNotStartedText } from '../model/tools/programRuns'
import { CONVERSATION, FILM, FOCO, FONT_CONVERSATION, LOOP, OPUS, PLAN, probeOutput, SKY, SONG, videoContext, VP9 } from '../model/tools/testing'
import { clipReadProblemText, unreadableFontText } from '../model/tools/toolInputs'
import { ToolError } from '../model/tools/types'
import { fontNotFoundText } from '../model/tools/videoFonts'
import {
  clipFacts,
  FFMPEG_OUTPUT_BYTES,
  ffmpegCall,
  ffmpegStateText,
  FFPROBE_OUTPUT_BYTES,
  FFPROBE_TIMEOUT_MS,
  ffprobeCall,
  ffprobeFailedText,
  JOIN_READS_CLIPS,
  joinClipsCall,
  joinNoVideoText,
  joinPlan,
  joinProbeArgs,
  joinProbeFailedText,
  jpegCopyNotDrawnText,
  jpegCopyNotWrittenText,
  OutputStart,
  PROGRAM_OUTPUT_CAP,
  workFilesNotSavedText,
  workFontNotFileText,
  workInputNotFileText,
  workPathUnreadableText,
  type ClipFacts,
} from '../model/tools/videoTool'
import { errorText } from '../utils/errorText'
import type { AppFileRef, BundledToolEnd, FileTree } from './nativeTypes'
import {
  APP_DIR,
  CACHE_DIR,
  CONVERSATION_WORK_FOLDER,
  deletedWorkFolder,
  ENDED,
  failureOf,
  fakeAppFiles,
  FILE_ID,
  native,
  refusalOf,
  resetNative,
  RESOURCE_DIR,
  running,
  SAVED,
  STOP,
  writes,
  type StubProgram,
} from './testing'
import { checkWorkPaths, runFfmpegJob, runFfprobe, runJoinJob } from './videoTool'
// Registers `dez.controller/fonts/facts`, which tells whether a font of the
// conversation has its stored file.
import './fonts'

// A conversation whose only asset is the video clip `a`, in a user section.
function withClip(clip: Partial<MediaTagData>): Section[] {
  return [user('u1', mediaTagText({ kind: 'video', id: 'a', type: 'video/mp4', src: null, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [], ...clip }))]
}

const IMAGE_SIZE: ImageSize = { width: 40, height: 30 }
const JPEG_BYTES = new Uint8Array([7])
// A progress line as ffmpeg writes it, and as the state of a job has it.
const PROGRESS = 'frame=   10 fps=9.8 q=-0.0 Lsize=      12KiB time=00:00:02.00 bitrate=  49.1kbits/s speed=1.96x    '
const PROGRESS_STATE = ffmpegStateText('frame=10 fps=9.8 q=-0.0 Lsize=12KiB time=00:00:02.00 bitrate=49.1kbits/s speed=1.96x')

// The stub image store and webview (the native side is in testing.ts).
// Set in beforeEach and by the tests.
let readImages: string[] = []
let drawings: { drawing: ImageDrawing | null, mediaType: string }[] = []
// Set to make the webview fail to draw.
let redrawError: Error | undefined
let deletedImages: string[] = []
let deletedClips: string[] = []
// The states that the work of a job reported.
let states: string[] = []
let consoleError: MockInstance<typeof console.error>

sbp('sbp/selectors/register', {
  async 'dez.controller/images/readFile' (path: string): Promise<File> {
    readImages.push(path)
    return new File([new Uint8Array([1])], 'image')
  },
  async 'dez.controller/images/redraw' (_file: Blob, plan: (size: ImageSize) => ImageDrawing | null, mediaType: DrawnMediaType): Promise<DrawnImage> {
    if (redrawError) throw redrawError
    drawings.push({ drawing: plan(IMAGE_SIZE), mediaType })
    return { bytes: JPEG_BYTES, mediaType, ...IMAGE_SIZE }
  },
  async 'dez.controller/images/delete' (path: string): Promise<void> {
    deletedImages.push(path)
  },
  async 'dez.controller/media/delete' (path: string): Promise<void> {
    deletedClips.push(path)
  },
})

beforeEach(() => {
  resetNative()
  readImages = []
  drawings = []
  redrawError = undefined
  deletedImages = []
  deletedClips = []
  states = []
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

function report(state: string): void {
  states.push(state)
}

describe('runFfmpegJob', () => {
  it('runs ffmpeg in a new work folder on copies of the input files, and stores its new files as the assets of the job', async () => {
    const call = ffmpegCall({ arguments: '-i @c -i @b -map 0:v -map 1:a out.mp4', timeout_seconds: 90 }, videoContext(CONVERSATION))
    native.program = writes('stderr', `${PROGRESS}\r`)
    native.folderFiles = ['b.wav', 'c.webm', 'out.mp4', 'frame_1.jpg', 'notes.txt']

    const outcome = await runFfmpegJob(call, running(), report)

    const folder = deletedWorkFolder()
    expect(native.runs.map(({ run }) => run)).toStrictEqual([{
      tool: 'dez-ffmpeg',
      args: call.args,
      folder,
      inputs: [{ name: 'c.webm', source: FILM.src }, { name: 'b.wav', source: SONG.src }],
      timeoutMs: 90_000,
      maxOutputBytes: FFMPEG_OUTPUT_BYTES,
    }])
    expect(native.listedFolders).toStrictEqual([{ root: 'cache', path: folder }])
    expect(native.moves.map(({ from, to }) => [from.root, from.path, to.root, to.path.replace(FILE_ID, '<id>')])).toStrictEqual([
      ['cache', `${folder}/frame_1.jpg`, 'app', 'assets/generated/images/<id>.jpg'],
      ['cache', `${folder}/out.mp4`, 'app', 'assets/generated/video/<id>.mp4'],
    ])
    expect(outcome.assets).toStrictEqual([
      { kind: 'image', path: `${APP_DIR}/${native.moves[0].to.path}` },
      { kind: 'clip', clip: { kind: 'video', type: 'video/mp4', src: `${APP_DIR}/${native.moves[1].to.path}`, url: null, expires: null, fetchUrl: null, fetchExpires: null } },
    ])
    expect(outcome.isError).toBe(false)
    expect(outcome.text).toContain('frame_1.jpg (image), out.mp4 (video clip)')
    expect(outcome.text).toContain('notes.txt')
    expect(states).toStrictEqual([PROGRAM_READS_INPUTS, ffmpegStateText(''), PROGRESS_STATE])
    expect(native.deletedFiles).toHaveLength(1)
  })

  it('gives a PNG image as its file, and an SVG image as a JPEG copy that the webview draws on white', async () => {
    const call = ffmpegCall({ arguments: '-loop 1 -i @e -loop 1 -i @f -filter_complex overlay -t 2 out.mp4' }, videoContext(CONVERSATION))

    await runFfmpegJob(call, running(), report)

    const folder = deletedWorkFolder()
    expect(readImages).toStrictEqual([PLAN])
    expect(drawings).toStrictEqual([{ drawing: { crop: { x: 0, y: 0, ...IMAGE_SIZE }, ...IMAGE_SIZE, background: '#ffffff' }, mediaType: 'image/jpeg' }])
    expect(native.savedFiles).toStrictEqual([{ file: { root: 'cache', path: `${folder}/f.jpg` }, content: JPEG_BYTES }])
    expect(native.runs[0].run.inputs).toStrictEqual([{ name: 'e.png', source: SKY }])
  })

  it('downloads a clip that is only at its web address into the folder, with no provider header', async () => {
    const call = ffmpegCall({ arguments: '-i @d out.webm' }, videoContext(CONVERSATION))

    await runFfmpegJob(call, running(), report)

    const folder = deletedWorkFolder()
    expect(native.downloads).toStrictEqual([{
      request: { method: 'GET', url: LOOP.url, timeoutMs: 30 * 60 * 1000 },
      requestId: expect.any(String),
      file: { root: 'cache', path: `${folder}/d.webm` },
      rule: { maxBytes: MAX_SAVED_CLIP_BYTES },
    }])
    expect(native.runs[0].run.inputs).toStrictEqual([])
  })

  it('takes the web address of a clip whose temp copy is gone', async () => {
    const call = ffmpegCall({ arguments: '-i @a out.mp4' }, videoContext(withClip({ src: `${CACHE_DIR}/media/gone.mp4`, url: 'https://clips.example/a.mp4' })))
    native.fileSize = () => null

    await runFfmpegJob(call, running(), report)

    expect(native.downloads.map(({ request, file }) => [request.url, file.path])).toStrictEqual([['https://clips.example/a.mp4', `${deletedWorkFolder()}/a.mp4`]])
    expect(native.runs[0].run.inputs).toStrictEqual([])
  })

  it('deletes the part of a download that failed, and runs no program', async () => {
    const call = ffmpegCall({ arguments: '-i @d out.webm' }, videoContext(CONVERSATION))
    native.downloadAppFile = async () => ({ ...SAVED, saved: false, status: 403 })

    const refusal = await refusalOf(runFfmpegJob(call, running(), report))

    const folder = deletedWorkFolder()
    expect(refusal).toBe(errorText(clipReadProblemText('video', 'd', 'video', 'unreadable'), 'The server of the clip answered HTTP 403.'))
    expect(native.deletedFiles).toStrictEqual([{ root: 'cache', path: `${folder}/d.webm`, folder: false }, { root: 'cache', path: folder, folder: true }])
    expect(native.runs).toStrictEqual([])
  })

  it.each([
    ['a clip with no file and no web address', {}, () => {}, 'deleted', ''],
    [
      'a clip whose web address has expired',
      { url: 'https://clips.example/a.mp4', expires: '2020-01-01T00:00:00.000Z' },
      () => { native.downloadAppFile = async () => ({ ...SAVED, saved: false, status: 403 }) },
      'expired',
      'The server of the clip answered HTTP 403.',
    ],
    [
      'a saved clip whose file is gone',
      { src: `${APP_DIR}/assets/video/v.mp4` },
      () => { native.fileSize = () => null },
      'unreadable',
      'The file of the clip is gone, or Dez may not read it.',
    ],
    [
      'a linked clip that is larger than a stored clip can be',
      { src: '/home/u/Videos/trip.mp4' },
      () => { native.fileSize = () => MAX_SAVED_CLIP_BYTES + 1 },
      'unreadable',
      INPUT_CLIP_TOO_LARGE,
    ],
  ] as const)('refuses %s, and tells the model that the call is not at fault', async (_, clip, setup, problem, details) => {
    const call = ffmpegCall({ arguments: '-i @a out.mp4' }, videoContext(withClip(clip)))
    setup()

    const refusal = await refusalOf(runFfmpegJob(call, running(), report))

    expect(refusal).toBe(errorText(clipReadProblemText('video', 'a', 'video', problem), details))
    expect(refusal).not.toContain('/home/u')
    expect(native.runs).toStrictEqual([])
    deletedWorkFolder()
  })

  it('gives a linked clip of a user section to the program as a copy', async () => {
    const call = ffmpegCall({ arguments: '-i @a out.mp4' }, videoContext(withClip({ src: '/home/u/Videos/trip.mp4' })))
    native.fileSize = () => MAX_SAVED_CLIP_BYTES

    await runFfmpegJob(call, running(), report)

    expect(native.runs[0].run.inputs).toStrictEqual([{ name: 'a.mp4', source: '/home/u/Videos/trip.mp4' }])
  })

  it('copies the fonts of the call from the resource folder into the fonts folder of the work folder', async () => {
    const call = ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=fonts/NotoSans-Bold.ttf:text=Hi out.mp4', fonts: 'NotoSans-Bold.ttf NotoSansCJKjp-Regular.otf' }, videoContext(CONVERSATION))

    await runFfmpegJob(call, running(), report)

    expect(native.runs[0].run.inputs).toStrictEqual([
      { name: 'c.webm', source: FILM.src },
      { name: 'fonts/NotoSans-Bold.ttf', source: `${RESOURCE_DIR}/fonts/NotoSans-Bold.ttf` },
      { name: 'fonts/NotoSansCJKjp-Regular.otf', source: `${RESOURCE_DIR}/fonts/NotoSansCJKjp-Regular.otf` },
    ])
    expect(native.runs[0].run.args).toContain('drawtext=fontfile=fonts/NotoSans-Bold.ttf:text=Hi')
  })

  it('copies a font of the conversation, named by its id, into the fonts folder as <id>.<ext>', async () => {
    fakeAppFiles({ 'assets/fonts/k3x9.ttf': 'FONT' })
    const call = ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=fonts/g.ttf:text=Hi out.mp4', fonts: 'NotoSans-Bold.ttf @g' }, videoContext(FONT_CONVERSATION))

    await runFfmpegJob(call, running(), report)

    expect(native.runs[0].run.inputs).toStrictEqual([
      { name: 'c.webm', source: FILM.src },
      { name: 'fonts/NotoSans-Bold.ttf', source: `${RESOURCE_DIR}/fonts/NotoSans-Bold.ttf` },
      { name: 'fonts/g.ttf', source: FOCO.src },
    ])
  })

  it('runs no program for a font of the conversation whose stored file is gone', async () => {
    fakeAppFiles()
    const call = ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=fonts/g.ttf:text=Hi out.mp4', fonts: '@g' }, videoContext(FONT_CONVERSATION))

    expect(await refusalOf(runFfmpegJob(call, running(), report))).toBe(unreadableFontText('g'))
    expect(native.runs).toStrictEqual([])
    deletedWorkFolder()
  })

  it.each([
    ['the resource folder', () => { native.resourcePath = () => { throw new Error('unknown path') } }],
    ['the font file', () => { native.fileSize = (path) => path.startsWith(RESOURCE_DIR) ? null : 10 }],
  ])('runs no program when Dez cannot find %s of a font, and tells the model to tell the user', async (_, setup) => {
    const call = ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=fonts/NotoSans-Bold.ttf:text=Hi out.mp4', fonts: 'NotoSans-Bold.ttf' }, videoContext(CONVERSATION))
    setup()

    const refusal = await refusalOf(runFfmpegJob(call, running(), report))

    expect(refusal).toBe(fontNotFoundText('NotoSans-Bold.ttf', 'video'))
    expect(native.runs).toStrictEqual([])
    expect(consoleError).toHaveBeenCalled()
    deletedWorkFolder()
  })

  it('writes the text files of the call into the work folder before the run, and keeps none of them', async () => {
    const call = ffmpegCall({
      arguments: '-i @c -vf "subtitles=words.srt:fontsdir=fonts,drawtext=fontfile=fonts/NotoSans-Bold.ttf:textfile=title.txt" out.mp4',
      fonts: 'NotoSans-Bold.ttf',
      text_files: '{"words.srt": "1\\n00:00:00,000 --> 00:00:02,000\\nHi\\n", "title.txt": "Night: Drive"}',
    }, videoContext(CONVERSATION))
    let savedAtRun: string[] = []
    native.program = async () => {
      savedAtRun = native.savedFiles.map(({ file }) => file.path)
      return ENDED
    }
    native.folderFiles = ['c.webm', 'out.mp4', 'title.txt', 'words.srt']

    const outcome = await runFfmpegJob(call, running(), report)

    const folder = deletedWorkFolder()
    expect(native.savedFiles).toStrictEqual([
      { file: { root: 'cache', path: `${folder}/words.srt` }, content: '1\n00:00:00,000 --> 00:00:02,000\nHi\n' },
      { file: { root: 'cache', path: `${folder}/title.txt` }, content: 'Night: Drive' },
    ])
    expect(savedAtRun).toStrictEqual([`${folder}/words.srt`, `${folder}/title.txt`])
    expect(outcome.assets).toHaveLength(1)
    expect(outcome.text).not.toContain('words.srt')
    expect(outcome.text).not.toContain('title.txt')
  })

  it('runs no program when Dez cannot write a text file, and tells the model that the program did not start', async () => {
    const call = ffmpegCall({ arguments: '-i @c -vf subtitles=words.srt:fontsdir=fonts out.mp4', fonts: 'NotoSans-Regular.ttf', text_files: '{"words.srt": "1\\n00:00:00,000 --> 00:00:02,000\\nHi\\n"}' }, videoContext(CONVERSATION))
    const failure = new Error(`${CACHE_DIR}: the disk is full`)
    native.saveAppFile = async () => { throw failure }

    const refusal = await refusalOf(runFfmpegJob(call, running(), report))

    expect(refusal).toBe(programNotStartedText('ffmpeg', 'video'))
    expect(native.runs).toStrictEqual([])
    expect(consoleError).toHaveBeenCalledWith('Failed to write the text file words.srt of an ffmpeg run:', failure)
    deletedWorkFolder()
  })

  it('refuses an image whose file is gone, and one that the webview cannot draw', async () => {
    native.fileSize = () => null
    redrawError = new Error('The image did not decode.')

    const gone = await refusalOf(runFfmpegJob(ffmpegCall({ arguments: '-i @e out.mp4' }, videoContext(CONVERSATION)), running(), report))
    const notDrawn = await refusalOf(runFfmpegJob(ffmpegCall({ arguments: '-i @f out.mp4' }, videoContext(CONVERSATION)), running(), report))

    expect(gone).toBe(unreadableImageText('e'))
    expect(notDrawn).toBe(jpegCopyNotDrawnText('f'))
    expect(native.runs).toStrictEqual([])
    expect(native.deletedFiles).toHaveLength(2)
  })

  it('tells that a JPEG copy that Dez could not write is no fault of the call, with no path', async () => {
    native.saveAppFile = async () => { throw new Error(`${CACHE_DIR}/work/w/f.jpg: the disk is full`) }

    const refusal = await refusalOf(runFfmpegJob(ffmpegCall({ arguments: '-i @f out.mp4' }, videoContext(CONVERSATION)), running(), report))

    expect(refusal).toBe(jpegCopyNotWrittenText('f'))
    expect(drawings).toHaveLength(1)
    expect(native.runs).toStrictEqual([])
    deletedWorkFolder()
  })

  it('stops the program at a stop of the call, and rejects with the stop when the program is gone', async () => {
    const call = ffmpegCall({ arguments: '-i @c out.mp4' }, videoContext(CONVERSATION))
    const stop = new AbortController()
    let end: (end: BundledToolEnd) => void = () => {}
    native.program = () => new Promise((resolve) => { end = resolve })
    native.folderFiles = ['c.webm', 'out.mp4']

    const work = failureOf(runFfmpegJob(call, stop.signal, report))
    await vi.waitFor(() => expect(native.runs).toHaveLength(1))
    stop.abort(STOP)

    expect(native.cancelledRuns).toStrictEqual([native.runs[0].runId])
    // The program can still write into the folder.
    expect(native.deletedFiles).toStrictEqual([])

    end({ kind: 'cancelled' })

    expect(await work).toBe(STOP)
    expect(deletedWorkFolder()).toBe(native.runs[0].run.folder)
    expect(native.moves).toStrictEqual([])
  })

  it('starts no program after a stop while it gets the inputs ready', async () => {
    const call = ffmpegCall({ arguments: '-i @d out.webm' }, videoContext(CONVERSATION))
    const stop = new AbortController()
    let fail: (error: Error) => void = () => {}
    native.downloadAppFile = () => new Promise((_resolve, reject) => { fail = reject })

    const work = failureOf(runFfmpegJob(call, stop.signal, report))
    await vi.waitFor(() => expect(native.downloads).toHaveLength(1))
    stop.abort(STOP)
    fail(new Error('The request was cancelled.'))

    expect(await work).toBe(STOP)
    expect(native.cancelledDownloads).toStrictEqual([native.downloads[0].requestId])
    expect(native.runs).toStrictEqual([])
    expect(native.deletedFiles.map(({ path }) => path)).toStrictEqual([native.downloads[0].file.path, deletedWorkFolder()])
  })

  it('fails with no tool text when a run was cancelled with no stop of its call', async () => {
    native.program = async () => ({ kind: 'cancelled' })

    const error = await failureOf(runFfmpegJob(ffmpegCall({ arguments: '-i @c out.mp4' }, videoContext(CONVERSATION)), running(), report))

    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(ToolError)
    deletedWorkFolder()
  })

  it('tells the model of a program that did not start, without the text of the system', async () => {
    const failure = new Error(`Could not copy ${FILM.src}: permission denied`)
    native.program = async () => { throw failure }

    const refusal = await refusalOf(runFfmpegJob(ffmpegCall({ arguments: '-i @c out.mp4' }, videoContext(CONVERSATION)), running(), report))

    expect(refusal).toBe(programNotStartedText('ffmpeg', 'video'))
    expect(consoleError).toHaveBeenCalledWith('Failed to run ffmpeg:', failure)
    expect(native.listedFolders).toStrictEqual([])
    deletedWorkFolder()
  })

  it('gives the time limit text for a run that the backend stopped at the limit, and keeps no file', async () => {
    const call = ffmpegCall({ arguments: '-i @c out.mp4', timeout_seconds: 30 }, videoContext(CONVERSATION))
    native.program = writes('stderr', `${PROGRESS}\r`, { kind: 'timedOut' })
    native.folderFiles = ['c.webm', 'out.mp4']

    const outcome = await runFfmpegJob(call, running(), report)

    expect(outcome).toStrictEqual({ text: jobTimedOutText(30_000, PROGRESS_STATE), isError: true, assets: [] })
    expect(native.moves).toStrictEqual([])
    deletedWorkFolder()
  })

  it('keeps no file of a run that failed, and gives its log with no local path', async () => {
    native.program = writes('stderr', `[in#0 @ 0x55] Error opening input: ${CACHE_DIR}/work/x/c.webm\n`, { kind: 'exited', code: 1 })
    native.folderFiles = ['c.webm', 'out.mp4']

    const outcome = await runFfmpegJob(ffmpegCall({ arguments: '-i @c out.mp4' }, videoContext(CONVERSATION)), running(), report)

    expect(outcome).toMatchObject({ isError: true, assets: [] })
    expect(outcome.text).toContain('ffmpeg ended with the error code 1')
    expect(outcome.text).toContain('Error opening input: /home/…')
    expect(outcome.text).not.toContain('/home/u')
    expect(native.moves).toStrictEqual([])
  })

  it('gives the standard output of a run that only prints, and a state with no local path', async () => {
    native.program = async (_run, onOutput) => {
      onOutput({ stream: 'stdout', text: ' V....D libvpx-vp9\n' })
      onOutput({ stream: 'stderr', text: `size=1KiB title=/home/u/Videos/trip.mp4\r` })
      return ENDED
    }

    const outcome = await runFfmpegJob(ffmpegCall({ arguments: '-encoders' }, videoContext(CONVERSATION)), running(), report)

    expect(outcome).toStrictEqual({ text: expect.stringContaining('Its output:\nV....D libvpx-vp9'), isError: false, assets: [] })
    expect(states.at(-1)).toBe(ffmpegStateText('size=1KiB title=/home/…'))
  })

  it('keeps none of the new files when one does not move into the Dez folder', async () => {
    native.folderFiles = ['c.webm', 'frame_1.jpg', 'out.mp4']
    native.moveAppFile = async (from) => {
      if (from.path.endsWith('/out.mp4')) throw new Error(`${APP_DIR}: the disk is full`)
    }

    const refusal = await refusalOf(runFfmpegJob(ffmpegCall({ arguments: '-i @c out.mp4 frame_%d.jpg' }, videoContext(CONVERSATION)), running(), report))

    expect(refusal).toBe(outputNotStoredText('video'))
    expect(deletedImages).toStrictEqual([`${APP_DIR}/${native.moves[0].to.path}`])
    expect(deletedClips).toStrictEqual([])
    deletedWorkFolder()
  })

  it('gives the result of a run whose work folder Dez could not delete', async () => {
    native.folderFiles = ['c.webm', 'out.mp4']
    native.deleteAppFile = async () => { throw new Error('The folder is busy.') }

    const outcome = await runFfmpegJob(ffmpegCall({ arguments: '-i @c out.mp4' }, videoContext(CONVERSATION)), running(), report)

    expect(outcome.assets).toHaveLength(1)
    expect(consoleError).toHaveBeenCalledWith(`Failed to delete the work folder ${native.runs[0].run.folder}:`, expect.any(Error))
  })
})

// What is at each path of the app root in a test of the paths of `/work`:
// the kind of each path of `kinds`, by its path below the work folder of
// the conversation, and nothing at every other path.
function workTree(kinds: Record<string, FileTree['kind']>): (file: AppFileRef) => FileTree {
  return (file) => {
    const below = file.path.startsWith(`${CONVERSATION_WORK_FOLDER}/`) ? file.path.slice(CONVERSATION_WORK_FOLDER.length + 1) : null
    return { kind: (below === null ? undefined : kinds[below]) ?? 'missing', size: 0, updatedAt: null, entries: [], more: false }
  }
}

describe('the files of /work', () => {
  it('copies each file of /work into the folder work of the run, and takes none of them for a new file', async () => {
    const call = ffmpegCall({ arguments: '-i /work/clips/a.mp4 -i @b -map 0:v -map 1:a out.mp4' }, videoContext(CONVERSATION))
    native.folderFiles = ['b.wav', 'out.mp4']

    const outcome = await runFfmpegJob(call, running(), report)

    expect(native.runs[0].run.inputs).toStrictEqual([
      { name: 'b.wav', source: SONG.src },
      { name: 'work/clips/a.mp4', source: `${APP_DIR}/${CONVERSATION_WORK_FOLDER}/clips/a.mp4` },
    ])
    expect(native.runs[0].run.args).toContain('work/clips/a.mp4')
    expect(outcome.assets).toHaveLength(1)
    deletedWorkFolder()
  })

  it('copies a font file of /work into the fonts folder of the run, under its own name, with the shipped fonts', async () => {
    const call = ffmpegCall({
      arguments: '-i @c -vf drawtext=fontfile=fonts/data-1.ttf:text=Hi out.mp4',
      fonts: 'NotoSans-Bold.ttf /work/type/data-1.ttf',
    }, videoContext(CONVERSATION))

    await runFfmpegJob(call, running(), report)

    expect(native.runs[0].run.inputs).toStrictEqual([
      { name: 'c.webm', source: FILM.src },
      { name: 'fonts/data-1.ttf', source: `${APP_DIR}/${CONVERSATION_WORK_FOLDER}/type/data-1.ttf` },
      { name: 'fonts/NotoSans-Bold.ttf', source: `${RESOURCE_DIR}/fonts/NotoSans-Bold.ttf` },
    ])
    expect(native.runs[0].run.args).toContain('drawtext=fontfile=fonts/data-1.ttf:text=Hi')
  })

  it('gives ffprobe the copies of the files of /work, and runs it only when each one is a file', async () => {
    native.fileTree = workTree({ 'a.mp4': 'file' })

    await runFfprobe(ffprobeCall({ arguments: '/work/a.mp4' }, videoContext(CONVERSATION)), running())
    const refusal = await refusalOf(runFfprobe(ffprobeCall({ arguments: '/work/b.mp4' }, videoContext(CONVERSATION)), running()))

    expect(native.runs.map(({ run }) => run.inputs)).toStrictEqual([[{ name: 'work/a.mp4', source: `${APP_DIR}/${CONVERSATION_WORK_FOLDER}/a.mp4` }]])
    expect(refusal).toContain('There is no file /work/b.mp4.')
    expect(refusal).toContain('Dez did not run ffprobe.')
  })

  it('takes the inputs of /work that are files, and a save_to that is a folder or that is not there yet', async () => {
    native.fileTree = workTree({ 'a.mp4': 'file', frames: 'folder' })

    for (const saveTo of ['/work/frames', '/work/new', '']) {
      await expect(checkWorkPaths(ffmpegCall({ arguments: '-i /work/a.mp4 f%04d.png', save_to: saveTo }, videoContext(CONVERSATION)), 'ffmpeg')).resolves.toBeUndefined()
    }
  })

  it.each([
    ['missing', '/work/gone.ttf'],
    ['folder', '/work/fonts.ttf'],
    ['other', '/work/pipe.ttf'],
  ] as const)('refuses a font of /work that is %s before a job starts', async (kind, path) => {
    native.fileTree = workTree({ 'fonts.ttf': 'folder', 'pipe.ttf': 'other', 'real.ttf': 'file' })
    const call = ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=fonts/real.ttf:text=Hi out.mp4', fonts: `/work/real.ttf ${path}` }, videoContext(CONVERSATION))

    const refusal = await refusalOf(checkWorkPaths(call, 'ffmpeg'))

    expect(refusal).toBe(workFontNotFileText(path, kind))
    expect(refusal).toContain('Dez started no job.')
  })

  it.each([
    ['-i /work/gone.mp4 out.mp4', '', workInputNotFileText({ virtual: '/work/gone.mp4', name: 'work/gone.mp4', file: '' }, 'missing', 'ffmpeg')],
    ['-i /work/clips out.mp4', '', workInputNotFileText({ virtual: '/work/clips', name: 'work/clips', file: '' }, 'folder', 'ffmpeg')],
    ['-i /work/pipe.mp4 out.mp4', '', workInputNotFileText({ virtual: '/work/pipe.mp4', name: 'work/pipe.mp4', file: '' }, 'other', 'ffmpeg')],
    ['-i @c f%04d.png', '/work/notes', '`save_to` is /work/notes, which is a file.'],
  ])('refuses the call %j with the save_to %j, as its paths of /work are not what it needs', async (text, saveTo, problem) => {
    native.fileTree = workTree({ clips: 'folder', 'pipe.mp4': 'other', notes: 'file' })

    const refusal = await refusalOf(checkWorkPaths(ffmpegCall({ arguments: text, save_to: saveTo }, videoContext(CONVERSATION)), 'ffmpeg'))

    expect(refusal).toContain(problem)
    expect(refusal).toContain('Dez started no job.')
  })

  it('tells the user when Dez cannot read what is at a path of /work', async () => {
    native.fileTree = () => { throw new Error(`Failed to list ${CONVERSATION_WORK_FOLDER}/a.mp4: The app file path goes through a link`) }

    const refusal = await refusalOf(checkWorkPaths(ffmpegCall({ arguments: '-i /work/a.mp4 out.mp4' }, videoContext(CONVERSATION)), 'ffmpeg'))

    expect(refusal).toBe(workPathUnreadableText('/work/a.mp4', 'ffmpeg'))
    expect(consoleError).toHaveBeenCalled()
  })

  it('moves every new file of a run with save_to into its folder of /work, and gives no asset', async () => {
    const call = ffmpegCall({ arguments: '-i @c -vf fps=1 f%02d.png', save_to: '/work/frames' }, videoContext(CONVERSATION))
    native.folderFiles = ['c.webm', 'f01.png', 'f02.png', 'notes.txt']

    const outcome = await runFfmpegJob(call, running(), report)

    const folder = deletedWorkFolder()
    expect(native.createdFolders).toContainEqual({ root: 'app', path: `${CONVERSATION_WORK_FOLDER}/frames` })
    expect(native.moves.map(({ from, to }) => [from.root, from.path, to.root, to.path])).toStrictEqual([
      ['cache', `${folder}/f01.png`, 'app', `${CONVERSATION_WORK_FOLDER}/frames/f01.png`],
      ['cache', `${folder}/f02.png`, 'app', `${CONVERSATION_WORK_FOLDER}/frames/f02.png`],
      ['cache', `${folder}/notes.txt`, 'app', `${CONVERSATION_WORK_FOLDER}/frames/notes.txt`],
    ])
    expect(outcome).toMatchObject({ isError: false, assets: [] })
    expect(outcome.text).toContain('/work/frames/f01.png, /work/frames/f02.png, /work/frames/notes.txt.')
  })

  // The folder files of each run hold only the copies of its inputs.
  it.each([
    ['-encoders', ' V....D libvpx-vp9\n', []],
    ['-i @c -f null -', '', ['c.webm']],
  ])('makes no folder in /work for the call %j with save_to, which saves no file', async (text, printed, inputCopies) => {
    native.program = async (_run, onOutput) => {
      if (printed !== '') onOutput({ stream: 'stdout', text: printed })
      return ENDED
    }
    native.folderFiles = inputCopies

    const outcome = await runFfmpegJob(ffmpegCall({ arguments: text, save_to: '/work/frames' }, videoContext(CONVERSATION)), running(), report)

    expect(outcome).toMatchObject({ isError: false, assets: [] })
    expect(native.createdFolders).not.toContainEqual(expect.objectContaining({ root: 'app' }))
    expect(native.moves).toStrictEqual([])
  })

  it('tells how many files moved into /work when a move fails', async () => {
    const call = ffmpegCall({ arguments: '-i @c -vf fps=1 f%02d.png', save_to: '/work/frames' }, videoContext(CONVERSATION))
    native.folderFiles = ['c.webm', 'f01.png', 'f02.png']
    native.moveAppFile = async (from) => {
      if (from.path.endsWith('/f02.png')) throw new Error(`${APP_DIR}: the disk is full`)
    }

    const refusal = await refusalOf(runFfmpegJob(call, running(), report))

    expect(refusal).toBe(workFilesNotSavedText(call.saveTo ?? expect.fail('no save_to'), 1, 2))
    expect(native.moves).toHaveLength(1)
    expect(consoleError).toHaveBeenCalled()
    deletedWorkFolder()
  })
})

describe('runJoinJob', () => {
  const facts = clipFacts(probeOutput([VP9])) as ClipFacts
  // Two video clips with files on this computer: `a` and `b`.
  const CLIPS = [
    user('u1', mediaTagText({ ...FILM, id: 'a' })),
    reply('a1', mediaTagText({ kind: 'video', id: 'b', type: 'video/webm', src: `${APP_DIR}/assets/generated/video/v2.webm`, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })),
  ]

  // A backend whose ffprobe gives `probes[name of the clip file]`, and
  // whose ffmpeg ends with no error.
  function probing(probes: Record<string, string>): StubProgram {
    return async (run, onOutput) => {
      if (run.tool === 'dez-ffprobe') onOutput({ stream: 'stdout', text: probes[run.args.at(-1) ?? ''] })
      return ENDED
    }
  }

  it('reads each clip once, and joins clips whose streams match from a list file, with no new encode', async () => {
    const call = joinClipsCall({ clips: '@a @b @a', timeout_seconds: 45 }, CLIPS)
    const plan = joinPlan(['a.webm', 'b.webm', 'a.webm'].map((name) => ({ name, facts })))
    native.program = probing({ 'a.webm': probeOutput([VP9]), 'b.webm': probeOutput([VP9]) })
    native.folderFiles = ['a.webm', 'b.webm', 'list.txt', 'joined.webm', 'other.mp4']

    const outcome = await runJoinJob(call, running(), report)

    const folder = deletedWorkFolder()
    const probe = { tool: 'dez-ffprobe', folder, timeoutMs: FFPROBE_TIMEOUT_MS, maxOutputBytes: FFPROBE_OUTPUT_BYTES }
    expect(native.runs.map(({ run }) => run)).toStrictEqual([
      // Only the first run of a folder copies the input files into it.
      { ...probe, args: joinProbeArgs('a.webm'), inputs: [{ name: 'a.webm', source: FILM.src }, { name: 'b.webm', source: `${APP_DIR}/assets/generated/video/v2.webm` }] },
      { ...probe, args: joinProbeArgs('b.webm'), inputs: [] },
      { tool: 'dez-ffmpeg', args: plan.args, folder, inputs: [], timeoutMs: 45_000, maxOutputBytes: FFMPEG_OUTPUT_BYTES },
    ])
    expect(plan.kind).toBe('copy')
    expect(native.savedFiles).toStrictEqual([{ file: { root: 'cache', path: `${folder}/list.txt` }, content: 'ffconcat version 1.0\nfile \'a.webm\'\nfile \'b.webm\'\nfile \'a.webm\'\n' }])
    // Only the joined clip is kept, not another file that ffmpeg made.
    expect(native.moves.map(({ from }) => from.path)).toStrictEqual([`${folder}/joined.webm`])
    expect(outcome).toStrictEqual({
      text: 'Joined the 3 clips into one clip with no new encode: their streams match.',
      isError: false,
      assets: [{ kind: 'clip', clip: { kind: 'video', type: 'video/webm', src: `${APP_DIR}/${native.moves[0].to.path}`, url: null, expires: null, fetchUrl: null, fetchExpires: null } }],
    })
    expect(states).toStrictEqual([PROGRAM_READS_INPUTS, JOIN_READS_CLIPS, ffmpegStateText('')])
  })

  it('encodes clips whose streams do not match again, with no list file', async () => {
    const call = joinClipsCall({ clips: '@a @b' }, CLIPS)
    const withSound = clipFacts(probeOutput([{ ...VP9, width: 64 }, OPUS])) as ClipFacts
    const plan = joinPlan([{ name: 'a.webm', facts }, { name: 'b.webm', facts: withSound }])
    native.program = probing({ 'a.webm': probeOutput([VP9]), 'b.webm': probeOutput([{ ...VP9, width: 64 }, OPUS]) })
    native.folderFiles = ['a.webm', 'b.webm', 'joined.webm']

    const outcome = await runJoinJob(call, running(), report)

    expect(plan.kind).toBe('encode')
    expect(native.runs.at(-1)?.run.args).toStrictEqual(plan.args)
    expect(native.savedFiles).toStrictEqual([])
    expect(outcome.text).toContain('Joined the 2 clips into one 48x36 WebM (VP9, Opus) clip.')
    expect(outcome.assets).toHaveLength(1)
  })

  it('reads the facts of a clip whose probe output is longer than a result holds', async () => {
    // A clip with many sound tracks, for which ffprobe writes more than
    // `PROGRAM_OUTPUT_CAP` characters of JSON.
    const long = probeOutput([VP9, ...Array.from({ length: 150 }, (_, index) => ({ ...OPUS, index: index + 1 }))])
    expect(long.length).toBeGreaterThan(PROGRAM_OUTPUT_CAP)
    native.program = probing({ 'a.webm': long, 'b.webm': long })
    native.folderFiles = ['a.webm', 'b.webm', 'list.txt', 'joined.webm']

    const outcome = await runJoinJob(joinClipsCall({ clips: '@a @b' }, CLIPS), running(), report)

    expect(outcome).toMatchObject({ text: 'Joined the 2 clips into one clip with no new encode: their streams match.', isError: false })
    expect(outcome.assets).toHaveLength(1)
  })

  it('joins nothing when ffprobe cannot read a clip, and gives its output with no local path', async () => {
    const end: BundledToolEnd = { kind: 'exited', code: 1 }
    native.program = writes('stderr', `${CACHE_DIR}/work/x/a.webm: Invalid data found when processing input\n`, end)

    const refusal = await refusalOf(runJoinJob(joinClipsCall({ clips: '@a @b' }, CLIPS), running(), report))

    expect(refusal).toBe(joinProbeFailedText('a', end, '/home/…'))
    expect(native.runs).toHaveLength(1)
    deletedWorkFolder()
  })

  it('joins nothing when the file of a clip holds no picture', async () => {
    native.program = probing({ 'a.webm': probeOutput([VP9]), 'b.webm': probeOutput([OPUS]) })

    const refusal = await refusalOf(runJoinJob(joinClipsCall({ clips: '@a @b' }, CLIPS), running(), report))

    expect(refusal).toBe(joinNoVideoText('b'))
    expect(native.runs.map(({ run }) => run.tool)).toStrictEqual(['dez-ffprobe', 'dez-ffprobe'])
  })

  it('gives an error when ffmpeg ended with no error and made no joined clip', async () => {
    native.program = probing({ 'a.webm': probeOutput([VP9]), 'b.webm': probeOutput([VP9]) })
    native.folderFiles = ['a.webm', 'b.webm', 'list.txt', 'other.mp4']

    const outcome = await runJoinJob(joinClipsCall({ clips: '@a @b' }, CLIPS), running(), report)

    expect(outcome).toMatchObject({ isError: true, assets: [] })
    expect(outcome.text).toContain('it made no clip that Dez can store')
    expect(native.moves).toStrictEqual([])
  })

  it('tells why Dez did not keep a joined clip that is too large', async () => {
    native.program = probing({ 'a.webm': probeOutput([VP9]), 'b.webm': probeOutput([VP9]) })
    native.folderFiles = ['a.webm', 'b.webm', 'list.txt', 'joined.webm']
    native.folderFileSize = MAX_SAVED_CLIP_BYTES + 1

    const outcome = await runJoinJob(joinClipsCall({ clips: '@a @b' }, CLIPS), running(), report)

    expect(outcome).toMatchObject({ isError: true, assets: [] })
    expect(outcome.text).toContain('it made no clip that Dez can store. Dez did not keep joined.webm (it is larger than')
    expect(native.moves).toStrictEqual([])
  })

  it('runs no ffmpeg when Dez cannot write the list file', async () => {
    native.program = probing({ 'a.webm': probeOutput([VP9]), 'b.webm': probeOutput([VP9]) })
    native.saveAppFile = async () => { throw new Error(`${CACHE_DIR}: the disk is full`) }

    const refusal = await refusalOf(runJoinJob(joinClipsCall({ clips: '@a @b' }, CLIPS), running(), report))

    expect(refusal).toBe(programNotStartedText('ffmpeg', 'video'))
    expect(native.runs.map(({ run }) => run.tool)).toStrictEqual(['dez-ffprobe', 'dez-ffprobe'])
    deletedWorkFolder()
  })
})

describe('runFfprobe', () => {
  it('gives what ffprobe wrote, with no local path, from one run on copies of the inputs', async () => {
    const call = ffprobeCall({ arguments: '-show_format -of json @c' }, videoContext(CONVERSATION))
    native.program = async (_run, onOutput) => {
      onOutput({ stream: 'stdout', text: '{ "format": { "filename": "c.webm", "tags": { "comment": "/home/u/Videos/trip.mp4" } } }\n' })
      onOutput({ stream: 'stderr', text: 'Input #0, matroska,webm\n' })
      return ENDED
    }

    const text = await runFfprobe(call, running())

    expect(text).toBe('{ "format": { "filename": "c.webm", "tags": { "comment": "/home/…\n\nInput #0, matroska,webm')
    expect(native.runs.map(({ run }) => run)).toStrictEqual([{
      tool: 'dez-ffprobe',
      args: call.args,
      folder: deletedWorkFolder(),
      inputs: [{ name: 'c.webm', source: FILM.src }],
      timeoutMs: FFPROBE_TIMEOUT_MS,
      maxOutputBytes: FFPROBE_OUTPUT_BYTES,
    }])
  })

  it.each([
    [{ kind: 'exited', code: 1 }],
    [{ kind: 'timedOut' }],
    [{ kind: 'outputTooLarge' }],
  ] as const)('fails with what ffprobe wrote for a run that ended with %j', async (end) => {
    native.program = writes('stderr', 'c.webm: Invalid data found when processing input\n', end)
    const written = new OutputStart()
    written.add('c.webm: Invalid data found when processing input\n')

    const refusal = await refusalOf(runFfprobe(ffprobeCall({ arguments: '@c' }, videoContext(CONVERSATION)), running()))

    expect(refusal).toBe(ffprobeFailedText(end, new OutputStart(), written))
    deletedWorkFolder()
  })

  it('stops ffprobe at a stop of the call', async () => {
    const stop = new AbortController()
    let end: (end: BundledToolEnd) => void = () => {}
    native.program = () => new Promise((resolve) => { end = resolve })

    const work = failureOf(runFfprobe(ffprobeCall({ arguments: '@c' }, videoContext(CONVERSATION)), stop.signal))
    await vi.waitFor(() => expect(native.runs).toHaveLength(1))
    stop.abort(STOP)
    end({ kind: 'cancelled' })

    expect(await work).toBe(STOP)
    expect(native.cancelledRuns).toStrictEqual([native.runs[0].runId])
    deletedWorkFolder()
  })
})
