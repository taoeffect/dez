import sbp from '@sbp/sbp'
import type { StoredProviderJob } from '../model/persistence/types'
import { modelRefKey } from '../model/chat/modelRef'
import { chatRequestPrice, type RequestPrice } from '../model/chat/moneyLimit'
import { failedChatRequestCost, type ChatUsage } from '../model/providers/chatUsage'
import { TooManyImagesError, tooManyImagesMessage } from '../model/providers/clipImages'
import { InputImageError, isProviderRefusal, notMadeJobCost } from '../model/providers/errors'
import { getProvider } from '../model/providers/registry'
import type { MediaProgress, ProviderGenerateMediaResult, ProviderStreamChatResult } from '../model/providers/streamTypes'
import type { GeneratedClip, GeneratedMedia, ModelInfo, TranscriptTimes } from '../model/providers/types'
import { requestImageCount } from '../model/streams/pictureBudget'
import type { StreamMessage } from '../model/streams/types'
import { conversationWorkFolder } from '../model/tools/conversationWork'
import { unreadableImageText } from '../model/tools/imageTool'
import {
  answerIsCut,
  IMAGE_NOT_SAVED_TEXT,
  INVOCATION_READS_INPUTS,
  invocationAnswerStateText,
  invocationAnswerText,
  invocationFailedText,
  invocationStateText,
  invocationTextResult,
  invocationTimesResult,
  transcriptTimesFileName,
  transcriptTimesJson,
  undrawnImageText,
  type ChatInvocation,
  type MediaInvocation,
  type ModelInvocation,
} from '../model/tools/modelInvoke'
import { TOOL_DEFINITIONS } from '../model/tools/registry'
import { ToolError } from '../model/tools/types'
import { ExplainedError } from '../utils/errorText'
import { logRequest } from './diagnostics/requestLog'
import { chatClipParts } from './chatClips'
import { discardMadeAssets, generatedClipAsset, type JobOutcome, type JobReport, type JobWork, type MadeAsset } from './jobs'

// The request of a `model_invoke` call (model/tools/modelInvoke.ts), as the
// work of a job of the reply (jobs.ts). This module registers no selector:
// the `model_invoke` runner (tools.ts) starts the work, after the checks
// of the call (`modelInvocation`).

// The failure of a request as the error of its job: a `ToolError` whose
// text the calling model reads, for a failure that Dez knows (a refusal of
// the money limit is one already). Any other error stays as it is, and the
// job then tells only that Dez did not expect it (its text can hold a
// local path). `model` is the invoked model, and `imageIds` the id of each
// input image by its path.
function invocationError({ model, imageIds }: { model: Pick<ModelInfo, 'name'>, imageIds: ReadonlyMap<string, string> }, error: unknown): unknown {
  if (error instanceof ToolError) return error
  if (error instanceof InputImageError) {
    // Never the error's own text: it names the file, and the name of a
    // linked file is private.
    const id = imageIds.get(error.path)
    if (id === undefined) return error
    return new ToolError(error.problem === 'notDrawn' ? undrawnImageText(id) : unreadableImageText(id), '', { cause: error })
  }
  if (error instanceof TooManyImagesError) return new ToolError(tooManyImagesMessage(model.name, error, 'model'), '', { cause: error })
  if (error instanceof ExplainedError) return new ToolError(invocationFailedText(model.name, error.message), '', { cause: error })
  return error
}

/** What the caller of `invokeModel` lets the invoked model do. */
export interface InvocationRights {
  /** The money gate of the tab of the call (`ToolRunContext.checkMoney`),
   *  which the work calls right before its paid request goes: a throw (a
   *  `ToolError`) stops the request. The job can run long after the call,
   *  so the call alone does not check enough. */
  checkMoney(price: RequestPrice): void
  /** Whether an invoked text model gets the Dez tools: the internal
   *  `tools_allowed` rule. It is no argument of the tool, so no model can
   *  set it. The `model_invoke` runner passes `false`, because its caller
   *  is a text model: the request then holds no tools array (and never a
   *  system prompt or a conversation), so the invoked model cannot call a
   *  tool or invoke a model in its turn. One call is one request.
   *
   *  The type holds only `false`, because `true` needs more than the tools
   *  array: a tool loop for the invoked model (its request rounds, a
   *  `ToolRunContext` of its own, a limit on the depth of the calls), which
   *  Dez does not have. Widen the type together with that loop. */
  toolsAllowed: false
}

// The result text of a transcription that came with `times`. Dez writes the
// times into the work folder of the conversation, as a long clip has too
// many words for the result of a job. A write that fails loses only the
// times: the text came, and the request is paid, so the job does not fail.
async function timesResultText({ provider, model, request }: MediaInvocation, conversationId: string, text: string, times: TranscriptTimes): Promise<string> {
  // The one source clip of the request (`ModelInfo.clips`).
  const clipId = request.clips[0]?.id
  if (clipId === undefined) return invocationTextResult(text)
  const folder = conversationWorkFolder(conversationId)
  if (folder === null) return invocationTimesResult(text, clipId, times, { problem: 'noWorkFolder' })
  const modelRef = { providerId: provider.id, modelId: model.id }
  const name = transcriptTimesFileName(clipId, modelRef)
  try {
    // Only the user can open the folder; a save makes a missing folder with
    // the default mode.
    await sbp('dez.native/createFolder', folder, 'app')
    await sbp('dez.native/saveAppFile', `${folder}/${name}`, transcriptTimesJson({ clipId, model: modelRefKey(modelRef), text, times }), 'app')
  } catch (error) {
    console.error('Failed to write the times of a transcription into the work folder of its conversation:', error)
    return invocationTimesResult(text, clipId, times, { problem: 'notWritten' })
  }
  return invocationTimesResult(text, clipId, times, { name })
}

// The price of a request with the price of its paid uploads: unknown when
// either one is unknown.
function withUploadCost(uploadCost: number | null, usd: number | null): number | null {
  return uploadCost === null || usd === null ? null : uploadCost + usd
}

// The one media request of `invocation`, as the work of its job.
// - An image is saved in the generated image folder, and a clip stays at
//   the provider's URL or in a temp copy, as in a reply of a media model.
// - A text (a transcription, lyrics) is the result text of the job. A
//   transcription asks for the times of its words, which go into a file in
//   the work folder of `conversationId` (`timesResultText`).
// - `report` gets each step of the request, with the provider's own job id
//   as soon as there is one, and the provider's job (`JobReport`) when the
//   provider runs the request as a job: a restart of Dez asks for it again
//   (`resumeModelInvocation`).
// - `reportCost` gets the quote when the request goes, then the cost of
//   the result. A request that the provider refused counts 0, as a refused
//   request costs nothing, and a job that the provider ended with nothing
//   made counts the price that its answer told (`notMadeJobCost`). Any other
//   failure keeps the quote, and so does a failure after the provider
//   started its job (a poll, the download, an answer that Dez cannot use,
//   the time limit): the provider can have taken the money. A stopped or
//   timed-out job keeps its quote too: `TabJobs` takes no report after the
//   end of a job.
// - The paid uploads of the input images and clips (`uploaded`) come
//   before the request, and the provider took their money at once: each
//   report adds their price, also that of a refused request. `TabJobs`
//   keeps one cost for each job, so the sum is that one cost.
async function invokeMediaModel(invocation: MediaInvocation, conversationId: string, signal: AbortSignal, report: JobReport, reportCost: (usd: number | null) => void, { checkMoney }: InvocationRights): Promise<JobOutcome> {
  const { provider, model, kind, request, parameters, timeoutMs } = invocation
  report(INVOCATION_READS_INPUTS)
  let sent = false
  let quote: number | undefined
  // The provider runs the request as a job of its own, which it bills.
  let queued = false
  // The price of the paid uploads; null when the price of one is unknown.
  let uploadCost: number | null = 0
  const reportWithUploads = (usd: number | null) => reportCost(withUploadCost(uploadCost, usd))
  let result: ProviderGenerateMediaResult
  try {
    result = await sbp('dez.provider/generateMedia', {
      providerId: provider.id,
      modelId: model.id,
      kind,
      prompt: request.prompt,
      ...(request.lyrics !== undefined && { lyrics: request.lyrics }),
      images: request.images,
      clips: request.clips,
      ...(kind === 'transcription' && { wordTimes: true as const }),
      parameters,
      signal,
      timeoutMs,
      // The quote is known only here, and the hold of the quote
      // (`reportCost` at `sent`) comes in the same tick.
      beforeSend: (usd: number | undefined) => checkMoney({ kind: 'quote', usd: usd ?? null }),
      onProgress: (progress: MediaProgress) => {
        // A free upload is no paid request: it gives no report.
        if (progress.phase === 'uploaded' && progress.cost !== 0) {
          uploadCost = withUploadCost(uploadCost, progress.cost ?? null)
          reportCost(uploadCost)
        }
        if (progress.phase === 'sent') {
          sent = true
          quote = progress.quote
          reportWithUploads(progress.quote ?? null)
        }
        let providerJob: StoredProviderJob | undefined
        if (progress.phase === 'queued') {
          queued = true
          if (progress.jobId !== null && progress.resume) {
            providerJob = {
              providerId: provider.id,
              modelId: model.id,
              kind,
              jobId: progress.jobId,
              resume: progress.resume,
              ...(quote !== undefined && { quote }),
              ...(uploadCost !== 0 && { uploadCost }),
              ...(progress.sentAt !== undefined && { sentAt: progress.sentAt }),
            }
          }
        }
        // A request that waits for its turn at the provider is a queued job,
        // whose time limit waits too; the next step ends the wait.
        report(invocationStateText(provider.name, progress), { queued: progress.phase === 'waiting', ...(providerJob && { providerJob }) })
      },
      reader: 'model',
    }) as ProviderGenerateMediaResult
  } catch (error) {
    const notMadeCost = notMadeJobCost(error)
    if (sent && !queued && isProviderRefusal(error)) reportWithUploads(0)
    else if (sent && notMadeCost !== undefined) reportWithUploads(notMadeCost)
    throw invocationError(invocation, error)
  }
  reportWithUploads(result.cost ?? null)
  const assets = await resultAssets(result, signal)
  if (signal.aborted || result.text === undefined) return { text: '', isError: false, assets }
  return { text: result.times ? await timesResultText(invocation, conversationId, result.text, result.times) : invocationTextResult(result.text), isError: false, assets }
}

// The images and the clips of a media request as the assets of its job: an
// image is saved in the generated image folder, and a clip stays at the
// provider's URL or in a temp copy, as in a reply of a media model. An
// abort cancelled the request, which can end the body of an image early:
// a cut image is never saved. A clip that still came is whole, and
// `TabJobs` deletes its temp copy.
async function resultAssets(result: ProviderGenerateMediaResult, signal: AbortSignal): Promise<MadeAsset[]> {
  const assets = result.clips.map(generatedClipAsset)
  if (signal.aborted) return assets
  try {
    for (const image of result.media) {
      assets.push({ kind: 'image', path: await sbp('dez.controller/images/save', image.bytes, image.mediaType, { folder: 'generated' }) as string })
    }
  } catch (error) {
    // images/save logged the failure and showed its error toast.
    await discardMadeAssets(assets)
    throw new ToolError(IMAGE_NOT_SAVED_TEXT, '', { cause: error })
  }
  return assets
}

/** The work of a `model_invoke` job of an earlier start of Dez, whose
 *  provider ran its job while Dez was closed (`TabJobs.restore`): asks the
 *  provider for the job `providerJob` again, with no new paid request
 *  (`ProviderGenerateMediaInput.resume`), and gives what the job made as
 *  the work of the first start does (`invokeModel`). `timeoutMs` is the
 *  time limit of the job, which starts again. The job holds the price of
 *  the first start (`StoredJob.cost`); `reportCost` gets the cost of the
 *  result with the price of the uploads, as at the first start. A provider
 *  that is gone (a deleted custom provider) fails the job with a text for
 *  the model. */
export function resumeModelInvocation(providerJob: StoredProviderJob, timeoutMs: number): JobWork {
  return async (signal, report, reportCost) => {
    const { providerId, modelId, kind, resume, quote, sentAt, uploadCost = 0 } = providerJob
    const provider = getProvider(providerId)
    const model = { name: (sbp('dez.model/modelCache/model', providerId, modelId) as ModelInfo | null)?.name ?? modelId }
    if (provider === null) {
      throw new ToolError(`The provider of ${model.name} is gone (the user deleted it, or Dez does not have it any more), so Dez cannot ask it for the output of this job. `
        + `Its job id at the provider was ${providerJob.jobId}. Tell the user, or call another model.`)
    }
    const reportWithUploads = (usd: number | null) => reportCost(withUploadCost(uploadCost, usd))
    let result: ProviderGenerateMediaResult
    try {
      result = await sbp('dez.provider/generateMedia', {
        providerId,
        modelId,
        kind,
        prompt: '',
        resume: { data: resume, ...(quote !== undefined && { quote }), ...(sentAt !== undefined && { sentAt }) },
        signal,
        timeoutMs,
        onProgress: (progress: MediaProgress) => report(invocationStateText(provider.name, progress)),
        reader: 'model',
      }) as ProviderGenerateMediaResult
    } catch (error) {
      const notMadeCost = notMadeJobCost(error)
      if (notMadeCost !== undefined) reportWithUploads(notMadeCost)
      throw invocationError({ model, imageIds: new Map() }, error)
    }
    reportWithUploads(result.cost ?? null)
    const assets = await resultAssets(result, signal)
    // The times of a text go to a file named by the id of the clip, which
    // the saved job does not keep, so a resumed text comes without them.
    if (signal.aborted || result.text === undefined) return { text: '', isError: false, assets }
    return { text: invocationTextResult(result.text), isError: false, assets }
  }
}

// The one chat request of `invocation`, as the work of its job: the one
// user message, with the toggles that the user set for the provider, and
// nothing of the conversation (no earlier message, no system prompt, no
// conversation id for the provider's prompt cache).
// - The answer text is the result text of the job, up to its size limit
//   (`answerIsCut`). The thinking of the model is dropped.
// - An image of the answer is saved in the generated image folder, as in a
//   reply of a chat model that makes images, and the audio of the answer
//   stays in its temp copy, as the clip of a media request. `keepAsset`
//   gets each one at once, as the answer can go on long after it.
// - `report` gets the count of the characters of the answer so far, after
//   a state while Dez makes the copies of the clips (chatClips.ts).
// - `reportCost` gets null when the request goes, then its cost, when the
//   provider or the model's list price tells it. A request that failed
//   after it went costs what `failedChatRequestCost` tells (0 for a
//   refused request); one that failed before it went never calls it.
// - The developer's request log gets one row for a request that went
//   (`logRequest`), with `tabId`, the tab of the call.
async function invokeTextModel(
  invocation: ChatInvocation,
  tabId: string,
  signal: AbortSignal,
  report: (state: string) => void,
  reportCost: (usd: number | null) => void,
  keepAsset: (asset: MadeAsset) => void,
  { toolsAllowed, checkMoney }: InvocationRights,
): Promise<JobOutcome> {
  const { provider, model, imageOutput, audioOutput, providerSettings } = invocation
  const requestId = crypto.randomUUID()
  const cancelRequest = () => {
    sbp('dez.http/cancelStream', requestId).catch((error: unknown) => console.error('Failed to cancel the request of an invoked model:', error))
  }
  const assets: MadeAsset[] = []
  const keep = (asset: MadeAsset) => {
    assets.push(asset)
    keepAsset(asset)
  }
  let answer = ''
  let imageNotSaved = false
  let sent = false
  if (typeof invocation.content !== 'string' && invocation.content.some((part) => part.type === 'clip')) report(INVOCATION_READS_INPUTS)
  // Before the money check: no request went, so the job counts no cost.
  const content = await chatClipParts(invocation.content, model.name, provider.chatClips, signal)
  const messages: StreamMessage[] = [{ role: 'user', content }]
  const startedAt = Date.now()
  // The end of the request, with the price that the job counts and the
  // tokens that the provider told: for the job, and for the developer's
  // request log.
  const countRequest = (cost: number | null, usage?: ChatUsage) => {
    reportCost(cost)
    logRequest({ tabId, kind: 'model_invoke', model: { providerId: provider.id, modelId: model.id }, startedAt, usage, cost, imageCount: requestImageCount(messages) })
  }
  report(invocationAnswerStateText(0))
  // Outside the try: no request went, so the job counts no cost.
  checkMoney(chatRequestPrice(model.price))
  try {
    const result = await sbp('dez.provider/streamChat', {
      providerId: provider.id,
      modelId: model.id,
      messages,
      tools: toolsAllowed ? TOOL_DEFINITIONS : [],
      imageOutput,
      audioOutput,
      providerSettings,
      requestId,
      // A stop of the reply and the time limit of the job end the request.
      signal,
      // The calling model reads the text of a request that failed.
      reader: 'model',
      onSent: () => {
        sent = true
        reportCost(null)
      },
      onThinking: () => {},
      onToken: (token: string) => {
        if (answerIsCut(answer)) return
        answer += token
        report(invocationAnswerStateText(answer.length))
        // The result holds no more text, so the user must not pay for
        // more. A model that makes images or audio can still give them
        // after its text, so only a request for text ends here. The cancel
        // ends the answer with no error (`dez.provider/streamChat`).
        if (answerIsCut(answer) && !imageOutput && !audioOutput) cancelRequest()
      },
      onImage: async (image: GeneratedMedia) => {
        // The job ended: `TabJobs` takes no result any more.
        if (signal.aborted) return
        try {
          keep({ kind: 'image', path: await sbp('dez.controller/images/save', image.bytes, image.mediaType, { folder: 'generated' }) as string })
        } catch (error) {
          // images/save logged the failure and showed its error toast.
          imageNotSaved = true
          throw error
        }
      },
      // Also after the end of the job: `TabJobs` then deletes the temp
      // copy, as it does with any asset of a result that came too late.
      onClip: (clip: GeneratedClip) => {
        keep(generatedClipAsset(clip))
      },
    }) as ProviderStreamChatResult
    countRequest(result.cost ?? null, result.usage)
  } catch (error) {
    if (sent) countRequest(failedChatRequestCost(error))
    // An error of `onImage` does not end the request by itself. And
    // `TabJobs` reads no assets of a failed job, so the images and the
    // clip that this job saved go here.
    cancelRequest()
    await discardMadeAssets(assets)
    throw imageNotSaved ? new ToolError(IMAGE_NOT_SAVED_TEXT, '', { cause: error }) : invocationError(invocation, error)
  }
  // An abort after the first bytes of the answer ends it early with no
  // error: the text is not whole. `TabJobs` deletes the saved images and
  // the clip.
  if (signal.aborted) return { text: '', isError: false, assets }
  return { text: invocationAnswerText(answer), isError: false, assets }
}

/** The work of the job of a `model_invoke` call (`JobWork`): sends the one
 *  request of `invocation` (a media request, or a chat request to a text
 *  model), and gives what the model made. `tabId` is the tab of the call,
 *  which the developer's request log names, `conversationId` the
 *  conversation of that tab, whose work folder gets the times of a
 *  transcription, and `rights` is what the caller lets the invoked model
 *  do (the money limit of the tab, and the tools of an invoked text model).
 *
 *  - An image and a clip are the assets of the job. The reader of the
 *    job's result writes them into the reply (`writeJobAssets`), with a
 *    new id each.
 *  - A text (a transcription, lyrics, the answer of a text model) is the
 *    result text of the job. It is never written into the reply: the
 *    calling model decides what the user sees.
 *  - `report` gets how far the request is, `reportCost` the price of the
 *    paid request, and `keepAsset` the files that the work keeps while it
 *    goes on (`JobWork`).
 *
 *  Rejects with a `ToolError` for a failure that Dez knows
 *  (`invocationError`), and for a refusal of the money limit, before the
 *  request goes; `TabJobs` logs it with its cause. When `signal`
 *  aborts (the job timed out, or Dez stopped it), the request ends,
 *  `TabJobs` takes no result and no error any more, and it deletes the
 *  files of a result that still comes. */
export function invokeModel(
  invocation: ModelInvocation,
  { tabId, conversationId }: { tabId: string, conversationId: string },
  signal: AbortSignal,
  report: JobReport,
  reportCost: (usd: number | null) => void,
  keepAsset: (asset: MadeAsset) => void,
  rights: InvocationRights,
): Promise<JobOutcome> {
  return invocation.kind === 'chat'
    ? invokeTextModel(invocation, tabId, signal, report, reportCost, keepAsset, rights)
    : invokeMediaModel(invocation, conversationId, signal, report, reportCost, rights)
}
