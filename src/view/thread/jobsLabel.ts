import type { ModelDisplayNames } from '../../model/providers/types'
import { ENDED_JOB_CANCEL_TEXT, RUNNING_JOB_CANCEL_TEXT, type JobResultStatus, type JobRow, type JobRowAsset } from '../../model/tools/jobs'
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

/** The jobs tag of a tab with the rows `rows` of its jobs popup, and
 *  `earlierDone` done jobs of an earlier start of Dez, which have no row
 *  (`JobRows`). Each ended job is done: its result waits for a reply, or a
 *  reply got it. */
export function jobsTagTexts(rows: readonly JobRow[], earlierDone: number): JobsTagTexts {
  const running = rows.filter((row) => row.status === 'running').length
  const waiting = rows.filter((row) => row.status !== 'running' && !row.read).length
  const done = rows.length - running + earlierDone
  const total = done + running
  const counts = [done > 0 && `${countText(done)} done`, running > 0 && `${countText(running)} running`].filter(Boolean)
  const parts = [
    running > 0 && `${running} running`,
    waiting > 0 && `${waiting} waiting for a reply`,
  ].filter(Boolean)
  const open = parts.length > 0
    ? `Open jobs of this tab: ${parts.join(', ')}.\nClick to see them, or to cancel them.`
    : 'No job is open: a reply got each result.\nClick to see the jobs.'
  return {
    text: counts.join(' · '),
    tooltip: `${countText(done)} of ${countOf(total, 'job')} done.\n${open}`,
    running: running > 0,
    doneFraction: done / total,
  }
}

/** The line under the rows for the done jobs of an earlier start of Dez,
 *  which have no row; null for none. */
export function earlierDoneText(earlierDone: number): string | null {
  return earlierDone > 0 ? `${countOf(earlierDone, 'other job')} ended before Dez started.` : null
}

/** What a chip of a row shows of one asset of its job. */
export interface JobChipTexts {
  asset: JobRowAsset
  /** `@a`, or the kind of an asset that the reply does not hold yet. */
  text: string
  tooltip: string
  /** `image`, `audio`, or `video`: the symbol of the chip. */
  kind: 'image' | 'audio' | 'video'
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
  /** How the call begins (`JobRow.label`); blank for none. */
  label: string
  state: 'running' | JobResultStatus
  /** A reply got the result: the row is quiet, and has no cancel. */
  read: boolean
  status: string
  statusTooltip: string
  /** Failed or timed out: the status has the error look. */
  error: boolean
  /** The time since the start of a job that runs, which the popup counts
   *  on, or the time that an ended job ran. */
  time: string
  timeTooltip: string
  assets: JobChipTexts[]
  /** Null for a row with no cancel (`read`). */
  cancel: { label: string, tooltip: string } | null
  /** Null for a job with no request to show (`JobRow.request`). */
  details: { label: string, tooltip: string } | null
}

const ENDED_STATUS_WORDS: Readonly<Record<JobResultStatus, string>> = {
  finished: 'Finished',
  failed: 'Failed',
  'timed out': 'Timed out',
}

const WAITING_TOOLTIP = 'The job ended. A reply of this tab gets its result: the reply that runs now, or the next one.'
const RUNNING_TOOLTIP = 'The job runs in the background. A reply of this tab gets its result when it ends.'
const READ_TOOLTIP = 'The job ended, and a reply of this tab got its result. The list keeps the job until the reply ends; after a stop, while a job is still open.'

/** The words of each kind of asset at the start of a chip tooltip, as in
 *  "An image that the job made". */
const KIND_WORDS = { image: 'An image', audio: 'An audio clip', video: 'A video clip' } as const

/** The chip of `asset`. An asset with an id is in the reply, as `@id`; one
 *  with none is not yet, so the chip names its kind. */
function chipTexts(asset: JobRowAsset): JobChipTexts {
  const kind = asset.kind === 'image' ? 'image' : asset.clip.kind
  if (asset.id !== null) {
    return { asset, kind, text: `@${asset.id}`, tooltip: `${KIND_WORDS[kind]} of the reply, @${asset.id}. Point to it to see it.` }
  }
  return { asset, kind, text: kind, tooltip: `${KIND_WORDS[kind]} that the job made. The reply does not hold it yet. Point to it to see it.` }
}

/** The row of `row` at the time `nowMs`, with the model names `names`. */
export function jobRowTexts(row: JobRow, nowMs: number, names: ModelDisplayNames): JobRowTexts {
  const facts = row.model ? modelFacts(row.model, names) : null
  const title = `Job ${row.number}`
  const running = row.status === 'running'
  let status = 'Running'
  let statusTooltip = RUNNING_TOOLTIP
  if (row.status !== 'running') {
    status = `${ENDED_STATUS_WORDS[row.status]} · ${row.read ? 'a reply got its result' : 'waits for a reply'}`
    statusTooltip = row.read ? READ_TOOLTIP : WAITING_TOOLTIP
  }
  return {
    id: row.id,
    title,
    tool: row.tool,
    model: facts && { name: facts.name, tooltip: modelFactLines(facts).join('\n') },
    label: row.label,
    state: row.status,
    read: row.read,
    status,
    statusTooltip,
    error: row.status === 'failed' || row.status === 'timed out',
    time: row.endedAt === null ? liveDuration(nowMs - row.startedAt) : shortDuration(row.endedAt - row.startedAt),
    timeTooltip: row.endedAt === null ? `Running for ${longLiveDuration(nowMs - row.startedAt)}` : `Ran for ${longDuration(row.endedAt - row.startedAt)}`,
    assets: row.assets.map(chipTexts),
    cancel: !row.read
      ? { label: `Cancel ${title.toLowerCase()}`, tooltip: `Cancel ${title.toLowerCase()}. ${running ? RUNNING_JOB_CANCEL_TEXT : ENDED_JOB_CANCEL_TEXT}` }
      : null,
    details: row.request
      ? { label: `Show the prompt and the parameters of ${title.toLowerCase()}`, tooltip: 'Show the prompt and the parameters' }
      : null,
  }
}

/** What the request dialog (`JobRequestDialog.vue`) shows of the request
 *  of a `model_invoke` job (`JobRow.request`). */
export interface JobRequestTexts {
  /** `Job 2 · model_invoke`. */
  title: string
  model: { name: string, tooltip: string } | null
  /** Null for a call with no prompt. */
  prompt: string | null
  /** In the order of the request: the name, and the value as text. */
  parameters: Array<{ name: string, value: string }>
  note: string
}

/** The request dialog of `row`, a row with a request, with the model names
 *  `names`. */
export function jobRequestTexts(row: JobRow & { request: NonNullable<JobRow['request']> }, names: ModelDisplayNames): JobRequestTexts {
  const facts = row.model ? modelFacts(row.model, names) : null
  const parameters = Object.entries(row.request.parameters).map(([name, value]) => ({ name, value: String(value) }))
  return {
    title: `Job ${row.number} · ${row.tool}`,
    model: facts && { name: facts.name, tooltip: modelFactLines(facts).join('\n') },
    prompt: row.request.prompt === '' ? null : row.request.prompt,
    parameters,
    note: parameters.length > 0
      ? 'The values of the call, over the values that you chose for the model. The model uses its own defaults for the other parameters.'
      : 'The request sent no parameter values: the model uses its own defaults.',
  }
}

/** The question of Cancel All, one paragraph (the confirm prompt keeps no
 *  line break). */
export const CANCEL_ALL_JOBS_QUESTION = `Cancel all the open jobs of this tab? ${RUNNING_JOB_CANCEL_TEXT} ${ENDED_JOB_CANCEL_TEXT}`
