import sbp from '@sbp/sbp'
import { tempMediaFile } from '../model/chat/mediaFiles'
import { isSavedMediaPath, type MediaTagData } from '../model/chat/mediaTags'
import type { StoredJob, StoredProviderJob } from '../model/persistence/types'
import type { ModelRef } from '../model/chat/types'
import type { GeneratedClip } from '../model/providers/types'
import { hasJobResult, JOB_LIMIT_TEXT, JOB_LOST_AT_QUIT_TEXT, jobOutcome, jobTimedOutText, MAX_OPEN_JOBS, newJobId, NO_ENDED_JOBS, type AwaitedJob, type EndedJobCounts, type EndedJobOutcome, type JobCall, type JobCommand, type JobInfo, type JobRequest, type JobResultStatus, type JobRow, type JobRowAsset, type JobRows, type JobStatus, type WrittenJobAsset } from '../model/tools/jobs'
import { unexpectedToolErrorText } from '../model/tools/registry'
import { ToolError } from '../model/tools/types'
import type { ToolRunContext } from './tools'

// The jobs of a tab: the slow work of the tool calls of its replies, which
// runs in the background while a reply goes on (the rules and the texts for
// the model are in model/tools/jobs.ts). A runner starts a job with
// `context.jobs.start` and returns `jobStartedText` at once; a `js_eval`
// call waits a short time for its job (`startWithWait`), and returns its
// result when it ends within the wait, else its id. The `jobs_wait` runner,
// or the end of the reply, takes the other results. This module registers
// no selector: the reply that runs owns the `TabJobs` of its tab
// (`ReplyRuntime.jobs`), and the tab holds it between two replies
// (controller/stream.ts). A runner gets it in its `ToolRunContext`.

/** An image or a clip that the work of a reply made (a job, a tool call,
 *  a media round) before a text of the reply names it: a stored image
 *  file, or a clip as its tag holds it (a saved file, a temp copy, or a
 *  provider URL). `jobId` is the provider's id of the job that made the
 *  clip, when the provider made it as one: the clip's tag keeps it.
 *
 *  An asset that a tool call of the code of a script run made
 *  (controller/toolBridge.ts) has its own marks, as the job of the run
 *  has other ones (`writeJobAssets`): `tool`, the tool that made it;
 *  `model`, the model that made it; `madeBy`, the id of the job that made
 *  it for its call; `hidden`, the id of the job whose call made it as a
 *  part of its work; and `handle`, the name that the code knows it by
 *  (`&1`). */
export type MadeAsset = (
  | { kind: 'image', path: string }
  | { kind: 'clip', clip: Omit<MediaTagData, 'id' | 'other'>, jobId?: string }
) & { tool?: string, model?: ModelRef, madeBy?: string, hidden?: string, handle?: string }

/** A clip that a provider made (a clip of a media request, or the audio
 *  of a chat answer) as a made asset. */
export function generatedClipAsset(clip: GeneratedClip): MadeAsset {
  return {
    kind: 'clip',
    clip: { kind: clip.kind, type: clip.mediaType, src: clip.src, url: clip.url, expires: clip.expires, fetchUrl: clip.fetchUrl, fetchExpires: clip.fetchExpires },
    ...(clip.jobId !== null && { jobId: clip.jobId }),
  }
}

/** What the work of a job gave. */
export interface JobOutcome {
  /** The result for the model that reads it; blank for none. It goes to
   *  the chat provider, so it holds no local path. */
  text: string
  /** The work failed, and `text` tells why. */
  isError: boolean
  assets: MadeAsset[]
}

/** The work of a job. `signal` aborts when the job ends before its work
 *  (Dez stopped it, a model cancelled it, or its time limit passed): the
 *  work must then end its requests. `report` keeps a state text for
 *  `jobs_list` and `job_inspect`, such as the phase of the work and a
 *  provider's job id; it goes to the chat provider too, and the result of
 *  a job that timed out ends with it. A report with `queued` tells that
 *  the work waits for its turn at a provider (mediaTurns.ts): the job is
 *  `queued` in `jobs_list` (`JobInfo.queued`), and its time limit stops
 *  until the next report, which has no `queued`. A report with
 *  `providerJob` tells the job of a provider that the work waits for: the
 *  record of the open jobs holds it (`TabJobs`, `onChange`), so that the
 *  next start of Dez can ask the provider for it again (`restore`).
 *  `reportCost` keeps the price in USD of the paid request of the work
 *  (`JobInfo.cost`; null: no price is known), for the spend line of
 *  `jobs_list`: a work that sends a paid request calls it when the request
 *  goes, and again when its price is final. A work that sends none never
 *  calls it.
 *
 *  The work makes its files, but writes nothing into the reply: a job can
 *  end while the model writes text, and the asset of a tool goes after the
 *  blocks of a group. The reader of the result writes them
 *  (`writeJobAssets`). A work that keeps a file while it goes on (an image
 *  of an answer whose stream goes on) tells it at once with `keepAsset`:
 *  until its result names the file, only that list keeps it from Delete
 *  Unreferenced Files (`madeAssetSources`). The result still holds the
 *  asset. A work whose files come right before its end needs no call: the
 *  cleanup keeps a file younger than `UNUSED_FILE_MIN_AGE_MS`. A work that
 *  throws fails its job, as a runner that throws fails its call: a
 *  `ToolError` gives its text as the result.
 *
 *  `jobs` are the jobs of the work's own tool calls (the code of a script
 *  run): a job that it starts is a job of this job (`TabJobs.scoped`). */
export type JobWork = (
  signal: AbortSignal,
  report: JobReport,
  reportCost: (usd: number | null) => void,
  keepAsset: (asset: MadeAsset) => void,
  jobs: ToolJobs,
) => Promise<JobOutcome>

/** The `report` of a `JobWork`. */
export type JobReport = (state: string, options?: { queued?: boolean, providerJob?: StoredProviderJob }) => void

/** The options of a job start (`ToolJobs.start`). `timedOutText` gives
 *  the result of the job when its time limit passes, from the limit and
 *  the last state of its work (`JobReport`); the default is
 *  `jobTimedOutText`. `request`: what the call of a `model_invoke` job
 *  asks of its model, and `command`: the whole call of a job that runs
 *  code or a program; the row of the job shows each one (`JobRow`). */
export interface JobOptions {
  timeoutMs: number
  hidesAssets?: boolean
  model?: ModelRef
  label?: string
  inputs?: readonly string[]
  request?: JobRequest
  command?: JobCommand
  signal?: AbortSignal
  timedOutText?: (timeoutMs: number, state: string) => string
}

/** What `ToolJobs.startWithWait` gives: the result of a job that ended
 *  within the wait (null for a job that a stop of the tab ended with no
 *  result), or the id and the number of a job that still runs, which is
 *  from then on a job of the view. */
export type WaitedJob =
  | { ended: Omit<EndedJob, 'call'> | null }
  | { started: { id: string, number: number } }

/** The options of a wait for the results of jobs (`TabJobs.wait`).
 *  `onWaiting` gets the jobs that the wait waits on, each time before it
 *  sleeps (for the chip of a `jobs_wait` call). `write` puts the assets of
 *  each job whose result the wait gives into the reply when that job ends,
 *  also while the wait still waits for other jobs; only the wait of the
 *  model uses it (`TabJobs.wait`). */
export interface JobWaitOptions {
  all?: boolean
  ids?: readonly string[]
  onWaiting?: (jobs: AwaitedJob[]) => void
  write?: JobAssetWriter
}

/** What a writer of the assets of an ended job reads of the job. */
export type JobAssets = Pick<EndedJob, 'id' | 'tool' | 'assets' | 'hidesAssets' | 'model' | 'earlierReply'>

/** Puts the assets of an ended job into the reply (`writeJobAssets`, with
 *  the writers of the reply), and gives what it wrote, in the tick of the
 *  call. Null: the reply takes no asset now (its section is gone); nothing
 *  is written and no file is deleted, so a later reader can still write
 *  them. */
export type JobAssetWriter = (job: JobAssets) => WrittenJobAsset[] | null

/** The jobs that the caller of a tool sees (`ToolRunContext.jobs`): a
 *  call of the model sees the jobs of its tab (`TabJobs`), and a call of
 *  the code of a script run sees only the jobs that the calls of that run
 *  started (`TabJobs.scoped`). Each member is as in `TabJobs`, for the
 *  jobs of that view. */
export interface ToolJobs {
  start(tool: string, work: JobWork, options: JobOptions): { id: string, number: number }
  startWithWait(tool: string, work: JobWork, options: JobOptions, waitMs: number, write?: JobAssetWriter): Promise<WaitedJob>
  readonly running: number
  readonly ready: number
  wait(signal: AbortSignal, options?: JobWaitOptions): Promise<EndedJob[]>
  list(): JobInfo[]
  cancel(ids: readonly string[]): string[]
  takeUserCancels(ids?: readonly string[]): string[]
}

/** A job that ended with a result, as its reader gets it. */
export interface EndedJob {
  id: string
  /** The tool whose call started the job. */
  tool: string
  status: JobResultStatus
  /** How long the job ran, from its start to its end (ms), also while its
   *  work waited for its turn at a provider. */
  durationMs: number
  text: string
  assets: MadeAsset[]
  /** The call made the assets as a part of its work: they go into the
   *  reply as hidden assets of this job (`writeJobAssets`). */
  hidesAssets: boolean
  /** The model that the work called (`model_invoke`), which made the
   *  assets: they go into the reply with its model mark
   *  (`writeJobAssets`). Absent for a job whose work calls no model. */
  model?: ModelRef
  /** Which call started the job, for the reader of the result. */
  call: JobCall
  /** What a wait of the model put into the reply of the assets when the
   *  job ended (`JobWaitOptions.write`, `TabJobs.settle`): the reader
   *  names these, and writes nothing again. Absent when no wait wrote them
   *  (the wait of the code of a script run writes none, and a writer that
   *  took none gave null): the reader then writes them itself
   *  (`writeJobAssets`). */
  written?: WrittenJobAsset[]
  /** An earlier reply than the one that reads the result started the job:
   *  a reply that the user cut, or a reply of an earlier start of Dez
   *  (`Job.startedIn`). Its assets get the mark of an earlier reply
   *  (`writeJobAssets`), and its part of a `jobs_wait` result tells it
   *  (`JobResult.earlierReply`, tools/jobs.ts). The code of a script run
   *  reads only the jobs of its run, which belong to the reply of that run,
   *  so it never gets the mark. */
  earlierReply?: true
}

interface Job extends Omit<EndedJob, 'status' | 'assets' | 'call' | 'durationMs' | 'written' | 'earlierReply'> {
  status: JobStatus
  // While the job runs, the files that its work kept so far (`keepAsset`);
  // from its end, the assets of its result.
  assets: MadeAsset[]
  // The last text that the work reported.
  state: string
  // The last price that the work reported (`JobInfo.cost`).
  cost?: number | null
  startedAt: number
  endedAt: number | null
  // A reader took the result.
  delivered: boolean
  // A cancel of the user ended the job, or took its result (`cancelOpen`),
  // and no `jobs_wait` call told it yet (`takeUserCancels`).
  userCancelUntold: boolean
  // Its own controller, not the signal of the tool round that started the
  // job: the job outlives that round.
  abort: AbortController
  timer: ReturnType<typeof setTimeout> | undefined
  // The time limit of the job (`JobOptions.timeoutMs`), and what is left
  // of it when its timer started. The timer runs only while the job is not
  // queued: the limit is the time that the job runs.
  timeoutMs: number
  limitLeftMs: number
  timerStartedAt: number
  // The result of the job when its time limit passes
  // (`JobOptions.timedOutText`).
  timedOutText: (timeoutMs: number, state: string) => string
  // The work waits for its turn at a provider (`JobWork`).
  queued: boolean
  // The ids of the assets that its call names as inputs (`JobInfo.inputs`).
  inputs: readonly string[]
  // The id of the job of the script run (a `js_eval` call or a script app)
  // whose code started this job with a tool call (`scoped`); null for a job
  // of the model.
  scope: string | null
  // The number of the job (`JobCall.number`): 1 for the first job that got
  // one. A job gets it at its start, except a job whose call waits for it
  // (`startWithWait`): that one has none during the wait, and is in no
  // view, so no reader sees it. It gets its number only when the wait ends
  // while it runs.
  number: number | null
  // The label of its call (`JobCall.label`).
  label: string
  // The request of a `model_invoke` job (`JobOptions.request`).
  request?: JobRequest
  // The whole call of a job that runs code or a program
  // (`JobOptions.command`).
  command?: JobCommand
  // The job of a provider that the work waits for (`JobReport`).
  providerJob?: StoredProviderJob
  // What a wait of the model put into the reply of its assets
  // (`EndedJob.written`); null until a writer took them. A text names these
  // files, so no discard of an unread result deletes them (`stopAll`,
  // `discard`). A job with an asset in the reply (`inReply`) is no open job
  // for the user: it leaves the record (`changed`), and no cancel of the
  // user takes its result (`discard`), which the wait gives at its end.
  written: WrittenJobAsset[] | null
  // The agent section of the reply that held the jobs at the start of the
  // job (`take`); for a job of the code of a script run, that of its run,
  // as another reply can hold the jobs by then. Null when no reply held
  // them: a job of an earlier start of Dez (`restore` runs before any
  // `take`), which an earlier reply started. A reader of another reply
  // gets the job with `EndedJob.earlierReply` (`TabJobs.fromEarlierReply`).
  startedIn: string | null
}

// A job that has its number, so the views can hold it (`Job.number`).
type NumberedJob = Job & { number: number }

function isNumbered(job: Job): job is NumberedJob {
  return job.number !== null
}

// A wait put an asset of `job` into the reply (`Job.written`): a text names
// it. A job whose writer took no asset (`written` with no id: a job with no
// asset, or a reply that took none) is not in the reply.
function inReply(job: Job): boolean {
  return job.written?.some(({ id }) => id !== null) === true
}

// How long `job` ran (`EndedJob.durationMs`): to its end, or to `now` while
// it runs.
function jobTimeMs(job: Job, now?: number): number {
  return (job.endedAt ?? now ?? Date.now()) - job.startedAt
}

// The result of `job`, which ended with `status`, as its reader gets it;
// `earlierReply`: an earlier reply than the reader's started the job.
function resultOf(job: Job, status: JobResultStatus, earlierReply: boolean): Omit<EndedJob, 'call'> {
  return { id: job.id, tool: job.tool, status, durationMs: jobTimeMs(job), text: job.text, assets: job.assets, hidesAssets: job.hidesAssets, ...(job.model && { model: job.model }), ...(job.written !== null && { written: job.written }), ...(earlierReply && { earlierReply: true }) }
}

// The start of the job of `record` when `TabJobs.restore` makes it again, so
// that its time counts from its first start: its provider ran it while Dez
// was closed. A job that had ended before the quit counts only the time that
// it ran then, and the new poll of its provider. Undefined for a record of
// an older Dez, which has no start: the job then counts from its restore.
function restoredStart({ startedAt, endedAt }: StoredJob): number | undefined {
  if (startedAt === undefined || endedAt === undefined) return startedAt
  return Date.now() - (endedAt - startedAt)
}

// The source of a made asset: the path of a stored image, or the `src` of
// a clip (a saved file, a temp copy, or a provider URL); null for a clip
// with no source.
function madeAssetSource(asset: MadeAsset): string | null {
  return asset.kind === 'image' ? asset.path : asset.clip.src
}

/** Deletes the files of made assets that no text of a reply will name:
 *  the results of a job that nobody read before its reply stopped, what a
 *  work still gave after its job ended, and the output of a tool call or a
 *  media round whose reply took it no more. A clip at a provider URL has
 *  no file. A failure is only logged: Settings › General › Delete
 *  Unreferenced Files finds a file that stays. */
export async function discardMadeAssets(assets: readonly MadeAsset[]): Promise<void> {
  for (const asset of assets) {
    const path = madeAssetSource(asset)
    if (path === null) continue
    try {
      if (asset.kind === 'image') {
        await sbp('dez.controller/images/delete', path)
      } else if (isSavedMediaPath(path)) {
        await sbp('dez.controller/media/delete', path)
      } else {
        const file = tempMediaFile(path, await sbp('dez.native/getAppDir', 'cache') as string)
        if (file !== null) await sbp('dez.native/deleteAppFile', file, 'cache')
      }
    } catch (error) {
      console.error('Failed to delete a made file that no text names:', error)
    }
  }
}

/** Puts made assets into the reply with `writers`, each with the options
 *  that `options` gives it, and tells the new id of each. All the writes
 *  are in the tick of the call, so a caller can keep what it wrote before
 *  any other reader of the same assets runs (`Job.written`). An asset that
 *  the reply takes no more (its writer gives null) has no id, and its file
 *  is deleted after the call (`discardMadeAssets` logs its own errors). */
export function writeMadeAssets(
  assets: readonly MadeAsset[],
  writers: Pick<ToolRunContext, 'writeImage' | 'writeClip'>,
  options: (asset: MadeAsset) => { tool?: string, model?: ModelRef, madeBy?: string, hidden?: string, earlierReply?: true } = () => ({}),
): WrittenJobAsset[] {
  const written: WrittenJobAsset[] = []
  const lost: MadeAsset[] = []
  for (const asset of assets) {
    const id = asset.kind === 'image'
      ? writers.writeImage(asset.path, options(asset))
      : writers.writeClip(asset.clip, { ...options(asset), ...(asset.jobId !== undefined && { jobId: asset.jobId }) })
    if (id === null) lost.push(asset)
    written.push({ kind: asset.kind === 'image' ? 'image' : asset.clip.kind, id, ...(asset.handle !== undefined && { handle: asset.handle }) })
  }
  void discardMadeAssets(lost)
  return written
}

/** Puts the assets of an ended job into the reply (`writeMadeAssets`),
 *  under the name of the job's tool, with the job's id (`madeBy`), and
 *  with the model that made them when the job has one. The assets of a
 *  job that hides them get the job's id as their hidden marker too, and
 *  the assets of a job of an earlier reply get its mark
 *  (`EndedJob.earlierReply`).
 *
 *  An asset with marks of its own (`MadeAsset`: a tool call of the code of
 *  the job made it) keeps its tool and its model, is hidden when its call
 *  made it as a part of its work, and its line names its handle. */
export function writeJobAssets(job: JobAssets, writers: Pick<ToolRunContext, 'writeImage' | 'writeClip'>): WrittenJobAsset[] {
  return writeMadeAssets(job.assets, writers, (asset) => {
    const model = asset.model ?? job.model
    return {
      tool: asset.tool ?? job.tool,
      madeBy: job.id,
      ...(model && { model }),
      ...((job.hidesAssets || asset.hidden !== undefined) && { hidden: job.id }),
      ...(job.earlierReply && { earlierReply: true }),
    }
  })
}

// Which jobs a caller sees (`ToolJobs`): true for a job of the view.
type JobView = (job: Job) => boolean

// Every job of the tab, for the work of the reply itself (its end, a
// compaction, the cleanup of the files). It also holds a job whose call
// waits for it: it counts as open, but no list holds it (`Job.number`).
const ALL_JOBS: JobView = () => true

/** The jobs of a tab. A stop of the user cuts the reply that runs, but
 *  not its jobs: the reply hands them on (`release`), and the next chat
 *  reply of the tab takes them (`take`), with their ids, their numbers,
 *  the results that wait, and the cost callback. So the
 *  model of the next reply can wait for them, or cancel the ones that it
 *  no longer needs (`cancel`). A reply that ends on its own waits for its
 *  jobs, then ends them (`stopAll`); a close of the tab ends them too.
 *  Only one reply reads the jobs at a time: the one that holds the lease
 *  of `take`.
 *
 *  A job that a tool call of the code of a script run started is a job
 *  of the job of that run (`scoped`). While the run goes on, only its code
 *  sees the job, so the model takes no result that the code waits for,
 *  and the code takes no result of the model. When the run ends, the
 *  model sees the jobs that are still open, as jobs of its own. The
 *  members of this class with no other note are for the model: they see
 *  only the jobs of the model (`modelView`).
 *
 *  A call can wait for its job a short time (`startWithWait`): a job that
 *  ends within that wait was never a job of the model, and gives its
 *  result only to its call.
 *
 *  A wait of the model, and the wait at the end of a reply, put the assets
 *  of a job into the reply when the job ends, also while they still wait
 *  for other jobs (`wait`, `settle`); the job keeps what they wrote, so
 *  each asset goes into the reply once. Two cases that this accepts:
 *  - A stop after such a write leaves the asset in the cut reply, after
 *    the group of the stopped `jobs_wait` call, whose result does not name
 *    it: the next request sends its text as text of the model
 *    (`roundRequestText`), and the result of the job in the next reply
 *    names it again. The model reads of the asset twice.
 *  - The record of the open jobs (`changed`) leaves out a job from the
 *    write of its assets, but its result goes into the reply only at the
 *    end of the wait. The app state keeps the record of before the write
 *    until the conversation file holds the assets (`onChange`): a quit
 *    before that save makes the job again (`restore`), and a quit after it
 *    keeps the assets in the reply, but loses the result. */
export class TabJobs implements ToolJobs {
  // In the order of the starts.
  private readonly jobs = new Map<string, Job>()
  // The jobs that ended with a result that no reader took, in the order of
  // their ends.
  private readonly unread: NumberedJob[] = []
  // Each wait for the next end of a job.
  private readonly waits = new Set<() => void>()
  private stopped = false
  // The ids of the agent sections of the replies that took the jobs, in
  // the order of the takes.
  private readonly sections: string[] = []
  // The lease of the reply that took the jobs last (`take`), and the id of
  // its agent section.
  private lease: { controller: AbortController, sectionId: string } | null = null
  // The last number that a job got (`Job.number`).
  private lastNumber = 0
  // The jobs of the model: the ones that no tool call of the code of a run
  // started, and those of a run that ended. A job with no number is in no
  // view (`Job.number`).
  private readonly modelView: JobView = (job) => isNumbered(job) && (job.scope === null || this.jobs.get(job.scope)?.status !== 'running')

  // While above 0, `changed` tells nothing: a change of many jobs at once
  // (`stopAll`) tells its end once.
  private changesHeld = 0

  // The batch of the jobs tag: every numbered job that was open since the
  // batch last ended (`changed`). An ended job of it stays in it with its
  // outcome (`jobOutcome`): a job with a result also after a reader took
  // the result, and a job that a cancel or a stop ended, which is never
  // open again. The batch ends when no job is open and no reply holds the
  // jobs, or at `stopAll`: so the reply that runs keeps the rows of the
  // jobs that it read until its end (`onRows`).
  private readonly batch = new Set<NumberedJob>()
  // The ended jobs of the batch of an earlier start of Dez that no record
  // held at the quit (`restore`): they count until the batch ends.
  private restoredEnded: EndedJobCounts = NO_ENDED_JOBS

  /** `onCost` gets the price of each job that sent a paid request
   *  (`JobInfo.cost`) once, at the end of the job: the last price that its
   *  work reported before that end. `onChange` gets the open jobs as
   *  records (`StoredJob`) at each change of them: the caller stores them,
   *  so that the next start of Dez finds them (`restore`). `ended`: the
   *  ended jobs of the batch (`batch`) that the records leave out, by
   *  outcome: a reader took their results, a wait put their assets into
   *  the reply (`inReply`), or a cancel or a stop ended them; the records
   *  of the ended jobs are the other ended jobs, all done or failed.
   *  `wroteAssets`: the change leaves out a job whose assets a wait
   *  put into the reply just now (`inReply`), and the conversation file
   *  holds them only after its next save, so the stored record keeps the
   *  job until then. `onRows` gets the rows of the jobs popup after each
   *  change (`JobRows`): they hold local paths, so the caller keeps them
   *  in memory only. `startedIds` gives the ids of the jobs whose start
   *  the conversation holds (`conversationJobStartIds`): a new job takes
   *  none of them, so the chip of an earlier call never shows the time of
   *  a new job (`dez.model/jobTimes/get`). */
  constructor(
    private readonly onCost: (usd: number | null) => void = () => {},
    private readonly onChange: (jobs: StoredJob[], ended: EndedJobCounts, wroteAssets: boolean) => void = () => {},
    private readonly onRows: (rows: JobRows) => void = () => {},
    private readonly startedIds: () => ReadonlySet<string> = () => new Set(),
  ) {}

  // Gives `onChange` the open numbered jobs, in the order of the starts:
  // the jobs that run, and those whose result waits for a reader, with
  // their end, except a job with an asset in the reply
  // (`inReply`). A job with no number is in no view, so in no record
  // (`Job.number`). The record holds the price only of a job that runs and
  // waits for a provider: an ended job counted its price (`end`), and the
  // work of any other job is lost at a quit. It also gives the ended jobs
  // of the batch that left the open list, ends the batch when its time came
  // (`batch`), and gives `onRows` the rows. `wroteAssets`: see `onChange`.
  private changed(wroteAssets = false): void {
    if (this.changesHeld > 0) return
    const open = [...this.jobs.values()].filter((job): job is NumberedJob => isNumbered(job) && (job.status === 'running' || (this.unread.includes(job) && !inReply(job))))
    if (open.length === 0 && (this.lease === null || this.stopped)) {
      this.batch.clear()
      this.restoredEnded = NO_ENDED_JOBS
    }
    for (const job of open) this.batch.add(job)
    // Each open job is in the batch, so the ended jobs that left the list
    // are those of the batch less those of the list.
    const ended: Record<EndedJobOutcome, number> = { ...this.restoredEnded }
    for (const job of this.batch) if (job.status !== 'running') ended[jobOutcome(job.status)]++
    for (const job of open) if (job.status !== 'running') ended[jobOutcome(job.status)]--
    this.onChange(open.map((job) => ({
      id: job.id,
      number: job.number,
      tool: job.tool,
      label: job.label,
      inputs: [...job.inputs],
      hidesAssets: job.hidesAssets,
      ...(job.model && { model: job.model }),
      timeoutMs: job.timeoutMs,
      startedAt: job.startedAt,
      ...(job.endedAt !== null && { endedAt: job.endedAt }),
      ...(job.status === 'running' && job.providerJob && job.cost !== undefined && { cost: job.cost }),
      ...(job.providerJob && { providerJob: job.providerJob }),
      ...(job.request && { request: job.request }),
      ...(job.command && { command: job.command }),
    })), ended, wroteAssets)
    this.onRows({ rows: this.rows(), earlier: this.restoredEnded })
  }

  // The jobs of the batch, in the order of their numbers, as the rows of
  // the jobs popup show them. A job that a cancel or a stop ended has no
  // assets (`end`, `discard`).
  private rows(): JobRow[] {
    return [...this.batch].sort((a, b) => a.number - b.number).map((job) => ({
      id: job.id,
      number: job.number,
      tool: job.tool,
      label: job.label,
      ...(job.model && { model: job.model }),
      ...(job.request && { request: job.request }),
      ...(job.command && { command: job.command }),
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      status: job.status,
      read: job.delivered || inReply(job),
      assets: job.status === 'running' ? [] : this.rowAssets(job),
    }))
  }

  // The assets of the ended job `job` for its row, each with its id in the
  // reply (`replyId`). An asset that its writer did not take has no file
  // any more (`writeMadeAssets`), so no row shows it.
  private rowAssets(job: Job): JobRowAsset[] {
    return job.assets.flatMap((asset, index) => {
      const id = this.replyId(job, index)
      if (id === null) return []
      return [asset.kind === 'image'
        ? { kind: 'image' as const, path: asset.path, id: id ?? null }
        : { kind: 'clip' as const, clip: asset.clip, id: id ?? null }]
    })
  }

  // The id in the reply of the asset `index` of the ended job `job`: what a
  // wait wrote of it (`Job.written`). The code of a script run reads the
  // jobs of its calls, and keeps their assets as assets of its own job, by
  // handles: the ids that its calls get only stand for them
  // (`ScriptRunBridge.keep`). From then on the file goes with the run: it
  // has the id that the writer of the run gave the same file, and it is
  // gone when the result of the run does not hold it (a cancel or a stop
  // of the run deleted it). Null when the file is gone, or when its writer
  // did not take it (it deleted the file); undefined when the reply does
  // not hold the file yet. A reader that wrote the assets on a copy of
  // the result (the last writes of `jobs_wait` and `settleJobs`) keeps
  // no `written`: the id is then unknown too.
  private replyId(job: Job, index: number): string | null | undefined {
    if (job.written) return job.written[index]?.id ?? null
    const run = job.delivered && job.scope !== null ? this.jobs.get(job.scope) : undefined
    if (!run || run.status === 'running') return undefined
    const source = madeAssetSource(job.assets[index])
    if (source === null) return undefined
    const at = run.assets.findIndex((asset) => madeAssetSource(asset) === source)
    return at < 0 ? null : this.replyId(run, at)
  }

  /** Makes the open jobs of the tab at an earlier start of Dez again, from
   *  their records (`onChange`), as jobs of the model, with their ids,
   *  their numbers, their calls, their inputs, and their models: so the
   *  model of the next reply reads them as before. Call it on a new
   *  `TabJobs`, before any start: the next job gets the number after the
   *  largest one. A job of a provider runs `resume(record)` as its work,
   *  with all of its time limit again, and its time (`EndedJob.durationMs`)
   *  counts from its first start (`restoredStart`). It holds its stored
   *  price (`heldCost`) and counts it at its end, except a job that counted
   *  it before the quit (its record has no `cost`): it counts nothing. Any
   *  other job ends as failed, with `JOB_LOST_AT_QUIT_TEXT`, counts
   *  nothing, and its time counts from the restore. `ended` is the stored
   *  count of `onChange`: the batch goes on with those ended jobs. Gives
   *  how many jobs of a provider resumed. */
  restore(records: readonly StoredJob[], resume: (record: StoredJob & Required<Pick<StoredJob, 'providerJob'>>) => JobWork, ended: EndedJobCounts = NO_ENDED_JOBS): number {
    this.restoredEnded = ended
    let resumed = 0
    for (const record of records) {
      this.lastNumber = Math.max(this.lastNumber, record.number)
      const { providerJob, cost } = record
      const options: JobOptions = {
        timeoutMs: record.timeoutMs,
        hidesAssets: record.hidesAssets,
        label: record.label,
        inputs: record.inputs,
        ...(record.model && { model: record.model }),
        ...(record.request && { request: record.request }),
        ...(record.command && { command: record.command }),
      }
      if (providerJob === undefined) {
        this.launch(null, record.tool, async () => ({ text: JOB_LOST_AT_QUIT_TEXT, isError: true, assets: [] }), options, record.number, { id: record.id })
        continue
      }
      resumed++
      const work = resume({ ...record, providerJob })
      // A job whose price counted before the quit must not count it again.
      const withNoCost: JobWork = (signal, report, _reportCost, keepAsset, jobs) => work(signal, report, () => {}, keepAsset, jobs)
      this.launch(null, record.tool, cost === undefined ? withNoCost : work, options, record.number, { id: record.id, providerJob, startedAt: restoredStart(record), ...(cost !== undefined && { cost }) })
    }
    // So the jobs tag and its popup show the jobs at once.
    this.changed()
    return resumed
  }

  /** The ids of the agent sections of the replies that took these jobs:
   *  the replies that were cut (a stop, a new reply in their place), and
   *  the reply that holds them now. A compaction counts their work as the
   *  work of the reply that runs (`CompactionInput.replySections`). */
  get replySections(): readonly string[] {
    return this.sections
  }

  /** The reply of the section `sectionId` takes the jobs, and from now on
   *  is the one reader of their results. The lease that this returns
   *  aborts when the reply hands the jobs on (`release`), or when another
   *  reply takes them. */
  take(sectionId: string): AbortSignal {
    this.release()
    if (!this.sections.includes(sectionId)) this.sections.push(sectionId)
    this.lease = { controller: new AbortController(), sectionId }
    return this.lease.controller.signal
  }

  /** The reply that holds the jobs hands them on: its lease aborts, and
   *  the jobs go on, for the next reply that takes them. With no open job,
   *  the batch of the jobs tag ends (`batch`). */
  release(): void {
    if (!this.lease) return
    this.lease.controller.abort()
    this.lease = null
    this.changed()
  }

  /** How many jobs run now. */
  get running(): number {
    return this.runningIn(this.modelView)
  }

  /** A job runs, or a result waits for a reader: of every job. */
  get hasOpen(): boolean {
    return this.unread.length > 0 || this.runningIn(ALL_JOBS) > 0
  }

  /** How many results of ended jobs wait for a reader. */
  get ready(): number {
    return this.unread.filter(this.modelView).length
  }

  /** The quotes of the paid requests of the jobs that run, of every job,
   *  in USD: money that the tab spends already, which its cost counts only
   *  at the end of each job (the money limit, moneyLimit.ts). A request
   *  with no known price holds nothing. */
  get heldCost(): number {
    let usd = 0
    for (const job of this.jobs.values()) if (job.status === 'running' && typeof job.cost === 'number') usd += job.cost
    return usd
  }

  private runningIn(view: JobView): number {
    let count = 0
    for (const job of this.jobs.values()) if (job.status === 'running' && view(job)) count++
    return count
  }

  /** Starts `work` as a job of `tool` and returns the job's id and its
   *  number (`JobCall.number`) at once. The job ends as `timed out` when
   *  the work runs more than `timeoutMs`: the time that it is queued
   *  (`JobWork`) does not count. `hidesAssets` and `model`: see
   *  `EndedJob`. `label` is the label of the call (`jobCallLabel`), and
   *  `inputs` the ids of the assets that the call names as inputs
   *  (`JobInfo.inputs`). Throws a `ToolError` for one open job too many
   *  (`MAX_OPEN_JOBS`, of every job: the jobs that ended and whose results
   *  a reader took do not count, so a long reply can start any count of
   *  jobs), after `stopAll`, and when `signal` (the signal of the call)
   *  aborted: a call that a stop cut starts no job. */
  start(tool: string, work: JobWork, options: JobOptions): { id: string, number: number } {
    return this.startIn(null, tool, work, options)
  }

  // `start` for a job of the scope `scope` (`Job.scope`).
  private startIn(scope: string | null, tool: string, work: JobWork, options: JobOptions): { id: string, number: number } {
    this.checkStart(options.signal)
    // Before the work starts: a job that its work starts gets the next
    // number.
    const number = this.nextNumber()
    const job = this.launch(scope, tool, work, options, number)
    this.changed()
    return { id: job.id, number }
  }

  /** Starts `work` as `start` does, but the call waits for the job for at
   *  most `waitMs`. During the wait the job has no number and is in no
   *  view: no list names it, and no other reader takes its result. It
   *  still counts as an open job (`MAX_OPEN_JOBS`, `hasOpen`). Gives the
   *  result of the job when it ends within the wait, which only this call
   *  gets; `write` puts its assets into the reply then, and the result
   *  tells what it wrote (`EndedJob.written`), so the rows of the jobs of
   *  its code find their ids (`replyId`). When it still runs at the end of
   *  the wait, it gets its number then, and from then on it is a job as
   *  any other: this gives its id and its number. So a job that its call
   *  took gives no gap in the numbers. Throws what `start` throws; when
   *  `signal` aborts during the wait, it cancels the job (its work and the
   *  jobs of its work stop), and rejects with the reason of the signal. */
  startWithWait(tool: string, work: JobWork, options: JobOptions, waitMs: number, write?: JobAssetWriter): Promise<WaitedJob> {
    return this.startWithWaitIn(null, tool, work, options, waitMs, write)
  }

  // `startWithWait` for a job of the scope `scope` (`Job.scope`).
  private async startWithWaitIn(scope: string | null, tool: string, work: JobWork, options: JobOptions, waitMs: number, write?: JobAssetWriter): Promise<WaitedJob> {
    this.checkStart(options.signal)
    const job = this.launch(scope, tool, work, options, null)
    const { signal } = options
    // True when the wait passed while the job runs; false at its end.
    const passed = await new Promise<boolean>((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer)
        this.waits.delete(onEnd)
        signal?.removeEventListener('abort', onAbort)
      }
      const onEnd = () => {
        if (job.status === 'running') return
        leave()
        resolve(false)
      }
      const onAbort = () => {
        leave()
        if (job.status === 'running') this.end(job, 'cancelled')
        reject(signal?.reason)
      }
      // The timer of the time limit started first (`launch`): a limit as
      // long as the wait ends the job within the wait.
      const timer = setTimeout(() => {
        leave()
        resolve(true)
      }, waitMs)
      this.waits.add(onEnd)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    if (passed) {
      const number = this.nextNumber()
      job.number = number
      this.changed()
      return { started: { id: job.id, number } }
    }
    const { status } = job
    if (!hasJobResult(status)) return { ended: null }
    job.delivered = true
    if (write) {
      job.written = write(job)
      this.changed()
    }
    return { ended: resultOf(job, status, false) }
  }

  private nextNumber(): number {
    this.lastNumber += 1
    return this.lastNumber
  }

  // A new job id: no job of the tab has it, and no start in the
  // conversation names it (`startedIds`).
  private newId(): string {
    const started = this.startedIds()
    return newJobId((id) => this.jobs.has(id) || started.has(id))
  }

  // Throws the `ToolError` of a start that `start` refuses.
  private checkStart(signal: AbortSignal | undefined): void {
    if (this.stopped || signal?.aborted) throw new ToolError('The reply stopped, so Dez started no job. This is not a fault of the call.')
    if (this.runningIn(ALL_JOBS) + this.unread.length >= MAX_OPEN_JOBS) throw new ToolError(JOB_LIMIT_TEXT)
  }

  // Starts a job with the number `number` (`Job.number`) of the scope
  // `scope` (`Job.scope`), and gives it. `restored`: the id, the held price,
  // the provider job, and the start of a job of an earlier start of Dez
  // (`restore`).
  private launch(
    scope: string | null,
    tool: string,
    work: JobWork,
    options: JobOptions,
    number: number | null,
    restored?: Pick<Job, 'id' | 'cost' | 'providerJob'> & { startedAt?: number },
  ): Job {
    const { timeoutMs, hidesAssets = false, model, label = '', inputs = [], request, command, timedOutText = jobTimedOutText } = options
    const job: Job = {
      id: restored?.id ?? this.newId(),
      tool,
      hidesAssets,
      ...(model && { model }),
      number,
      label,
      ...(request && { request }),
      ...(command && { command }),
      status: 'running',
      text: '',
      assets: [],
      state: '',
      startedAt: restored?.startedAt ?? Date.now(),
      endedAt: null,
      delivered: false,
      userCancelUntold: false,
      abort: new AbortController(),
      timer: undefined,
      timeoutMs,
      limitLeftMs: timeoutMs,
      timerStartedAt: 0,
      timedOutText,
      queued: false,
      inputs,
      scope,
      written: null,
      startedIn: this.startingSection(scope),
      ...(restored?.cost !== undefined && { cost: restored.cost }),
      ...(restored?.providerJob && { providerJob: restored.providerJob }),
    }
    this.jobs.set(job.id, job)
    this.runLimit(job)

    // In an async function, so that a work that throws before its first
    // await fails its job as a work that rejects does. The `await` listens
    // to the work's promise in this tick: a plain `return` of it would
    // listen one tick later, and two works that end in the tick of their
    // starts would then end in the order of the starts. A report after the
    // end of the job changes nothing: a stopped, cancelled, or timed-out
    // job keeps the price of its request when it ended.
    const outcome = (async () => await work(job.abort.signal, (state, options) => {
      if (job.status !== 'running') return
      job.state = state
      this.setQueued(job, options?.queued === true)
      if (options?.providerJob) {
        job.providerJob = options.providerJob
        this.changed()
      }
    }, (usd) => {
      if (job.status === 'running') job.cost = usd
    }, (asset) => {
      // A file that a work keeps after the end of its job comes in its
      // late result, which is thrown away with its files below.
      if (job.status === 'running') job.assets.push(asset)
    }, this.scoped(job.id)))()
    outcome.then((result) => {
      // The job timed out, stopped, or was cancelled before its work ended:
      // nobody reads this result.
      if (job.status !== 'running') void discardMadeAssets(result.assets)
      else this.end(job, result.isError ? 'failed' : 'finished', result.text, result.assets)
    }, (error: unknown) => {
      // The abort of a job that ended is not a failure.
      if (job.status !== 'running') return
      console.error(`The ${tool} job ${job.id} failed:`, error)
      this.end(job, 'failed', error instanceof ToolError ? error.message : unexpectedToolErrorText(tool))
    })
    return job
  }

  // The agent section of the reply that starts a job of the scope `scope`
  // now (`Job.startedIn`): the reply that holds the lease, or, for a job of
  // the code of a script run, the reply that started the run.
  private startingSection(scope: string | null): string | null {
    if (scope === null) return this.lease?.sectionId ?? null
    return this.jobs.get(scope)?.startedIn ?? null
  }

  // Whether an earlier reply than the one that reads `job` now started it
  // (`EndedJob.earlierReply`). `reader` is the scope of the reader, as
  // `startingSection` takes it: null for the model, or the job of a script
  // run, whose jobs have the section of that run, so they are never of an
  // earlier reply for its code.
  private fromEarlierReply(job: Job, reader: string | null): boolean {
    return job.startedIn !== this.startingSection(reader)
  }

  // Starts the timer of what is left of the time limit of `job`.
  private runLimit(job: Job): void {
    job.timerStartedAt = Date.now()
    job.timer = setTimeout(() => this.end(job, 'timed out', job.timedOutText(job.timeoutMs, job.state)), job.limitLeftMs)
  }

  // The work of `job` waits for its turn at a provider, or its turn came.
  // The time limit stops while it waits: a model that starts more media
  // jobs than the provider takes at once must not lose the later ones to
  // the wait.
  private setQueued(job: Job, queued: boolean): void {
    if (job.queued === queued) return
    job.queued = queued
    if (queued) {
      clearTimeout(job.timer)
      job.limitLeftMs -= Date.now() - job.timerStartedAt
    } else {
      this.runLimit(job)
    }
  }

  // The jobs of the job `scope`, which the work of that job gets
  // (`JobWork`): the tool calls of the code of a script run (a script app
  // or a `js_eval` call) start and see only these.
  private scoped(scope: string): ToolJobs {
    const view: JobView = (job) => job.scope === scope && isNumbered(job)
    const running = () => this.runningIn(view)
    const ready = () => this.unread.filter(view).length
    return {
      start: (tool, work, options) => this.startIn(scope, tool, work, options),
      startWithWait: (tool, work, options, waitMs, write) => this.startWithWaitIn(scope, tool, work, options, waitMs, write),
      get running() {
        return running()
      },
      get ready() {
        return ready()
      },
      // With no `write`: the writers of a script run keep the assets as
      // assets of its job, by handles (`ScriptRunBridge.keep`), and give
      // ids that stand for them. A result that such a wait wrote and that
      // the end of the run left unread would name those ids to the model.
      wait: (signal, options) => this.waitIn(view, scope, signal, options),
      list: () => this.listIn(view),
      cancel: (ids) => this.cancelIn(view, ids),
      takeUserCancels: (ids) => this.takeUserCancelsIn(view, ids),
    }
  }

  // Ends a running job, and wakes every wait. A job that its work did not
  // end (a time limit, a stop, a cancel) aborts the work's signal, which
  // ends the requests of the work, and stops the jobs that the tool calls
  // of its code started and that still run: no code waits for them any
  // more. A job with no result (`hasJobResult`) leaves nothing for a
  // reader, and a job with no number gives its result only to the call
  // that waits for it (`startWithWait`).
  private end(job: Job, status: Exclude<JobStatus, 'running'>, text = '', assets: MadeAsset[] = []): void {
    job.status = status
    job.text = text
    job.assets = assets
    job.endedAt = Date.now()
    clearTimeout(job.timer)
    job.queued = false
    // Before the stops of its inner jobs: each stop tells the open jobs
    // (`changed`), and a job that timed out is open with its result, so the
    // batch of the jobs tag must not end there.
    if (hasJobResult(status) && isNumbered(job)) this.unread.push(job)
    if (status === 'timed out' || !hasJobResult(status)) {
      job.abort.abort()
      for (const inner of this.jobs.values()) {
        if (inner.scope === job.id && inner.status === 'running') this.end(inner, 'stopped')
      }
    }
    if (job.cost !== undefined) this.onCost(job.cost)
    // The end of a job with no number changes no record, but it can change
    // the rows of the jobs of its code (`replyId`).
    if (isNumbered(job) || this.batch.size > 0) this.changed()
    for (const wake of [...this.waits]) wake()
  }

  // The results of the view `view` that no reader took, which count as
  // read from now on: of the jobs `ids`, or of every job of the view. The
  // other results stay unread. `reader` is the scope of the reader
  // (`fromEarlierReply`).
  private takeUnread(view: JobView, reader: string | null, ids?: readonly string[]): EndedJob[] {
    const wanted = ids && new Set(ids)
    const taken: NumberedJob[] = []
    const kept: NumberedJob[] = []
    for (const job of this.unread) (view(job) && (!wanted || wanted.has(job.id)) ? taken : kept).push(job)
    this.unread.splice(0, this.unread.length, ...kept)
    for (const job of taken) job.delivered = true
    if (taken.length > 0) this.changed()
    return taken.map((job) => ({ ...resultOf(job, job.status as JobResultStatus, this.fromEarlierReply(job, reader)), call: { number: job.number, label: job.label } }))
  }

  // Puts the assets of each result that `takeUnread(view, reader, ids)`
  // would give, and whose assets no wait wrote yet, into the reply with
  // `write`, in the order of the ends, with the mark of an earlier reply
  // as that result has it. The job keeps what was written (`Job.written`)
  // in the tick of the write, so no later reader writes it again. A job
  // whose assets `write` did not take (null) keeps no record, so the next
  // pass, or a later reader, tries again. A job with an asset in the reply
  // leaves the record of the open jobs (`inReply`, `changed`), and the
  // rows get the ids of what was written.
  private writeUnread(view: JobView, reader: string | null, ids: readonly string[] | undefined, write: JobAssetWriter): void {
    let wrote = false
    let wroteAssets = false
    for (const job of this.unread) {
      if (job.written === null && view(job) && (!ids || ids.includes(job.id))) {
        job.written = write(this.fromEarlierReply(job, reader) ? { ...job, earlierReply: true } : job)
        if (job.written !== null && job.written.length > 0) wrote = true
        if (inReply(job)) wroteAssets = true
      }
    }
    if (wrote) this.changed(wroteAssets)
  }

  // Resolves at the next end of a job; rejects with the reason of `signal`
  // when it aborts first.
  private nextEnd(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const wake = () => {
        this.waits.delete(wake)
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = () => {
        this.waits.delete(wake)
        reject(signal?.reason)
      }
      this.waits.add(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** For `jobs_wait`: the jobs that ended and whose results no reader took
   *  yet, in the order of their ends. Each result comes once. With no such
   *  job, it waits for the next end of a job; with no job that runs
   *  either, it gives none at once. With `all`, it waits until no job
   *  runs, so it gives every result that is left in one call. With `ids`,
   *  it waits until none of those jobs runs, and gives only their results
   *  (an id of no job counts as ended, and a cancelled job gives none).
   *  Before each sleep, `onWaiting` gets the jobs that it waits on, in the
   *  order of their starts: of `ids`, the ones that run, else every job
   *  that runs. So the list gets shorter as jobs end, and gets the jobs of
   *  a script run that ends; a wait that ends at once gives it nothing.
   *
   *  `write` gets each job whose result the wait gives: at the start of the
   *  wait for a job that ended before, else at the end of the job, while
   *  the wait still waits for the others. So the reply shows what a job
   *  made at once, and the result tells what was written
   *  (`EndedJob.written`). A job whose assets `write` did not take (null:
   *  the reply takes no asset now) goes to it again at each later pass,
   *  and its result has no record when the wait ends with none. The writes
   *  go in the order of the ends, as the results do. Only a job that the
   *  code of a script run started, and that ended before that run, gets
   *  its write later: when that run ends (`modelView`). A job whose result
   *  the wait does not give gets no write: a request drops the text of an
   *  asset only when a result of its group names it (`roundRequestText`,
   *  streams/messages.ts).
   *
   *  Rejects with the reason of `signal` when it aborts; the jobs go on,
   *  and the results stay for the next reader, with what was written. */
  wait(signal: AbortSignal, options?: JobWaitOptions): Promise<EndedJob[]> {
    return this.waitIn(this.modelView, null, signal, options, options?.write)
  }

  // `wait` for the jobs of the view `view`: a job of another view counts
  // as a job of no id. `reader` is the scope of the reader
  // (`fromEarlierReply`). `write` is the `write` of the model's wait; a
  // wait of the code of a script run has none (`scoped`).
  private async waitIn(view: JobView, reader: string | null, signal: AbortSignal, { all = false, ids, onWaiting }: JobWaitOptions = {}, write?: JobAssetWriter): Promise<EndedJob[]> {
    const isAwaited = (job: Job | undefined): boolean => job?.status === 'running' && view(job)
    const done = ids
      ? () => !ids.some((id) => isAwaited(this.jobs.get(id)))
      : () => this.runningIn(view) === 0 || (!all && this.unread.some(view))
    for (;;) {
      // After the check: a stop takes no more assets into the reply.
      signal.throwIfAborted()
      if (write) this.writeUnread(view, reader, ids, write)
      if (done()) return this.takeUnread(view, reader, ids)
      if (onWaiting) {
        const awaited = [...this.jobs.values()].filter((job) => isAwaited(job) && (!ids || ids.includes(job.id)))
        onWaiting(awaited.map(({ tool, label, model }) => ({ tool, label, ...(model && { model }) })))
      }
      await this.nextEnd(signal)
    }
  }

  /** For the end of a reply whose model did not wait for its jobs: waits
   *  until no job runs, then gives the results that no reader took, as
   *  `wait` does, of every job. Meanwhile it puts the assets of each job of
   *  the model into the reply with `write` when the job ends, as `wait`
   *  does, and a result that it gives tells what was written
   *  (`EndedJob.written`), unless `write` took none (null): the caller
   *  then writes it itself. A job that the code of a script run started
   *  gets its write only when that run ended: until then the code can
   *  take its result (`modelView`). `lease` is the lease of the reply
   *  (`take`): when it aborts (the user cut the reply, and it handed the
   *  jobs on), the wait ends, writes nothing more, and gives null, and the
   *  results stay for the next reader, with what was written. A `stopAll`
   *  ends the wait, with no result. */
  async settle(lease: AbortSignal, write: JobAssetWriter): Promise<EndedJob[] | null> {
    for (;;) {
      if (lease.aborted) return null
      this.writeUnread(this.modelView, null, undefined, write)
      // With no job that runs, every job is in the view of the model, so
      // each result has its write.
      if (this.runningIn(ALL_JOBS) === 0) return this.takeUnread(ALL_JOBS, null)
      await this.nextEnd(lease).catch(() => {})
    }
  }

  /** The jobs of the model, in the order of the starts. */
  list(): JobInfo[] {
    return this.listIn(this.modelView)
  }

  /** Every job of the tab, in the order of the starts: also the jobs that
   *  the code of a run that goes on started. A compaction keeps their
   *  inputs. A job with no number (`startWithWait`) is in no list. */
  allJobs(): JobInfo[] {
    return this.listIn(ALL_JOBS)
  }

  private listIn(view: JobView): JobInfo[] {
    const now = Date.now()
    return [...this.jobs.values()].filter((job): job is NumberedJob => isNumbered(job) && view(job)).map((job) => ({
      id: job.id,
      tool: job.tool,
      status: job.status,
      delivered: job.delivered,
      elapsedMs: jobTimeMs(job, now),
      state: job.state,
      call: { number: job.number, label: job.label },
      inputs: job.inputs,
      ...(job.cost !== undefined && { cost: job.cost }),
      ...(job.queued && { queued: true as const }),
    }))
  }

  /** The sources (`madeAssetSources`) of the files that the work of a job
   *  that runs kept so far, and of the assets of every job that ended with
   *  a result: the ones that no reader took yet, and the ones that a reader
   *  took but may not have written into the reply yet. No text names their
   *  files until the write, so Delete Unreferenced Files keeps them by this
   *  list (`dez.stream/unnamedMadeFiles`). */
  madeAssetSources(): string[] {
    return [...this.jobs.values()].flatMap((job) => job.assets.flatMap((asset) => madeAssetSource(asset) ?? []))
  }

  /** For `job_cancel`: ends at once each job of `ids` that runs, as
   *  `cancelled`, and gives the ids of those jobs. As a stopped job, it
   *  aborts its work (so its requests end), counts its last price
   *  (`onCost`: a provider can bill a request that it took), and gives no
   *  result; a late result of its work is thrown away with its files. A
   *  job that ended before keeps its status and its result. Unlike
   *  `stopAll`, new jobs can start after it. */
  cancel(ids: readonly string[]): string[] {
    return this.cancelIn(this.modelView, ids)
  }

  // `cancel` of the jobs of the view `view`.
  private cancelIn(view: JobView, ids: readonly string[]): string[] {
    const cancelled: string[] = []
    for (const id of ids) {
      const job = this.jobs.get(id)
      if (job?.status !== 'running' || !view(job)) continue
      this.end(job, 'cancelled')
      cancelled.push(id)
    }
    return cancelled
  }

  /** For a cancel of the user (`dez.stream/cancelJobs`): ends each open job
   *  of `ids`, or every open job with `'all'`, of every view: the jobs that
   *  the record of the open jobs holds (`changed`), also the jobs of the
   *  code of a run that goes on. A job that runs ends as `cancel` ends it.
   *  An ended job whose result no reader took loses that result
   *  (`discard`). So a model that waits for either job later gets the
   *  result of a cancelled job: the next `jobs_wait` call that names the
   *  job, or that names none, tells the cancel (`takeUserCancels`), also a
   *  call that starts after it. A job whose result a reader took, a job
   *  with an asset in the reply (`inReply`), and a job with no number
   *  (`startWithWait`) stay as they are. The record changes once. Gives
   *  the ids of the jobs that it ended, in the order of the starts. */
  cancelOpen(ids: readonly string[] | 'all'): string[] {
    const named = ids === 'all' ? null : new Set(ids)
    const ended: string[] = []
    this.changesHeld++
    try {
      for (const job of this.jobs.values()) {
        if (!isNumbered(job) || (named && !named.has(job.id))) continue
        if (job.status === 'running') this.end(job, 'cancelled')
        else if (!this.discard(job)) continue
        job.userCancelUntold = true
        ended.push(job.id)
      }
    } finally {
      this.changesHeld--
    }
    if (ended.length > 0) this.changed()
    return ended
  }

  // The result of `job` that no reader took goes, as if a cancel had ended
  // the job first: it counts as cancelled, with no text, and the files of
  // its assets go, unless a writer took them (`written`: it deleted the
  // ones that the reply did not take). Its end and its counted price stay.
  // No wait wakes: one that sleeps waits for a job that runs, and this one
  // does not. False for a job with no unread result, and for a job with an
  // asset in the reply (`inReply`): the user cannot take that asset back,
  // and the wait that wrote it gives the result.
  private discard(job: NumberedJob): boolean {
    const index = this.unread.indexOf(job)
    if (index < 0 || inReply(job)) return false
    this.unread.splice(index, 1)
    if (job.written === null) void discardMadeAssets(job.assets)
    job.status = 'cancelled'
    job.text = ''
    job.assets = []
    return true
  }

  /** For `jobs_wait`: the ids of the jobs that a cancel of the user ended,
   *  or whose result it took (`cancelOpen`), and that no call told yet, in
   *  the order of the starts: of `ids`, or of every job. They count as told
   *  from now on. A call that names no job must take them all: it waits
   *  only for the jobs that are open at its start, and a job that the user
   *  cancelled before that is not open, so the call would tell nothing of
   *  it. */
  takeUserCancels(ids?: readonly string[]): string[] {
    return this.takeUserCancelsIn(this.modelView, ids)
  }

  // `takeUserCancels` of the jobs of the view `view`.
  private takeUserCancelsIn(view: JobView, ids?: readonly string[]): string[] {
    const taken: string[] = []
    for (const job of this.jobs.values()) {
      if (!job.userCancelUntold || !view(job) || (ids && !ids.includes(job.id))) continue
      job.userCancelUntold = false
      taken.push(job.id)
    }
    return taken
  }

  /** Ends every job at once: at the end of a reply that ended on its own,
   *  and at a close of the tab. The results that no reader took are thrown
   *  away with their files, as the output of a media request that the user
   *  stopped, except the files that a wait put into the reply (`written`):
   *  a text names them. No job starts after this. */
  stopAll(): void {
    this.stopped = true
    this.changesHeld++
    try {
      for (const job of this.jobs.values()) {
        if (job.status === 'running') this.end(job, 'stopped')
      }
    } finally {
      this.changesHeld--
    }
    for (const job of this.unread.splice(0)) {
      if (job.written === null) void discardMadeAssets(job.assets)
    }
    this.changed()
  }
}
