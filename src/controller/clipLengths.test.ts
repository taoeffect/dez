import sbp from '@sbp/sbp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPUS, probeOutput } from '../model/tools/testing'
import { CLIP_LENGTH_RUNS_AT_ONCE } from './clipLengths'
import { APP_DIR, deletedWorkFolder, ENDED, failureOf, heldRuns, native, resetNative, running, STOP, writes } from './testing'

// The memo of the module lives for the whole file, so each test takes
// clips of its own. Each test ends every run that it holds: a run that
// never ends keeps its place in the turns of the later tests.
const savedClip = (name: string) => `${APP_DIR}/assets/generated/audio/${name}.WAV`

function clipLength(src: string, signal = running()): Promise<number | null> {
  return sbp('dez.controller/media/clipLength', { src }, { signal }) as Promise<number | null>
}

// The output of the probe of a clip of `duration` seconds, as ffprobe
// writes the number.
const probeOf = (duration: string) => probeOutput([OPUS], { duration, size: '1000' })

// The source of the input of the `n`-th run.
const sourceOfRun = (n: number) => native.runs[n]?.run.inputs[0]?.source

// Lets the calls that can go on do so, with real timers.
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

beforeEach(() => {
  resetNative()
  native.program = writes('stdout', probeOf('3.500000'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('dez.controller/media/clipLength', () => {
  it('reads the length with one ffprobe run on a copy of the file, and downloads nothing', async () => {
    const src = savedClip('read')

    expect(await clipLength(src)).toBe(3.5)

    expect(native.runs).toHaveLength(1)
    const [{ run }] = native.runs
    expect(run.tool).toBe('dez-ffprobe')
    // The copy keeps the extension of the file, which helps ffprobe.
    expect(run.inputs).toStrictEqual([{ name: 'clip_input.wav', source: src }])
    expect(run.args.at(-1)).toBe('clip_input.wav')
    expect(native.downloads).toStrictEqual([])
    expect(deletedWorkFolder()).toBe(run.folder)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('gives null with no run for a file that is gone', async () => {
    native.fileSize = () => null

    expect(await clipLength(savedClip('gone'))).toBeNull()
    expect(native.runs).toStrictEqual([])
  })

  it('gives null for a probe that fails, logs it with no path, and makes no second run for the clip', async () => {
    const src = savedClip('broken')
    native.program = writes('stderr', `${src}: Invalid data found when processing input\n`, { kind: 'exited', code: 1 })

    expect(await clipLength(src)).toBeNull()
    expect(await clipLength(src)).toBeNull()

    expect(native.runs).toHaveLength(1)
    expect(console.error).toHaveBeenCalledOnce()
    expect(String(vi.mocked(console.error).mock.calls[0])).not.toContain(APP_DIR)
  })

  it('gives a length that it read before with no run, and reads it again when the size of the file changed', async () => {
    const src = savedClip('memo')
    expect(await clipLength(src)).toBe(3.5)
    native.program = writes('stdout', probeOf('6.000000'))

    expect(await clipLength(src)).toBe(3.5)
    expect(native.runs).toHaveLength(1)

    native.fileSize = () => 20
    expect(await clipLength(src)).toBe(6)
    expect(native.runs).toHaveLength(2)
  })

  it('runs at most a few probes at one time, in the order of the calls', async () => {
    const ends = heldRuns()
    const srcs = Array.from({ length: CLIP_LENGTH_RUNS_AT_ONCE + 2 }, (_, n) => savedClip(`turn-${n}`))
    const lengths = Promise.all(srcs.map((src) => clipLength(src)))
    await vi.waitFor(() => expect(native.runs).toHaveLength(CLIP_LENGTH_RUNS_AT_ONCE))
    await settle()
    expect(native.runs).toHaveLength(CLIP_LENGTH_RUNS_AT_ONCE)

    // The place of a run that ends goes to the call that waits longest,
    // whichever run ends.
    ends[1](ENDED, probeOf('2'))
    await vi.waitFor(() => expect(native.runs).toHaveLength(CLIP_LENGTH_RUNS_AT_ONCE + 1))
    expect(sourceOfRun(CLIP_LENGTH_RUNS_AT_ONCE)).toBe(srcs[CLIP_LENGTH_RUNS_AT_ONCE])

    for (let n = 0; n < srcs.length; n++) {
      if (n === 1) continue
      await vi.waitFor(() => expect(ends.length).toBeGreaterThan(n))
      ends[n](ENDED, probeOf(String(n + 1)))
    }
    expect(await lengths).toStrictEqual(srcs.map((_, n) => n + 1))
    expect(srcs.map((_, n) => sourceOfRun(n))).toStrictEqual(srcs)
  })

  it('rejects a call that is stopped before its turn at once, and starts no run for it', async () => {
    const ends = heldRuns()
    const busy = Array.from({ length: CLIP_LENGTH_RUNS_AT_ONCE }, (_, n) => clipLength(savedClip(`busy-${n}`)))
    await vi.waitFor(() => expect(native.runs).toHaveLength(CLIP_LENGTH_RUNS_AT_ONCE))
    const stop = new AbortController()
    const stopped = failureOf(clipLength(savedClip('stopped-waiting'), stop.signal))
    const after = savedClip('after-stopped')
    const next = clipLength(after)
    await settle()

    stop.abort(STOP)
    expect(await stopped).toBe(STOP)

    ends[0](ENDED, probeOf('1'))
    await vi.waitFor(() => expect(native.runs).toHaveLength(CLIP_LENGTH_RUNS_AT_ONCE + 1))
    expect(sourceOfRun(CLIP_LENGTH_RUNS_AT_ONCE)).toBe(after)
    for (let n = 1; n <= CLIP_LENGTH_RUNS_AT_ONCE; n++) ends[n](ENDED, probeOf('1'))
    expect(await Promise.all([...busy, next])).toStrictEqual(Array(CLIP_LENGTH_RUNS_AT_ONCE + 1).fill(1))
    expect(native.runs).toHaveLength(CLIP_LENGTH_RUNS_AT_ONCE + 1)
  })

  it('stops the run of a call that is stopped, and keeps no length for its clip', async () => {
    const ends = heldRuns()
    const src = savedClip('stopped-running')
    const stop = new AbortController()
    const length = failureOf(clipLength(src, stop.signal))
    await vi.waitFor(() => expect(native.runs).toHaveLength(1))

    stop.abort(STOP)
    expect(await length).toBe(STOP)
    expect(native.cancelledRuns).toStrictEqual([native.runs[0].runId])
    ends[0]({ kind: 'cancelled' })

    native.program = writes('stdout', probeOf('4.000000'))
    expect(await clipLength(src)).toBe(4)
    expect(native.runs).toHaveLength(2)
    expect(console.error).not.toHaveBeenCalled()
  })
})
