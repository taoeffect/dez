import sbp from '@sbp/sbp'
import '@sbp/okturtles.eventqueue'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { checkedFontPreview, fontPreviewCachePath, type FontPreviewResult } from '../model/chat/fontPreviews'
import { fontPreview } from '../model/chat/testing'
import { RUN_DESCRIPTION_FILE } from '../model/tools/jsEval'
import { protocolLine } from '../model/tools/testing'
import { FONT_PREVIEW_BATCH, deleteFontPreview } from './fontPreviews'
import type { BundledToolEnd, FileTree } from './nativeTypes'
import { APP_DIR, ENDED, RESOURCE_DIR, fakeAppFiles, heldStep, native, resetNative, writes, type FakeAppFiles, type StubProgram } from './testing'
// Side-effect imports: the selector under test, and the facts of a stored
// font, which a run reads for each font.
import './fontPreviews'
import './fonts'

const NOTHING: FileTree = { kind: 'missing', size: 0, updatedAt: null, entries: [], more: false }
const READY: FontPreviewResult = { kind: 'ready', preview: fontPreview() }
const MISSING: FontPreviewResult = { kind: 'missing' }
const encoder = new TextEncoder()

// The files of the cache root of a test, by their path in the root.
let cache: Map<string, Uint8Array>
// The run descriptions that the stub app read, one for each run.
let descriptions: { inputs: { id: string }[] }[]
let consoleError: MockInstance<typeof console.error>

function preview(src: string): Promise<FontPreviewResult> {
  return sbp('dez.controller/fonts/preview', { kind: 'stored', src }) as Promise<FontPreviewResult>
}

function shippedPreview(file: string): Promise<FontPreviewResult> {
  return sbp('dez.controller/fonts/preview', { kind: 'shipped', file }) as Promise<FontPreviewResult>
}

// The reason of a shipped font that Dez cannot find, with the details
// `details`.
function notFound(details: string): FontPreviewResult {
  return { kind: 'failed', reason: `Dez cannot find this font, which it ships with the app: the install of Dez lacks its fonts. Install Dez again.\n\nDetails: ${details}` }
}

// The stored font file of the `src` of a font tag of this Dez folder.
function fileOf(src: string): string {
  return src.slice(APP_DIR.length + 1)
}

// The `src` of `count` new stored fonts of the extension `extension`. Each
// test takes new fonts: the previews of the module stay from one test to
// the next.
function newFonts(count: number, extension = 'ttf'): string[] {
  return Array.from({ length: count }, () => `${APP_DIR}/assets/fonts/${crypto.randomUUID()}.${extension}`)
}

// Puts the files of the fonts `srcs` into the app root of the test.
function storeFonts(srcs: readonly string[]): FakeAppFiles {
  return fakeAppFiles(Object.fromEntries(srcs.map((src) => [fileOf(src), 'font'])))
}

// The kept preview of the font `src`, as the checked content of its file;
// undefined for none.
function keptPreviewOf(src: string) {
  const bytes = cache.get(fontPreviewCachePath(fileOf(src)))
  return bytes && checkedFontPreview(bytes)
}

// The stub of dez-font-preview: it reads its run description, writes the
// output file `outputOf(id)` for each font (none for null), and ends with
// its result.
function previewApp(outputOf: (id: string) => string | null = () => JSON.stringify(fontPreview())): StubProgram {
  return async (run, onOutput) => {
    const description = JSON.parse(new TextDecoder().decode(cache.get(`${run.folder}/${RUN_DESCRIPTION_FILE}`))) as { inputs: { id: string }[] }
    descriptions.push(description)
    for (const { id } of description.inputs) {
      const output = outputOf(id)
      if (output !== null) cache.set(`${run.folder}/output/${id}.json`, encoder.encode(output))
    }
    onOutput({ stream: 'stdout', text: protocolLine({ type: 'result', text: 'ok' }) })
    return ENDED
  }
}

beforeEach(() => {
  resetNative()
  cache = new Map()
  descriptions = []
  // The cache root keeps its files in `cache`. `storeFonts` (fakeAppFiles)
  // comes after this, and passes the calls of the cache root to these.
  native.fileTree = (file) => {
    const bytes = cache.get(file.path)
    return bytes ? { kind: 'file', size: bytes.length, updatedAt: 0, entries: [], more: false } : NOTHING
  }
  native.fileBytes = (file) => {
    const bytes = cache.get(file.path)
    if (!bytes) throw new Error(`Failed to read ${file.path}: No such file or directory (os error 2)`)
    return bytes
  }
  native.saveAppFile = async (file, content) => {
    cache.set(file.path, typeof content === 'string' ? encoder.encode(content) : content)
  }
  native.deleteAppFile = async (file) => {
    for (const path of [...cache.keys()]) if (path === file.path || path.startsWith(`${file.path}/`)) cache.delete(path)
  }
  native.program = previewApp()
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('dez.controller/fonts/preview', () => {
  it('draws the fonts that ask at one time in one run of dez-font-preview, and keeps each preview', async () => {
    const srcs = [...newFonts(2), ...newFonts(1, 'otf')]
    storeFonts(srcs)

    expect(await Promise.all(srcs.map(preview))).toStrictEqual([READY, READY, READY])

    expect(native.runs).toHaveLength(1)
    const { run } = native.runs[0]
    expect(run).toMatchObject({ tool: 'dez-deno', builtInApp: 'dez-font-preview', inputs: [{ name: 'f1.ttf', source: srcs[0] }, { name: 'f2.ttf', source: srcs[1] }, { name: 'f3.otf', source: srcs[2] }] })
    // A run of Dez's own: no conversation, and no skia-canvas.
    expect(run).not.toHaveProperty('conversationFolder')
    expect(run).not.toHaveProperty('nativeCanvas')
    expect(descriptions[0]).toMatchObject({ kind: 'app', parameters: {}, appFolder: `${RESOURCE_DIR}/builtin-apps/dez-font-preview` })
    expect(descriptions[0]).not.toHaveProperty('workFolder')
    expect(srcs.map(keptPreviewOf)).toStrictEqual([fontPreview(), fontPreview(), fontPreview()])
    // The run folder is gone.
    expect([...cache.keys()].filter((path) => !path.startsWith('font-previews/'))).toStrictEqual([])
  })

  it('takes at most FONT_PREVIEW_BATCH fonts in a run', async () => {
    const srcs = newFonts(FONT_PREVIEW_BATCH + 1)
    storeFonts(srcs)

    await Promise.all(srcs.map(preview))

    expect(native.runs.map(({ run }) => run.inputs.length)).toStrictEqual([FONT_PREVIEW_BATCH, 1])
  })

  it('gives a kept preview with no run', async () => {
    const [src] = newFonts(1)
    storeFonts([src])
    cache.set(fontPreviewCachePath(fileOf(src)), encoder.encode(JSON.stringify(fontPreview())))

    expect(await preview(src)).toStrictEqual(READY)
    expect(native.runs).toStrictEqual([])
  })

  it('draws again a kept preview that does not pass the check', async () => {
    const [src] = newFonts(1)
    storeFonts([src])
    cache.set(fontPreviewCachePath(fileOf(src)), encoder.encode('{"sample":1}'))

    expect(await preview(src)).toStrictEqual(READY)
    expect(native.runs).toHaveLength(1)
    expect(keptPreviewOf(src)).toStrictEqual(fontPreview())
  })

  it('gives missing for a font whose file is gone or that is no stored font, and runs no font for it', async () => {
    const [src, gone] = newFonts(2)
    const files = storeFonts([src])
    const others = ['/home/bob/.config/dez/assets/fonts/k3x9.ttf', `${APP_DIR}/assets/fonts/k3x9.woff`]

    expect(await Promise.all([preview(gone), preview(src), ...others.map(preview)])).toStrictEqual([MISSING, READY, MISSING, MISSING])
    expect(native.runs.map(({ run }) => run.inputs)).toStrictEqual([[{ name: 'f1.ttf', source: src }]])

    // Dez does not keep a missing font: it reads the file again.
    files.set(fileOf(gone), encoder.encode('font'))
    expect(await preview(gone)).toStrictEqual(READY)
  })

  it('tells of a font that the app could not read, keeps nothing, and runs it no more in the session', async () => {
    const [src] = newFonts(1)
    storeFonts([src])
    native.program = previewApp(() => JSON.stringify({ error: 'Unsupported OpenType signature wOF2' }))

    const first = await preview(src)

    expect(first).toStrictEqual({
      kind: 'failed',
      reason: 'Dez cannot draw this font: its file is damaged, or it holds a kind of font that Dez cannot read. Try another copy of the font.\n\nDetails: Unsupported OpenType signature wOF2',
    })
    expect(keptPreviewOf(src)).toBeUndefined()
    expect(await preview(src)).toStrictEqual(first)
    expect(native.runs).toHaveLength(1)
  })

  it('refuses an output file that does not pass the check, and a missing one', async () => {
    const srcs = newFonts(2)
    storeFonts(srcs)
    native.program = previewApp((id) => (id === 'f1' ? '{"sample":"Abc"}' : null))

    const results = await Promise.all(srcs.map(preview))

    expect(results).toStrictEqual([
      { kind: 'failed', reason: expect.stringMatching(/^Dez did not accept the preview that its program drew for this font\.[^]*\n\nDetails: The preview file is not of the form that Dez reads:/) },
      { kind: 'failed', reason: expect.stringMatching(/^Dez did not accept the preview[^]*\n\nDetails: The program wrote no preview file for the font\.$/) },
    ])
    expect(srcs.map(keptPreviewOf)).toStrictEqual([undefined, undefined])
  })

  it.each<[string, StubProgram, RegExp]>([
    ['a run whose code threw', writes('stdout', protocolLine({ type: 'error', text: 'RangeError: dez-font-preview needs one or more fonts' })), /^The program that draws the previews of fonts failed\.[^]*\n\nDetails: RangeError: dez-font-preview needs one or more fonts$/],
    ['a run that crashed', writes('stderr', 'error: Uncaught Error: boom', { kind: 'exited', code: 1 }), /^The program that draws the previews of fonts failed\.[^]*\n\nDetails: error: Uncaught Error: boom\nThe program ended with the code 1\.$/],
    ['a run whose code wrote a long log, then threw', writes('stdout', `${'log line\n'.repeat(100)}${protocolLine({ type: 'error', text: 'Error: boom' })}`), /^The program that draws the previews of fonts failed\.[^]*\n\nDetails: [^]*\nlog line\nError: boom$/],
    ['a run whose code threw an error with a long stack', writes('stdout', `log line\n${protocolLine({ type: 'error', text: `Error: boom${'\n    at deep (file:///app/main.ts:1:1)'.repeat(40)}` })}`), /^The program that draws the previews of fonts failed\.[^]*\n\nDetails: Error: boom\n    at deep /],
    ['a run that wrote too much', async () => ({ kind: 'outputTooLarge' }) as BundledToolEnd, /^The program that draws the previews of fonts failed\.[^]*\n\nDetails: The program wrote too much output\.$/],
    ['a run over its time limit', async () => ({ kind: 'timedOut' }) as BundledToolEnd, /^The program that draws the previews of fonts ran longer than 1 minute, so Dez stopped it\. Restart Dez to try again\.$/],
    ['a run that the system cannot confine', async () => {
      throw 'No confinement: Landlock is not supported by this kernel'
    }, /^Dez shows no preview of this font: the system of this computer cannot keep a program inside its own folders[^]*\n\nDetails: No confinement: Landlock is not supported by this kernel$/],
    ['a run that did not start', async () => {
      throw 'Failed to start deno: No such file or directory (os error 2)'
    }, /^Dez could not start the program that draws the previews of fonts\. Restart Dez to try again\.[^]*\n\nDetails: Failed to start deno: No such file/],
  ])('fails every font of %s, with the reason', async (_case, program, reason) => {
    const srcs = newFonts(2)
    storeFonts(srcs)
    native.program = program

    expect(await Promise.all(srcs.map(preview))).toStrictEqual([{ kind: 'failed', reason: expect.stringMatching(reason) }, { kind: 'failed', reason: expect.stringMatching(reason) }])
    expect(srcs.map(keptPreviewOf)).toStrictEqual([undefined, undefined])
    expect(consoleError).toHaveBeenCalled()
  })

  it('fails every font of a run whose folder Dez cannot make, with the native error in the reason', async () => {
    const srcs = newFonts(2)
    storeFonts(srcs)
    native.createFolder = async () => {
      throw new Error('Failed to make the folder: Permission denied (os error 13)')
    }

    const notStarted = { kind: 'failed', reason: expect.stringMatching(/^Dez could not start the program that draws the previews of fonts\.[^]*\n\nDetails: Failed to make the folder: Permission denied \(os error 13\)$/) }
    expect(await Promise.all(srcs.map(preview))).toStrictEqual([notStarted, notStarted])
    expect(native.runs).toStrictEqual([])
  })

  it('runs each font of a run that failed as a whole again alone, so only the bad font keeps the failure', async () => {
    const srcs = newFonts(3)
    storeFonts(srcs)
    const bad = srcs[1]
    // A font that makes the app hang: each run that takes it runs too long.
    const app = previewApp()
    native.program = async (run, onOutput) => (run.inputs.some(({ source }) => source === bad) ? { kind: 'timedOut' } : await app(run, onOutput))

    const results = await Promise.all(srcs.map(preview))

    const timedOut = { kind: 'failed', reason: expect.stringMatching(/^The program that draws the previews of fonts ran longer than 1 minute/) }
    expect(results).toStrictEqual([READY, timedOut, READY])
    expect(native.runs.map(({ run }) => run.inputs.map(({ source }) => source))).toStrictEqual([srcs, [srcs[0]], [bad], [srcs[2]]])
    expect(srcs.map(keptPreviewOf)).toStrictEqual([fontPreview(), undefined, fontPreview()])
    // The failure of the bad font stays for the session.
    expect(await preview(bad)).toStrictEqual(results[1])
    expect(native.runs).toHaveLength(4)
  })
})

// Each test takes shipped fonts that no test before it took: the previews
// of the module stay from one test to the next.
describe('dez.controller/fonts/preview of a shipped font', () => {
  it('runs the copy of its resource file, in one run with a stored font, and keeps the preview in memory only', async () => {
    const [src] = newFonts(1)
    storeFonts([src])

    expect(await Promise.all([shippedPreview('NotoSans-Regular.ttf'), preview(src), shippedPreview('Montserrat-Black.otf')])).toStrictEqual([READY, READY, READY])

    // The stored font joins the run after its look for a kept preview.
    expect(native.runs.map(({ run }) => run.inputs)).toStrictEqual([[
      { name: 'f1.ttf', source: `${RESOURCE_DIR}/fonts/NotoSans-Regular.ttf` },
      { name: 'f2.otf', source: `${RESOURCE_DIR}/fonts/Montserrat-Black.otf` },
      { name: 'f3.ttf', source: src },
    ]])
    // Only the stored font has a kept preview, and only it was looked for.
    const cacheReads = native.listedTrees.filter(({ root }) => root === 'cache').map(({ path }) => path)
    expect(cacheReads.filter((path) => path.startsWith('font-previews/'))).toStrictEqual([fontPreviewCachePath(fileOf(src))])
    expect([...cache.keys()]).toStrictEqual([fontPreviewCachePath(fileOf(src))])

    // A second request of the session runs nothing.
    expect(await shippedPreview('NotoSans-Regular.ttf')).toStrictEqual(READY)
    expect(native.runs).toHaveLength(1)
  })

  it('fails a shipped font that Dez cannot find, runs the others, and runs it no more in the session', async () => {
    native.fileSize = (path) => (path === `${RESOURCE_DIR}/fonts/Anton-Regular.ttf` ? null : 10)
    native.resourcePath = (relative) => {
      if (relative === 'fonts/BebasNeue-Regular.ttf') throw new Error('Failed to find the resource folder')
      return `${RESOURCE_DIR}/${relative}`
    }

    expect(await Promise.all(['Anton-Regular.ttf', 'BebasNeue-Regular.ttf', 'JetBrainsMono-Bold.ttf'].map(shippedPreview))).toStrictEqual([
      notFound('The install of Dez has no file fonts/Anton-Regular.ttf.'),
      notFound('The install of Dez has no file fonts/BebasNeue-Regular.ttf.'),
      READY,
    ])
    expect(native.runs.map(({ run }) => run.inputs)).toStrictEqual([[{ name: 'f1.ttf', source: `${RESOURCE_DIR}/fonts/JetBrainsMono-Bold.ttf` }]])
    expect(consoleError).toHaveBeenCalled()

    expect(await shippedPreview('Anton-Regular.ttf')).toStrictEqual(notFound('The install of Dez has no file fonts/Anton-Regular.ttf.'))
    expect(native.runs).toHaveLength(1)
  })

  it('runs no font whose name is no font of the manifest', async () => {
    expect(await Promise.all(['../secret.ttf', 'NotoSans-Regular.woff'].map(shippedPreview))).toStrictEqual([
      notFound('The install of Dez has no font ../secret.ttf.'),
      notFound('The install of Dez has no font NotoSans-Regular.woff.'),
    ])
    expect(native.runs).toStrictEqual([])
  })
})

describe('deleteFontPreview', () => {
  it('forgets the preview of the font and deletes its kept file', async () => {
    const [src, other] = newFonts(2)
    storeFonts([src, other])
    await Promise.all([preview(src), preview(other)])

    await deleteFontPreview(fileOf(src))

    expect(keptPreviewOf(src)).toBeUndefined()
    expect(keptPreviewOf(other)).toStrictEqual(fontPreview())
    // A new ask reads the font again.
    expect(await preview(src)).toStrictEqual(READY)
    expect(native.runs).toHaveLength(2)
  })

  it('keeps no preview of a run that the delete came during, and gives missing to a font that waits for a run', async () => {
    const [drawn, waits] = newFonts(2)
    storeFonts([drawn, waits])
    const step = heldStep()
    const app = previewApp()
    native.program = async (run, onOutput) => {
      await step.wait
      return app(run, onOutput)
    }
    const drawnResult = preview(drawn)
    await vi.waitFor(() => expect(native.runs).toHaveLength(1))
    // The run of `drawn` holds the queue, so `waits` waits for the next one.
    const waitsResult = preview(waits)
    await vi.waitFor(() => expect(native.listedTrees).toContainEqual({ root: 'cache', path: fontPreviewCachePath(fileOf(waits)) }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    await deleteFontPreview(fileOf(waits))
    await deleteFontPreview(fileOf(drawn))
    step.finish()

    expect(await waitsResult).toStrictEqual(MISSING)
    expect(await drawnResult).toStrictEqual(READY)
    expect(native.runs).toHaveLength(1)
    expect(keptPreviewOf(drawn)).toBeUndefined()
  })

  it('only logs a kept preview that it cannot delete', async () => {
    native.deleteAppFile = async () => {
      throw 'Failed to delete font-previews/a.ttf.v1.json: Permission denied (os error 13)'
    }

    await expect(deleteFontPreview('assets/fonts/a.ttf')).resolves.toBeUndefined()
    expect(consoleError).toHaveBeenCalled()
  })
})
