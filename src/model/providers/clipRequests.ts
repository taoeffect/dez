import sbp from '@sbp/sbp'
import { MAX_SAVED_CLIP_BYTES, MEDIA_TEMP_LIFETIME_MS } from '../chat/mediaFiles'
import { MEDIA_CACHE_FOLDER } from '../chat/mediaTags'
import { byteSizeText } from '../../utils/byteSize'
import { ExplainedError, rawErrorText } from '../../utils/errorText'
import { responseOk, sanitizeErrorText } from '../../utils/protocol/errors'
import { readNativeChunkBytes, responseContentType, textFromNativeBody, type NativeHttpDownload, type NativeHttpRequest, type NativeHttpResponseHead, type NativeHttpStreamResult } from '../../utils/protocol/nativeHttp'
import { inputUploadError, providerStatusError, UnusableAnswerError, type ProviderHttpError } from './errors'
import { jsonBody } from './mediaFormatParts'
import type { AnswerCost, ClipJob, InputUploadFile, PollRetry } from './mediaFormats'
import { clipFileType, wavFile } from './pcmAudio'
import type { Provider } from './provider'
import { assertStreamResponseOk } from './streaming'
import { CLIP_KINDS, type ClipKind, type GeneratedClip, type TextKind } from './types'

// The steps of dez.provider/generateMedia for a clip (speech, music, video)
// and for the images or the text of a job (`ImageFormat.job`,
// `TextFormat.job`): one request of the job, the uploads of its input
// images and clips, and the wait between two requests. The selector holds
// the order of the steps (the job loop).

// The time between two requests for the state of a job.
export const JOB_POLL_INTERVAL_MS = 5_000
// The tries again of the polls of one clip job, after answers that its
// provider tells a client to try again (`ClipJob.retryPoll`), by the
// user's rule (2026-12-08): at most POLL_RETRY_COUNT tries, with at most
// POLL_RETRY_TIME_MS of waits for them in all. The budget is for the whole
// job, not for a run of such answers in a row: polls of Venice jobs were
// seen to mix bad answers with `PROCESSING` answers (2026-12-08), and a
// count that started again after each good answer would let such a job
// wait until its time limit. No try goes past the time limit of the job.
const POLL_RETRY_COUNT = 5
const POLL_RETRY_TIME_MS = 5 * 60 * 1000
// The longest time from the first request of a clip or a job to its last
// byte, for a caller that names none
// (`ProviderGenerateMediaInput.timeoutMs`). A job that the provider never
// ends would keep the reply busy with no end.
export const JOB_TIMEOUT_MS = 30 * 60 * 1000

// What all requests of one clip, or of the images or the text of one job,
// have in common.
export interface JobRun {
  provider: Provider
  // dez.http/cancelStream with this id cancels the request that runs. The
  // requests of a job go one after the other, so they share the id.
  requestId: string
  // The longest time (ms) from the first request of the job to its last
  // byte, and the time at which that is over.
  limitMs: number
  deadline: number
  // Aborts when the caller stops the job.
  signal: AbortSignal | undefined
}

// What all requests of one clip have in common. `hiddenLinks`: the links
// that the first request sent (`clipLink`), which no error text may hold
// (`providerStatusError`); empty after a resume, which does not know them.
export interface ClipRun extends JobRun {
  kind: ClipKind
  hiddenLinks: readonly string[]
}

// `30 minutes`, `90 seconds`: a time limit in whole minutes when it is
// that, else in seconds.
function limitText(limitMs: number): string {
  const [count, unit] = limitMs % 60_000 === 0 ? [limitMs / 60_000, 'minute'] : [Math.round(limitMs / 1000), 'second']
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

// The error of a clip, of the images of a job, or of the text of a job
// (`made`) whose time (`JobRun.limitMs`) is over. With no `requestError`,
// the time was over before a request: the job did not end in time. With
// one, Rust ended a request at the deadline (`timeoutMs`), and that
// request can be the download of a file that is made, or the answer that
// holds the text. An image job can make more than one image, and lyrics
// are plural too, so their `made` takes `them`.
function jobTimeoutError(run: JobRun, made: 'clip' | 'images' | TextKind, requestError?: unknown): ExplainedError {
  const name = run.provider.name
  const limit = `in ${limitText(run.limitMs)}, the longest time that Dez waits`
  const it = made === 'images' || made === 'lyrics' ? 'them' : 'it'
  if (requestError === undefined) return new ExplainedError(`${name} did not make the ${made} ${limit}. Send the request again later.`)
  const slow = made === 'clip' || made === 'images' ? `the download of the ${made}` : 'its answer'
  return new ExplainedError(
    `Dez did not get the ${made} from ${name} ${limit}: ${name} did not make ${it} in that time, or ${slow} was too slow. Send the request again later.`,
    sanitizeErrorText(rawErrorText(requestError)),
    { cause: requestError },
  )
}

/** The clip of a temp copy that Dez wrote at `file`, a path in
 *  `MEDIA_CACHE_FOLDER` of the cache root (whose path is `cacheDir`).
 *  `startedAt` is a time before the download or the write of the copy, so
 *  the copy is there until the clip's `expires` (see
 *  `MEDIA_TEMP_LIFETIME_MS`). */
export function tempCopyClip(clip: Pick<GeneratedClip, 'kind' | 'mediaType' | 'jobId'>, file: string, cacheDir: string, startedAt: number): GeneratedClip {
  return { ...clip, src: `${cacheDir}/${file}`, url: null, expires: new Date(startedAt + MEDIA_TEMP_LIFETIME_MS).toISOString(), fetchUrl: null, fetchExpires: null }
}

// What a clip request gives: the clip, or the JSON of a 2xx answer.
type ClipAnswer = { clip: GeneratedClip } | { data: unknown }

// An answer to a poll of a clip job that the job lets Dez send again
// (`ClipJob.retryPoll`): the wait that it tells, and the error that ends
// the job when the job has no tries left (`pollRetries`).
export interface RetriedPoll {
  retry: PollRetry & { error: ProviderHttpError }
}

// Sends one request of a clip, with the time that the clip has left as its
// time limit. A 2xx response with the content type of the clip's kind
// (audio or video) is the clip: Rust writes it to a temp copy
// (`MEDIA_CACHE_FOLDER` of the cache root, `cacheDir`), so no byte of a clip
// comes through the webview, and the clip comes back with `jobId`. Only raw
// PCM audio comes through the webview, to get its file format. Any other
// 2xx response is JSON, which comes back as `data`. Throws for any other
// status, for a response that is neither, and when the clip's time is over.
// The one exception is a poll of a job (`retryPoll`, the hook of the job): a
// status that the hook lets Dez try again comes back as `retry`, with the
// error that the status would throw. The headers of the answer, which the
// hook reads, stay here. `keyed`: the request has the provider's key
// (`providerStatusError`).
export function sendClipRequest(run: ClipRun, request: NativeHttpRequest, jobId: string | null, cacheDir: string, keyed?: boolean): Promise<ClipAnswer>
export function sendClipRequest(run: ClipRun, request: NativeHttpRequest, jobId: string, cacheDir: string, keyed: boolean, retryPoll: ClipJob['retryPoll']): Promise<ClipAnswer | RetriedPoll>
export async function sendClipRequest(
  run: ClipRun,
  request: NativeHttpRequest,
  jobId: string | null,
  cacheDir: string,
  keyed = true,
  retryPoll?: ClipJob['retryPoll'],
): Promise<ClipAnswer | RetriedPoll> {
  run.signal?.throwIfAborted()
  const startedAt = Date.now()
  const timeoutMs = run.deadline - startedAt
  if (timeoutMs <= 0) throw jobTimeoutError(run, 'clip')

  // The file has no type in its name until the response tells one. The
  // cleanup of the temp copies also deletes a part file that stays.
  const name = crypto.randomUUID()
  const part = `${MEDIA_CACHE_FOLDER}/${name}.part`
  let download: NativeHttpDownload
  try {
    download = await sbp(
      'dez.native/downloadAppFile',
      { ...request, timeoutMs },
      run.requestId,
      { root: 'cache', path: part },
      { maxBytes: MAX_SAVED_CLIP_BYTES, contentTypes: [`${CLIP_KINDS[run.kind]}/`] },
    ) as NativeHttpDownload
  } catch (error) {
    // A stop rejects too: the caller tells it by its signal.
    if (run.signal?.aborted) throw error
    if (Date.now() >= run.deadline) throw jobTimeoutError(run, 'clip', error)
    // The code cannot tell the other causes apart (the connection, the size
    // limit, the write of the file): the text names all three, and the native
    // text in the details tells which one it was.
    throw new ExplainedError(
      `Dez could not get the answer of ${run.provider.name}: the connection broke, the clip is larger than ${byteSizeText(MAX_SAVED_CLIP_BYTES)} (the most that Dez takes), or Dez could not write the file. The details tell which. Check the internet connection and the free disk space, then send the request again.`,
      sanitizeErrorText(rawErrorText(error)),
      { cause: error },
    )
  }
  if (!responseOk(download)) {
    const error = providerStatusError(run.provider, download, textFromNativeBody(download.body), keyed, run.hiddenLinks)
    const retry = retryPoll?.(download)
    if (retry) return { retry: { ...retry, error } }
    throw error
  }
  if (!download.saved) {
    try {
      return { data: JSON.parse(textFromNativeBody(download.body)) as unknown }
    } catch {
      throw new UnusableAnswerError(`The answer is neither a clip nor JSON (content type: ${sanitizeErrorText(responseContentType(download), 100) || 'none'}).`)
    }
  }

  // Raw PCM (`audio/pcm`) is samples with no file format, and no player
  // plays it: the temp copy is a WAV file of the samples. Dez asks for raw
  // PCM only from speech models that make nothing else, and speech is
  // small. A PCM response that does not tell its layout gets no file, and
  // the error names its whole content type.
  const contentType = responseContentType(download)
  const fileType = clipFileType(contentType, run.provider.pcmSampleBits())
  if (fileType === null) {
    // A failed delete must not hide the error of the file type: the
    // cleanup of the temp copies deletes the part file later.
    await sbp('dez.native/deleteAppFile', part, 'cache').catch((error: unknown) => {
      console.error('Failed to delete a clip of an unknown file type:', error)
    })
    throw new ExplainedError(
      `${run.provider.name} sent the clip in a file type that Dez does not know. Choose another model, and report the file type at Help › Dez on GitHub.`,
      `Content type: ${sanitizeErrorText(contentType, 100)}`,
    )
  }
  const { mediaType, extension, pcm } = fileType
  const file = `${MEDIA_CACHE_FOLDER}/${name}.${extension}`
  if (pcm) {
    try {
      const samples = await sbp('dez.native/loadAppFileBytes', part, 'cache') as Uint8Array
      await sbp('dez.native/saveAppFile', file, wavFile(samples, pcm), 'cache')
    } finally {
      // A delete that fails must not lose a clip that is paid for: the
      // cleanup of the temp copies deletes the part file later.
      await sbp('dez.native/deleteAppFile', part, 'cache').catch((error: unknown) => {
        console.error('Failed to delete the raw samples of a clip:', error)
      })
    }
  } else {
    await sbp('dez.native/moveAppFile', { root: 'cache', path: part }, { root: 'cache', path: file })
  }
  return { clip: tempCopyClip({ kind: CLIP_KINDS[run.kind], mediaType, jobId }, file, cacheDir, startedAt) }
}

// Sends one request of the images or the text of a job (`made`): a
// request for its state, or the download of an image. It goes through
// dez.http/stream, with the time that the job has left as its time limit,
// and gives the body of its 2xx response. Throws for any other status, and
// when the job's time is over. `keyed`: the request has the provider's key
// (`providerStatusError`).
export async function sendJobRequest(run: JobRun, made: 'images' | TextKind, request: NativeHttpRequest, keyed: boolean): Promise<Uint8Array> {
  run.signal?.throwIfAborted()
  const timeoutMs = run.deadline - Date.now()
  if (timeoutMs <= 0) throw jobTimeoutError(run, made)
  let head: NativeHttpResponseHead
  let body: Uint8Array
  try {
    const { response, chunks } = await sbp('dez.http/stream', { ...request, timeoutMs }, run.requestId) as NativeHttpStreamResult
    head = response
    body = await readNativeChunkBytes(chunks)
  } catch (error) {
    // A stop rejects too: the caller tells it by its signal.
    if (run.signal?.aborted) throw error
    if (Date.now() >= run.deadline) throw jobTimeoutError(run, made, error)
    throw error
  }
  if (!responseOk(head)) throw providerStatusError(run.provider, head, textFromNativeBody(body), keyed)
  return body
}

// Uploads the input files of a request to a provider whose API takes them
// only at a web address (`Provider.inputUpload`), one after the other,
// each one in a request that `run.requestId` cancels, and gives their web
// addresses, in the order of `files`. Each file has its number among the
// files of its kind (`image-2`, `audio-1`). `onUploaded` gets the price of
// each upload as soon as its 2xx answer comes: the provider holds the file
// and took the money then, so a later failure must still count it, also a
// failure to read or use that answer. An upload request has no time limit
// of its own, as the one request of an image that is no job: `run.signal`
// ends it. Its time still counts in the time limit of the job: the
// requests after it get only the time that is left (`run.deadline`).
export async function uploadInputFiles(
  run: JobRun,
  upload: NonNullable<ReturnType<Provider['inputUpload']>>,
  files: readonly InputUploadFile[],
  onUploaded: (cost: AnswerCost) => void,
): Promise<string[]> {
  const urls: string[] = []
  const kindCounts = new Map<InputUploadFile['kind'], number>()
  for (const file of files) {
    run.signal?.throwIfAborted()
    const number = (kindCounts.get(file.kind) ?? 0) + 1
    kindCounts.set(file.kind, number)
    // Set from the 2xx answer on: an unknown price (`{}`) until Dez reads
    // the price of the answer. The `finally` counts it once, on success
    // and on failure.
    let uploaded: AnswerCost | undefined
    try {
      const { response, chunks } = await sbp('dez.http/stream', upload.request(file, number), run.requestId) as NativeHttpStreamResult
      await assertStreamResponseOk(run.provider, response, chunks)
      uploaded = {}
      const data = jsonBody(await readNativeChunkBytes(chunks))
      uploaded = upload.cost(data)
      urls.push(upload.url(data))
    } catch (error) {
      // A stop rejects too: the caller tells it by its signal.
      if (run.signal?.aborted) throw error
      throw inputUploadError(run.provider, file.kind, error, upload.refusal(error))
    } finally {
      if (uploaded) onUploaded(uploaded)
    }
  }
  return urls
}

// The budget of the tries again of the polls of one clip job
// (`POLL_RETRY_COUNT`, `POLL_RETRY_TIME_MS`). The function that it gives
// takes an answer that the job lets Dez send again (`RetriedPoll`), logs
// the try, and gives the wait before the next poll; it throws the error of
// the answer when the job has no tries left. The wait is the one that the
// answer tells, else Dez's own: twice the poll time, and twice as long at
// each try (10, 20, 40, 80, 160 seconds). It is never less than the poll
// time, so that a `Retry-After: 0` makes no tight loop; never more than
// the budget that is left; and never past the deadline of the job, after
// which the next request throws the time-out (`jobTimeoutError`). The
// budget is in memory: a resume after a restart of Dez gets a new one, as
// it gets a new time limit.
export function pollRetries(run: ClipRun, jobId: string): (retry: RetriedPoll['retry']) => number {
  let tries = 0
  let waitedMs = 0
  return ({ error, waitMs }) => {
    const budgetLeftMs = POLL_RETRY_TIME_MS - waitedMs
    if (tries === POLL_RETRY_COUNT || budgetLeftMs <= 0) throw error
    tries += 1
    const timeLeftMs = Math.max(run.deadline - Date.now(), 0)
    const wait = Math.min(Math.max(waitMs ?? JOB_POLL_INTERVAL_MS * 2 ** tries, JOB_POLL_INTERVAL_MS), budgetLeftMs, timeLeftMs)
    waitedMs += wait
    // A wait that ends at the deadline is the last one: the next request
    // throws the time-out, and asks nothing.
    const next = wait === timeLeftMs ? 'the job reaches its time limit first' : `it asks again in ${Math.round(wait / 1000)} s`
    console.error(`The clip job ${jobId} of ${run.provider.name} answered HTTP ${error.status}, which Dez may try again: ${next} (try ${tries} of ${POLL_RETRY_COUNT}):`, error)
    return wait
  }
}

// Waits `waitMs` before the next request for a job's state. Rejects at
// once when the caller stops the job.
export function jobPollDelay(signal: AbortSignal | undefined, waitMs = JOB_POLL_INTERVAL_MS): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted()
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, waitMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
