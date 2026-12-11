import { describe, expect, it } from 'vitest'
import type { ModelDisplayNames } from '../../model/providers/types'
import { NO_ENDED_JOBS, type JobRow } from '../../model/tools/jobs'
import { earlierJobsText, jobDetailsTexts, jobRowTexts, jobsTagTexts, LEAST_WHEEL_PART, popupJobOrder } from './jobsLabel'

const NAMES: ModelDisplayNames = {
  providers: new Map([['venice', 'Venice']]),
  models: new Map([['venice/flux-2-pro', 'FLUX.2 Pro']]),
  readableNames: new Map(),
}

function job(fields: Partial<JobRow>): JobRow {
  return { id: 'j-k3x9', number: 2, tool: 'video', label: 'ffmpeg -i a.mp4', startedAt: 0, endedAt: null, status: 'running', read: false, assets: [], ...fields }
}

describe('the jobs tag', () => {
  const running = job({})
  const waiting = job({ endedAt: 5000, status: 'finished' })
  const read = job({ endedAt: 5000, status: 'finished', read: true })
  const failed = job({ endedAt: 5000, status: 'failed', read: true })
  const timedOut = job({ endedAt: 5000, status: 'timed out' })
  const cancelled = job({ endedAt: 5000, status: 'cancelled' })
  const stopped = job({ endedAt: 5000, status: 'stopped' })

  it('tells only the running jobs before any ended, with an empty wheel', () => {
    const tag = jobsTagTexts([running, running], NO_ENDED_JOBS)
    expect(tag).toMatchObject({ text: '2 running', parts: [{ kind: 'running', count: '2', text: '2 running' }], running: true, segments: [] })
    expect(tag.tooltip).toBe('0 of 2 jobs done.\nOpen jobs of this tab: 2 running.\nClick to see them, or to cancel them.')
  })

  // A timed out job failed, and a stopped job counts as cancelled; each
  // part of the wheel starts where the part before it ends.
  it('counts the ended jobs by outcome, in the order done, failed, cancelled, running, as parts of the ring', () => {
    const tag = jobsTagTexts([cancelled, running, failed, waiting, stopped, timedOut, read], { done: 1, failed: 0, cancelled: 0 })
    expect(tag.parts).toStrictEqual([
      { kind: 'done', count: '3', text: '3 done' },
      { kind: 'failed', count: '2', text: '2 failed' },
      { kind: 'cancelled', count: '2', text: '2 cancelled' },
      { kind: 'running', count: '1', text: '1 running' },
    ])
    expect(tag.text).toBe('3 done · 2 failed · 2 cancelled · 1 running')
    expect(tag.running).toBe(true)
    expect(tag.segments).toStrictEqual([
      { outcome: 'done', start: 0, fraction: 3 / 8 },
      { outcome: 'failed', start: 3 / 8, fraction: 2 / 8 },
      { outcome: 'cancelled', start: 5 / 8, fraction: 2 / 8 },
    ])
  })

  // Only a job with a result can wait for a reply.
  it('tells the failed and the cancelled jobs after the done ones, and only the running and waiting jobs as open', () => {
    const tag = jobsTagTexts([running, waiting, read, timedOut, cancelled, stopped], NO_ENDED_JOBS)
    expect(tag.tooltip).toMatch(/^2 of 6 jobs done, 1 failed, 2 cancelled\.\nOpen jobs of this tab: 1 running, 2 waiting for a reply\.\n/)
  })

  it('leaves out the outcomes with no job, and fills the wheel as a pie when no job runs', () => {
    const tag = jobsTagTexts([waiting, cancelled], NO_ENDED_JOBS)
    expect(tag).toMatchObject({ text: '1 done · 1 cancelled', running: false })
    expect(tag.segments).toStrictEqual([{ outcome: 'done', start: 0, fraction: 0.5 }, { outcome: 'cancelled', start: 0.5, fraction: 0.5 }])
    expect(jobsTagTexts([failed], NO_ENDED_JOBS)).toMatchObject({ text: '1 failed', segments: [{ outcome: 'failed', start: 0, fraction: 1 }] })
    expect(jobsTagTexts([waiting], { done: 4, failed: 0, cancelled: 0 }).tooltip).toMatch(/^5 of 5 jobs done\.\nOpen jobs of this tab: 1 waiting for a reply\.\n/)
    expect(jobsTagTexts([read, cancelled], NO_ENDED_JOBS).tooltip).toBe('1 of 2 jobs done, 1 cancelled.\nNo job is open.\nClick to see the jobs.')
    expect(jobsTagTexts([read, failed], NO_ENDED_JOBS).tooltip).toBe('1 of 2 jobs done, 1 failed.\nNo job is open: a reply got each result.\nClick to see the jobs.')
    expect(jobsTagTexts([running], NO_ENDED_JOBS).tooltip).toMatch(/^0 of 1 job done\./)
  })

  // 1 job of 40 would be a line of less than 1 px at the size of the
  // wheel. The largest part gives up the room: the done jobs, or the
  // running jobs (the rest of the wheel).
  it('gives a small part of the wheel the least share that shows', () => {
    const segments = (rows: JobRow[], earlier = NO_ENDED_JOBS) => jobsTagTexts(rows, earlier).segments.map(({ outcome, start, fraction }) => [outcome, +start.toFixed(4), +fraction.toFixed(4)])
    expect(segments([failed, cancelled], { done: 38, failed: 0, cancelled: 0 })).toStrictEqual([
      ['done', 0, +(1 - 2 * LEAST_WHEEL_PART).toFixed(4)],
      ['failed', +(1 - 2 * LEAST_WHEEL_PART).toFixed(4), LEAST_WHEEL_PART],
      ['cancelled', +(1 - LEAST_WHEEL_PART).toFixed(4), LEAST_WHEEL_PART],
    ])
    expect(segments([failed, ...Array.from({ length: 39 }, () => running)])).toStrictEqual([['failed', 0, LEAST_WHEEL_PART]])
    expect(segments([failed, failed, running, running])).toStrictEqual([['failed', 0, 0.5]])
  })

  it('counts the ended jobs of an earlier start of Dez by their outcomes', () => {
    const tag = jobsTagTexts([running], { done: 0, failed: 2, cancelled: 1 })
    expect(tag.text).toBe('2 failed · 1 cancelled · 1 running')
    expect(tag.tooltip).toMatch(/^0 of 4 jobs done, 2 failed, 1 cancelled\./)
  })

  // The open jobs have a limit, but the ended jobs of a batch have none.
  it('writes a count over 999 with a thousands separator', () => {
    const tag = jobsTagTexts([running], { done: 1000, failed: 1200, cancelled: 0 })
    expect(tag.text).toBe('1,000 done · 1,200 failed · 1 running')
    expect(tag.tooltip).toMatch(/^1,000 of 2,201 jobs done, 1,200 failed\./)
  })

  it('tells the ended jobs of an earlier start of Dez under the rows, with their outcomes unless all are done, and nothing for none', () => {
    expect([
      earlierJobsText(NO_ENDED_JOBS),
      earlierJobsText({ done: 1, failed: 0, cancelled: 0 }),
      earlierJobsText({ done: 3, failed: 0, cancelled: 0 }),
      earlierJobsText({ done: 2, failed: 1, cancelled: 0 }),
      earlierJobsText({ done: 0, failed: 0, cancelled: 1 }),
    ]).toStrictEqual([
      null,
      '1 other job ended before Dez started.',
      '3 other jobs ended before Dez started.',
      '3 other jobs ended before Dez started: 2 done, 1 failed.',
      '1 other job ended before Dez started: 1 cancelled.',
    ])
  })
})

describe('a row of the jobs popup', () => {
  it('counts on the time of a job that runs, from its start, and has a cancel', () => {
    const row = jobRowTexts(job({ startedAt: 1000 }), 66_000, NAMES)
    expect(row).toMatchObject({ title: 'Job 2', state: 'running', read: false, status: 'Running', outcome: 'running', time: '1m 05s', timeTooltip: 'Running for 1 minute 5 seconds', details: null })
    expect(row.cancel?.tooltip).toMatch(/ends now/)
  })

  // The time of an ended job must not count on with the clock.
  it('shows how long an ended job ran, and that its result waits', () => {
    const row = jobRowTexts(job({ startedAt: 1000, endedAt: 43_000, status: 'timed out' }), 999_000, NAMES)
    expect(row).toMatchObject({ state: 'timed out', status: 'Timed out · waits for a reply', outcome: 'failed', time: '42s', timeTooltip: 'Ran for 42 seconds' })
    expect(row.cancel?.tooltip).toMatch(/its result, and the files that it made are deleted/)
  })

  // The result is no longer the user's to cancel.
  it('tells that a reply got the result of a read job, with no cancel', () => {
    const row = jobRowTexts(job({ endedAt: 3000, status: 'finished', read: true }), 9000, NAMES)
    expect(row).toMatchObject({ read: true, status: 'Finished · a reply got its result', outcome: 'done', cancel: null })
    expect(row.statusTooltip).toMatch(/got its result/)
  })

  // No reply gets a result of such a job, so it has nothing to cancel.
  it('tells that a cancel or a stop ended a job, with no cancel', () => {
    const cancelled = jobRowTexts(job({ endedAt: 3000, status: 'cancelled' }), 9000, NAMES)
    expect(cancelled).toMatchObject({ state: 'cancelled', read: false, status: 'Cancelled', outcome: 'cancelled', time: '3.0s', cancel: null })
    expect(cancelled.statusTooltip).toMatch(/^A cancel ended the job/)
    const stopped = jobRowTexts(job({ endedAt: 3000, status: 'stopped' }), 9000, NAMES)
    expect(stopped).toMatchObject({ state: 'stopped', status: 'Stopped', outcome: 'cancelled', cancel: null })
    expect(stopped.statusTooltip).toMatch(/^Dez stopped the job/)
  })

  it('names the model of the job, by its ids when it does not know the provider, and no model for a job with none', () => {
    expect(jobRowTexts(job({ tool: 'model_invoke', model: { providerId: 'venice', modelId: 'flux-2-pro' } }), 0, NAMES).model)
      .toStrictEqual({ name: 'FLUX.2 Pro', tooltip: 'flux-2-pro (FLUX.2 Pro)\nVenice\nvenice/flux-2-pro' })
    expect(jobRowTexts(job({ model: { providerId: 'gone', modelId: 'm-1' } }), 0, NAMES).model)
      .toStrictEqual({ name: 'm-1', tooltip: 'm-1\nUnknown provider\ngone/m-1' })
    expect(jobRowTexts(job({}), 0, NAMES).model).toBeNull()
  })

  // An asset that the reply holds has its `@id`; any other one the kind of
  // its file, as the reply has no name for it yet.
  it('gives each asset a chip: its id when the reply holds it, else its kind', () => {
    const assets: JobRow['assets'] = [
      { kind: 'image', path: '/a.png', id: 'c' },
      { kind: 'image', path: '/b.png', id: null },
      { kind: 'clip', clip: { kind: 'audio', type: 'audio/wav', src: '/c.wav', url: null, expires: null, fetchUrl: null, fetchExpires: null }, id: null },
      { kind: 'clip', clip: { kind: 'video', type: 'video/mp4', src: '/d.mp4', url: null, expires: null, fetchUrl: null, fetchExpires: null }, id: 'e' },
    ]
    const chips = jobRowTexts(job({ endedAt: 1000, status: 'finished', assets }), 0, NAMES).assets
    expect(chips.map(({ asset, kind, text }) => [asset, kind, text])).toStrictEqual([[assets[0], 'image', '@c'], [assets[1], 'image', 'image'], [assets[2], 'audio', 'audio'], [assets[3], 'video', '@e']])
    expect(chips[0].tooltip).toBe('An image of the reply, @c. Point to it to see it.')
    expect(chips[2].tooltip).toBe('An audio clip that the job made. The reply does not hold it yet. Point to it to see it.')
  })
})

describe('the order of the jobs popup', () => {
  it('puts the done, failed, cancelled, and running jobs in that order, each group by start, then by number, and leaves its input as it was', () => {
    const rows = [
      job({ id: 'run-late', number: 1, startedAt: 300 }),
      job({ id: 'stopped', number: 2, startedAt: 100, endedAt: 900, status: 'stopped' }),
      job({ id: 'done-late', number: 3, startedAt: 200, endedAt: 400, status: 'finished', read: true }),
      job({ id: 'timed-out', number: 4, startedAt: 50, endedAt: 500, status: 'timed out' }),
      job({ id: 'run-early', number: 5, startedAt: 100 }),
      job({ id: 'done-tie-b', number: 7, startedAt: 150, endedAt: 600, status: 'finished' }),
      job({ id: 'done-tie-a', number: 6, startedAt: 150, endedAt: 700, status: 'finished' }),
      job({ id: 'failed', number: 8, startedAt: 10, endedAt: 20, status: 'failed' }),
      job({ id: 'cancelled', number: 9, startedAt: 50, endedAt: 60, status: 'cancelled' }),
    ]
    const input = [...rows]
    expect(popupJobOrder(rows).map(({ id }) => id)).toStrictEqual(['done-tie-a', 'done-tie-b', 'done-late', 'failed', 'timed-out', 'cancelled', 'stopped', 'run-early', 'run-late'])
    expect(rows).toStrictEqual(input)
  })
})

describe('the details dialog of a job that runs code or a program', () => {
  const code = 'const frames = []\nfor (let n = 0; n < 10; n++) {\n\tframes.push(n)\n}\nreturn frames'
  const evalJob = job({ tool: 'js_eval', number: 3, label: 'const frames = [] for (let n = 0; …', command: { kind: 'code', text: code } })
  const ffmpegJob = job({ command: { kind: 'command line', text: 'ffmpeg -i @a -vf scale=640:-2 /work/out.mp4' } })
  const invokeJob = job({ tool: 'apps', number: 5, command: { kind: 'arguments', text: '{\n  "name": "notes"\n}' } })

  it('gives the row a details button that names the kind of its call, and no button and no dialog to a job with no request and no call text', () => {
    expect(jobRowTexts(evalJob, 0, NAMES).details).toStrictEqual({ label: 'Show the code of job 3', tooltip: 'Show the code' })
    expect(jobRowTexts(ffmpegJob, 0, NAMES).details).toStrictEqual({ label: 'Show the command line of job 2', tooltip: 'Show the command line' })
    expect(jobRowTexts(invokeJob, 0, NAMES).details).toStrictEqual({ label: 'Show the arguments of job 5', tooltip: 'Show the arguments' })
    const joinJob = job({ label: 'join_clips @a @b' })
    expect(jobRowTexts(joinJob, 0, NAMES).details).toBeNull()
    expect(jobDetailsTexts(joinJob, NAMES)).toBeNull()
  })

  it('shows the whole text of the call under the heading of its kind; only a command line wraps', () => {
    expect(jobDetailsTexts(evalJob, NAMES)).toStrictEqual({
      kind: 'command',
      title: 'Job 3 · js_eval',
      heading: 'Code',
      text: code,
      wrap: false,
      note: 'The code of the call, as the model wrote it.',
    })
    expect(jobDetailsTexts(ffmpegJob, NAMES)).toMatchObject({
      title: 'Job 2 · video',
      heading: 'Command line',
      text: 'ffmpeg -i @a -vf scale=640:-2 /work/out.mp4',
      wrap: true,
      note: 'The command line of the call, as the model wrote it. ffmpeg got a copy of each input in place of its @ name or its /work path.',
    })
    expect(jobDetailsTexts(invokeJob, NAMES)).toMatchObject({
      heading: 'Arguments',
      text: '{\n  "name": "notes"\n}',
      wrap: false,
      note: 'The arguments of the call, as the model wrote them.',
    })
  })
})

describe('the details dialog of a model_invoke job', () => {
  const invoked = job({ tool: 'model_invoke', model: { providerId: 'venice', modelId: 'flux-2-pro' }, number: 4 })

  it('gives the row a details button and a dialog only for a job with a request', () => {
    expect(jobRowTexts({ ...invoked, request: { prompt: 'A fox', parameters: {} } }, 0, NAMES).details).toStrictEqual({ label: 'Show the prompt and the parameters of job 4', tooltip: 'Show the prompt and the parameters' })
    expect(jobRowTexts(invoked, 0, NAMES).details).toBeNull()
    expect(jobDetailsTexts(invoked, NAMES)).toBeNull()
  })

  it('shows the whole prompt, the model, and each parameter value as text, in the order of the request', () => {
    const prompt = `A fox in the snow, as in @a.\n\n${'Soft light. '.repeat(50)}`
    const texts = jobDetailsTexts({ ...invoked, request: { prompt, parameters: { size: '1024x1024', steps: 30, safe_mode: false } } }, NAMES)
    expect(texts).toMatchObject({
      title: 'Job 4 · model_invoke',
      model: { name: 'FLUX.2 Pro' },
      prompt,
      parameters: [{ name: 'size', value: '1024x1024' }, { name: 'steps', value: '30' }, { name: 'safe_mode', value: 'false' }],
    })
    expect(texts?.note).toMatch(/^The values of the call, over the values that you chose/)
  })

  it('tells a call with no prompt and a request with no parameter value', () => {
    const texts = jobDetailsTexts({ ...invoked, request: { prompt: '', parameters: {} } }, NAMES)
    expect(texts).toMatchObject({ prompt: null, parameters: [], note: 'The request sent no parameter values: the model uses its own defaults.' })
  })
})
