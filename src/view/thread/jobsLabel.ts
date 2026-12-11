import type { ModelDisplayNames } from '../../model/providers/types'
import { ENDED_JOB_CANCEL_TEXT, hasJobResult, JOB_OUTCOMES, jobOutcome, RUNNING_JOB_CANCEL_TEXT, type EndedJobCounts, type EndedJobOutcome, type JobCommand, type JobRequest, type JobRow, type JobRowAsset, type JobStatus } from '../../model/tools/jobs'
import { countOf, countText } from '../../utils/countText'
import { liveDuration, longDuration, longLiveDuration, shortDuration } from '../../utils/durationText'
import { modelFactLines, modelFacts } from '../modelLabel'

/** One part of the text of the jobs tag, as in `2 failed`. Its kind is
 *  also its word. */
export interface JobsTagPart {
  kind: EndedJobOutcome | 'running'
  /** The count alone, as in `2`: the short form of the tag. */
  count: string
  text: string
}

/** One part of the progress wheel of the jobs tag: the ended jobs of one
 *  outcome. */
export interface JobsWheelSegment {
  outcome: EndedJobOutcome
  /** Where the part starts, from 0 to 1, clockwise from 12 o'clock: the
   *  sum of the parts before it. */
  start: number
  /** Its share of all the jobs of the batch, but at least
   *  `LEAST_WHEEL_PART`. The largest part of the wheel, which can be the
   *  running jobs, gets less than its share: it gives up the room that the
   *  small parts take (`wheelSegments`). */
  fraction: number
}

/** The least share of the wheel that a part fills: about 14°, which shows
 *  at the 10 px of the wheel. A part of 1 job of 40 jobs would be a line
 *  of less than 1 px. */
export const LEAST_WHEEL_PART = 0.04

/** The texts of the jobs tag of the bottom bar (`JobsButton.vue`), and the
 *  parts of its progress wheel. */
export interface JobsTagTexts {
  /** `3 running`, `2 done · 1 failed · 3 running`, or `5 done`: the parts
   *  joined. */
  text: string
  /** In the order done, failed, cancelled, running, with no part of 0
   *  jobs. */
  parts: JobsTagPart[]
  tooltip: string
  /** A job runs: the wheel is a ring, with a hole in its center. */
  running: boolean
  /** In the order done, failed, cancelled, with no part of 0 jobs; the
   *  rest of the wheel is the running jobs. */
  segments: JobsWheelSegment[]
}

// The parts of the ended jobs `ended`, as in `2 done`, in the order of the
// tag, with no part of 0 jobs.
function endedParts(ended: EndedJobCounts): JobsTagPart[] {
  return JOB_OUTCOMES.filter((outcome) => ended[outcome] > 0).map((outcome) => tagPart(outcome, ended[outcome]))
}

function tagPart(kind: JobsTagPart['kind'], jobs: number): JobsTagPart {
  const count = countText(jobs)
  return { kind, count, text: `${count} ${kind}` }
}

// The parts of the wheel for the ended jobs `ended` of `total` jobs. A part
// smaller than `LEAST_WHEEL_PART` gets that share; the largest part, which
// can be the running jobs (the rest of the wheel), gives up the room.
function wheelSegments(ended: EndedJobCounts, total: number): JobsWheelSegment[] {
  const shares = JOB_OUTCOMES.filter((outcome) => ended[outcome] > 0).map((outcome) => ({ outcome, fraction: ended[outcome] / total }))
  const raise = shares.reduce((sum, { fraction }) => sum + Math.max(0, LEAST_WHEEL_PART - fraction), 0)
  const runningShare = 1 - shares.reduce((sum, { fraction }) => sum + fraction, 0)
  // Null when the running jobs are the largest part.
  const largest = shares.reduce<typeof shares[number] | null>((most, share) => share.fraction > (most?.fraction ?? runningShare) ? share : most, null)
  let start = 0
  return shares.map((share) => {
    const fraction = share === largest ? share.fraction - raise : Math.max(share.fraction, LEAST_WHEEL_PART)
    const segment = { outcome: share.outcome, start, fraction }
    start += fraction
    return segment
  })
}

/** The jobs tag of a tab with the rows `rows` of its jobs popup, and the
 *  `earlier` ended jobs of an earlier start of Dez, which have no row
 *  (`JobRows`). Each ended job counts by its outcome (`jobOutcome`); a job
 *  is open while it runs, or while its result waits for a reply. */
export function jobsTagTexts(rows: readonly JobRow[], earlier: EndedJobCounts): JobsTagTexts {
  const ended: Record<EndedJobOutcome, number> = { ...earlier }
  let running = 0
  let waiting = 0
  for (const row of rows) {
    if (row.status === 'running') {
      running++
      continue
    }
    ended[jobOutcome(row.status)]++
    if (hasJobResult(row.status) && !row.read) waiting++
  }
  const total = JOB_OUTCOMES.reduce((sum, outcome) => sum + ended[outcome], running)
  const parts = [...endedParts(ended), ...(running > 0 ? [tagPart('running', running)] : [])]
  const others = endedParts({ ...ended, done: 0 }).map(({ text }) => `, ${text}`).join('')
  const openParts = [
    running > 0 && `${running} running`,
    waiting > 0 && `${waiting} waiting for a reply`,
  ].filter(Boolean)
  // A cancelled job has no result, and a cancel of the user can drop a
  // result that no reply got (`discard`, controller/jobs.ts).
  const noOpenJob = ended.cancelled > 0 ? 'No job is open.' : 'No job is open: a reply got each result.'
  const open = openParts.length > 0
    ? `Open jobs of this tab: ${openParts.join(', ')}.\nClick to see them, or to cancel them.`
    : `${noOpenJob}\nClick to see the jobs.`
  return {
    text: parts.map(({ text }) => text).join(' · '),
    parts,
    tooltip: `${countText(ended.done)} of ${countOf(total, 'job')} done${others}.\n${open}`,
    running: running > 0,
    segments: wheelSegments(ended, total),
  }
}

/** The line under the rows for the ended jobs of an earlier start of Dez,
 *  which have no row, with their outcomes unless all are done; null for
 *  none. */
export function earlierJobsText(earlier: EndedJobCounts): string | null {
  const total = JOB_OUTCOMES.reduce((sum, outcome) => sum + earlier[outcome], 0)
  if (total === 0) return null
  const ended = `${countOf(total, 'other job')} ended before Dez started`
  if (earlier.done === total) return `${ended}.`
  return `${ended}: ${endedParts(earlier).map(({ text }) => text).join(', ')}.`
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
  state: JobStatus
  /** A reply got the result: the row is quiet, and has no cancel. */
  read: boolean
  status: string
  statusTooltip: string
  /** The outcome of an ended job, which gives the status its look. */
  outcome: EndedJobOutcome | 'running'
  /** The time since the start of a job that runs, which the popup counts
   *  on, or the time that an ended job ran. */
  time: string
  timeTooltip: string
  assets: JobChipTexts[]
  /** Null for a row with no cancel: a read row, or a job that a cancel or
   *  a stop ended. */
  cancel: { label: string, tooltip: string } | null
  /** The details button: the request of a `model_invoke` job
   *  (`JobRow.request`), or the call of a job that runs code or a program
   *  (`JobRow.command`). Null for a job with neither. */
  details: { label: string, tooltip: string } | null
}

const ENDED_STATUS_WORDS: Readonly<Record<Exclude<JobStatus, 'running'>, string>> = {
  finished: 'Finished',
  failed: 'Failed',
  'timed out': 'Timed out',
  cancelled: 'Cancelled',
  stopped: 'Stopped',
}

const WAITING_TOOLTIP = 'The job ended. A reply of this tab gets its result: the reply that runs now, or the next one.'
const RUNNING_TOOLTIP = 'The job runs in the background. A reply of this tab gets its result when it ends.'
const READ_TOOLTIP = 'The job ended, and a reply of this tab got its result. The list keeps the job until the reply ends; after a stop, while a job is still open.'
// The status tooltips of the jobs that ended with no result.
const NO_RESULT_TOOLTIPS: Readonly<Record<'cancelled' | 'stopped', string>> = {
  cancelled: 'A cancel ended the job, or took its result. No reply gets a result of it.',
  stopped: 'Dez stopped the job, as the run of the code that started it ended. No reply gets a result of it.',
}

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

// The status of `row`, and its tooltip.
function rowStatus(row: JobRow): { status: string, statusTooltip: string } {
  if (row.status === 'running') return { status: 'Running', statusTooltip: RUNNING_TOOLTIP }
  if (!hasJobResult(row.status)) return { status: ENDED_STATUS_WORDS[row.status], statusTooltip: NO_RESULT_TOOLTIPS[row.status] }
  return {
    status: `${ENDED_STATUS_WORDS[row.status]} · ${row.read ? 'a reply got its result' : 'waits for a reply'}`,
    statusTooltip: row.read ? READ_TOOLTIP : WAITING_TOOLTIP,
  }
}

// The rank of `row` in the order of the popup: its outcome in the order of
// the parts of the jobs tag (`JOB_OUTCOMES`), and the running jobs last.
function popupRank(row: JobRow): number {
  return row.status === 'running' ? JOB_OUTCOMES.length : JOB_OUTCOMES.indexOf(jobOutcome(row.status))
}

/** The rows `rows` in the order of the jobs popup: the done jobs, then the
 *  failed, the cancelled, and the running ones, as the parts of the jobs
 *  tag; in each group by start, then by number. A new array: `rows` can
 *  be the array of the store. */
export function popupJobOrder(rows: readonly JobRow[]): JobRow[] {
  return [...rows].sort((a, b) => popupRank(a) - popupRank(b) || a.startedAt - b.startedAt || a.number - b.number)
}

// The details button of `row`, whose title is `title`. It names what the
// dialog shows (`jobDetailsTexts`): keep the two choices the same.
function detailsButton(row: JobRow, title: string): JobRowTexts['details'] {
  if (row.request) return { label: `Show the prompt and the parameters of ${title.toLowerCase()}`, tooltip: 'Show the prompt and the parameters' }
  if (row.command) return { label: `Show the ${row.command.kind} of ${title.toLowerCase()}`, tooltip: `Show the ${row.command.kind}` }
  return null
}

/** The row of `row` at the time `nowMs`, with the model names `names`. */
export function jobRowTexts(row: JobRow, nowMs: number, names: ModelDisplayNames): JobRowTexts {
  const facts = row.model ? modelFacts(row.model, names) : null
  const title = `Job ${row.number}`
  const running = row.status === 'running'
  const open = running || (hasJobResult(row.status) && !row.read)
  return {
    id: row.id,
    title,
    tool: row.tool,
    model: facts && { name: facts.name, tooltip: modelFactLines(facts).join('\n') },
    label: row.label,
    state: row.status,
    read: row.read,
    ...rowStatus(row),
    outcome: row.status === 'running' ? 'running' : jobOutcome(row.status),
    time: row.endedAt === null ? liveDuration(nowMs - row.startedAt) : shortDuration(row.endedAt - row.startedAt),
    timeTooltip: row.endedAt === null ? `Running for ${longLiveDuration(nowMs - row.startedAt)}` : `Ran for ${longDuration(row.endedAt - row.startedAt)}`,
    assets: row.assets.map(chipTexts),
    cancel: open
      ? { label: `Cancel ${title.toLowerCase()}`, tooltip: `Cancel ${title.toLowerCase()}. ${running ? RUNNING_JOB_CANCEL_TEXT : ENDED_JOB_CANCEL_TEXT}` }
      : null,
    details: detailsButton(row, title),
  }
}

/** What the details dialog (`JobDetailsDialog.vue`) shows of the request
 *  of a `model_invoke` job (`JobRow.request`). */
export interface JobRequestTexts {
  kind: 'request'
  /** `Job 2 · model_invoke`. */
  title: string
  model: { name: string, tooltip: string } | null
  /** Null for a call with no prompt. */
  prompt: string | null
  /** In the order of the request: the name, and the value as text. */
  parameters: Array<{ name: string, value: string }>
  note: string
}

// The details dialog of `row`, a `model_invoke` job with the request
// `request`, with the model names `names`.
function jobRequestTexts(row: JobRow, request: JobRequest, names: ModelDisplayNames): JobRequestTexts {
  const facts = row.model ? modelFacts(row.model, names) : null
  const parameters = Object.entries(request.parameters).map(([name, value]) => ({ name, value: String(value) }))
  return {
    kind: 'request',
    title: `Job ${row.number} · ${row.tool}`,
    model: facts && { name: facts.name, tooltip: modelFactLines(facts).join('\n') },
    prompt: request.prompt === '' ? null : request.prompt,
    parameters,
    note: parameters.length > 0
      ? 'The values of the call, over the values that you chose for the model. The model uses its own defaults for the other parameters.'
      : 'The request sent no parameter values: the model uses its own defaults.',
  }
}

/** What the details dialog (`JobDetailsDialog.vue`) shows of the call of a
 *  job that runs code or a program (`JobRow.command`). */
export interface JobCommandTexts {
  kind: 'command'
  /** `Job 2 · js_eval`. */
  title: string
  /** `Code`, `Command line`, or `Arguments`. */
  heading: string
  /** The whole text of the call. */
  text: string
  /** Whether the lines wrap: only one long command line does; code and
   *  JSON keep their lines, and scroll sideways. */
  wrap: boolean
  note: string
}

/** The texts of the details dialog: of a request, or of a call. */
export type JobDetailsTexts = JobRequestTexts | JobCommandTexts

const COMMAND_NOTES: Readonly<Record<JobCommand['kind'], string>> = {
  code: 'The code of the call, as the model wrote it.',
  'command line': 'The command line of the call, as the model wrote it. ffmpeg got a copy of each input in place of its @ name or its /work path.',
  arguments: 'The arguments of the call, as the model wrote them.',
}

// The details dialog of `row`, a job that runs code or a program with the
// call `command`.
function jobCommandTexts(row: JobRow, { kind, text }: JobCommand): JobCommandTexts {
  return {
    kind: 'command',
    title: `Job ${row.number} · ${row.tool}`,
    heading: kind.charAt(0).toUpperCase() + kind.slice(1),
    text,
    wrap: kind === 'command line',
    note: COMMAND_NOTES[kind],
  }
}

/** The details dialog of `row`, with the model names `names`: its request,
 *  else its call; null for a job with neither, whose row has no details
 *  button (`detailsButton`). */
export function jobDetailsTexts(row: JobRow, names: ModelDisplayNames): JobDetailsTexts | null {
  if (row.request) return jobRequestTexts(row, row.request, names)
  if (row.command) return jobCommandTexts(row, row.command)
  return null
}

/** The question of Cancel All, one paragraph (the confirm prompt keeps no
 *  line break). */
export const CANCEL_ALL_JOBS_QUESTION = `Cancel all the open jobs of this tab? ${RUNNING_JOB_CANCEL_TEXT} ${ENDED_JOB_CANCEL_TEXT}`
