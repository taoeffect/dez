import type { StoredJob } from '../../model/persistence/types'
import type { ModelDisplayNames } from '../../model/providers/types'
import { countOf } from '../../utils/countText'
import { liveDuration, longDuration, longLiveDuration, shortDuration } from '../../utils/durationText'
import { modelFactLines, modelFacts } from '../modelLabel'

/** The texts of the jobs tag of the bottom bar (`JobsButton.vue`): `1 job`
 *  or `3 jobs`, its tooltip, and whether a job runs (the look of its dot). */
export interface JobsTagTexts {
  text: string
  tooltip: string
  running: boolean
}

/** The jobs tag of a tab with the open jobs `jobs` (at least one). A job
 *  with no `endedAt` runs; any other one ended, and its result waits for a
 *  reply of the tab. */
export function jobsTagTexts(jobs: readonly StoredJob[]): JobsTagTexts {
  const running = jobs.filter((job) => job.endedAt === undefined).length
  const parts = [
    running > 0 && `${running} running`,
    running < jobs.length && `${jobs.length - running} waiting for a reply`,
  ].filter(Boolean)
  return {
    text: countOf(jobs.length, 'job'),
    tooltip: `Open jobs of this tab: ${parts.join(', ')}.\nClick to see them, or to cancel them.`,
    running: running > 0,
  }
}

/** What a row of the jobs popup shows of one job. */
export interface JobRowTexts {
  id: string
  /** `Job 2`: the number of the job in its reply. */
  title: string
  tool: string
  /** The model that the job calls (`model_invoke`), with its tooltip; null
   *  for a job that calls none. */
  model: { name: string, tooltip: string } | null
  /** How the call begins (`StoredJob.label`); blank for none. */
  label: string
  /** `running`, an ended status (`finished`, `failed`, `timed out`), or
   *  `ended` for a record of an older Dez, which has no status. */
  state: string
  status: string
  statusTooltip: string
  /** Failed or timed out: the status has the error look. */
  error: boolean
  /** The time since the start of a job that runs, which the popup counts
   *  on, or the time that an ended job ran; null when the record has no
   *  start (an older Dez). */
  time: string | null
  timeTooltip: string
  cancelLabel: string
  cancelTooltip: string
}

const ENDED_STATUS_WORDS: Record<string, string> = {
  finished: 'Finished',
  failed: 'Failed',
  'timed out': 'Timed out',
  ended: 'Ended',
}

const WAITING_TOOLTIP = 'The job ended. A reply of this tab gets its result: the reply that runs now, or the next one.'
const RUNNING_TOOLTIP = 'The job runs in the background. A reply of this tab gets its result when it ends.'

/** The row of `job` at the time `nowMs`, with the model names `names`. */
export function jobRowTexts(job: StoredJob, nowMs: number, names: ModelDisplayNames): JobRowTexts {
  const running = job.endedAt === undefined
  const state = running ? 'running' : job.status ?? 'ended'
  const facts = job.model ? modelFacts(job.model, names) : null
  const title = `Job ${job.number}`
  let time: string | null = null
  let timeTooltip = ''
  if (job.startedAt !== undefined) {
    if (job.endedAt === undefined) {
      time = liveDuration(nowMs - job.startedAt)
      timeTooltip = `Running for ${longLiveDuration(nowMs - job.startedAt)}`
    } else {
      time = shortDuration(job.endedAt - job.startedAt)
      timeTooltip = `Ran for ${longDuration(job.endedAt - job.startedAt)}`
    }
  }
  return {
    id: job.id,
    title,
    tool: job.tool,
    model: facts && { name: facts.name, tooltip: modelFactLines(facts).join('\n') },
    label: job.label,
    state,
    status: running ? 'Running' : `${ENDED_STATUS_WORDS[state] ?? 'Ended'} · waits for a reply`,
    statusTooltip: running ? RUNNING_TOOLTIP : WAITING_TOOLTIP,
    error: state === 'failed' || state === 'timed out',
    time,
    timeTooltip,
    cancelLabel: `Cancel ${title.toLowerCase()}`,
    cancelTooltip: running
      ? `Cancel ${title.toLowerCase()}: it ends now and gives no result. The price of a request that it sent still counts.`
      : `Cancel ${title.toLowerCase()}: its result and the files that it made go.`,
  }
}

/** The question of Cancel All, one paragraph (the confirm prompt keeps no
 *  line break). */
export const CANCEL_ALL_JOBS_QUESTION = 'Cancel all the open jobs of this tab? '
  + 'A job that runs ends now and gives no result, but the price of a request that it sent still counts. '
  + 'A job that ended loses its result and the files that it made.'
