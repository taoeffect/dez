import { describe, expect, it } from 'vitest'
import type { ModelDisplayNames } from '../../model/providers/types'
import type { JobRow } from '../../model/tools/jobs'
import { earlierDoneText, jobRequestTexts, jobRowTexts, jobsTagTexts } from './jobsLabel'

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
  const read = job({ endedAt: 5000, status: 'failed', read: true })

  it('tells only the running jobs before any is done, with an empty wheel', () => {
    const tag = jobsTagTexts([running, running], 0)
    expect(tag).toMatchObject({ text: '2 running', running: true, doneFraction: 0 })
    expect(tag.tooltip).toBe('0 of 2 jobs done.\nOpen jobs of this tab: 2 running.\nClick to see them, or to cancel them.')
  })

  // A job whose result waits for a reply is done, and so is a job whose
  // result a reply got, and a done job of an earlier start of Dez.
  it('counts the ended rows and the done jobs of an earlier start as done, and only the running and waiting rows as open', () => {
    const tag = jobsTagTexts([running, waiting, read], 1)
    expect(tag).toMatchObject({ text: '3 done · 1 running', running: true, doneFraction: 0.75 })
    expect(tag.tooltip).toMatch(/^3 of 4 jobs done\.\nOpen jobs of this tab: 1 running, 1 waiting for a reply\.\n/)
  })

  it('fills the wheel, with no hole, when no job runs, and tells when no job is open', () => {
    expect(jobsTagTexts([waiting, read], 0)).toMatchObject({ text: '2 done', running: false, doneFraction: 1 })
    expect(jobsTagTexts([waiting], 4).tooltip).toMatch(/^5 of 5 jobs done\.\nOpen jobs of this tab: 1 waiting for a reply\.\n/)
    expect(jobsTagTexts([read, read], 0).tooltip).toBe('2 of 2 jobs done.\nNo job is open: a reply got each result.\nClick to see the jobs.')
    expect(jobsTagTexts([running], 0).tooltip).toMatch(/^0 of 1 job done\./)
  })

  // The open jobs have a limit, but the done jobs of a batch have none.
  it('writes a done count over 999 with a thousands separator', () => {
    const tag = jobsTagTexts([running], 1000)
    expect(tag.text).toBe('1,000 done · 1 running')
    expect(tag.tooltip).toMatch(/^1,000 of 1,001 jobs done\./)
  })

  it('tells the done jobs of an earlier start of Dez under the rows, and nothing for none', () => {
    expect([earlierDoneText(0), earlierDoneText(1), earlierDoneText(3)]).toStrictEqual([null, '1 other job ended before Dez started.', '3 other jobs ended before Dez started.'])
  })
})

describe('a row of the jobs popup', () => {
  it('counts on the time of a job that runs, from its start, and has a cancel', () => {
    const row = jobRowTexts(job({ startedAt: 1000 }), 66_000, NAMES)
    expect(row).toMatchObject({ title: 'Job 2', state: 'running', read: false, status: 'Running', error: false, time: '1m 05s', timeTooltip: 'Running for 1 minute 5 seconds', details: null })
    expect(row.cancel?.tooltip).toMatch(/ends now/)
  })

  // The time of an ended job must not count on with the clock.
  it('shows how long an ended job ran, and that its result waits', () => {
    const row = jobRowTexts(job({ startedAt: 1000, endedAt: 43_000, status: 'timed out' }), 999_000, NAMES)
    expect(row).toMatchObject({ state: 'timed out', status: 'Timed out · waits for a reply', error: true, time: '42s', timeTooltip: 'Ran for 42 seconds' })
    expect(row.cancel?.tooltip).toMatch(/its result, and the files that it made are deleted/)
  })

  // The result is no longer the user's to cancel.
  it('tells that a reply got the result of a read job, with no cancel', () => {
    const row = jobRowTexts(job({ endedAt: 3000, status: 'finished', read: true }), 9000, NAMES)
    expect(row).toMatchObject({ read: true, status: 'Finished · a reply got its result', error: false, cancel: null })
    expect(row.statusTooltip).toMatch(/got its result/)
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

describe('the request dialog of a model_invoke job', () => {
  const invoked = job({ tool: 'model_invoke', model: { providerId: 'venice', modelId: 'flux-2-pro' }, number: 4 })

  it('gives the row a details button only for a job with a request', () => {
    expect(jobRowTexts({ ...invoked, request: { prompt: 'A fox', parameters: {} } }, 0, NAMES).details).toStrictEqual({ label: 'Show the prompt and the parameters of job 4', tooltip: 'Show the prompt and the parameters' })
    expect(jobRowTexts(invoked, 0, NAMES).details).toBeNull()
  })

  it('shows the whole prompt, the model, and each parameter value as text, in the order of the request', () => {
    const prompt = `A fox in the snow, as in @a.\n\n${'Soft light. '.repeat(50)}`
    const texts = jobRequestTexts({ ...invoked, request: { prompt, parameters: { size: '1024x1024', steps: 30, safe_mode: false } } }, NAMES)
    expect(texts).toMatchObject({
      title: 'Job 4 · model_invoke',
      model: { name: 'FLUX.2 Pro' },
      prompt,
      parameters: [{ name: 'size', value: '1024x1024' }, { name: 'steps', value: '30' }, { name: 'safe_mode', value: 'false' }],
    })
    expect(texts.note).toMatch(/^The values of the call, over the values that you chose/)
  })

  it('tells a call with no prompt and a request with no parameter value', () => {
    const texts = jobRequestTexts({ ...invoked, request: { prompt: '', parameters: {} } }, NAMES)
    expect(texts).toMatchObject({ prompt: null, parameters: [], note: 'The request sent no parameter values: the model uses its own defaults.' })
  })
})
