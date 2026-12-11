import { Facet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { TIMED_CALL_MIN_MS } from '../../model/chat/duration'
import type { CallTime, LiveTimes } from '../../model/streams/types'
import type { AwaitedJob, JobTimes } from '../../model/tools/jobs'
import { liveDuration, longDuration, longDurationMs, longLiveDuration, shortDuration } from '../../utils/durationText'
import { streamingSectionField } from '../thread/modelChip'

// The live parts of a reply that runs: the reply time on its agent pill
// (`pillDuration.ts`), and on the chip of each tool call that runs its time
// and, for a `jobs_wait` call, the jobs that it waits on (`toolCalls.ts`).
// They are in no doc text and in no state field: the stream store holds
// them (`dez.model/streams/liveTimes`), and one ticker of the view changes
// the drawn text in place. A widget whose `eq` held a live part would make
// CodeMirror draw a new pill or chip each second, which restarts the busy
// animations and takes the focus (read `pillThinkingUpdater`,
// cmEditor.ts). So the `toDOM` of a pill or a chip reads the source at its
// draw, and the ticker keeps the drawn ones up to date.
//
// The jobs of the conversation also count on the chips of the calls that
// started them, also after the reply ended (a reply that the user stopped
// hands its jobs to the next one). Their start and end stamps are in a
// state field (`jobRunsField`): stamps are fixed values, not live times,
// and change only when a job starts or ends. The ticker counts from them.

/** A time that a pill or a chip shows. `live`: it still counts. */
export interface ShownTime {
  ms: number
  live: boolean
}

export type LiveTimesSource = () => LiveTimes | null

/** Draws the live times of one kind of widget in `view`, at `now`, from
 *  `times` (null when no reply runs: a drawn live time goes), and from the
 *  job runs of its state (`readJobRuns`). */
export type LiveTimeRenderer = (view: EditorView, times: LiveTimes | null, now: number) => void

const NO_LIVE_TIMES: LiveTimesSource = () => null

/** Where the live times of a state come from: ThreadEditor gives the read
 *  of the tab that the state shows. A state with none shows no live
 *  time. */
export const liveTimesSource = Facet.define<LiveTimesSource, LiveTimesSource>({
  combine: (sources) => sources[0] ?? NO_LIVE_TIMES,
})

/** The renderers that the ticker runs, one for each kind of widget. */
export const liveTimeRenderers = Facet.define<LiveTimeRenderer>()

export function readLiveTimes(state: EditorState): LiveTimes | null {
  return state.facet(liveTimesSource)()
}

// The time `ms` that a pill or a chip shows, or null under a second
// (`TIMED_CALL_MIN_MS`), as a block keeps the time of a call (`duration-ms`)
// only from one second on. `live`: the time still counts.
export function shownTime(ms: number, live: boolean): ShownTime | null {
  return ms >= TIMED_CALL_MIN_MS ? { ms, live } : null
}

/** The times of the jobs of a conversation, by job id
 *  (`dez.model/jobTimes/get`). */
export type JobRuns = ReadonlyMap<string, JobTimes>

const NO_JOB_RUNS: JobRuns = new Map()

function sameJobRuns(a: JobRuns, b: JobRuns): boolean {
  if (a.size !== b.size) return false
  for (const [id, run] of a) {
    const other = b.get(id)
    if (!other || other.startedAt !== run.startedAt || other.endedAt !== run.endedAt || other.status !== run.status) return false
  }
  return true
}

/** Gives the state the runs of the jobs of its conversation now. */
export const setJobRunsEffect = StateEffect.define<JobRuns>()

/** The runs of the jobs of the conversation of the state. ThreadEditor
 *  seeds it, and sets it at each change of the times of the jobs. An
 *  effect that changes no run keeps the old value, so the ticker does not
 *  wake for it. */
export const jobRunsField = StateField.define<JobRuns>({
  create: () => NO_JOB_RUNS,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setJobRunsEffect) && !sameJobRuns(value, effect.value)) value = effect.value
    }
    return value
  },
})

/** The job runs of `state`; none for a state without `jobRunsField`. */
export function readJobRuns(state: EditorState): JobRuns {
  return state.field(jobRunsField, false) ?? NO_JOB_RUNS
}

/** The time from `startedAt` to `endedAt` of an ended job, as the words of
 *  the part of its result round it (`jobPart` writes `longDuration`, and
 *  `jobsWaitResults` reads the words back). So a chip shows the same time
 *  before and after the result comes into the doc. */
export function endedJobMs(startedAt: number, endedAt: number): number {
  const ms = endedAt - startedAt
  return longDurationMs(longDuration(ms)) ?? ms
}

/** The time of the job `run` at `now`: it counts while the job runs, and
 *  is the time that it ran after (`endedJobMs`). Null under a second, as
 *  for a call. */
export function jobRunTime(run: JobTimes, now: number): ShownTime | null {
  return run.endedAt === null ? shownTime(now - run.startedAt, true) : shownTime(endedJobMs(run.startedAt, run.endedAt), false)
}

// The starts of the jobs of `runs` that run.
function runningJobStarts(runs: JobRuns): number[] {
  return [...runs.values()].flatMap((run) => (run.endedAt === null ? [run.startedAt] : []))
}

/** The live time of the reply that streams into section `sectionId`, at
 *  `now`; null for a section that no reply streams into, and before the
 *  reply ran a second. */
export function replyTime(times: LiveTimes | null, sectionId: string, now: number): ShownTime | null {
  return times?.sectionId === sectionId ? shownTime(now - times.startedAt, true) : null
}

// The times of the call `callId` of the reply that streams into section
// `sectionId`, while the call runs. A call id comes from the provider, so it
// can be a key of the prototype (`Object.hasOwn`).
function runningCall(times: LiveTimes | null, sectionId: string | null, callId: string): CallTime | null {
  if (times?.sectionId !== sectionId || !Object.hasOwn(times.calls, callId)) return null
  const call = times.calls[callId]
  return call.endedAt === null ? call : null
}

/** The live time of the call `callId` of the reply that streams into
 *  section `sectionId`, at `now`, while the call runs. Null for a call
 *  that did not start or that ended (its final block keeps its time), for
 *  another section, and for the first second of a call. Call ids are unique
 *  only in one section. */
export function callTime(times: LiveTimes | null, sectionId: string | null, callId: string, now: number): ShownTime | null {
  const call = runningCall(times, sectionId, callId)
  return call ? shownTime(now - call.startedAt, true) : null
}

const NO_JOBS: readonly AwaitedJob[] = []

/** The jobs that the call `callId` of the reply that streams into section
 *  `sectionId` waits on now, while it runs: a `jobs_wait` call that sleeps
 *  (`CallTime.awaited`). None for any other call, for a call that ended,
 *  and for another section. */
export function awaitedJobs(times: LiveTimes | null, sectionId: string | null, callId: string): readonly AwaitedJob[] {
  return runningCall(times, sectionId, callId)?.awaited ?? NO_JOBS
}

/** Where a call of a running group is, when its chip must not look busy:
 *  `waiting` (it did not start, and another call of the reply runs). Null
 *  for the call that runs, and while the times do not tell (before the
 *  first call of a group starts). A call that ended has its final block,
 *  so no running chip is of an ended call. */
export type CallPhase = 'waiting'

export function callPhase(times: LiveTimes | null, sectionId: string | null, callId: string): CallPhase | null {
  if (times?.sectionId !== sectionId || Object.hasOwn(times.calls, callId)) return null
  return Object.values(times.calls).some(({ endedAt }) => endedAt === null) ? 'waiting' : null
}

export function timeText({ ms, live }: ShownTime): string {
  return live ? liveDuration(ms) : shortDuration(ms)
}

export function timeWords({ ms, live }: ShownTime): string {
  return live ? longLiveDuration(ms) : longDuration(ms)
}

/** Shows `time` in the time part `part`, whose class is `baseClass`, with
 *  the `--live` modifier while it counts, and `description` as its
 *  tooltip. It writes only what changed, as the ticker calls it each
 *  second. */
export function drawTime(part: HTMLElement, baseClass: string, time: ShownTime, description: string): void {
  const className = time.live ? `${baseClass} ${baseClass}--live` : baseClass
  if (part.className !== className) part.className = className
  const text = timeText(time)
  if (part.textContent !== text) part.textContent = text
  if (part.title !== description) part.title = description
}

const SECOND_MS = 1000
/** The longest sleep of the ticker while a reply runs. A call that starts
 *  changes no doc text when its block is drawn already (the second call of
 *  a group), and nor does a change of the jobs that a wait waits on, so the
 *  ticker learns of them at its next read. A job that starts or ends sets
 *  `jobRunsField`, which wakes the ticker. */
const MAX_TICK_MS = 250

/** The time until the next whole second of a time that counts: of the
 *  reply and its calls in `times` (null while no reply runs), at most
 *  `MAX_TICK_MS`, or of a job of `jobStarts`, the starts of the jobs that
 *  run. Null while nothing counts. */
export function nextTickDelay(times: LiveTimes | null, jobStarts: readonly number[], now: number): number | null {
  const callStarts = times ? [times.startedAt, ...Object.values(times.calls).filter((time) => time.endedAt === null).map((time) => time.startedAt)] : []
  const starts = [...callStarts, ...jobStarts]
  if (starts.length === 0) return null
  const untilChange = Math.min(...starts.map((start) => SECOND_MS - ((now - start) % SECOND_MS)))
  return Math.min(Math.max(untilChange, 1), times ? MAX_TICK_MS : SECOND_MS)
}

// One ticker for each view. It runs while a section of its state streams,
// or a job of `jobRunsField` runs: each tick reads the source once and
// runs every renderer, then sleeps to the next whole second of a time (the
// text of a live time changes there), or `MAX_TICK_MS` while a reply runs.
// A tick that finds nothing that counts runs the renderers once more, so
// no live time stays, and sleeps until the streaming section or the job
// runs change. A time part is one line of text in a line box that it does
// not grow (`dezTheme`), so a tick moves no line height.
class LiveTimeTicker {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly view: EditorView) {
    const runs = readJobRuns(view.state)
    if (this.streamingSection(view.state) !== null || runningJobStarts(runs).length > 0) this.tick()
  }

  update({ startState, state }: ViewUpdate): void {
    if (this.streamingSection(startState) !== this.streamingSection(state) || readJobRuns(startState) !== readJobRuns(state)) this.tick()
  }

  destroy(): void {
    this.stop()
  }

  private streamingSection(state: EditorState): string | null {
    return state.field(streamingSectionField, false) ?? null
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private tick(): void {
    this.stop()
    const { state } = this.view
    const times = this.streamingSection(state) === null ? null : readLiveTimes(state)
    const now = Date.now()
    for (const render of state.facet(liveTimeRenderers)) render(this.view, times, now)
    const delay = nextTickDelay(times, runningJobStarts(readJobRuns(state)), now)
    if (delay !== null) this.timer = setTimeout(() => this.tick(), delay)
  }
}

const liveTimeTicker = ViewPlugin.fromClass(LiveTimeTicker)

/** The live times of one kind of widget: `render` runs at each tick of
 *  the view's one ticker. */
export function liveTimes(render: LiveTimeRenderer): Extension {
  return [liveTimeRenderers.of(render), liveTimeTicker]
}
