import { describe, expect, it } from 'vitest'
import type { StoredJob } from '../../model/persistence/types'
import type { ModelDisplayNames } from '../../model/providers/types'
import { jobRowTexts, jobsTagTexts } from './jobsLabel'

const NAMES: ModelDisplayNames = {
  providers: new Map([['venice', 'Venice']]),
  models: new Map([['venice/flux-2-pro', 'FLUX.2 Pro']]),
  readableNames: new Map(),
}

function job(fields: Partial<StoredJob>): StoredJob {
  return { id: 'j-k3x9', number: 2, tool: 'video', label: 'ffmpeg -i a.mp4', inputs: [], hidesAssets: false, timeoutMs: 60_000, ...fields }
}

describe('the jobs tag', () => {
  const running = job({ startedAt: 0 })
  const ended = job({ startedAt: 0, endedAt: 5000, status: 'finished' })

  it('tells only the running jobs before any is done, with an empty wheel', () => {
    const tag = jobsTagTexts([running, running], 0)
    expect(tag).toMatchObject({ text: '2 running', running: true, doneFraction: 0 })
    expect(tag.tooltip).toBe('0 of 2 jobs done.\nOpen jobs of this tab: 2 running.\nClick to see them, or to cancel them.')
  })

  // A job whose result waits for a reply is done, and so is a job whose
  // result a reply took (`doneJobs`).
  it('counts the ended open jobs and the done jobs that left the list as done', () => {
    const tag = jobsTagTexts([running, ended], 2)
    expect(tag).toMatchObject({ text: '3 done · 1 running', running: true, doneFraction: 0.75 })
    expect(tag.tooltip).toMatch(/^3 of 4 jobs done\.\nOpen jobs of this tab: 1 running, 1 waiting for a reply\.\n/)
  })

  it('fills the wheel, with no hole, when no job runs', () => {
    expect(jobsTagTexts([ended, ended], 0)).toMatchObject({ text: '2 done', running: false, doneFraction: 1 })
    expect(jobsTagTexts([ended], 4).tooltip).toMatch(/^5 of 5 jobs done\.\nOpen jobs of this tab: 1 waiting for a reply\.\n/)
    expect(jobsTagTexts([running], 0).tooltip).toMatch(/^0 of 1 job done\./)
  })

  // The open jobs have a limit, but the done jobs of a batch have none.
  it('writes a done count over 999 with a thousands separator', () => {
    const tag = jobsTagTexts([running], 1000)
    expect(tag.text).toBe('1,000 done · 1 running')
    expect(tag.tooltip).toMatch(/^1,000 of 1,001 jobs done\./)
  })
})

describe('a row of the jobs popup', () => {
  it('counts on the time of a job that runs, from its start', () => {
    const row = jobRowTexts(job({ startedAt: 1000 }), 66_000, NAMES)
    expect(row).toMatchObject({ title: 'Job 2', state: 'running', status: 'Running', error: false, time: '1m 05s', timeTooltip: 'Running for 1 minute 5 seconds' })
    expect(row.cancelTooltip).toMatch(/ends now/)
  })

  // The time of an ended job must not count on with the clock.
  it('shows how long an ended job ran, and that its result waits', () => {
    const row = jobRowTexts(job({ startedAt: 1000, endedAt: 43_000, status: 'timed out' }), 999_000, NAMES)
    expect(row).toMatchObject({ state: 'timed out', status: 'Timed out · waits for a reply', error: true, time: '42s', timeTooltip: 'Ran for 42 seconds' })
    expect(row.cancelTooltip).toMatch(/its result, and the files that it made are deleted/)
  })

  // A record of an older Dez has no start, and an ended job in it no status.
  it('reads a record of an older Dez', () => {
    expect(jobRowTexts(job({ endedAt: 5000 }), 9000, NAMES)).toMatchObject({ state: 'ended', status: 'Ended · waits for a reply', error: false, time: null })
    expect(jobRowTexts(job({}), 9000, NAMES)).toMatchObject({ state: 'running', time: null })
  })

  it('names the model of the job, by its ids when it does not know the provider, and no model for a job with none', () => {
    expect(jobRowTexts(job({ tool: 'model_invoke', model: { providerId: 'venice', modelId: 'flux-2-pro' } }), 0, NAMES).model)
      .toStrictEqual({ name: 'FLUX.2 Pro', tooltip: 'flux-2-pro (FLUX.2 Pro)\nVenice\nvenice/flux-2-pro' })
    expect(jobRowTexts(job({ model: { providerId: 'gone', modelId: 'm-1' } }), 0, NAMES).model)
      .toStrictEqual({ name: 'm-1', tooltip: 'm-1\nUnknown provider\ngone/m-1' })
    expect(jobRowTexts(job({}), 0, NAMES).model).toBeNull()
  })
})
