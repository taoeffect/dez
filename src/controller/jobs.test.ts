import sbp from '@sbp/sbp'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { StoredJob, StoredProviderJob } from '../model/persistence/types'
import { JOB_LIMIT_TEXT, JOB_LOST_AT_QUIT_TEXT, MAX_OPEN_JOBS, NO_ENDED_JOBS, type AwaitedJob, type EndedJobCounts, type JobCommand, type JobRequest, type JobRows } from '../model/tools/jobs'
import { jobInfo } from '../model/tools/testing'
import { ToolError } from '../model/tools/types'
import { discardMadeAssets, TabJobs, writeJobAssets, type EndedJob, type JobAssetWriter, type MadeAsset } from './jobs'
import { APP_DIR, CACHE_DIR, heldWork, LONG, native, resetNative, running, settled } from './testing'

const IMAGE = `${APP_DIR}/assets/generated/images/made.png`
const SAVED_CLIP = `${APP_DIR}/assets/generated/audio/made.wav`
const TEMP_CLIP = `${CACHE_DIR}/media/made.mp4`
const URL_CLIP = 'https://clips.test/made.mp4'

const image: MadeAsset = { kind: 'image', path: IMAGE }
const clip = (src: string | null, url: string | null = null, jobId?: string): MadeAsset => ({
  kind: 'clip',
  clip: src?.endsWith('.wav') ? { kind: 'audio', type: 'audio/wav', src, url, expires: null, fetchUrl: null, fetchExpires: null } : { kind: 'video', type: 'video/mp4', src, url, expires: null, fetchUrl: null, fetchExpires: null },
  ...(jobId !== undefined && { jobId }),
})

// A writer of the assets of a job (`JobAssetWriter`): it keeps the id of
// each job that it got, in the order of the writes, and gives each asset
// the id of its job.
function assetWriter(): { write: JobAssetWriter, written: string[] } {
  const written: string[] = []
  return {
    written,
    write: (job) => {
      written.push(job.id)
      return job.assets.map((asset) => ({ kind: asset.kind === 'image' ? 'image' : asset.clip.kind, id: job.id }))
    },
  }
}

// The stub stores: the files that were deleted, and an error that the
// delete of an image throws (set by a test). The native side is the stub
// of testing.ts.
let deletedImages: string[] = []
let deletedClips: string[] = []
let imageDeleteError: Error | undefined

sbp('sbp/selectors/register', {
  async 'dez.controller/images/delete' (path: string): Promise<void> {
    if (imageDeleteError) throw imageDeleteError
    deletedImages.push(path)
  },
  async 'dez.controller/media/delete' (path: string): Promise<void> {
    deletedClips.push(path)
  },
})

let jobs: TabJobs
let consoleError: MockInstance<typeof console.error>

beforeEach(() => {
  vi.useFakeTimers()
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  jobs = new TabJobs()
  resetNative()
  deletedImages = []
  deletedClips = []
  imageDeleteError = undefined
})

afterEach(() => {
  consoleError.mockRestore()
  vi.useRealTimers()
})

describe('TabJobs', () => {
  it('runs its jobs at the same time, and a wait gives the results in the order of their ends', async () => {
    const first = heldWork()
    const second = heldWork()
    const { id: firstId, number: firstNumber } = jobs.start('model_invoke', first.work, { ...LONG, label: 'A red fox' })
    const { id: secondId, number: secondNumber } = jobs.start('video', second.work, LONG)

    expect(firstId).toMatch(/^j-[a-z0-9]{4}$/)
    expect(secondId).not.toBe(firstId)
    expect([firstNumber, secondNumber]).toStrictEqual([1, 2])
    expect(jobs.running).toBe(2)

    second.finish({ text: 'Second.' })
    first.finish({ text: 'The provider refused it.', isError: true, assets: [image] })
    await settled()

    expect(await jobs.wait(running())).toStrictEqual<EndedJob[]>([
      { id: secondId, tool: 'video', status: 'finished', durationMs: 0, text: 'Second.', assets: [], hidesAssets: false, call: { number: 2, label: '' } },
      { id: firstId, tool: 'model_invoke', status: 'failed', durationMs: 0, text: 'The provider refused it.', assets: [image], hidesAssets: false, call: { number: 1, label: 'A red fox' } },
    ])
    expect(jobs.running).toBe(0)
  })

  it('waits for the next end of a job, and gives each result only once', async () => {
    const first = heldWork()
    const second = heldWork()
    const { id: firstId } = jobs.start('model_invoke', first.work, LONG)
    const { id: secondId } = jobs.start('model_invoke', second.work, LONG)

    const wait = jobs.wait(running())
    first.finish({ text: 'First.' })
    expect((await wait).map((job) => job.id)).toStrictEqual([firstId])
    expect(jobs.running).toBe(1)
    expect(jobs.hasOpen).toBe(true)

    const next = jobs.wait(running())
    second.finish({ text: 'Second.' })
    expect((await next).map((job) => job.id)).toStrictEqual([secondId])

    // No job runs, and every result was given.
    expect(jobs.hasOpen).toBe(false)
    expect(await jobs.wait(running())).toStrictEqual([])
  })

  // The chip of an earlier call reads the job of its id: a new job with
  // that id would give it the time of the new job.
  it('gives a new job no id that a job start in the conversation has', () => {
    // 0 gives `j-aaaa`, then 0.99 gives `j-9999`.
    let draws = 0
    const random = vi.spyOn(Math, 'random').mockImplementation(() => (draws++ < 4 ? 0 : 0.99))
    jobs = new TabJobs(undefined, undefined, undefined, () => new Set(['j-aaaa']))

    const { id } = jobs.start('model_invoke', heldWork().work, LONG)
    random.mockRestore()
    expect(id).toBe('j-9999')
  })

  it('gives no result at once when the reply has no job', async () => {
    expect(await jobs.wait(running())).toStrictEqual([])
    expect(await jobs.settle(running(), assetWriter().write)).toStrictEqual([])
    expect(jobs.hasOpen).toBe(false)
  })

  it('waits for every job with `all`, and gives all the results that are left in one call', async () => {
    const works = [heldWork(), heldWork(), heldWork()]
    const ids = works.map((held) => jobs.start('model_invoke', held.work, LONG).id)
    works[1].finish({ text: 'Second.' })
    await settled()
    expect((await jobs.wait(running())).map((job) => job.id)).toStrictEqual([ids[1]])

    let ended: EndedJob[] | undefined
    void jobs.wait(running(), { all: true }).then((results) => { ended = results })
    works[2].finish({ text: 'Third.' })
    await settled()
    // One job still runs, so the wait goes on with a result that is ready.
    expect(ended).toBeUndefined()

    works[0].finish({ text: 'First.' })
    await settled()
    expect(ended?.map((job) => [job.id, job.text])).toStrictEqual([[ids[2], 'Third.'], [ids[0], 'First.']])
    expect(jobs.hasOpen).toBe(false)
    expect(await jobs.wait(running(), { all: true })).toStrictEqual([])
  })

  // An image that the next step needs, while music still runs.
  it('waits only for the jobs `ids`, gives only their results, and keeps the other results for a later wait', async () => {
    const works = [heldWork(), heldWork(), heldWork()]
    const ids = works.map((held) => jobs.start('model_invoke', held.work, LONG).id)
    works[2].finish({ text: 'Third.' })
    await settled()

    let ended: EndedJob[] | undefined
    void jobs.wait(running(), { ids: [ids[0], ids[1]] }).then((results) => { ended = results })
    works[1].finish({ text: 'Second.' })
    await settled()
    // A result of another job is ready, and a named job still runs.
    expect(ended).toBeUndefined()

    works[0].finish({ text: 'First.' })
    await settled()
    expect(ended?.map((job) => job.id)).toStrictEqual([ids[1], ids[0]])
    expect(jobs.ready).toBe(1)

    // The named jobs gave their results, so the next named wait gives none
    // at once; the other result stays for a wait with no names.
    expect(await jobs.wait(running(), { ids: [ids[0]] })).toStrictEqual([])
    expect((await jobs.wait(running())).map((job) => job.id)).toStrictEqual([ids[2]])
    expect(jobs.hasOpen).toBe(false)
  })

  // While the model waits for several jobs, the chip of each job shows its
  // assets when that job ends (`JobWaitOptions.write`).
  describe('the writes of the assets of a wait', () => {
    it('writes the assets of each job when it ends while it waits for the others with `all`, and the results tell what it wrote', async () => {
      const first = heldWork()
      const second = heldWork()
      const { id: firstId } = jobs.start('model_invoke', first.work, LONG)
      const { id: secondId } = jobs.start('model_invoke', second.work, LONG)
      const { write, written } = assetWriter()
      let ended: EndedJob[] | undefined
      void jobs.wait(running(), { all: true, write }).then((results) => { ended = results })

      first.finish({ assets: [image] })
      await settled()
      expect(written).toStrictEqual([firstId])
      expect(ended).toBeUndefined()

      second.finish({ assets: [clip(TEMP_CLIP)] })
      await settled()
      expect(written).toStrictEqual([firstId, secondId])
      expect(ended?.map((job) => [job.id, job.written])).toStrictEqual([
        [firstId, [{ kind: 'image', id: firstId }]],
        [secondId, [{ kind: 'video', id: secondId }]],
      ])
    })

    it('writes a job that ended before the wait at its start, and with `ids` only the jobs of those ids', async () => {
      const works = [heldWork(), heldWork(), heldWork()]
      const ids = works.map((held) => jobs.start('model_invoke', held.work, LONG).id)
      works[0].finish({ assets: [image] })
      works[2].finish({ assets: [image] })
      await settled()
      const { write, written } = assetWriter()
      let ended: EndedJob[] | undefined
      void jobs.wait(running(), { ids: [ids[0], ids[1]], write }).then((results) => { ended = results })
      await settled()
      // Before the first sleep, and not the result of the job that it does
      // not wait for.
      expect(written).toStrictEqual([ids[0]])

      works[1].finish({ assets: [image] })
      await settled()
      expect(written).toStrictEqual([ids[0], ids[1]])
      expect(ended?.map((job) => job.id)).toStrictEqual([ids[0], ids[1]])
      // The wait that gives the other result writes it.
      expect((await jobs.wait(running(), { write })).map((job) => job.written)).toStrictEqual([[{ kind: 'image', id: ids[2] }]])
      expect(written).toStrictEqual(ids)
    })

    // A stop of the reply cuts the wait: the next reply must not put the
    // same assets into the reply again.
    it('writes each job once: a later wait gives the result that a cut wait wrote, with what that wait wrote', async () => {
      const first = heldWork()
      const second = heldWork()
      const { id: firstId } = jobs.start('model_invoke', first.work, LONG)
      const { id: secondId } = jobs.start('model_invoke', second.work, LONG)
      const stop = new AbortController()
      const cut = assetWriter()
      const wait = jobs.wait(stop.signal, { all: true, write: cut.write })
      first.finish({ assets: [image] })
      await settled()
      stop.abort(new Error('stop'))
      await expect(wait).rejects.toThrow('stop')

      const next = assetWriter()
      const results = jobs.wait(running(), { all: true, write: next.write })
      second.finish({ assets: [image] })

      expect((await results).map((job) => [job.id, job.written])).toStrictEqual([
        [firstId, [{ kind: 'image', id: firstId }]],
        [secondId, [{ kind: 'image', id: secondId }]],
      ])
      expect([cut.written, next.written]).toStrictEqual([[firstId], [secondId]])
    })

    // The reply's section is gone while the model waits, and a stop then
    // cuts the wait: the next reply must still get the assets.
    it('keeps no record of a job whose assets the writer did not take (null), so a later wait writes them', async () => {
      const first = heldWork()
      const second = heldWork()
      const { id: firstId } = jobs.start('model_invoke', first.work, LONG)
      const { id: secondId } = jobs.start('model_invoke', second.work, LONG)
      const stop = new AbortController()
      const refused: string[] = []
      const wait = jobs.wait(stop.signal, { all: true, write: (job) => { refused.push(job.id); return null } })
      first.finish({ assets: [image] })
      await settled()
      expect(refused).toStrictEqual([firstId])
      stop.abort(new Error('stop'))
      await expect(wait).rejects.toThrow('stop')

      const next = assetWriter()
      const results = jobs.wait(running(), { all: true, write: next.write })
      second.finish({ assets: [image] })

      expect((await results).map((job) => [job.id, job.written])).toStrictEqual([
        [firstId, [{ kind: 'image', id: firstId }]],
        [secondId, [{ kind: 'image', id: secondId }]],
      ])
      expect(next.written).toStrictEqual([firstId, secondId])
    })

    it('writes nothing in a wait of the code of a script run, and the wait of the model writes a result that the run left', async () => {
      const run = heldWork()
      jobs.start('apps', run.work, LONG)
      const inner = [heldWork(), heldWork()]
      const [firstId] = inner.map((held) => run.jobs().start('model_invoke', held.work, LONG).id)
      const stop = new AbortController()
      const { write, written } = assetWriter()
      const codeWait = run.jobs().wait(stop.signal, { all: true, write })
      inner[0].finish({ assets: [image] })
      await settled()
      expect(written).toStrictEqual([])

      // The run ends before its code took the result.
      stop.abort(new Error('The run of the code ended.'))
      await expect(codeWait).rejects.toThrow()
      run.finish({ text: 'Ran.' })
      await settled()

      expect((await jobs.wait(running(), { ids: [firstId], write })).map((job) => job.written)).toStrictEqual([[{ kind: 'image', id: firstId }]])
      expect(written).toStrictEqual([firstId])
    })
  })

  it('ends a wait whose signal aborts, and the job goes on', async () => {
    const held = heldWork()
    const { id } = jobs.start('model_invoke', held.work, LONG)
    const stop = new AbortController()
    const wait = jobs.wait(stop.signal)
    const reason = new Error('stop')

    stop.abort(reason)
    await expect(wait).rejects.toBe(reason)
    await expect(jobs.wait(stop.signal)).rejects.toBe(reason)
    expect(jobs.running).toBe(1)
    expect(held.signal().aborted).toBe(false)

    // The result is still there for the next reader.
    held.finish({ text: 'Done.' })
    expect((await jobs.wait(running())).map((job) => job.id)).toStrictEqual([id])
  })

  // For the chip of a `jobs_wait` call (`onWaiting`).
  describe('the jobs that a wait waits on', () => {
    const FLUX = { providerId: 'studio', modelId: 'flux' }
    let told: AwaitedJob[][]
    const onWaiting = (awaited: AwaitedJob[]) => {
      told.push(awaited)
    }

    beforeEach(() => {
      told = []
    })

    it('are the named jobs that run, in the order of their starts', async () => {
      const works = [heldWork(), heldWork(), heldWork()]
      const ids = [
        jobs.start('model_invoke', works[0].work, { ...LONG, label: 'A red fox', model: FLUX }).id,
        jobs.start('video', works[1].work, { ...LONG, label: 'ffmpeg -i @a out.mp4' }).id,
        jobs.start('js_eval', works[2].work, { ...LONG, label: 'return 1' }).id,
      ]

      const wait = jobs.wait(running(), { ids: [ids[2], ids[0]], onWaiting })
      expect(told).toStrictEqual([[{ tool: 'model_invoke', label: 'A red fox', model: FLUX }, { tool: 'js_eval', label: 'return 1' }]])

      works[0].finish({ text: 'Fox.' })
      await settled()
      expect(told.at(-1)).toStrictEqual([{ tool: 'js_eval', label: 'return 1' }])

      works[2].finish({ text: '1' })
      expect((await wait).map((job) => job.id)).toStrictEqual([ids[0], ids[2]])
      expect(told).toHaveLength(2)
    })

    it('are every job that runs with `all`, fewer at each end', async () => {
      const works = [heldWork(), heldWork()]
      jobs.start('video', works[0].work, { ...LONG, label: 'join_clips @a @b' })
      jobs.start('video', works[1].work, { ...LONG, label: 'ffmpeg -i @a out.mp4' })

      const wait = jobs.wait(running(), { all: true, onWaiting })
      works[1].finish({ text: 'Made.' })
      await settled()
      works[0].finish({ text: 'Joined.' })
      await wait

      expect(told).toStrictEqual([
        [{ tool: 'video', label: 'join_clips @a @b' }, { tool: 'video', label: 'ffmpeg -i @a out.mp4' }],
        [{ tool: 'video', label: 'join_clips @a @b' }],
      ])
    })

    it('are not the jobs of the code of a run that runs, but they are after its end', async () => {
      const run = heldWork()
      jobs.start('apps', run.work, { ...LONG, label: 'invoke notes' })
      const inner = heldWork()
      run.jobs().start('model_invoke', inner.work, { ...LONG, label: 'A red fox', model: FLUX })

      const wait = jobs.wait(running(), { all: true, onWaiting })
      run.finish({ text: 'Ran.' })
      await settled()
      inner.finish({ text: 'Fox.' })
      await wait

      expect(told).toStrictEqual([[{ tool: 'apps', label: 'invoke notes' }], [{ tool: 'model_invoke', label: 'A red fox', model: FLUX }]])
    })

    it('are told to no wait that ends at once', async () => {
      expect(await jobs.wait(running(), { onWaiting })).toStrictEqual([])
      const ended = heldWork()
      const { id } = jobs.start('video', ended.work, LONG)
      ended.finish({ text: 'Done.' })
      await settled()
      jobs.start('video', heldWork().work, LONG)

      expect((await jobs.wait(running(), { onWaiting })).map((job) => job.id)).toStrictEqual([id])
      expect(told).toStrictEqual([])
    })
  })

  it('ends a job that takes more than its time limit as timed out, with its last state, and aborts its work', async () => {
    const held = heldWork()
    const { id } = jobs.start('model_invoke', held.work, { timeoutMs: 90_000 })
    held.report('Queued at the provider as job q-7.')

    await vi.advanceTimersByTimeAsync(89_999)
    expect(jobs.running).toBe(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(held.signal().aborted).toBe(true)
    expect(await jobs.wait(running())).toStrictEqual<EndedJob[]>([{
      id,
      tool: 'model_invoke',
      status: 'timed out',
      durationMs: 90_000,
      text: 'The job did not end within its time limit of 90 seconds, so Dez stopped it. It has no result. This is not a fault of the call. The last state of the job: Queued at the provider as job q-7.',
      assets: [],
      hidesAssets: false,
      call: { number: 1, label: '' },
    }])
    expect(jobs.list()).toStrictEqual([jobInfo({ id, status: 'timed out', delivered: true, elapsedMs: 90_000, state: 'Queued at the provider as job q-7.' })])
  })

  // A provider gets only a few media requests at one time (mediaTurns.ts),
  // and the jobs after them wait for their turns.
  it('stops the time limit of a job while its work waits for its turn, and lists the job as queued until the next report', async () => {
    const held = heldWork()
    const { id } = jobs.start('model_invoke', held.work, { timeoutMs: 10_000 })
    await vi.advanceTimersByTimeAsync(4000)
    held.report('Waits for its turn.', { queued: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(jobs.list()).toStrictEqual([jobInfo({ id, elapsedMs: 64_000, state: 'Waits for its turn.', queued: true })])

    held.report('Sent.')
    await vi.advanceTimersByTimeAsync(5999)
    expect(jobs.list()).toStrictEqual([jobInfo({ id, elapsedMs: 69_999, state: 'Sent.' })])
    await vi.advanceTimersByTimeAsync(1)

    expect(held.signal().aborted).toBe(true)
    expect((await jobs.wait(running())).map((job) => [job.status, job.text])).toStrictEqual([[
      'timed out',
      'The job did not end within its time limit of 10 seconds, so Dez stopped it. It has no result. This is not a fault of the call. The last state of the job: Sent.',
    ]])
  })

  it('lists a job that ended while it was queued as ended, not queued', async () => {
    const held = heldWork()
    const { id } = jobs.start('model_invoke', held.work, LONG)
    held.report('Waits for its turn.', { queued: true })

    expect(jobs.cancel([id])).toStrictEqual([id])
    expect(jobs.list()).toStrictEqual([jobInfo({ id, status: 'cancelled', state: 'Waits for its turn.' })])
    // A report after the end changes nothing.
    held.report('Late.', { queued: true })
    expect(jobs.list()).toStrictEqual([jobInfo({ id, status: 'cancelled', state: 'Waits for its turn.' })])
  })

  it('throws away what a work gives after its job timed out, with its files', async () => {
    const held = heldWork()
    jobs.start('model_invoke', held.work, { timeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(1000)
    await jobs.wait(running())

    held.finish({ text: 'Late.', assets: [image, clip(SAVED_CLIP), clip(TEMP_CLIP, URL_CLIP), clip(URL_CLIP, URL_CLIP)] })
    await settled()

    expect(await jobs.wait(running())).toStrictEqual([])
    expect(deletedImages).toStrictEqual([IMAGE])
    expect(deletedClips).toStrictEqual([SAVED_CLIP])
    expect(native.deletedFiles).toStrictEqual([{ root: 'cache', path: 'media/made.mp4', folder: false }])
    expect(jobs.list()[0].status).toBe('timed out')
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('does not time out a job that ended', async () => {
    const held = heldWork()
    jobs.start('model_invoke', held.work, { timeoutMs: 1000 })
    held.finish({ text: 'Done.' })
    await vi.advanceTimersByTimeAsync(5000)

    expect((await jobs.wait(running())).map((job) => job.status)).toStrictEqual(['finished'])
  })

  it('fails a job whose work throws: the text of a ToolError, else a text with no detail of the error, and logs it', async () => {
    const refused = jobs.start('model_invoke', async () => { throw new ToolError('The model takes no image.', 'HTTP 400') }, LONG).id
    // Before its first await, as a work that is no async function can.
    const broken = jobs.start('video', () => { throw new Error('Failed to read /home/u/.config/dez/assets/x.png') }, LONG).id
    await settled()

    const ended = new Map((await jobs.wait(running())).map((job) => [job.id, job]))
    expect(ended.get(refused)).toMatchObject({ status: 'failed', text: 'The model takes no image.\n\nDetails: HTTP 400' })
    expect(ended.get(broken)).toMatchObject({
      status: 'failed',
      text: 'Dez hit an error that it did not expect while it ran video. This is not a fault of the call. '
        + 'Tell the user that the tool failed (Help › Developer Console shows the error), and do not call it again with the same arguments.',
    })
    expect(consoleError).toHaveBeenCalledTimes(2)
  })

  it('lists its jobs in the order of their starts, with the state, the time, the call, the inputs, and whether a wait gave the result', async () => {
    const first = heldWork()
    const second = heldWork()
    const { id: firstId } = jobs.start('model_invoke', first.work, LONG)
    await vi.advanceTimersByTimeAsync(4000)
    const { id: secondId } = jobs.start('video', second.work, { ...LONG, label: 'join_clips @c @d', inputs: ['c', 'd'] })
    second.report('Sent the request.')
    second.report('Queued.')
    await vi.advanceTimersByTimeAsync(3000)
    second.finish()
    await vi.advanceTimersByTimeAsync(2000)

    expect(jobs.list()).toStrictEqual([
      jobInfo({ id: firstId, elapsedMs: 9000 }),
      jobInfo({ id: secondId, tool: 'video', status: 'finished', elapsedMs: 3000, state: 'Queued.', call: { number: 2, label: 'join_clips @c @d' }, inputs: ['c', 'd'] }),
    ])

    await jobs.wait(running())
    // A state that a work reports after its job ended does not count.
    second.report('Late.')
    expect(jobs.list()[1]).toMatchObject({ delivered: true, state: 'Queued.' })
  })

  // The conversation total adds the price of each job once, at the end of
  // the job; until then the money limit of the tab holds it (`heldCost`).
  it('lists the last price that the work of a job reported, keeps the price of a job that ended, gives it to onCost at the end, and holds it only while the job runs', async () => {
    const counted: (number | null)[] = []
    jobs = new TabJobs((usd) => counted.push(usd))
    const paid = heldWork()
    const unpriced = heldWork()
    const stopped = heldWork()
    jobs.start('model_invoke', paid.work, LONG)
    jobs.start('model_invoke', unpriced.work, LONG)
    jobs.start('model_invoke', stopped.work, LONG)
    jobs.start('video', heldWork().work, LONG)

    paid.reportCost(0.4)
    paid.reportCost(0.35)
    unpriced.reportCost(null)
    stopped.reportCost(1.2)
    expect([counted, jobs.heldCost]).toStrictEqual([[], 0.35 + 1.2])
    paid.finish()
    await settled()
    expect([counted, jobs.heldCost]).toStrictEqual([[0.35], 1.2])
    jobs.stopAll()
    // A price that a work reports after its job ended does not count.
    paid.reportCost(9)
    stopped.reportCost(0)

    // A job whose work reported no price has no `cost`.
    expect(jobs.list().map((job) => job.cost)).toStrictEqual([0.35, null, 1.2, undefined])
    expect(Object.hasOwn(jobs.list()[3], 'cost')).toBe(false)
    expect([counted, jobs.heldCost]).toStrictEqual([[0.35, null, 1.2], 0])
  })

  // A reply has no limit of tool rounds, so the limit counts only the open
  // jobs: a model that reads its results can start any count of jobs.
  it(`starts no job while ${MAX_OPEN_JOBS} jobs run or have a result that no wait took, and starts jobs again after a wait`, async () => {
    const done = async () => ({ text: '', isError: false, assets: [] })
    jobs.start('model_invoke', heldWork().work, LONG)
    for (let count = 1; count < MAX_OPEN_JOBS; count++) jobs.start('model_invoke', done, LONG)
    await settled()
    expect([jobs.running, jobs.ready]).toStrictEqual([1, MAX_OPEN_JOBS - 1])

    let started = false
    const next = async () => { started = true; return await done() }
    expect(() => jobs.start('model_invoke', next, LONG)).toThrow(new ToolError(JOB_LIMIT_TEXT))
    expect(started).toBe(false)
    expect(jobs.list()).toHaveLength(MAX_OPEN_JOBS)

    // The wait takes the results that are ready; the job that still runs
    // counts on.
    await jobs.wait(running())
    expect(jobs.start('model_invoke', next, LONG).number).toBe(MAX_OPEN_JOBS + 1)
    expect(started).toBe(true)
  })

  // Delete Unreferenced Files keeps these files: no text names them before a
  // reader writes them into the reply.
  it('gives the sources of the files that a running job kept, and of the results that ended, also after a reader took them', async () => {
    const keptImage = `${APP_DIR}/assets/generated/images/kept.png`
    const first = heldWork()
    const second = heldWork()
    const third = heldWork()
    jobs.start('model_invoke', first.work, LONG)
    jobs.start('model_invoke', second.work, LONG)
    jobs.start('model_invoke', third.work, LONG)
    first.finish({ assets: [image, clip(URL_CLIP, URL_CLIP)] })
    await settled()
    await jobs.wait(running())
    second.finish({ assets: [clip(TEMP_CLIP), clip(SAVED_CLIP)] })
    // The answer of the third job goes on after an image.
    third.keepAsset({ kind: 'image', path: keptImage })
    await settled()

    expect(jobs.madeAssetSources()).toStrictEqual([IMAGE, URL_CLIP, TEMP_CLIP, SAVED_CLIP, keptImage])
  })

  describe('settle', () => {
    it('waits until no job runs, writes the assets of each job when it ends, then gives the results that no wait took', async () => {
      const works = [heldWork(), heldWork(), heldWork()]
      const ids = works.map((held) => jobs.start('model_invoke', held.work, LONG).id)
      works[0].finish({ text: 'First.' })
      await jobs.wait(running())

      const { write, written } = assetWriter()
      let settledJobs: EndedJob[] | null | undefined
      void jobs.settle(running(), write).then((ended) => { settledJobs = ended })
      await settled()
      expect(settledJobs).toBeUndefined()

      works[1].finish({ assets: [image] })
      await settled()
      expect(written).toStrictEqual([ids[1]])
      expect(settledJobs).toBeUndefined()

      works[2].finish({ text: 'Third.' })
      await settled()
      expect(written).toStrictEqual([ids[1], ids[2]])
      expect(settledJobs).toStrictEqual<EndedJob[]>([
        { id: ids[1], tool: 'model_invoke', status: 'finished', durationMs: 0, text: '', assets: [image], hidesAssets: false, call: { number: 2, label: '' }, written: [{ kind: 'image', id: ids[1] }] },
        { id: ids[2], tool: 'model_invoke', status: 'finished', durationMs: 0, text: 'Third.', assets: [], hidesAssets: false, call: { number: 3, label: '' }, written: [] },
      ])
      expect(jobs.list().map((job) => [job.id, job.delivered])).toStrictEqual(ids.map((id) => [id, true]))
    })

    it('tells its reader that a job hides its assets', async () => {
      const held = heldWork()
      const { id } = jobs.start('model_invoke', held.work, { ...LONG, hidesAssets: true })
      held.finish({ assets: [image] })

      expect(await jobs.settle(running(), assetWriter().write)).toStrictEqual<EndedJob[]>([{ id, tool: 'model_invoke', status: 'finished', durationMs: 0, text: '', assets: [image], hidesAssets: true, call: { number: 1, label: '' }, written: [{ kind: 'image', id }] }])
    })

    // The code of the run can still take the result before its end.
    it('writes the result of a job that the code of a script run started only when the run ended', async () => {
      const run = heldWork()
      const { id: runId } = jobs.start('apps', run.work, LONG)
      const inner = heldWork()
      const { id: innerId } = run.jobs().start('model_invoke', inner.work, LONG)
      inner.finish({ assets: [image] })
      const { write, written } = assetWriter()
      let settledJobs: EndedJob[] | null | undefined
      void jobs.settle(running(), write).then((ended) => { settledJobs = ended })
      await settled()
      expect(written).toStrictEqual([])

      run.finish({ text: 'Ran.' })
      await settled()

      expect(written).toStrictEqual([innerId, runId])
      expect(settledJobs?.map((job) => job.id)).toStrictEqual([innerId, runId])
    })

    // A stop during the end wait of a reply hands the jobs on: the next
    // reply must still get every result, and must not write an asset that
    // the wait wrote again.
    it('gives null when the lease aborts, takes no result, and leaves the jobs and the results for the next reader, with what it wrote', async () => {
      const first = heldWork()
      const second = heldWork()
      const { id: firstId } = jobs.start('model_invoke', first.work, LONG)
      const { id: secondId } = jobs.start('model_invoke', second.work, LONG)
      const lease = jobs.take('r1')
      first.finish({ text: 'First.', assets: [image] })
      await settled()
      const cut = assetWriter()
      const settle = jobs.settle(lease, cut.write)

      jobs.release()

      expect(await settle).toBeNull()
      // The result that ended before the wait.
      expect(cut.written).toStrictEqual([firstId])
      expect(second.signal().aborted).toBe(false)
      expect(deletedImages).toStrictEqual([])
      second.finish({ text: 'Second.' })
      const next = assetWriter()
      expect((await jobs.wait(jobs.take('r2'), { all: true, write: next.write })).map((job) => [job.id, job.text, job.written])).toStrictEqual([
        [firstId, 'First.', [{ kind: 'image', id: firstId }]],
        [secondId, 'Second.', []],
      ])
      expect([cut.written, next.written]).toStrictEqual([[firstId], [secondId]])
    })
  })

  describe('take and release', () => {
    it('gives one lease at a time: a new take or a release aborts the lease before it', () => {
      const first = jobs.take('r1')
      const second = jobs.take('r2')
      expect([first.aborted, second.aborted]).toStrictEqual([true, false])

      jobs.release()
      expect(second.aborted).toBe(true)
    })

    it('keeps the section of each reply that took the jobs once, in the order of the takes', () => {
      jobs.take('r1')
      jobs.release()
      jobs.take('r2')
      jobs.take('r1')

      expect(jobs.replySections).toStrictEqual(['r1', 'r2'])
    })

    it('keeps the jobs, their numbers, and their results through a release and a take', async () => {
      jobs.take('r1')
      const held = heldWork()
      const { id } = jobs.start('model_invoke', held.work, LONG)
      jobs.release()
      held.finish({ text: 'Done.' })
      await settled()
      jobs.take('r2')

      expect(jobs.start('model_invoke', heldWork().work, LONG).number).toBe(2)
      expect((await jobs.wait(running(), { ids: [id] })).map((job) => job.text)).toStrictEqual(['Done.'])
    })

    // A job of the code of a script run belongs to the reply that started
    // the run, also when the next reply holds the jobs at its start. A job
    // that started while no reply held the jobs (a job of an earlier start
    // of Dez) is of an earlier reply too.
    it('marks each job that an earlier reply than the reader started: the one that held the jobs, or the one that started the run of its code', async () => {
      const before = heldWork()
      const { id: beforeId } = jobs.start('video', before.work, LONG)
      jobs.take('r1')
      const run = heldWork()
      const { id: runId } = jobs.start('js_eval', run.work, LONG)
      jobs.release()
      jobs.take('r2')
      const inner = heldWork()
      const { id: innerId } = run.jobs().start('model_invoke', inner.work, LONG)
      const later = heldWork()
      const { id: laterId } = jobs.start('video', later.work, LONG)
      for (const held of [before, inner, run, later]) held.finish({ assets: [image] })
      await settled()
      const { write } = assetWriter()
      const marks: Array<[string, true | undefined]> = []

      expect((await jobs.wait(running(), { all: true, write: (job) => { marks.push([job.id, job.earlierReply]); return write(job) } })).map((job) => [job.id, job.earlierReply])).toStrictEqual([
        [beforeId, true],
        [innerId, true],
        [runId, true],
        [laterId, undefined],
      ])
      // The writer of the assets gets the same marks.
      expect(marks).toStrictEqual([[beforeId, true], [innerId, true], [runId, true], [laterId, undefined]])
    })

    // The code of the run reads only the jobs of its run, which all belong
    // to the reply of the run.
    it('marks no job for the code of a script run, also in a later reply', async () => {
      jobs.take('r1')
      const run = heldWork()
      jobs.start('js_eval', run.work, LONG)
      jobs.release()
      jobs.take('r2')
      const inner = heldWork()
      const { id: innerId } = run.jobs().start('model_invoke', inner.work, LONG)
      inner.finish()

      expect((await run.jobs().wait(running())).map((job) => [job.id, job.earlierReply])).toStrictEqual([[innerId, undefined]])
    })

    // A runner of a reply that a stop cut can call `start` after the stop.
    it('starts no job for a call whose signal aborted, and starts jobs for later calls', () => {
      const stopped = new AbortController()
      stopped.abort()

      let started = false
      expect(() => jobs.start('model_invoke', async () => { started = true; return { text: '', isError: false, assets: [] } }, { ...LONG, signal: stopped.signal })).toThrow(ToolError)
      expect(started).toBe(false)
      expect(jobs.list()).toStrictEqual([])
      expect(jobs.start('model_invoke', heldWork().work, { ...LONG, signal: running() }).number).toBe(1)
    })
  })

  describe('cancel', () => {
    it('ends a job that runs at once as cancelled: aborts its work, counts its last price once, and gives no result', async () => {
      const counted: (number | null)[] = []
      jobs = new TabJobs((usd) => counted.push(usd))
      const held = heldWork()
      const other = heldWork()
      const { id } = jobs.start('model_invoke', held.work, LONG)
      jobs.start('model_invoke', other.work, LONG)
      held.reportCost(0.2)

      expect(jobs.cancel([id])).toStrictEqual([id])

      expect(held.signal().aborted).toBe(true)
      expect(other.signal().aborted).toBe(false)
      expect(counted).toStrictEqual([0.2])
      expect(jobs.list().map((job) => job.status)).toStrictEqual(['cancelled', 'running'])
      expect([jobs.running, jobs.ready]).toStrictEqual([1, 0])
      // A wait that names the job returns at once, with no result.
      expect(await jobs.wait(running(), { ids: [id] })).toStrictEqual([])
      // A second cancel changes nothing.
      expect(jobs.cancel([id])).toStrictEqual([])
      expect(counted).toStrictEqual([0.2])
    })

    it('throws away a late result of its work with its files, and logs no abort error', async () => {
      const held = heldWork()
      const { id } = jobs.start('model_invoke', held.work, LONG)
      const aborted = jobs.start('model_invoke', (signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }), LONG).id

      jobs.cancel([id, aborted])
      held.finish({ text: 'Late.', assets: [image, clip(TEMP_CLIP)] })
      await settled()

      expect(await jobs.wait(running())).toStrictEqual([])
      expect(deletedImages).toStrictEqual([IMAGE])
      expect(native.deletedFiles).toStrictEqual([{ root: 'cache', path: 'media/made.mp4', folder: false }])
      expect(jobs.list().map((job) => job.status)).toStrictEqual(['cancelled', 'cancelled'])
      expect(jobs.madeAssetSources()).toStrictEqual([])
      expect(consoleError).not.toHaveBeenCalled()
    })

    it('leaves a job that ended with its status and its unread result, and gives only the ids that it cancelled', async () => {
      const ended = heldWork()
      const endedId = jobs.start('model_invoke', ended.work, LONG).id
      const runningId = jobs.start('model_invoke', heldWork().work, LONG).id
      ended.finish({ text: 'Done.', assets: [image] })
      await settled()

      expect(jobs.cancel([endedId, runningId])).toStrictEqual([runningId])

      expect((await jobs.wait(running())).map((job) => [job.id, job.status, job.text])).toStrictEqual([[endedId, 'finished', 'Done.']])
      expect(deletedImages).toStrictEqual([])
    })

    // Unlike `stopAll`, a cancel lets the reply start the jobs that it
    // needs in place of the cancelled ones.
    it(`makes room for a new job while ${MAX_OPEN_JOBS} jobs are open, and jobs start after it`, () => {
      const ids = Array.from({ length: MAX_OPEN_JOBS }, () => jobs.start('model_invoke', heldWork().work, LONG).id)
      expect(() => jobs.start('model_invoke', heldWork().work, LONG)).toThrow(new ToolError(JOB_LIMIT_TEXT))

      jobs.cancel([ids[3]])

      expect(jobs.start('model_invoke', heldWork().work, LONG).number).toBe(MAX_OPEN_JOBS + 1)
    })
  })

  // A cancel of the user (`dez.stream/cancelJobs`).
  describe('cancelOpen', () => {
    it('ends a job that runs as a cancel does, and takes the result of an ended job that no reader took, with its files', async () => {
      const counted: (number | null)[] = []
      const records: StoredJob[][] = []
      jobs = new TabJobs((usd) => counted.push(usd), (open) => records.push(open))
      const held = heldWork()
      const ended = heldWork()
      const other = heldWork()
      const runningId = jobs.start('model_invoke', held.work, LONG).id
      const endedId = jobs.start('model_invoke', ended.work, LONG).id
      const otherId = jobs.start('model_invoke', other.work, LONG).id
      held.reportCost(0.2)
      ended.finish({ text: 'Done.', assets: [image, clip(TEMP_CLIP)] })
      await settled()
      const wait = jobs.wait(running(), { ids: [runningId] })
      const before = records.length

      expect(jobs.cancelOpen([endedId, runningId, 'j-none'])).toStrictEqual([runningId, endedId])
      await settled()

      expect(await wait).toStrictEqual([])
      expect(held.signal().aborted).toBe(true)
      expect(other.signal().aborted).toBe(false)
      expect(counted).toStrictEqual([0.2])
      expect(deletedImages).toStrictEqual([IMAGE])
      expect(native.deletedFiles).toStrictEqual([{ root: 'cache', path: 'media/made.mp4', folder: false }])
      expect(jobs.madeAssetSources()).toStrictEqual([])
      expect(jobs.list().map((job) => [job.id, job.status, job.delivered])).toStrictEqual([[runningId, 'cancelled', false], [endedId, 'cancelled', false], [otherId, 'running', false]])
      expect(records.slice(before).map((open) => open.map((job) => job.id))).toStrictEqual([[otherId]])
      expect([jobs.running, jobs.ready]).toStrictEqual([1, 0])
      expect(await jobs.wait(running(), { ids: [runningId, endedId] })).toStrictEqual([])
      // A second cancel changes nothing.
      expect(jobs.cancelOpen([runningId, endedId])).toStrictEqual([])
      expect(records).toHaveLength(before + 1)
    })

    // A text of the reply names its files, and the wait gives its result:
    // the user cannot take it back. A job with no asset in the reply stays
    // open until a reader takes its result. The wait goes on for the last
    // job.
    it('keeps an ended job whose image a wait put into the reply, with its files and its result, out of the record', async () => {
      const records: Array<[string[], boolean]> = []
      jobs = new TabJobs(() => {}, (open, _ended, wroteAssets) => records.push([open.map((job) => job.id), wroteAssets]))
      const drawn = heldWork()
      const told = heldWork()
      const last = heldWork()
      const drawnId = jobs.start('model_invoke', drawn.work, LONG).id
      const toldId = jobs.start('model_invoke', told.work, LONG).id
      const lastId = jobs.start('model_invoke', last.work, LONG).id
      const wait = jobs.wait(running(), { all: true, write: assetWriter().write })
      drawn.finish({ assets: [image] })
      await settled()
      told.finish({ text: 'Told.' })
      await settled()

      // The end of each job, and the write of the image.
      expect(records.slice(-3)).toStrictEqual([[[drawnId, toldId, lastId], false], [[toldId, lastId], true], [[toldId, lastId], false]])
      expect(jobs.cancelOpen([drawnId, toldId])).toStrictEqual([toldId])
      last.finish({ text: 'Done.' })

      expect((await wait).map((job) => [job.id, job.status, job.written])).toStrictEqual([
        [drawnId, 'finished', [{ kind: 'image', id: drawnId }]],
        [lastId, 'finished', []],
      ])
      expect(jobs.list().map((job) => [job.id, job.status])).toStrictEqual([[drawnId, 'finished'], [toldId, 'cancelled'], [lastId, 'finished']])
      await settled()
      expect(deletedImages).toStrictEqual([])
    })

    it('ends a job of the code of a run that goes on, which a cancel of the model does not see', () => {
      const run = heldWork()
      jobs.start('apps', run.work, LONG)
      const inner = heldWork()
      const { id } = run.jobs().start('model_invoke', inner.work, LONG)

      expect(jobs.cancelOpen([id])).toStrictEqual([id])

      expect(inner.signal().aborted).toBe(true)
      expect(run.signal().aborted).toBe(false)
      expect(run.jobs().list().map((job) => job.status)).toStrictEqual(['cancelled'])
    })

    // The jobs that a wait of each view tells as cancelled by the user
    // (`takeUserCancels`): a job of the code of a run that goes on only to
    // that code. A cancel of the model is no cancel of the user.
    it('leaves each job that it ended to the next take of its view that names it or names none, one time', async () => {
      const ended = heldWork()
      const runningId = jobs.start('model_invoke', heldWork().work, LONG).id
      const endedId = jobs.start('model_invoke', ended.work, LONG).id
      const modelCancelledId = jobs.start('model_invoke', heldWork().work, LONG).id
      const run = heldWork()
      jobs.start('apps', run.work, LONG)
      const innerId = run.jobs().start('model_invoke', heldWork().work, LONG).id
      ended.finish({ text: 'Done.' })
      await settled()
      expect(jobs.cancel([modelCancelledId])).toStrictEqual([modelCancelledId])

      expect(jobs.cancelOpen([runningId, endedId, innerId])).toStrictEqual([runningId, endedId, innerId])

      expect(jobs.takeUserCancels([endedId, modelCancelledId])).toStrictEqual([endedId])
      expect(jobs.takeUserCancels()).toStrictEqual([runningId])
      expect(jobs.takeUserCancels()).toStrictEqual([])
      expect(run.jobs().takeUserCancels()).toStrictEqual([innerId])
      expect(run.jobs().takeUserCancels()).toStrictEqual([])
    })

    it('ends every open job with `all`, but not a job whose result a reader took, nor one whose call waits for it', async () => {
      const taken = heldWork()
      const takenId = jobs.start('video', taken.work, LONG).id
      taken.finish({ text: 'Taken.' })
      await settled()
      await jobs.wait(running())
      const ended = heldWork()
      const endedId = jobs.start('video', ended.work, LONG).id
      ended.finish({ text: 'Unread.' })
      await settled()
      const openId = jobs.start('model_invoke', heldWork().work, LONG).id
      const waited = heldWork()
      const call = jobs.startWithWait('js_eval', waited.work, LONG, 1000)

      expect(jobs.cancelOpen('all')).toStrictEqual([endedId, openId])

      expect(waited.signal().aborted).toBe(false)
      expect(jobs.list().map((job) => [job.id, job.status])).toStrictEqual([[takenId, 'finished'], [endedId, 'cancelled'], [openId, 'cancelled']])
      waited.finish({ text: 'Ran.' })
      expect(await call).toMatchObject({ ended: { text: 'Ran.' } })
    })
  })

  describe('stopAll', () => {
    it('ends every job that runs with no result, aborts its work, and ends the waits', async () => {
      const held = heldWork()
      const { id } = jobs.start('model_invoke', held.work, { timeoutMs: 1000 })
      const settle = jobs.settle(running(), assetWriter().write)
      await vi.advanceTimersByTimeAsync(400)

      jobs.stopAll()

      expect(held.signal().aborted).toBe(true)
      expect(await settle).toStrictEqual([])
      expect(await jobs.wait(running())).toStrictEqual([])
      expect(jobs.hasOpen).toBe(false)

      // Neither the time limit nor the work changes a job that stopped; the
      // work's files go.
      held.finish({ assets: [image] })
      await vi.advanceTimersByTimeAsync(5000)
      expect(jobs.list()).toStrictEqual([jobInfo({ id, status: 'stopped', elapsedMs: 400 })])
      expect(deletedImages).toStrictEqual([IMAGE])
      expect(consoleError).not.toHaveBeenCalled()
    })

    it('does not log the abort error of a work that it stopped', async () => {
      jobs.start('model_invoke', (signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }), LONG)

      jobs.stopAll()
      await settled()

      expect(jobs.list()[0].status).toBe('stopped')
      expect(consoleError).not.toHaveBeenCalled()
    })

    it('deletes the files of the results that no reader took', async () => {
      const held = heldWork()
      jobs.start('model_invoke', held.work, LONG)
      held.finish({ assets: [image, clip(TEMP_CLIP)] })
      await settled()

      jobs.stopAll()
      await settled()

      expect(deletedImages).toStrictEqual([IMAGE])
      expect(native.deletedFiles).toStrictEqual([{ root: 'cache', path: 'media/made.mp4', folder: false }])
      expect(await jobs.wait(running())).toStrictEqual([])
    })

    // A text of the reply names them.
    it('keeps the files of a result that a wait put into the reply', async () => {
      const first = heldWork()
      jobs.start('model_invoke', first.work, LONG)
      jobs.start('model_invoke', heldWork().work, LONG)
      const stop = new AbortController()
      const wait = jobs.wait(stop.signal, { all: true, write: assetWriter().write })
      first.finish({ assets: [image] })
      await settled()
      stop.abort(new Error('stop'))
      await expect(wait).rejects.toThrow('stop')

      jobs.stopAll()
      await settled()

      expect(deletedImages).toStrictEqual([])
    })

    it('starts no job after it', () => {
      jobs.stopAll()

      let started = false
      expect(() => jobs.start('model_invoke', async () => { started = true; return { text: '', isError: false, assets: [] } }, LONG)).toThrow(ToolError)
      expect(started).toBe(false)
      expect(jobs.list()).toStrictEqual([])
    })
  })

  // The jobs that the tool calls of the code of a run of an app start: the
  // work of the job of the run gets them (`JobWork`).
  describe('the jobs of a job', () => {
    it('are for the code of the job alone while it runs, and for the model after it', async () => {
      const run = heldWork()
      const { id: runId } = jobs.start('apps', run.work, LONG)
      const open = heldWork()
      const done = heldWork()
      const { id: openId } = run.jobs().start('model_invoke', open.work, { ...LONG, label: 'A red fox' })
      const { id: doneId } = run.jobs().start('image', done.work, LONG)
      done.finish({ text: 'Flipped.' })
      await settled()

      expect(jobs.list().map((job) => job.id)).toStrictEqual([runId])
      expect([jobs.running, jobs.ready]).toStrictEqual([1, 0])
      expect(jobs.cancel([openId])).toStrictEqual([])
      expect(await jobs.wait(running(), { ids: [doneId] })).toStrictEqual([])
      const scoped = run.jobs()
      expect(scoped.list().map((job) => job.id)).toStrictEqual([openId, doneId])
      expect([scoped.running, scoped.ready]).toStrictEqual([1, 1])
      expect(scoped.cancel([runId])).toStrictEqual([])
      // A compaction keeps the inputs of every job.
      expect(jobs.allJobs().map((job) => job.id)).toStrictEqual([runId, openId, doneId])

      run.finish({ text: 'Ran.' })
      await settled()

      expect(jobs.list().map((job) => job.id)).toStrictEqual([runId, openId, doneId])
      expect((await jobs.wait(running())).map((job) => job.text)).toStrictEqual(['Flipped.', 'Ran.'])
      expect(jobs.cancel([openId])).toStrictEqual([openId])
    })

    it('gives the code of the job only the results of its own jobs', async () => {
      const run = heldWork()
      jobs.start('apps', run.work, LONG)
      const own = heldWork()
      const other = heldWork()
      const { id: ownId } = run.jobs().start('image', own.work, LONG)
      jobs.start('image', other.work, LONG)
      other.finish({ text: 'Of the model.' })
      await settled()

      const wait = run.jobs().wait(running())
      own.finish({ text: 'Of the code.' })

      expect((await wait).map((job) => [job.id, job.text])).toStrictEqual([[ownId, 'Of the code.']])
      expect((await jobs.wait(running())).map((job) => job.text)).toStrictEqual(['Of the model.'])
    })

    it.each([
      ['times out', async () => { await vi.advanceTimersByTimeAsync(1000) }],
      ['is cancelled', async () => { jobs.cancel(jobs.list().map((job) => job.id)) }],
    ])('stops the jobs of a job that %s, as no code waits for them any more', async (_name, end) => {
      const run = heldWork()
      jobs.start('apps', run.work, { timeoutMs: 1000 })
      const inner = heldWork()
      const { id: innerId } = run.jobs().start('model_invoke', inner.work, LONG)

      await end()

      expect(inner.signal().aborted).toBe(true)
      expect(jobs.allJobs().find((job) => job.id === innerId)?.status).toBe('stopped')
    })

    it('keeps the jobs of a job that ended on its own', async () => {
      const run = heldWork()
      jobs.start('apps', run.work, LONG)
      const inner = heldWork()
      run.jobs().start('model_invoke', inner.work, LONG)

      run.finish({ text: 'Failed.', isError: true })
      await settled()

      expect(inner.signal().aborted).toBe(false)
      expect(jobs.running).toBe(1)
    })

    it(`counts them in the limit of ${MAX_OPEN_JOBS} open jobs`, () => {
      const run = heldWork()
      jobs.start('apps', run.work, LONG)
      for (let count = 1; count < MAX_OPEN_JOBS; count++) run.jobs().start('model_invoke', heldWork().work, LONG)

      expect(() => jobs.start('model_invoke', heldWork().work, LONG)).toThrow(JOB_LIMIT_TEXT)
      expect(() => run.jobs().start('model_invoke', heldWork().work, LONG)).toThrow(JOB_LIMIT_TEXT)
    })
  })

  // A `js_eval` call waits a short time for its run, and a run that ends
  // within it was never a job of the model.
  describe('startWithWait', () => {
    it('gives the result of a job that ends within the wait to its call alone: the job takes no number, and no list or wait shows it', async () => {
      const run = heldWork()
      const waited = jobs.startWithWait('js_eval', run.work, { ...LONG, label: 'return 2', inputs: ['a'] }, 1000)
      await vi.advanceTimersByTimeAsync(999)
      run.finish({ text: '2', assets: [image] })

      expect(await waited).toStrictEqual({ ended: { id: expect.stringMatching(/^j-/), tool: 'js_eval', status: 'finished', durationMs: 999, text: '2', assets: [image], hidesAssets: false } })
      expect(jobs.list()).toStrictEqual([])
      expect(jobs.allJobs()).toStrictEqual([])
      expect([jobs.running, jobs.ready, jobs.hasOpen]).toStrictEqual([0, 0, false])
      expect(await jobs.wait(running())).toStrictEqual([])
      // Its files are kept until the reply writes them.
      expect(jobs.madeAssetSources()).toStrictEqual([IMAGE])
      expect(jobs.start('image', heldWork().work, LONG).number).toBe(1)
    })

    it('gives the id and the next number of a job that still runs at the end of the wait, and from then on it is a job as any other', async () => {
      const { id: firstId, number: firstNumber } = jobs.start('image', heldWork().work, LONG)
      const run = heldWork()
      const stop = new AbortController()
      const waited = jobs.startWithWait('js_eval', run.work, { ...LONG, label: 'slow', signal: stop.signal }, 1000)
      // A job that the work starts during the wait takes its number first.
      const { number: innerNumber } = run.jobs().start('model_invoke', heldWork().work, LONG)
      expect(jobs.list().map((job) => job.id)).toStrictEqual([firstId])
      expect(jobs.running).toBe(1)

      await vi.advanceTimersByTimeAsync(1000)
      const result = await waited
      if (!('started' in result)) throw new Error('The job did not go on.')
      const { id, number } = result.started

      expect([firstNumber, innerNumber, number]).toStrictEqual([1, 2, 3])
      expect(jobs.list().map((job) => job.id)).toStrictEqual([firstId, id])
      // A stop of the call after its wait leaves the job to the reply.
      stop.abort(new Error('stop'))
      expect(run.signal().aborted).toBe(false)

      run.finish({ text: 'Ran.' })
      // The time of the job counts the wait.
      expect(await jobs.wait(running(), { ids: [id] })).toStrictEqual<EndedJob[]>([
        { id, tool: 'js_eval', status: 'finished', durationMs: 1000, text: 'Ran.', assets: [], hidesAssets: false, call: { number: 3, label: 'slow' } },
      ])
    })

    it('cancels the job at a stop of the call during the wait, and rejects with the stop', async () => {
      const run = heldWork()
      const stop = new AbortController()
      const waited = jobs.startWithWait('js_eval', run.work, { ...LONG, signal: stop.signal }, 1000)
      const reason = new Error('stop')

      stop.abort(reason)

      await expect(waited).rejects.toBe(reason)
      expect(run.signal().aborted).toBe(true)
      expect([jobs.running, jobs.hasOpen]).toStrictEqual([0, false])
      expect(jobs.list()).toStrictEqual([])
    })

    it('gives no result when a stop of the tab ends the job during the wait', async () => {
      const waited = jobs.startWithWait('js_eval', heldWork().work, LONG, 1000)

      jobs.stopAll()

      expect(await waited).toStrictEqual({ ended: null })
    })

    // Also a limit as long as the wait: the shortest limit of `js_eval` is
    // its wait.
    it('ends the job at its time limit within the wait with the text of its call', async () => {
      const run = heldWork()
      const waited = jobs.startWithWait('js_eval', run.work, { timeoutMs: 1000, timedOutText: (timeoutMs, state) => `Stopped after ${timeoutMs} ms in the state "${state}".` }, 1000)
      run.report('Runs.')
      await vi.advanceTimersByTimeAsync(1000)

      expect(await waited).toMatchObject({ ended: { tool: 'js_eval', status: 'timed out', text: 'Stopped after 1000 ms in the state "Runs.".', assets: [] } })
      expect(run.signal().aborted).toBe(true)
      expect(jobs.list()).toStrictEqual([])
    })

    it(`counts the job in the limit of ${MAX_OPEN_JOBS} open jobs during the wait`, async () => {
      for (let count = 1; count < MAX_OPEN_JOBS; count++) jobs.start('model_invoke', heldWork().work, LONG)
      void jobs.startWithWait('js_eval', heldWork().work, LONG, 1000)

      expect(() => jobs.start('model_invoke', heldWork().work, LONG)).toThrow(JOB_LIMIT_TEXT)
      await expect(jobs.startWithWait('js_eval', heldWork().work, LONG, 1000)).rejects.toThrow(JOB_LIMIT_TEXT)
    })
  })

  // The caller stores the records, so that the next start of Dez finds
  // the jobs (`restore`).
  describe('the records of the open jobs', () => {
    const MODEL = { providerId: 'media', modelId: 'video-1' }
    const PROVIDER_JOB: StoredProviderJob = { providerId: 'media', modelId: 'video-1', kind: 'video', jobId: 'q-1', resume: { queue_id: 'q-1' }, quote: 0.4 }
    const REQUEST: JobRequest = { prompt: 'A fox in the snow, as in @a', parameters: { duration: '5s', loop: false } }
    const COMMAND: JobCommand = { kind: 'command line', text: 'ffmpeg -i @a -vf hflip /work/out.mp4' }
    let records: StoredJob[][]

    beforeEach(() => {
      records = []
      jobs = new TabJobs(() => {}, (open) => records.push(open))
    })

    it('gives the open numbered jobs at each change, with their start, request, and command, the end of a job that ended, and the price only of a job of a provider that runs', async () => {
      const start = Date.now()
      const media = heldWork()
      const local = heldWork()
      const { id: mediaId } = jobs.start('model_invoke', media.work, { ...LONG, label: 'A fox', inputs: ['1'], model: MODEL, hidesAssets: true, request: REQUEST })
      const { id: localId } = jobs.start('video', local.work, { ...LONG, command: COMMAND })
      media.reportCost(0.4)
      local.reportCost(0.1)
      media.report('Queued at the provider.', { providerJob: PROVIDER_JOB })
      const mediaRecord: StoredJob = { id: mediaId, number: 1, tool: 'model_invoke', label: 'A fox', inputs: ['1'], hidesAssets: true, model: MODEL, timeoutMs: LONG.timeoutMs, startedAt: start, providerJob: PROVIDER_JOB, request: REQUEST }
      const localRecord: StoredJob = { id: localId, number: 2, tool: 'video', label: '', inputs: [], hidesAssets: false, timeoutMs: LONG.timeoutMs, startedAt: start, command: COMMAND }
      const { providerJob: _, ...mediaStart } = mediaRecord
      expect(records).toStrictEqual([[mediaStart], [mediaStart, localRecord], [{ ...mediaRecord, cost: 0.4 }, localRecord]])

      // An ended job counted its price, and stays open until a reader
      // takes its result.
      await vi.advanceTimersByTimeAsync(5000)
      media.finish()
      local.finish({ text: 'No file.', isError: true })
      await settled()
      const ended = { endedAt: start + 5000 }
      const mediaEnded: StoredJob = { ...mediaRecord, ...ended }
      const localEnded: StoredJob = { ...localRecord, ...ended }
      expect(records.slice(3)).toStrictEqual([[mediaEnded, localRecord], [mediaEnded, localEnded]])
      await jobs.wait(running(), { ids: [localId] })
      expect(records.at(-1)).toStrictEqual([mediaEnded])

      // A stop of all the jobs tells its end once.
      const before = records.length
      jobs.start('video', heldWork().work, LONG)
      jobs.start('video', heldWork().work, LONG)
      jobs.stopAll()
      expect(records.slice(before + 2)).toStrictEqual([[]])
    })

    it('gives a job of a call that waits for it only when the wait passes', async () => {
      const start = Date.now()
      const run = heldWork()
      const waited = jobs.startWithWait('js_eval', run.work, LONG, 1000)
      expect(records).toStrictEqual([])

      await vi.advanceTimersByTimeAsync(1000)
      const { started } = await waited as { started: { id: string } }
      expect(records).toStrictEqual([[{ id: started.id, number: 1, tool: 'js_eval', label: '', inputs: [], hidesAssets: false, timeoutMs: LONG.timeoutMs, startedAt: start }]])
    })

    // A lost job ends at once: its time counts from the restore, also when
    // its record has a start.
    it('makes the jobs of the records again: a job of a provider resumes, any other one fails as lost, and the numbers count on', async () => {
      const counted: (number | null)[] = []
      jobs = new TabJobs((usd) => counted.push(usd))
      const held = heldWork()
      const done = heldWork()
      const resumed: string[] = []
      const count = jobs.restore([
        { id: 'j-aaaa', number: 2, tool: 'model_invoke', label: 'A fox', inputs: ['1'], hidesAssets: false, model: MODEL, timeoutMs: 1000, cost: 0.4, providerJob: PROVIDER_JOB },
        // This job ended before the quit, and counted its price then.
        { id: 'j-bbbb', number: 3, tool: 'model_invoke', label: 'A cat', inputs: [], hidesAssets: true, timeoutMs: LONG.timeoutMs, providerJob: { ...PROVIDER_JOB, jobId: 'q-2' } },
        { id: 'j-cccc', number: 5, tool: 'video', label: 'join', inputs: ['2'], hidesAssets: false, timeoutMs: LONG.timeoutMs, startedAt: Date.now() - 30_000 },
      ], ({ id, providerJob }) => {
        resumed.push(`${id} ${providerJob.jobId}`)
        return providerJob.jobId === 'q-1' ? held.work : done.work
      })

      expect([count, resumed, jobs.heldCost]).toStrictEqual([2, ['j-aaaa q-1', 'j-bbbb q-2'], 0.4])
      done.reportCost(0.9)
      done.finish({ assets: [clip(URL_CLIP, URL_CLIP, 'q-2')] })
      await settled()
      const results = await jobs.wait(running(), { ids: ['j-bbbb', 'j-cccc'] })
      expect(results).toStrictEqual([
        { id: 'j-cccc', tool: 'video', status: 'failed', durationMs: 0, text: JOB_LOST_AT_QUIT_TEXT, assets: [], hidesAssets: false, call: { number: 5, label: 'join' } },
        { id: 'j-bbbb', tool: 'model_invoke', status: 'finished', durationMs: 0, text: '', assets: [clip(URL_CLIP, URL_CLIP, 'q-2')], hidesAssets: true, call: { number: 3, label: 'A cat' } },
      ])
      expect(jobs.start('video', heldWork().work, LONG).number).toBe(6)

      // All of the time limit again, and the held price counts at the end.
      await vi.advanceTimersByTimeAsync(1000)
      expect(jobs.list()[0]).toMatchObject({ id: 'j-aaaa', status: 'timed out', cost: 0.4, call: { number: 2, label: 'A fox' }, inputs: ['1'] })
      expect([counted, jobs.heldCost]).toStrictEqual([[0.4], 0])
    })

    // The provider ran the job while Dez was closed, so its time counts
    // from its first start. A job that had ended before the quit counts the
    // time that it ran then, and the new poll of its provider (5 seconds).
    it.each([
      ['ran at the quit', 60_000, undefined, 65_000],
      ['had ended before the quit', 70_000, 60_000, 15_000],
      ['has a record of an older Dez, with no start', undefined, undefined, 5000],
    ])('counts the time of a job of a provider that %s from its record', async (_name, startAgo, endAgo, durationMs) => {
      const now = Date.now()
      const held = heldWork()
      jobs.restore([{
        id: 'j-aaaa',
        number: 1,
        tool: 'model_invoke',
        label: '',
        inputs: [],
        hidesAssets: false,
        timeoutMs: LONG.timeoutMs,
        ...(startAgo !== undefined && { startedAt: now - startAgo }),
        ...(endAgo !== undefined && { endedAt: now - endAgo }),
        providerJob: PROVIDER_JOB,
      }], () => held.work)

      await vi.advanceTimersByTimeAsync(5000)
      held.finish()

      expect((await jobs.wait(running())).map((job) => job.durationMs)).toStrictEqual([durationMs])
    })

    // The batch of the jobs tag (`TabJobs.batch`): every job that was open
    // since no job was. Each step gives the numbers of the open jobs, and
    // the ended jobs that left them, by outcome.
    describe('the ended jobs of the batch', () => {
      let changes: Array<[number[], EndedJobCounts]>
      const ended = (counts: Partial<EndedJobCounts>): EndedJobCounts => ({ ...NO_ENDED_JOBS, ...counts })

      beforeEach(() => {
        changes = []
        jobs = new TabJobs(() => {}, (open, endedJobs) => changes.push([open.map((job) => job.number), endedJobs]))
      })

      it('keeps a job whose result a reader took as done, a job that a cancel ended as cancelled, and ends when no job is open', async () => {
        const works = [heldWork(), heldWork(), heldWork(), heldWork()]
        const ids = works.slice(0, 3).map((held) => jobs.start('model_invoke', held.work, LONG).id)
        works[0].finish()
        works[1].finish()
        await settled()
        // The records hold the ended jobs.
        expect(changes.at(-1)).toStrictEqual([[1, 2, 3], NO_ENDED_JOBS])

        await jobs.wait(running(), { ids: [ids[0]] })
        expect(changes.at(-1)).toStrictEqual([[2, 3], ended({ done: 1 })])
        // A cancel of the user drops the result of the second job.
        jobs.cancelOpen([ids[1]])
        expect(changes.at(-1)).toStrictEqual([[3], ended({ done: 1, cancelled: 1 })])
        const fourth = jobs.start('video', works[3].work, LONG).id
        expect(changes.at(-1)).toStrictEqual([[3, 4], ended({ done: 1, cancelled: 1 })])
        jobs.cancel([fourth])
        expect(changes.at(-1)).toStrictEqual([[3], ended({ done: 1, cancelled: 2 })])

        works[2].finish()
        await settled()
        await jobs.wait(running())
        expect(changes.at(-1)).toStrictEqual([[], NO_ENDED_JOBS])
        jobs.start('video', heldWork().work, LONG)
        expect(changes.at(-1)).toStrictEqual([[5], NO_ENDED_JOBS])
      })

      it('counts a job whose image a wait put into the reply as done', async () => {
        const drawn = heldWork()
        const last = heldWork()
        jobs.start('model_invoke', drawn.work, LONG)
        jobs.start('model_invoke', last.work, LONG)
        const wait = jobs.wait(running(), { all: true, write: assetWriter().write })
        drawn.finish({ assets: [image] })
        await settled()
        expect(changes.at(-1)).toStrictEqual([[2], ended({ done: 1 })])

        last.finish()
        await wait
        expect(changes.at(-1)).toStrictEqual([[], NO_ENDED_JOBS])
      })

      it('keeps the batch when a job times out while a job of its code runs, and counts the stopped job as cancelled', async () => {
        const read = heldWork()
        const { id: readId } = jobs.start('model_invoke', read.work, LONG)
        const run = heldWork()
        jobs.start('apps', run.work, { timeoutMs: 1000 })
        run.jobs().start('model_invoke', heldWork().work, LONG)
        read.finish()
        await settled()
        await jobs.wait(running(), { ids: [readId] })
        expect(changes.at(-1)).toStrictEqual([[2, 3], ended({ done: 1 })])

        // The time limit stops the job of the code: the job that timed out
        // is open with its result there, so the batch goes on.
        await vi.advanceTimersByTimeAsync(1000)
        expect(changes.at(-1)).toStrictEqual([[2], ended({ done: 1, cancelled: 1 })])
        expect(changes.some(([open]) => open.length === 0)).toBe(false)
      })

      it('goes on with the ended jobs of a restore', async () => {
        const held = heldWork()
        jobs.restore([
          { id: 'j-aaaa', number: 4, tool: 'model_invoke', label: '', inputs: [], hidesAssets: false, timeoutMs: LONG.timeoutMs, providerJob: PROVIDER_JOB },
          { id: 'j-bbbb', number: 5, tool: 'video', label: '', inputs: [], hidesAssets: false, timeoutMs: LONG.timeoutMs },
        ], () => held.work, ended({ done: 3, cancelled: 1 }))
        // The jobs show at once. The job that could not go on failed, and
        // its record holds it.
        expect(changes).toStrictEqual([[[4, 5], ended({ done: 3, cancelled: 1 })]])
        await settled()
        expect(changes).toStrictEqual([[[4, 5], ended({ done: 3, cancelled: 1 })], [[4, 5], ended({ done: 3, cancelled: 1 })]])

        await jobs.wait(running(), { ids: ['j-bbbb'] })
        expect(changes.at(-1)).toStrictEqual([[4], ended({ done: 3, failed: 1, cancelled: 1 })])
        held.finish()
        await settled()
        await jobs.wait(running())
        expect(changes.at(-1)).toStrictEqual([[], NO_ENDED_JOBS])
      })
    })

    // The rows of the jobs popup (`onRows`): every job of the batch, also
    // one that a cancel or a stop ended. Each step gives the number, the
    // status, the read state, and the ids of the assets of each row.
    describe('the rows of the jobs popup', () => {
      let shown: JobRows
      const rows = () => shown.rows.map(({ number, status, read, assets }) => [number, status, read, assets.map(({ id }) => id)])

      beforeEach(() => {
        shown = { rows: [], earlier: NO_ENDED_JOBS }
        jobs = new TabJobs(() => {}, () => {}, (next) => { shown = next })
      })

      it('keeps a job that the reply read while the reply holds the jobs, and ends the batch when the reply hands them on with no open job', async () => {
        jobs.take('a1')
        const first = heldWork()
        const { id } = jobs.start('model_invoke', first.work, { ...LONG, label: 'A fox', model: MODEL, request: REQUEST })
        const second = heldWork()
        jobs.start('video', second.work, { ...LONG, command: COMMAND })
        expect(shown.rows[0]).toStrictEqual({ id, number: 1, tool: 'model_invoke', label: 'A fox', model: MODEL, request: REQUEST, startedAt: Date.now(), endedAt: null, status: 'running', read: false, assets: [] })
        expect(shown.rows[1].command).toStrictEqual(COMMAND)
        first.finish()
        await settled()
        expect(rows()).toStrictEqual([[1, 'finished', false, []], [2, 'running', false, []]])
        await jobs.wait(running(), { ids: [id] })
        expect(rows()).toStrictEqual([[1, 'finished', true, []], [2, 'running', false, []]])
        second.finish({ isError: true })
        await settled()
        await jobs.wait(running())
        expect(rows()).toStrictEqual([[1, 'finished', true, []], [2, 'failed', true, []]])

        jobs.release()
        expect(shown).toStrictEqual({ rows: [], earlier: NO_ENDED_JOBS })
      })

      it('ends the batch at a stop of all the jobs, also while a reply holds them', async () => {
        jobs.take('a1')
        const held = heldWork()
        const { id } = jobs.start('model_invoke', held.work, LONG)
        held.finish()
        await settled()
        await jobs.wait(running(), { ids: [id] })
        jobs.start('video', heldWork().work, LONG)

        jobs.stopAll()
        expect(shown).toStrictEqual({ rows: [], earlier: NO_ENDED_JOBS })
      })

      it('keeps the rows of a reply that hands on open jobs until the next reply hands them on, and keeps a job that a cancel ended as cancelled', async () => {
        jobs.take('a1')
        const works = [heldWork(), heldWork(), heldWork()]
        const ids = works.map((held) => jobs.start('model_invoke', held.work, LONG).id)
        works[0].finish()
        works[1].finish()
        await settled()
        await jobs.wait(running(), { ids: [ids[0]] })
        jobs.release()
        expect(rows()).toStrictEqual([[1, 'finished', true, []], [2, 'finished', false, []], [3, 'running', false, []]])

        // A cancel of the user drops the result of the second job; the job
        // stays, with no result to cancel.
        jobs.cancelOpen([ids[1]])
        expect(rows()).toStrictEqual([[1, 'finished', true, []], [2, 'cancelled', false, []], [3, 'running', false, []]])
        jobs.take('a2')
        jobs.cancelOpen([ids[2]])
        expect(rows()).toStrictEqual([[1, 'finished', true, []], [2, 'cancelled', false, []], [3, 'cancelled', false, []]])
        jobs.release()
        expect(rows()).toStrictEqual([])
      })

      it('gives each asset of an ended job the id that a wait wrote, and no chip to an asset that the reply did not take', async () => {
        jobs.take('a1')
        const drawn = heldWork()
        const { id } = jobs.start('model_invoke', drawn.work, LONG)
        drawn.finish({ assets: [image, clip(SAVED_CLIP)] })
        await settled()
        expect(rows()).toStrictEqual([[1, 'finished', false, [null, null]]])

        await jobs.wait(running(), { ids: [id], write: () => [{ kind: 'image', id: 'c' }, { kind: 'audio', id: null }] })
        expect(shown.rows[0].assets).toStrictEqual([{ kind: 'image', path: IMAGE, id: 'c' }])
      })

      it('gives the asset of a job of the code of a run no id while the run runs, then the id that the writer of the run gave the same file', async () => {
        jobs.take('a1')
        const run = heldWork()
        const waited = jobs.startWithWait('js_eval', run.work, LONG, 1000, (job) => job.assets.map(() => ({ kind: 'image', id: 'e' })))
        const inner = heldWork()
        const { id } = run.jobs().start('video', inner.work, LONG)
        inner.finish({ assets: [image] })
        await settled()
        expect(rows()).toStrictEqual([[1, 'finished', false, [null]]])

        // The code reads the result, and keeps the image as an asset of its
        // run, as `ScriptRunBridge.keep` does.
        await run.jobs().wait(running(), { ids: [id] })
        run.keepAsset(image)
        expect(rows()).toStrictEqual([[1, 'finished', true, [null]]])
        run.finish({ assets: [image] })
        expect(await waited).toMatchObject({ ended: { written: [{ kind: 'image', id: 'e' }] } })
        expect(rows()).toStrictEqual([[1, 'finished', true, ['e']]])
      })

      it('takes out the chip of an asset that a job of the code of a run made when a cancel ends the run', async () => {
        jobs.take('a1')
        const run = heldWork()
        const { id: runId } = jobs.start('apps', run.work, LONG)
        const inner = heldWork()
        const { id } = run.jobs().start('video', inner.work, LONG)
        inner.finish({ assets: [image] })
        await settled()
        await run.jobs().wait(running(), { ids: [id] })
        run.keepAsset(image)

        jobs.cancelOpen([runId])
        expect(rows()).toStrictEqual([[1, 'cancelled', false, []], [2, 'finished', true, []]])
      })

      it('shows the restored jobs at once, with their requests and commands, and the ended jobs of the earlier start', () => {
        const earlier = { done: 3, failed: 1, cancelled: 0 }
        jobs.restore([
          { id: 'j-aaaa', number: 4, tool: 'model_invoke', label: '', inputs: [], hidesAssets: false, timeoutMs: LONG.timeoutMs, providerJob: PROVIDER_JOB, request: REQUEST },
          { id: 'j-bbbb', number: 5, tool: 'video', label: '', inputs: [], hidesAssets: false, timeoutMs: LONG.timeoutMs, command: COMMAND },
        ], () => heldWork().work, earlier)
        expect([rows()[0], shown.earlier]).toStrictEqual([[4, 'running', false, []], earlier])
        expect(shown.rows.map(({ number, request, command }) => [number, request, command])).toStrictEqual([[4, REQUEST, undefined], [5, undefined, COMMAND]])
      })
    })
  })
})

describe('writeJobAssets', () => {
  // The provider made the last clip as its job `q-1`.
  const job: EndedJob = {
    id: 'j-aaaa', tool: 'model_invoke', status: 'finished', durationMs: 0, text: '', assets: [image, clip(SAVED_CLIP), clip(URL_CLIP, URL_CLIP, 'q-1')], hidesAssets: false, call: { number: 1, label: '' },
  }

  it('writes each asset under the name of the job\'s tool and the job\'s id, a clip with the job id of its provider, and gives the new ids', () => {
    const writes: unknown[] = []
    const ids = ['c', 'd', 'e']
    const written = writeJobAssets(job, {
      writeImage: (path, options) => { writes.push([path, options]); return ids.shift() ?? null },
      writeClip: (made, options) => { writes.push([made.src, options]); return ids.shift() ?? null },
    })

    expect(written).toStrictEqual([{ kind: 'image', id: 'c' }, { kind: 'audio', id: 'd' }, { kind: 'video', id: 'e' }])
    const options = { tool: 'model_invoke', madeBy: 'j-aaaa' }
    expect(writes).toStrictEqual([[IMAGE, options], [SAVED_CLIP, options], [URL_CLIP, { ...options, jobId: 'q-1' }]])
    expect(deletedImages).toStrictEqual([])
    expect(deletedClips).toStrictEqual([])
  })

  it('marks each asset of a job that hides its assets with the id of the job', () => {
    const writes: unknown[] = []
    writeJobAssets({ ...job, hidesAssets: true }, {
      writeImage: (_path, options) => { writes.push(options); return 'c' },
      writeClip: (_made, options) => { writes.push(options); return 'd' },
    })

    expect(writes).toStrictEqual([
      { tool: 'model_invoke', madeBy: 'j-aaaa', hidden: 'j-aaaa' },
      { tool: 'model_invoke', madeBy: 'j-aaaa', hidden: 'j-aaaa' },
      { tool: 'model_invoke', madeBy: 'j-aaaa', hidden: 'j-aaaa', jobId: 'q-1' },
    ])
  })

  it('marks each asset of a job of an earlier reply', () => {
    const writes: unknown[] = []
    writeJobAssets({ ...job, earlierReply: true }, {
      writeImage: (_path, options) => { writes.push(options); return 'c' },
      writeClip: (_made, options) => { writes.push(options); return 'd' },
    })

    expect(writes).toStrictEqual([
      { tool: 'model_invoke', madeBy: 'j-aaaa', earlierReply: true },
      { tool: 'model_invoke', madeBy: 'j-aaaa', earlierReply: true },
      { tool: 'model_invoke', madeBy: 'j-aaaa', earlierReply: true, jobId: 'q-1' },
    ])
  })

  it('deletes the file of an asset that the reply takes no more, and gives it no id', async () => {
    const written = writeJobAssets(job, { writeImage: () => null, writeClip: () => null })
    await settled()

    expect(written).toStrictEqual([{ kind: 'image', id: null }, { kind: 'audio', id: null }, { kind: 'video', id: null }])
    expect(deletedImages).toStrictEqual([IMAGE])
    expect(deletedClips).toStrictEqual([SAVED_CLIP])
    // A clip at a provider URL has no file.
    expect(native.deletedFiles).toStrictEqual([])
  })

  it('writes an asset that a tool call of the code made with its own tool, model, and hidden mark as marks of this job, and gives its handle', () => {
    const writes: unknown[] = []
    const flux = { providerId: 'venice', modelId: 'flux' }
    const made: MadeAsset[] = [
      image,
      { ...image, tool: 'image', handle: '&1' },
      { ...clip(SAVED_CLIP), tool: 'model_invoke', model: flux, madeBy: 'j-inner', hidden: 'j-inner', handle: '&2' },
    ]
    const ids = ['c', 'd', 'e']
    const written = writeJobAssets({ id: 'j-aaaa', tool: 'apps', assets: made, hidesAssets: false }, {
      writeImage: (_path, options) => { writes.push(options); return ids.shift() ?? null },
      writeClip: (_made, options) => { writes.push(options); return ids.shift() ?? null },
    })

    expect(written).toStrictEqual([{ kind: 'image', id: 'c' }, { kind: 'image', id: 'd', handle: '&1' }, { kind: 'audio', id: 'e', handle: '&2' }])
    expect(writes).toStrictEqual([
      { tool: 'apps', madeBy: 'j-aaaa' },
      { tool: 'image', madeBy: 'j-aaaa' },
      { tool: 'model_invoke', madeBy: 'j-aaaa', model: flux, hidden: 'j-aaaa' },
    ])
  })
})

describe('discardMadeAssets', () => {
  it('goes on after a delete that fails, and logs it', async () => {
    imageDeleteError = new Error('No such file')

    await discardMadeAssets([image, clip(SAVED_CLIP)])

    expect(deletedClips).toStrictEqual([SAVED_CLIP])
    expect(consoleError).toHaveBeenCalledTimes(1)
  })
})
