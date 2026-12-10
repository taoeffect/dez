import type { StoredJob } from '../../model/persistence/types'
import type { ModelDisplayNames } from '../../model/providers/types'
import { ENDED_JOB_CANCEL_TEXT, RUNNING_JOB_CANCEL_TEXT, type JobResultStatus } from '../../model/tools/jobs'
import { countOf, countText } from '../../utils/countText'
import { liveDuration, longDuration, longLiveDuration, shortDuration } from '../../utils/durationText'
import { modelFactLines, modelFacts } from '../modelLabel'

/** The texts of the jobs tag of the bottom bar (`JobsButton.vue`), and the
 *  numbers of its progress wheel. */
export interface JobsTagTexts {
  /** `3 running`, `2 done · 3 running`, or `5 done`. */
  text: string
  tooltip: string
  /** A job runs: the wheel is a ring, with a hole in its center. */
  running: boolean
  /** The filled part of the wheel, from 0 to 1: the done jobs, of the done
   *  and the running ones. */
  doneFraction: number
}

/** The jobs tag of a tab with the open jobs `jobs` (at least one), and
 *  `doneJobs` done jobs of its batch that left them
 *  (`ConversationJobs.doneJobs`). A job with no `endedAt` runs; any other
 *  one ended, and its result waits for a reply of the tab, so it is done
 *  too. */
export function jobsTagTexts(jobs: readonly StoredJob[], doneJobs: number): JobsTagTexts {
  const running = jobs.filter((job) => job.endedAt === undefined).length
  const waiting = jobs.length - running
  const done = doneJobs + waiting
  const total = done + running
  const counts = [done > 0 && `${countText(done)} done`, running > 0 && `${countText(running)} running`].filter(Boolean)
  const parts = [
    running > 0 && `${running} running`,
    waiting > 0 && `${waiting} waiting for a reply`,
  ].filter(Boolean)
  return {
    text: counts.join(' · '),
    tooltip: `${countText(done)} of ${countOf(total, 'job')} done.\nOpen jobs of this tab: ${parts.join(', ')}.\nClick to see them, or to cancel them.`,
    running: running > 0,
    doneFraction: done / total,
  }
}

/** The state of a job row: `running`, an ended status (`finished`,
 *  `failed`, `timed out`), or `ended` for a record of an older Dez, which
 *  has no status. */
type JobRowState = 'running' | JobResultStatus | 'ended'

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
  state: JobRowState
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

const ENDED_STATUS_WORDS: Readonly<Record<Exclude<JobRowState, 'running'>, string>> = {
  finished: 'Finished',
  failed: 'Failed',
  'timed out': 'Timed out',
  ended: 'Ended',
}

const WAITING_TOOLTIP = 'The job ended. A reply of this tab gets its result: the reply that runs now, or the next one.'
const RUNNING_TOOLTIP = 'The job runs in the background. A reply of this tab gets its result when it ends.'

/** The row of `job` at the time `nowMs`, with the model names `names`. */
export function jobRowTexts(job: StoredJob, nowMs: number, names: ModelDisplayNames): JobRowTexts {
  const state: JobRowState = job.endedAt === undefined ? 'running' : job.status ?? 'ended'
  const running = state === 'running'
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
    status: running ? 'Running' : `${ENDED_STATUS_WORDS[state]} · waits for a reply`,
    statusTooltip: running ? RUNNING_TOOLTIP : WAITING_TOOLTIP,
    error: state === 'failed' || state === 'timed out',
    time,
    timeTooltip,
    cancelLabel: `Cancel ${title.toLowerCase()}`,
    cancelTooltip: `Cancel ${title.toLowerCase()}. ${running ? RUNNING_JOB_CANCEL_TEXT : ENDED_JOB_CANCEL_TEXT}`,
  }
}

/** The question of Cancel All, one paragraph (the confirm prompt keeps no
 *  line break). */
export const CANCEL_ALL_JOBS_QUESTION = `Cancel all the open jobs of this tab? ${RUNNING_JOB_CANCEL_TEXT} ${ENDED_JOB_CANCEL_TEXT}`
