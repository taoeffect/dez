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
  it('counts the jobs, and tells which run and which wait for a reply', () => {
    const running = job({ startedAt: 0 })
    const ended = job({ startedAt: 0, endedAt: 5000, status: 'finished' })
    expect(jobsTagTexts([running])).toMatchObject({ text: '1 job', running: true })
    expect(jobsTagTexts([running])).toHaveProperty('tooltip', expect.stringMatching(/^Open jobs of this tab: 1 running\.\n/))
    expect(jobsTagTexts([running, ended, ended])).toHaveProperty('tooltip', expect.stringMatching(/: 1 running, 2 waiting for a reply\./))
    expect(jobsTagTexts([ended, ended])).toMatchObject({ text: '2 jobs', running: false })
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
