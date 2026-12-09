import sbp from '@sbp/sbp'
import type { DecodedAudio } from '../chat/audioCut'
import { drawnMediaType, wholeImageDrawing, type DrawnImage, type ImageDrawing, type ImageSize } from '../chat/imageDrawing'
import { IMAGE_FOLDERS, imageMediaType, isImageMediaType, isLinkedImagePath, storedImageFile, type ImageMediaType } from '../chat/images'
import { canonicalMediaType, ClipReadError, type ClipReadProblem } from '../chat/mediaFiles'
import { mp4DurationSeconds } from '../chat/mp4Duration'
import { SHOWN_PICTURE_FOLDER, SHOWN_PICTURE_GONE_NOTE, type ShownPicture } from '../chat/shownPictures'
import type { MessagePart } from '../chat/types'
import { modelRefKey } from '../chat/modelRef'
import type { ModelCache } from '../persistence/types'
import { untilAborted } from '../../utils/abort'
import { bytesToBase64 } from '../../utils/base64'
import { byteSizeText } from '../../utils/byteSize'
import { seriesText } from '../../utils/seriesText'
import { ExplainedError, explainedError, rawErrorText, REPORT_ADVICE } from '../../utils/errorText'
import { fileNameOf } from '../../utils/fileName'
import { isFresh } from '../../utils/freshness'
import { secret, type Secret } from '../../utils/secret'
import { responseOk, sanitizeErrorText } from '../../utils/protocol/errors'
import { nativeResponseJson, nativeResponseText, readNativeChunkBytes, type NativeHttpRequest, type NativeHttpResponse, type NativeHttpStreamResult } from '../../utils/protocol/nativeHttp'
import { saveChatAudio } from './chatAudio'
import { chatImageCopies, chatImageKey } from './chatImageCopies'
import { chatRequestCost } from './chatUsage'
import { clipFileProblem, clipLink, clipTagProblem, hasLengthRules, largeClipLink, missingClipProblem, wavCopyReason, wavCopyText, type ClipAttachment, type ClipUse, type InputClipRules, type WavCopyReason } from './clipInputs'
import { imageBytesProblem, inputImageRulesFor, missingImageProblem } from './clipImages'
import { JOB_POLL_INTERVAL_MS, JOB_TIMEOUT_MS, jobPollDelay, pollRetries, sendClipRequest, sendJobRequest, uploadInputFiles, type ClipRun, type JobRun } from './clipRequests'
import { assertProviderResponseOk, explainedProviderError, InputImageError, JobNotMadeError, providerConnectionError, UnusableAnswerError, withoutLinks } from './errors'
import { generatedImage, generatedImageFromUrl } from './generatedImages'
import { chatImageDrawing, imageFit, type ImageSizeRules } from './imageSize'
import { knownLimitsOf, type KnownLimit } from './knownLimits'
import { learnedImageLimitRow, learnedImagesProblem } from './learnedImageLimit'
import { jsonBody } from './mediaFormatParts'
import type { AnswerCost, ClipEntryPrice, ClipJob, ImageJob, InputClipPart, InputUploadFile, MediaWireRequest, TextJob, TextResult } from './mediaFormats'
import { takeMediaTurn, takeMediaTurnNow } from './mediaTurns'
import { cappedModelDocs, DOCS_LIFETIME_MS, type ModelDocs } from './modelDocs'
import { effectiveParameterValues, missingValueProblem, type ParameterValues } from './modelParameters'
import { inputLengthCost, textLengthCost, type ClipLength, type LoadedModelPrice, type PriceQuote } from './modelPrices'
import { modelToggles } from './modelToggles'
import type { ChatRequestModel, Provider, ProviderChatRequest } from './provider'
import { getProvider, listProviders, requireProvider } from './registry'
import type { RequestReader } from './requestReader'
import { assertStreamResponseOk, streamProviderTokens } from './streaming'
import type { MediaProgress, ProviderChatInputMessage, ProviderGenerateMediaInput, ProviderGenerateMediaResult, ProviderMediaQuote, ProviderMediaQuoteInput, ProviderStreamChatInput, ProviderStreamChatResult } from './streamTypes'
import { CLIP_KINDS, ProviderNotConfiguredError, effectiveRequest, isClipKind, isTextKind, type ChatImagePart, type ChatMessage, type ChatPart, type ClipKind, type GeneratedClip, type GeneratedMedia, type ModelDisplayNames, type ModelInfo, type ProviderId, type ProviderInfo, type ProviderInputImageRules, type ProviderModelsResult, type ProviderSettingsDescriptor, type TextKind } from './types'
import { unstoredOutputMessage } from './unusableModel'

// The file of a stored image.
interface StoredImage {
  bytes: Uint8Array
  mediaType: ImageMediaType
}

// The video types whose length `mp4DurationSeconds` reads.
const MP4_TYPES: Readonly<Record<string, true>> = { 'video/mp4': true, 'video/quicktime': true }

// The text for `reader` of a clip of a request that Dez could not read
// (`ClipReadError`), by its problem. It names no path and no URL. The
// user can change the message; a model that named the clip in a
// `model_invoke` call can only tell the user, or name another clip.
function clipReadProblemText(clip: ClipAttachment, problem: ClipReadProblem, reader: RequestReader): string {
  const name = `${clip.kind} clip @${clip.id}`
  const modelFix = `Call again only with another clip in place of @${clip.id}.`
  switch (problem) {
    case 'deleted':
      return `The ${name} is gone: its file was deleted, and it has no web address to download it from. `
        + (reader === 'user' ? `Remove @${clip.id} from the message, or name another clip.` : `This is not a fault of the call: tell the user. ${modelFix}`)
    case 'expired':
      return `The ${name} has expired: the provider that made it does not keep it any more, and it was not saved. `
        + (reader === 'user' ? `Remove @${clip.id} from the message, or name another clip.` : `This is not a fault of the call: tell the user. ${modelFix}`)
    case 'unreadable':
      return `Dez could not read the ${name}: its file is gone, Dez may not read it, or its server did not send it (the details tell which). `
        + (reader === 'user' ? 'Check that the clip plays, or name another clip.' : `This is not a fault of the call: tell the user, who can check that the clip plays. ${modelFix}`)
  }
}

// A clip of a request as it goes: by its web address, or as the bytes that
// Dez read, or as its WAV copy (`wavCopy`).
type ClipSource =
  | { clip: ClipAttachment, use: ClipUse, url: string }
  | { clip: ClipAttachment, use: ClipUse, mediaType: string, bytes: Uint8Array, seconds: number | null, wavCopy: WavCopyReason | null }

// The clips of a request to the model `modelName` with the clip rules
// `rules`, as the request sends them: each one read
// (`dez.controller/media/readClip`), with the use of its kind. An audio
// clip goes as a WAV copy when the model does not take its type, or when
// it goes in an upload of the provider (`uploaded`), which is public
// (`wavCopyReason`).
// A clip of a kind that the model takes only by its web address
// (`urlOnly`) goes by its link (`clipLink`), unread: `clipTagProblem` let
// only one with a working link through. A clip of a kind that the model
// takes as data and by a link (`takesLinks`) is read all the same, so
// that Dez checks its file: one larger than `maxBytes` goes by its link
// while the link works, with no size rule (`ReadInputClip.byLink`), but
// with the length rules. A WAV copy has no link.
// Rejects with the text for `reader` when a clip cannot be read or
// converted, and when its length or size breaks a rule (`clipFileProblem`):
// all before a paid request. The length of an audio clip comes from its
// decode, and the length of a video from its MP4 header; a clip whose
// length Dez cannot tell gets no length check. An audio clip is decoded
// only for its WAV copy, a length rule of the model, or a price by its
// length (`measureAudio`): a decode holds all its samples in memory, so a
// long recording that a model writes down is decoded only for its price.
// A stop of `signal` ends the download of a clip from its URL, and
// rejects with the stop. Gives the parts, and the length of each clip, in
// the order of `clips`, for a price by the length of an input clip
// (`inputLengthCost`) or by the inputs (`QuoteInputs`).
async function inputClipParts(
  modelName: string,
  rules: InputClipRules | undefined,
  clips: readonly ClipAttachment[],
  uploaded: boolean,
  measureAudio: boolean,
  signal: AbortSignal | undefined,
  reader: RequestReader,
): Promise<{ parts: InputClipPart[], lengths: ClipLength[] }> {
  const now = Date.now()
  const sources = await Promise.all(clips.map(async (clip): Promise<ClipSource> => {
    const kindRules = rules?.[clip.kind]
    // `clipTagProblem` refused a clip of a kind with no rules before this.
    if (!kindRules) throw new Error(`The model takes no ${clip.kind} clip.`)
    if (kindRules.urlOnly) {
      const link = clipLink(clip, now)
      if (link === null) throw new Error(`The ${clip.kind} clip @${clip.id} has no working web address.`)
      return { clip, use: kindRules.use, url: link }
    }
    let file: Blob
    try {
      file = await sbp('dez.controller/media/readClip', clip, { signal }) as Blob
    } catch (error) {
      // A stopped read did not fail.
      if (signal?.aborted) throw error
      console.error(`Failed to read the ${clip.kind} clip @${clip.id} of a media request:`, error)
      if (!(error instanceof ClipReadError)) throw error
      throw new ExplainedError(clipReadProblemText(clip, error.problem, reader), error.details, { cause: error })
    }
    const mediaType = canonicalMediaType(clip.type)
    if (clip.kind === 'video') {
      const bytes = new Uint8Array(await file.arrayBuffer())
      return { clip, use: kindRules.use, mediaType, bytes, seconds: MP4_TYPES[mediaType] ? mp4DurationSeconds(bytes) : null, wavCopy: null }
    }
    const wav = wavCopyReason('audio', kindRules, clip.type, uploaded)
    if (wav === null && !hasLengthRules(kindRules) && !measureAudio) {
      return { clip, use: kindRules.use, mediaType, bytes: new Uint8Array(await file.arrayBuffer()), seconds: null, wavCopy: null }
    }
    const decoded = await (sbp('dez.controller/media/decodeAudio', file, { wav: wav !== null }) as Promise<DecodedAudio>).catch((error: unknown) => {
      console.error(`Failed to decode the audio clip @${clip.id} of a media request:`, error)
      // A clip that goes as it is does not need the decode: its length is
      // then unknown, and the provider checks it. A clip that must go as a
      // copy never goes as its own file.
      if (wav === null) return null
      throw new ExplainedError(
        `${wavCopyText(modelName, clip, wav)} This app cannot decode its audio, so Dez cannot make the copy. Use another audio clip.`,
        rawErrorText(error),
        { cause: error },
      )
    })
    const copy = decoded?.wav ?? null
    const bytes = copy ?? new Uint8Array(await file.arrayBuffer())
    return { clip, use: kindRules.use, mediaType: copy ? 'audio/wav' : mediaType, bytes, seconds: decoded?.seconds ?? null, wavCopy: copy && wav }
  }))
  // The link of each clip that goes by it, in the order of `sources`.
  const links = sources.map((source) => {
    const kindRules = rules?.[source.clip.kind]
    return 'bytes' in source && kindRules ? largeClipLink(kindRules, source.clip, source.bytes.length, source.wavCopy !== null, now) : null
  })
  const read = sources.flatMap((source, index) => ('bytes' in source
    ? [{ clip: source.clip, seconds: source.seconds, byteLength: source.bytes.length, ...(source.wavCopy && { wavCopy: source.wavCopy }), ...(links[index] !== null && { byLink: true as const }) }]
    : []))
  const problem = clipFileProblem(modelName, rules, read, reader)
  if (problem !== null) throw new ExplainedError(problem)
  const parts = sources.map((source, index): InputClipPart => {
    if (!('bytes' in source)) return { kind: source.clip.kind, use: source.use, url: source.url }
    const link = links[index]
    return link === null
      ? { kind: source.clip.kind, use: source.use, mediaType: source.mediaType, bytes: source.bytes }
      : { kind: source.clip.kind, use: source.use, url: link }
  })
  return { parts, lengths: sources.map((source) => ({ kind: source.clip.kind, seconds: 'seconds' in source ? source.seconds : null })) }
}

// The stored key, or null when there is none. Throws for GitHub Copilot when
// the user is not signed in.
export async function providerSecret(providerId: ProviderId): Promise<Secret<string> | null> {
  const value = await sbp('dez.native/getProviderSecret', providerId) as string | null
  return value ? secret(value) : null
}

async function refreshCopilotSecret(): Promise<Secret<string>> {
  const value = await sbp('dez.native/getCopilotChatToken') as { token: string }
  return secret(value.token)
}

// Providers that do not require a key send requests without auth headers
// when no key is stored, or when the key store cannot be read (like
// dez.provider/infos, which then treats them as configured).
async function requestSecret(provider: Provider, refreshCopilot = false): Promise<Secret<string> | null> {
  const copilot = provider.config.auth === 'githubCopilot'
  let value: Secret<string> | null
  try {
    value = refreshCopilot ? await refreshCopilotSecret() : await providerSecret(provider.id)
  } catch (error) {
    console.error(`Failed to read the API key of provider ${provider.id}:`, error)
    if (provider.requiresKey) throw secretReadError(provider, copilot, error)
    value = null
  }

  if (!value && provider.requiresKey) {
    throw new ProviderNotConfiguredError(provider.id, provider.name, copilot)
  }

  return value
}

// The native text does not tell the cause of a failed Copilot token
// request (no sign-in, an expired one, or no connection), so the text names
// each with its fix.
function secretReadError(provider: Provider, copilot: boolean, error: unknown): ExplainedError {
  const name = provider.name
  const explanation = copilot
    ? `Dez could not get a sign-in token from ${name}. If you did not sign in to ${name}, or the sign-in has expired, sign in to ${name} in Settings › Providers. Else check the internet connection, then try again.`
    : `Dez could not read the API key of ${name}. Enter the API key of ${name} again in Settings › Providers. If Dez cannot save it either, its key file is damaged or locked: the details below tell what failed.`
  return new ExplainedError(explanation, sanitizeErrorText(rawErrorText(error)), { cause: error })
}

// The messages with the bytes of each image part and each picture part,
// read once for the request and its Copilot retry. The app folder is read
// only when a message has an image. A clip part holds its bytes already.
async function readMessageImages(messages: ProviderChatInputMessage[]): Promise<ChatMessage[]> {
  let appDir: Promise<string> | undefined
  const readPart = async (part: MessagePart): Promise<ChatPart> => {
    if (part.type === 'text' || part.type === 'audio' || part.type === 'video') return part
    if (part.type === 'picture') return shownPicturePart(part.picture)
    appDir ??= sbp('dez.native/getAppDir') as Promise<string>
    const { bytes, mediaType } = await chatImage(part.path, await appDir)
    return { type: 'image', mediaType, data: bytesToBase64(bytes) }
  }

  return Promise.all(messages.map(async (message): Promise<ChatMessage> => {
    if (message.role !== 'user') return message
    const { content } = message
    return { role: 'user', content: typeof content === 'string' ? content : await Promise.all(content.map(readPart)) }
  }))
}

// The picture of an `asset_view` call as a request sends it: the bytes of
// its saved copy (chat/shownPictures.ts), which are the same at each read,
// so each request of the conversation sends the same picture. A copy that
// is gone or that Dez cannot read (a user can delete the file by hand)
// never fails the request, as no reply of the conversation could go on
// then: a note goes in its place, after the label of the picture.
async function shownPicturePart(picture: ShownPicture): Promise<ChatPart> {
  try {
    const mediaType = imageMediaType(picture.file)
    if (!mediaType) throw new Error('The copy has no image type that Dez sends')
    const bytes = await sbp('dez.native/loadAppFileBytes', `${SHOWN_PICTURE_FOLDER}/${picture.file}`) as Uint8Array
    return { type: 'image', mediaType, data: bytesToBase64(bytes) }
  } catch (error) {
    console.error(`Failed to read the copy ${picture.file} of a picture that a tool showed:`, error)
    return { type: 'text', text: SHOWN_PICTURE_GONE_NOTE }
  }
}

// The image of a reference: a stored image of this Dez folder
// (`storedImageFile`), which the folders that dez.controller/images/save
// writes hold, or a linked file (`isLinkedImagePath`), a dropped file that
// Dez reads where it is. Only a user message has linked references
// (`findImageReferences`). So a stored reference copied from another home
// or machine fails like a missing file, as it shows in the editor. The
// error (an `InputImageError`, which keeps the path for a caller that
// names the image in another way) names only the file, like the editor's
// broken-image box; the log has the cause.
async function readRequestImage(path: string, appDir: string): Promise<StoredImage> {
  const linked = isLinkedImagePath(path)
  try {
    if (linked) {
      const file = await sbp('dez.controller/images/readFile', path) as File
      // The asset protocol tells the type from the bytes, so a file whose
      // extension does not match its bytes goes with the right type.
      const mediaType = isImageMediaType(file.type) ? file.type : imageMediaType(path)
      if (!mediaType) throw new Error(`The linked image has no image type that Dez sends (${file.type})`)
      return { bytes: new Uint8Array(await file.arrayBuffer()), mediaType }
    }
    const file = storedImageFile(path, appDir)
    const mediaType = imageMediaType(path)
    if (!file || !mediaType) {
      throw new Error(`The image is not in an image folder of ${appDir} (${Object.values(IMAGE_FOLDERS).join(', ')})`)
    }
    return { bytes: await sbp('dez.native/loadAppFileBytes', file) as Uint8Array, mediaType }
  } catch (error) {
    console.error(`Failed to read the image ${path}:`, error)
    throw new InputImageError(path, 'unreadable', linked
      ? `The image file ${fileNameOf(path)} is gone or moved, or Dez cannot read it. Drop the image again, or remove its reference from the message.`
      : `The image file ${fileNameOf(path)} is missing, or Dez cannot read it. Paste the image again, or remove its reference from the message.`)
  }
}

// The error of an SVG image of a request that the webview could not draw
// as a PNG copy, which is logged here. An SVG with HTML in it (a
// `foreignObject`) taints the canvas, so WebKit gives no copy of it. No
// form of such an image can go, so its request is refused.
function svgNotDrawnError(path: string, error: unknown): InputImageError {
  console.error(`Failed to draw a PNG copy of the SVG image ${path}:`, error)
  return new InputImageError(
    path,
    'notDrawn',
    `Dez cannot send the SVG image ${fileNameOf(path)}. Providers take no SVG images, so Dez sends a PNG copy, and it could not draw one: the file can be damaged, or it holds HTML, which a copy may not show. Remove its reference or mention from the message, or paste a PNG copy of the image in its place.`,
    sanitizeErrorText(rawErrorText(error)),
    { cause: error },
  )
}

// The image that a chat request sends for the image at `path`: the file
// as it is, byte for byte, or a copy that the webview draws
// (`chatImageDrawing`, imageSize.ts): a smaller JPEG of an image with a
// side over `CHAT_IMAGE_SIDE`, and a PNG of an SVG. Only the request gets
// the copy; the stored file and the doc keep the image.
//
// Every later request of the conversation sends the image again, and the
// prompt cache needs the same bytes. So Dez keeps what it found for the
// bytes of a file (`chatImageCopies`), and decodes and draws each file one
// time. The file itself is read for each request: a file that is gone
// fails the request, and a linked file that changed goes as it is now.
// After a copy left the memory, or after an app start, the webview draws
// the same file at the same size to the same bytes.
//
// An image that the webview cannot decode goes as it is, and the
// provider's answer then tells the user what is wrong; nothing is kept of
// it. An SVG that cannot be drawn is refused before the request.
async function chatImage(path: string, appDir: string): Promise<StoredImage> {
  const image = await readRequestImage(path, appDir)
  const sent = await chatImageCopy(path, image) ?? image
  chatImageCopies.noteRequestBytes(path, sent.bytes.length)
  return sent
}

// The queue of the draws of chat images (`chatImageCopy`).
const CHAT_IMAGE_DRAWS = 'dez.provider/chatImageDraws'

// The copy that a chat request sends in place of the file `image` of the
// image at `path`; null for a file that goes as it is (`chatImage`). One
// file at a time: a request reads its images at the same time, the canvas
// of a large image takes much memory, and the second reference of an
// image then finds the copy of the first.
async function chatImageCopy(path: string, image: StoredImage): Promise<StoredImage | null> {
  const key = await chatImageKey(image.bytes, image.mediaType)
  return await sbp('okTurtles.eventQueue/queueEvent', CHAT_IMAGE_DRAWS, async (): Promise<StoredImage | null> => {
    const known = chatImageCopies.get(key)
    if (known !== undefined) return known
    try {
      const file = new Blob([image.bytes], { type: image.mediaType })
      const plan = (size: ImageSize) => chatImageDrawing(size, image.mediaType)
      const drawn = await sbp('dez.controller/images/redraw', file, plan, drawnMediaType(image.mediaType)) as DrawnImage | null
      const copy = drawn && { bytes: drawn.bytes, mediaType: drawn.mediaType }
      chatImageCopies.set(key, copy)
      return copy
    } catch (error) {
      if (image.mediaType === 'image/svg+xml') throw svgNotDrawnError(path, error)
      console.error('Failed to decode an image of a chat request, which goes as it is:', error)
      return null
    }
  }) as StoredImage | null
}

// The image that a media request sends for the stored image at `path`. A
// provider refuses an image that breaks a size rule that it tells
// (`rules`, imageSize.ts), so such an image goes as a new drawing that
// passes the rules: a part of it, at another size (`imageFit`). No
// provider is known to take SVG images, so an SVG always goes as a PNG
// drawing, at its own size when no rule asks for another. Only the request
// gets a drawing; the stored file and the doc keep the image.
//
// Any other image that passes the rules goes as it is, byte for byte, and
// so does every such image of a request with no rules, which is not even
// decoded. One that cannot be drawn (a file that the webview does not
// decode) also goes as it is: the provider's answer then tells the user
// what is wrong. An SVG that cannot be drawn is refused before the
// request, as no form of it can go. `size` is the size of the image that
// goes; null when it was not decoded.
async function requestImage(path: string, appDir: string, rules?: ImageSizeRules): Promise<StoredImage & { size: ImageSize | null }> {
  const image = await readRequestImage(path, appDir)
  const svg = image.mediaType === 'image/svg+xml'
  if (!rules && !svg) return { ...image, size: null }
  let decoded: ImageSize | null = null
  try {
    const file = new Blob([image.bytes], { type: image.mediaType })
    const plan = (size: ImageSize): ImageDrawing | null => {
      decoded = { width: size.width, height: size.height }
      const fit = rules ? imageFit(size, rules) : null
      return fit ?? (svg ? wholeImageDrawing(size) : null)
    }
    const drawn = await sbp('dez.controller/images/redraw', file, plan, drawnMediaType(image.mediaType)) as DrawnImage | null
    return drawn ? { bytes: drawn.bytes, mediaType: drawn.mediaType, size: { width: drawn.width, height: drawn.height } } : { ...image, size: decoded }
  } catch (error) {
    if (svg) throw svgNotDrawnError(path, error)
    console.error('Failed to fit an image to the size rules of the request:', error)
    return { ...image, size: null }
  }
}

// The model as the model cache knows it, for the rule of its toggles
// (modelToggles.ts) and its cache marks. A model that the cache does not
// have is only its id, so every toggle of the provider applies to it, and
// a provider with a rule of the models that take the cache marks
// (`modelCacheMarks`) sends it none.
function requestModel(providerId: ProviderId, modelId: string): ChatRequestModel {
  return (sbp('dez.model/modelCache/model', providerId, modelId) as ModelInfo | null) ?? { id: modelId }
}

async function nativeChatStream(
  provider: Provider,
  input: ProviderStreamChatInput,
  messages: ChatMessage[],
  requestId: string,
  refreshCopilot = false,
): Promise<{ result: NativeHttpStreamResult, thinking: ProviderChatRequest['thinking'] }> {
  const secretValue = await requestSecret(provider, refreshCopilot)
  const { request, thinking } = provider.chatRequest(messages, requestModel(provider.id, input.modelId), secretValue, input.providerSettings, input)
  // The last step before the request: a cancel finds a request only from
  // here on (dez.http/stream keeps it under `requestId` at once), so an
  // abort during the reads above must stop here.
  input.signal?.throwIfAborted()
  input.onSent?.()
  return { result: await sbp('dez.http/stream', request, requestId) as NativeHttpStreamResult, thinking }
}

// The bytes of an image that a reply names by an http(s) URL. The request
// has no provider headers: the URL can name any host, and the API key must
// not go there.
async function fetchReplyImage(provider: Provider, url: string): Promise<Uint8Array> {
  const { response, chunks } = await sbp('dez.http/stream', { method: 'GET', url }) as NativeHttpStreamResult
  await assertStreamResponseOk(provider, response, chunks, false)
  return readNativeChunkBytes(chunks)
}

// The response to a request that is not a stream (a model list, a price),
// whatever its status. Throws when no answer came.
async function providerResponse(provider: Provider, request: NativeHttpRequest): Promise<NativeHttpResponse> {
  try {
    return await sbp('dez.native/httpRequest', request) as NativeHttpResponse
  } catch (error) {
    throw providerConnectionError(provider, error)
  }
}

// The JSON of `response`, a 2xx response of `providerResponse`. Throws for
// any other status, and for an answer that is not JSON (a custom
// provider's base URL can name a web page that answers 2xx with HTML).
function responseJson(provider: Provider, response: NativeHttpResponse): unknown {
  assertProviderResponseOk(response, provider, nativeResponseText(response))
  try {
    return nativeResponseJson<unknown>(response)
  } catch (error) {
    const fix = provider.builtIn
      ? ` Try again later. ${REPORT_ADVICE}`
      : ` Check the base URL of ${provider.name} in Settings › Providers.`
    throw new ExplainedError(`${provider.name} sent an answer that is not JSON, so Dez cannot read it.${fix}`, rawErrorText(error), { cause: error })
  }
}

// The JSON of the 2xx response to a request that is not a stream. Throws
// for any other status, for no answer, and for an answer that is not JSON.
async function jsonResponse(provider: Provider, request: NativeHttpRequest): Promise<unknown> {
  return responseJson(provider, await providerResponse(provider, request))
}

// The most bytes of a text of the docs that Dez reads (`docBodyText`).
// The largest page of APIMart is 36 KB, and its index 56 KB (2026-11-27).
const MAX_DOC_BYTES = 1024 * 1024
// The most candidate pages of a model that Dez fetches
// (`dez.provider/modelDocs`).
const MAX_DOC_PAGES = 4
// The statuses of a doc page that is not there: the index can name a page
// that moved, and another candidate can be the page of the model.
const MISSING_DOC_STATUSES: ReadonlySet<number> = new Set([404, 410])

// The texts of the doc indexes (`mediaApi.docsIndexUrl`) by URL, with the
// time of each fetch: an index is good while it is fresh (DOCS_LIFETIME_MS).
// A fetch that runs serves every caller of its URL, so a panel that opens
// the docs of many models fetches the index once.
const docIndexes = new Map<string, { text: string, at: number }>()
const docIndexFetches = new Map<string, Promise<string>>()

async function docIndexText(provider: Provider, url: string): Promise<string> {
  const known = docIndexes.get(url)
  if (known && isFresh(known.at, Date.now(), DOCS_LIFETIME_MS)) return known.text
  let pending = docIndexFetches.get(url)
  if (!pending) {
    pending = docResponse(provider, url)
      .then((result) => docBodyText(provider, url, result))
      .then((text) => {
        docIndexes.set(url, { text, at: Date.now() })
        return text
      })
      .finally(() => docIndexFetches.delete(url))
    docIndexFetches.set(url, pending)
  }
  return await pending
}

// The errors of the texts of the docs (this one: no answer, or a body that
// broke) are plain errors with the URL: only the log of
// `dez.controller/modelCache/loadDocs` shows them. The texts of errors.ts
// for the user and a model would tell a wrong cause here: an expired file
// link for a 401, 403, 404, or 410, and the base URL of the provider, which
// is not the URL of the docs (`mediaApi.docsIndexUrl`).
function docFetchError(provider: Provider, url: string, error: unknown): Error {
  return new Error(`The docs of ${provider.name} gave no complete answer for ${url}: ${sanitizeErrorText(rawErrorText(error))}`, { cause: error })
}

// The response to the request of a text of the docs
// (`Provider.docRequest`), whatever its status. Throws when no answer came.
async function docResponse(provider: Provider, url: string): Promise<NativeHttpStreamResult> {
  try {
    return await sbp('dez.http/stream', provider.docRequest(url)) as NativeHttpStreamResult
  } catch (error) {
    throw docFetchError(provider, url, error)
  }
}

// The text of a 2xx response of `docResponse` to the request of `url`.
// Throws for any other status, for a body that breaks, and for a body over
// `MAX_DOC_BYTES`: neither the native bridge nor the server caps it.
async function docBodyText(provider: Provider, url: string, { requestId, response, chunks }: NativeHttpStreamResult): Promise<string> {
  if (!responseOk(response)) {
    await sbp('dez.http/cancelStream', requestId)
    throw new Error(`The docs of ${provider.name} answered HTTP ${response.status} for ${url}.`)
  }
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    for await (const chunk of chunks) {
      bytes += chunk.length
      if (bytes > MAX_DOC_BYTES) break
      text += decoder.decode(chunk, { stream: true })
    }
  } catch (error) {
    throw docFetchError(provider, url, error)
  }
  if (bytes > MAX_DOC_BYTES) {
    await sbp('dez.http/cancelStream', requestId)
    throw new Error(`The docs of ${provider.name} sent more than ${byteSizeText(MAX_DOC_BYTES)} for ${url}, the most that Dez reads.`)
  }
  return text + decoder.decode()
}

// The origin of `url`; null for a text that is no URL.
function urlOrigin(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

// The value that a media request sends for each parameter of a model: the
// model's parameters are in the model cache (`ModelInfo.parameters`), and
// `chosen` holds the values that the caller wants (`effectiveParameterValues`).
function parameterValues(providerId: ProviderId, modelId: string, chosen: Readonly<ParameterValues> | undefined): ParameterValues {
  const model = sbp('dez.model/modelCache/model', providerId, modelId) as ModelInfo | null
  return effectiveParameterValues(model?.parameters ?? [], chosen)
}

// Why `dez.provider/mediaQuote` tells no price of a request with `values`:
// the provider prices it only with a value of each field of `needs` that
// it prices (`QuoteNeeds`), and `values` have no such value. For the model
// that reads `model_info`, which can give other values there.
function quoteNeedsText(provider: Provider, needs: readonly string[], values: ParameterValues): string {
  const field = (name: string) => `\`${name}\``
  const value = (name: string) => {
    const set = values[name]
    return `${field(name)} ${JSON.stringify(typeof set === 'string' ? sanitizeErrorText(set, 40) : set)}`
  }
  const unset = needs.filter((name) => values[name] === undefined)
  const unpriced = needs.filter((name) => values[name] !== undefined)
  const has = [
    ...(unset.length > 0 ? [`no ${seriesText(unset.map(field), 'or')}`] : []),
    ...(unpriced.length > 0 ? [`${seriesText(unpriced.map(value), 'and')}, which it does not price`] : []),
  ]
  return `${provider.name} tells the price of a request of this model only for a value of ${seriesText(needs.map(field), 'and')} that it prices, `
    + `and these values have ${has.join(', and ')}. Give ${needs.length === 1 ? 'a value' : 'values'} in \`parameters\` to get the price.`
}

// The input clips of one media request, and the length of each in the
// same order (`inputClipParts`).
interface RequestClips {
  parts: readonly InputClipPart[]
  lengths: readonly ClipLength[]
}

// The price in USD of one media request before it goes, as far as
// Dez can tell it at no cost: a fresh quote of the quote cache, else the
// answer to the provider's free price request (dez.provider/mediaQuote,
// which fills that cache), which gets the prompt and the kind, the use,
// and the length of each input clip of the request (`clips`) for a
// provider that prices them, else, for a price by the length of an input
// clip, that price for the lengths of the input clips, else, for speech
// with a list price per character, that price for the characters of the
// prompt. Undefined when no price is known. A price request that fails is
// only logged: the media request goes all the same. A stop of
// `input.signal` rejects. The cache holds no price that read the inputs
// (`ClipQuoteFormat`), so its price is right for any inputs.
async function mediaRequestQuote(provider: Provider, input: ProviderGenerateMediaInput, values: ParameterValues, model: ModelInfo | null, clips?: RequestClips): Promise<number | undefined> {
  const { kind, modelId, signal } = input
  const cached = sbp('dez.model/modelCache/quote', { providerId: provider.id, modelId, kind, values }) as PriceQuote | null
  if (cached) return cached.usd
  try {
    const request = () => sbp('dez.provider/mediaQuote', {
      providerId: provider.id,
      modelId,
      kind,
      parameters: input.parameters,
      ...(clips && {
        inputs: { prompt: input.prompt, clips: clips.parts.map((part, index) => ({ kind: part.kind, use: part.use, seconds: clips.lengths[index]?.seconds ?? null })) },
      }),
    } satisfies ProviderMediaQuoteInput) as Promise<ProviderMediaQuote | null>
    const quote = await (signal ? untilAborted(request, signal) : request())
    if (quote?.usd !== undefined) return quote.usd
    if (quote?.byInputLength) return inputLengthCost(quote.byInputLength, clips?.lengths ?? [])
  } catch (error) {
    if (signal?.aborted) throw error
    console.error(`Failed to get the price of a request to ${modelId} of ${provider.name}; the request goes with no known price:`, error)
  }
  return kind === 'tts' ? textLengthCost(model?.price, input.prompt) : undefined
}

// The price of a clip or a text request with `values` that the raw
// entries of the model in the model cache tell (`Provider.entryPrice`).
function modelEntryPrice(provider: Provider, kind: ClipKind | TextKind, modelId: string, values: ParameterValues): ClipEntryPrice | undefined {
  const entry = sbp('dez.model/modelCache/rawModel', provider.id, modelId) as unknown
  const mediaEntry = sbp('dez.model/modelCache/rawModel', provider.id, modelId, 'media') as unknown
  return provider.entryPrice(kind, values, entry, mediaEntry)
}

// A request of the media API of `run`, which gets the API key.
type ApiRequest = (wire: MediaWireRequest) => NativeHttpRequest

// Asks for the state of the image job `job` until it ends, then gets its
// images. The first poll waits the poll time, or with `pollNow` goes at
// once: a job that ran while Dez was closed can be done already.
async function imageJobResult(run: JobRun, job: ImageJob, apiRequest: ApiRequest, onDownload: () => void, pollNow: boolean): Promise<{ media: GeneratedMedia[] } & AnswerCost> {
  for (let first = true; ; first = false) {
    if (!(pollNow && first)) await jobPollDelay(run.signal)
    const state = job.state(jsonBody(await sendJobRequest(run, 'images', apiRequest(job.poll), true)))
    if (state === 'running') continue
    // A file URL comes from a response and can name any host, so its
    // request has no header: the API key goes only to the URLs that Dez
    // builds. The images come one after the other.
    onDownload()
    const media: GeneratedMedia[] = []
    for (const url of state.fileUrls) media.push(generatedImage(await sendJobRequest(run, 'images', { method: 'GET', url }, false)))
    return { media, ...(state.cost !== undefined && { cost: state.cost }) }
  }
}

// Asks for the state of the text job `job` of `kind` until it ends; the
// answer that ends it holds the text. `pollNow` as for `imageJobResult`.
async function textJobResult(run: JobRun, kind: TextKind, job: TextJob, apiRequest: ApiRequest, pollNow: boolean): Promise<TextResult> {
  for (let first = true; ; first = false) {
    if (!(pollNow && first)) await jobPollDelay(run.signal)
    const state = textJobState(job, jsonBody(await sendJobRequest(run, kind, apiRequest(job.poll), true)))
    if (state !== 'running') return state
  }
}

// The state of the text job `job` that the answer `data` tells. A format
// can share the state rule of its text jobs with its clip jobs, so its
// `JobNotMadeError` can name a clip: a text job that ended with nothing
// made did not make a text.
function textJobState(job: TextJob, data: unknown): ReturnType<TextJob['state']> {
  try {
    return job.state(data)
  } catch (error) {
    if (!(error instanceof JobNotMadeError)) throw error
    throw new JobNotMadeError(error.message, { ...(error.cost !== undefined && { cost: error.cost }), made: 'text' })
  }
}

// The state of the clip job `job` that the answer `data` tells. A job that
// ended with nothing made loses the links that its request sent
// (`ClipRun.hiddenLinks`) from its reason: a provider can quote an input
// that it could not download.
function clipJobState(run: ClipRun, job: ClipJob, data: unknown): ReturnType<ClipJob['state']> {
  try {
    return job.state(data)
  } catch (error) {
    if (!(error instanceof JobNotMadeError) || run.hiddenLinks.length === 0) throw error
    throw new JobNotMadeError(withoutLinks(error.message, run.hiddenLinks), { ...(error.cost !== undefined && { cost: error.cost }), made: error.made })
  }
}

// The fetch link of a clip that Dez copied from the file URL `url`, which
// stops working at `fetchExpires` (ms): only an `https:` link with an end
// that is still to come (`fetchUrl` of mediaTags.ts).
function fetchLink(url: string, fetchExpires: number | undefined): Pick<GeneratedClip, 'fetchUrl' | 'fetchExpires'> {
  if (fetchExpires === undefined || fetchExpires <= Date.now() || !/^https:\/\//i.test(url)) return { fetchUrl: null, fetchExpires: null }
  return { fetchUrl: url, fetchExpires: new Date(fetchExpires).toISOString() }
}

// Asks for the state of the clip job `job` until it ends, then gets its
// clips; `pollNow` as for `imageJobResult`. `cost`: the price that the
// answer tells. A poll answer that the job lets Dez send again
// (`ClipJob.retryPoll`) sets the wait before the next poll, within the
// budget of the job (`pollRetries`).
async function clipJobResult(run: ClipRun, job: ClipJob, apiRequest: ApiRequest, cacheDir: string, onDownload: () => void, pollNow: boolean): Promise<{ clips: GeneratedClip[] } & AnswerCost> {
  const retryWaitMs = pollRetries(run, job.id)
  let waitMs = JOB_POLL_INTERVAL_MS
  for (let first = true; ; first = false) {
    if (!(pollNow && first)) await jobPollDelay(run.signal, waitMs)
    const poll = await sendClipRequest(run, apiRequest(job.poll), job.id, cacheDir, true, job.retryPoll)
    if ('retry' in poll) {
      waitMs = retryWaitMs(poll.retry)
      continue
    }
    waitMs = JOB_POLL_INTERVAL_MS
    if ('clip' in poll) return { clips: [poll.clip] }

    const state = clipJobState(run, job, poll.data)
    if (state === 'running') continue
    const cost = state.cost === undefined ? {} : { cost: state.cost }
    if ('url' in state) {
      return { clips: [{ kind: CLIP_KINDS[run.kind], mediaType: state.mediaType, src: state.url, url: state.url, expires: new Date(state.expires).toISOString(), fetchUrl: null, fetchExpires: null, jobId: job.id }], ...cost }
    }
    // A file URL comes from a response and can name any host, so its
    // request has no header: the API key goes only to the URLs that Dez
    // builds. The files come one after the other. A download that fails
    // ends the call with no clip: the temp copies of the files before it
    // stay until the cleanup of the temp copies. The clip of a file URL
    // keeps it as its fetch link, while it works (`ClipLocation`).
    onDownload()
    const downloads: { request: NativeHttpRequest, keyed: boolean, fetch: Pick<GeneratedClip, 'fetchUrl' | 'fetchExpires'> | null }[] = 'download' in state
      ? [{ request: apiRequest(state.download), keyed: true, fetch: null }]
      : state.fileUrls.map((url) => ({ request: { method: 'GET', url }, keyed: false, fetch: fetchLink(url, state.fetchExpires) }))
    const madeClips: GeneratedClip[] = []
    for (const { request, keyed, fetch } of downloads) {
      const download = await sendClipRequest(run, request, job.id, cacheDir, keyed)
      if (!('clip' in download)) throw new UnusableAnswerError('The answer to the clip download holds no clip.')
      madeClips.push(fetch ? { ...download.clip, ...fetch } : download.clip)
    }
    return { clips: madeClips, ...cost }
  }
}

export default sbp('sbp/selectors/register', {
  async 'dez.provider/infos' (): Promise<ProviderInfo[]> {
    let keyIds: string[] = []
    try {
      keyIds = await sbp('dez.native/getConfiguredProviderIds') as string[]
    } catch (error) {
      // Still list every provider, as if no key were stored, so providers
      // that need no key stay usable.
      console.error('Failed to read configured provider ids:', error)
    }

    const keys = new Set(keyIds)
    return listProviders().map((provider) => provider.info(keys))
  },

  // Synchronous and reactive read for the provider settings popup: the
  // provider's display name and the toggles that apply to this model
  // (`modelToggles`, the rule that the chat request follows too), instead of
  // the whole Provider. Takes a plain string, so views need no id check;
  // null for unknown ids.
  'dez.provider/settingsDescriptor' (providerId: string, modelId: string): ProviderSettingsDescriptor | null {
    const provider = getProvider(providerId)
    return provider
      ? { name: provider.name, ...modelToggles(provider.config, requestModel(provider.id, modelId)) }
      : null
  },

  // Synchronous: the rules of each input image of a request to the model
  // that the provider tells, as dez.provider/generateMedia applies them
  // (`Provider.inputImageSize`, `Provider.inputImageLimits`). Empty for a
  // model that takes no media request, and for an unknown provider.
  'dez.provider/inputImageRules' (providerId: string, modelId: string): ProviderInputImageRules {
    const provider = getProvider(providerId)
    const model = sbp('dez.model/modelCache/model', providerId, modelId) as ModelInfo | null
    const kind = effectiveRequest(model ?? {})
    if (!provider || kind === 'chat' || kind === 'none') return {}
    const size = provider.inputImageSize(kind, model)
    const limits = provider.inputImageLimits(kind)
    return { ...(size && { size }), ...(limits && { limits }) }
  },

  // Synchronous: the known limits of the model (knownLimits.ts), the rules
  // that Dez knows from other places than the provider's model data, and
  // last the image count that a refusal of the provider told
  // (learnedImageLimit.ts). A limit for some request kinds needs the
  // cached model.
  'dez.provider/knownLimits' (providerId: string, modelId: string): KnownLimit[] {
    const model = sbp('dez.model/modelCache/model', providerId, modelId) as ModelInfo | null
    const provider = getProvider(providerId)
    const limits = knownLimitsOf({
      providerId,
      mediaFormat: provider?.config.mediaApi?.format,
      modelId,
      ...(model && { request: effectiveRequest(model) }),
    })
    return model?.learnedImageLimit ? [...limits, learnedImageLimitRow(provider?.name ?? providerId, model.learnedImageLimit)] : limits
  },

  // Synchronous and reactive: it reads the custom providers and the model
  // cache through model selectors, so a view computed over it updates when
  // either changes. A name set in a provider config beats the cached name,
  // because the cache keeps the name from the last fetch and a config edit
  // does not refetch.
  'dez.provider/modelDisplayNames' (): ModelDisplayNames {
    const providers = new Map<ProviderId, string>()
    const models = new Map<string, string>()
    const readableNames = new Map<string, string>()

    const cache = sbp('dez.model/modelCache/snapshot') as ModelCache
    for (const [providerId, entry] of Object.entries(cache.providers)) {
      for (const model of entry?.models ?? []) {
        const key = modelRefKey({ providerId, modelId: model.id })
        models.set(key, model.name)
        if (model.readableName) readableNames.set(key, model.readableName)
      }
    }

    for (const provider of listProviders()) {
      providers.set(provider.id, provider.name)
      for (const model of provider.config.models) {
        if (model.name) models.set(modelRefKey({ providerId: provider.id, modelId: model.id }), model.name)
      }
    }

    return { providers, models, readableNames }
  },

  // Never throws for a known provider: every failure becomes `ok: false`, the
  // basis for the provider's "working" status in the model cache.
  //
  // The model list and the lists of the media API (`mediaModelListRequests`)
  // load at the same time. A failed list of the media API does not fail the
  // check, as the provider's other models work without it: the result says
  // so (`failedMediaLists`), and the model cache then keeps what it knew of
  // each model from the media lists (`withKeptClipData`), and the models
  // that only such a list holds (`ModelInfo.mediaList`). A model that the
  // cache did not know has no parameters then, and one that needs them gets
  // no request until a later check (`ClipFormat.request`).
  async 'dez.provider/listModelsResult' (providerId: ProviderId): Promise<ProviderModelsResult> {
    const provider = requireProvider(providerId)

    try {
      const secretValue = await requestSecret(provider)
      const listRequest = provider.modelListRequest(secretValue)
      const mediaListRequests = provider.mediaModelListRequests(secretValue)
      const [data, ...mediaData] = await Promise.all([
        listRequest ? jsonResponse(provider, listRequest) : undefined,
        ...mediaListRequests.map((request) => jsonResponse(provider, request).catch((error: unknown) => {
          console.error(`Failed to list the media models of provider ${providerId}:`, error)
          return undefined
        })),
      ])
      // `undefined` is no JSON value: it tells that the request failed.
      const loadedMediaData = mediaData.filter((list) => list !== undefined)
      const failedMediaLists = mediaData.flatMap((list, index) => list === undefined ? [index] : [])
      // With no model list, these are the config models, and those of the
      // media lists. The provider's own list wins for an id that a media
      // list holds too.
      const merged = provider.mergeModels([...provider.parseModels(data), ...provider.mediaListModels(mediaData)])
      const entries = provider.modelEntries(merged, data)
      const mediaEntries = loadedMediaData.length > 0 ? provider.mediaModelEntries(loadedMediaData) : undefined
      const mediaEntriesOrNone = mediaEntries ?? new Map<string, unknown>()
      const models = provider.withPrices(provider.withClipData(merged, entries, mediaEntriesOrNone), entries, mediaEntriesOrNone)
      return { ok: true, models, entries, ...(mediaEntries && { mediaEntries }), ...(failedMediaLists.length > 0 && { failedMediaLists }) }
    } catch (error) {
      console.error(`Failed to list models for provider ${providerId}:`, error)
      return { ok: false, models: [], error: explainedError(error).message }
    }
  },

  // A failed request rejects with a text for `input.reader`: the user, or
  // the model of a `model_invoke` call (`explainedProviderError`).
  // dez.http/cancelStream with `requestId`
  // cancels the request that runs, and `signal` does the same and also
  // stops a request that did not go yet (the images are read first). A
  // cancel before the response headers rejects; a cancel after them ends
  // the answer early with no error, so a caller that cancelled must drop
  // the result. The result tells the price of the request (`cost`) when
  // the provider or the model's list price does. The audio of an answer
  // goes to `input.onClip` as a temp copy (chatAudio.ts), which belongs to
  // the caller: it keeps it in a reply, or deletes it.
  async 'dez.provider/streamChat' (input: ProviderStreamChatInput): Promise<ProviderStreamChatResult> {
    const provider = requireProvider(input.providerId)
    const requestId = input.requestId ?? crypto.randomUUID()
    const { signal } = input
    const cancelRequest = () => {
      sbp('dez.http/cancelStream', requestId).catch((error: unknown) => console.error('Failed to cancel a chat request:', error))
    }
    signal?.addEventListener('abort', cancelRequest)
    try {
      const messages = await readMessageImages(input.messages)
      try {
        let stream = await nativeChatStream(provider, input, messages, requestId)

        // A 401 can mean the cached Copilot chat token expired early; get a
        // fresh one and retry once. The refused response is never parsed, so
        // its thinking cannot mix with the retry's.
        if (provider.config.auth === 'githubCopilot' && stream.result.response.status === 401) {
          await sbp('dez.http/cancelStream', stream.result.requestId)
          stream = await nativeChatStream(provider, input, messages, requestId, true)
        }

        // Only a request that asked for audio keeps the audio of its answer.
        const audioOutput = input.audioOutput ? provider.audioOutput(input.modelId) : undefined
        const streamed = await streamProviderTokens(provider, input, stream.result, stream.thinking,
          (url) => generatedImageFromUrl(url, (imageUrl) => fetchReplyImage(provider, imageUrl)),
          audioOutput && ((data) => saveChatAudio(data, audioOutput, provider.name)))
        const model = sbp('dez.model/modelCache/model', provider.id, input.modelId) as ModelInfo | null
        const cost = chatRequestCost(streamed.usage, model?.price)
        return { requestId: stream.result.requestId, ...streamed, ...(cost !== undefined && { cost }) }
      } catch (error) {
        throw explainedProviderError(provider, error, input.reader)
      }
    } finally {
      signal?.removeEventListener('abort', cancelRequest)
    }
  },

  // How many bytes a chat request sends for each image of `paths` (the
  // file, or its smaller copy; `chatImage`), by path, for a count of the
  // bytes of a request before it goes (the picture budget). An image that
  // a request or an earlier count read comes from memory, with no read of
  // its file; any other one is read, and drawn when it goes as a copy. An
  // image that Dez cannot send (its file is gone, an SVG that cannot be
  // drawn) has no entry: the log tells why, and the request that holds it
  // fails with its own text.
  async 'dez.provider/chatImageSizes' (paths: readonly string[]): Promise<Map<string, number>> {
    const sizes = new Map<string, number>()
    let appDir: Promise<string> | undefined
    await Promise.all([...new Set(paths)].map(async (path) => {
      const known = chatImageCopies.requestBytes(path)
      if (known !== undefined) {
        sizes.set(path, known)
        return
      }
      appDir ??= sbp('dez.native/getAppDir') as Promise<string>
      try {
        sizes.set(path, (await chatImage(path, await appDir)).bytes.length)
      } catch (error) {
        // `chatImage` logged an `InputImageError`.
        if (!(error instanceof InputImageError)) console.error('Failed to read how many bytes a chat request sends for an image:', error)
      }
    }))
    return sizes
  },

  // Makes media with a model of the provider's media API (`mediaApi`). It
  // needs no tab or editor, so a tool can call it too. dez.http/cancelStream
  // with `requestId` cancels the request that runs, and `signal` does the
  // same and also ends the wait of a clip job and the download of an input
  // clip from its URL. An input image that breaks a size rule of the
  // request goes as a drawing that passes it (`requestImage`); one that
  // breaks a limit that no drawing meets rejects before any request
  // (`Provider.inputImageProblem`), and so does one that Dez cannot read
  // or draw (an `InputImageError`). The request sets the
  // model's parameters (a scale, the length of a clip, a voice):
  // `input.parameters` where the model takes the value, else the
  // parameter's default. `input.reader` tells who reads the text of an
  // input that does not go and of a request that failed (the user, or the
  // model of a `model_invoke` call), and `input.onProgress` gets each step
  // of the request.
  //
  // - An image, or an edit or an upscale of stored images: one request
  //   through dez.http/stream. A cancel before the response headers
  //   rejects; a cancel after them ends the body early, so a caller that
  //   cancelled must drop the result. For an API whose answer names a job
  //   (`ImageJobFormat`), the provider is asked for its state as for a
  //   clip, until its images are at URLs to download, with the same time
  //   limit.
  // - A clip (speech, music, video): the answer to the first request is the
  //   clip, or a job. For a job, the provider is asked for its state each
  //   `JOB_POLL_INTERVAL_MS` (longer after an answer that the job lets Dez
  //   send again: `pollRetries`) until the clip is there: in the answer to
  //   that request, at a URL that plays, at URLs to copy (a job of some
  //   music models makes more than one song: the result has each one), or
  //   behind one more request. A clip that is not there after
  //   `input.timeoutMs` (`JOB_TIMEOUT_MS` with none) rejects. A clip
  //   that came as bytes is a temp copy in the cache root
  //   (`sendClipRequest`), which the caller must delete when it does not
  //   keep the clip. A stop rejects. A
  //   video request sends the stored images of `input.images` as frames of
  //   the video, or as references (a reference-to-video model, OpenRouter's
  //   "Images as"), and the clips of `input.clips` as the model uses them
  //   (`inputClipParts`). A refusal that tells that the model takes fewer
  //   images rejects with a TooManyImagesError
  //   (`Provider.imageCountRefusal`), and the model cache keeps that count:
  //   a later call with more images rejects before any request
  //   (`learnedImagesProblem`).
  // - A text (a transcription of an audio clip): one request through
  //   dez.http/stream, whose answer holds the text, or names a job
  //   (`TextFormat.job`). For a job, the provider is asked for its state
  //   as for a clip, with the same time limit, until an answer holds the
  //   text. The text goes in `text`. With `input.wordTimes`, a format that
  //   can ask for times does, and `times` holds those that the answer
  //   gives.
  //
  // Before a request goes, Dez gets its price at no cost
  // (`mediaRequestQuote`), by the prompt and the lengths of the input clips
  // when the provider prices them (a price request sends no file):
  // `beforeSend` and the `sent` step tell it, and the result's `cost` is
  // the price that the answer tells, else that one.
  //
  // A provider whose API takes the input files of a request only at a web
  // address (`Provider.inputUpload`) gets each one in an upload first: the
  // images, and the clips of a clip request that Dez read (a `urlOnly`
  // clip goes by its own URL). An upload is public, so an audio clip goes
  // in it as a WAV copy, with no metadata of its file, to a model that
  // takes WAV (`wavCopyReason`). Each upload has an `uploaded` step that
  // tells its price. An upload can cost money, at a price that Dez cannot
  // know before it, so `beforeSend` comes before the uploads too, with no
  // price.
  //
  // At most `Provider.mediaRequestsAtOnce` calls of one provider run at one
  // time, of all tabs together (mediaTurns.ts): a call after them waits
  // for its turn, with a `waiting` step, and holds the turn until it ends
  // (the waits for a job and its downloads too). A stop while it waits
  // rejects.
  //
  // A provider takes the money for a job when it starts. So after that
  // point, a failure and a stop log the job id, and the message of a
  // failure names it: with the id, the user can ask the provider for the
  // image or the clip.
  //
  // A call with `input.resume` asks again for a job of an earlier start of
  // Dez, with no new paid request (`ProviderGenerateMediaInput.resume`).
  async 'dez.provider/generateMedia' (input: ProviderGenerateMediaInput): Promise<ProviderGenerateMediaResult> {
    const provider = requireProvider(input.providerId)
    const { kind, modelId, signal, reader = 'user' } = input
    const requestId = input.requestId ?? crypto.randomUUID()
    // The native cancel also ends a clip request (`downloadAppFile`).
    const cancelRequest = () => {
      sbp('dez.http/cancelStream', requestId).catch((error: unknown) => console.error('Failed to cancel a media request:', error))
    }
    signal?.addEventListener('abort', cancelRequest)
    let jobId: string | null = null
    const progress = (phase: MediaProgress['phase'], extra: Pick<MediaProgress, 'quote' | 'limit' | 'cost' | 'resume' | 'sentAt'> = {}) => input.onProgress?.({ phase, jobId, ...extra })
    // The last check of the caller, then the `sent` step, in one tick.
    const send = (quote?: number) => {
      input.beforeSend?.(quote)
      progress('sent', quote === undefined ? {} : { quote })
    }
    let endTurn: (() => void) | null = null
    // The `cost` of a result: absent when no price is known.
    const priced = (cost: number | undefined) => (cost === undefined ? {} : { cost })
    // The run of the requests of one call, with its time limit from now,
    // and the requests of the media API, which get the API key.
    const startJobRun = async () => {
      const limitMs = input.timeoutMs ?? JOB_TIMEOUT_MS
      const run: JobRun = { provider, requestId, limitMs, deadline: Date.now() + limitMs, signal }
      const secret = await requestSecret(provider)
      const apiRequest: ApiRequest = (wire) => provider.mediaApiRequest(wire, secret)
      return { run, secret, apiRequest }
    }
    // The steps of a job that the provider runs, the same for a new job
    // and for one of an earlier start of Dez (`pollNow`): its `queued`
    // step, the polls, the files, and the cost (`quote` when the answer
    // tells none). A caller returns `await` of it inside the `try`: the
    // `catch` adds the job id to a failure, and the `finally` ends the turn
    // only after the job.
    const followImageJob = async (run: JobRun, job: ImageJob, apiRequest: ApiRequest, quote: number | undefined, pollNow: boolean): Promise<ProviderGenerateMediaResult> => {
      jobId = job.id
      progress('queued', { resume: job.resume })
      const { media, cost } = await imageJobResult(run, job, apiRequest, () => progress('downloading'), pollNow)
      return { media, clips: [], ...priced(cost ?? quote) }
    }
    // A text job has no files: the answer that ends it holds the text.
    const followTextJob = async (run: JobRun, kind: TextKind, job: TextJob, apiRequest: ApiRequest, quote: number | undefined, pollNow: boolean): Promise<ProviderGenerateMediaResult> => {
      jobId = job.id
      progress('queued', { resume: job.resume })
      const { text, times, cost } = await textJobResult(run, kind, job, apiRequest, pollNow)
      return { media: [], clips: [], text, ...(times && { times }), ...priced(cost ?? quote) }
    }
    // `sentAt`: as for `ClipFormat.job`; the `queued` step gives it, so
    // that a resume gives it to the job again.
    const followClipJob = async (run: ClipRun, job: ClipJob, apiRequest: ApiRequest, cacheDir: string, quote: number | undefined, pollNow: boolean, sentAt: number | undefined): Promise<ProviderGenerateMediaResult> => {
      jobId = job.id
      progress('queued', { resume: job.resume, ...(sentAt !== undefined && { sentAt }) })
      const { clips, cost } = await clipJobResult(run, job, apiRequest, cacheDir, () => progress('downloading'), pollNow)
      return { media: [], clips, ...priced(cost ?? quote) }
    }
    try {
      if (input.resume) {
        // The provider runs the job already, so its turn comes at once; the
        // turn still counts, so that new requests wait as they must.
        endTurn = takeMediaTurnNow(provider.id, provider.mediaRequestsAtOnce)
        const { run, apiRequest } = await startJobRun()
        const { data, quote, sentAt } = input.resume
        if (isTextKind(kind)) return await followTextJob(run, kind, provider.textJob(kind, modelId, data), apiRequest, quote, true)
        if (!isClipKind(kind)) return await followImageJob(run, provider.imageJob(kind, modelId, data), apiRequest, quote, true)
        return await followClipJob({ ...run, kind, hiddenLinks: [] }, provider.clipJob(kind, modelId, data, sentAt), apiRequest, await sbp('dez.native/getAppDir', 'cache') as string, quote, true, sentAt)
      }

      const paths = input.images ?? []
      const clips = input.clips ?? []
      const cachedModel = sbp('dez.model/modelCache/model', provider.id, modelId) as ModelInfo | null
      const modelName = cachedModel?.name ?? modelId
      // The submit refuses such requests with the model's name
      // (`unstoredOutputMessage`, `missingClipProblem`, `clipTagProblem`,
      // `missingImageProblem`, `learnedImagesProblem`,
      // `missingValueProblem`); this is for a caller that did not check. A
      // video clip is the reference of a request with no image.
      if (cachedModel?.unstoredOutput !== undefined) throw new ExplainedError(unstoredOutputMessage(cachedModel.name, cachedModel.unstoredOutput))
      const values = parameterValues(provider.id, modelId, input.parameters)
      const imageRules = inputImageRulesFor(cachedModel?.images, values)
      const clipProblem = missingClipProblem(modelName, kind, cachedModel?.clips, clips, reader) ?? clipTagProblem(modelName, cachedModel?.clips, clips, paths.length, undefined, reader)
      if (clipProblem !== null) throw new ExplainedError(clipProblem)
      const imageProblem = (clips.some((clip) => clip.kind === 'video') ? null : missingImageProblem(modelName, kind, paths.length, imageRules, reader))
        ?? learnedImagesProblem(modelName, cachedModel?.learnedImageLimit, paths.length, reader)
      if (imageProblem !== null) throw new ExplainedError(imageProblem)
      const valueProblem = missingValueProblem(modelName, cachedModel?.parameters ?? [], input.parameters, reader)
      if (valueProblem !== null) throw new ExplainedError(valueProblem)
      // The turn of the provider comes before the reads of the inputs, so a
      // request that waits holds no image or clip bytes, and before the
      // caller's last check (`beforeSend`), which must see what the earlier
      // requests spent. The time limit of a job (`run.deadline`) starts
      // after it.
      const limit = provider.mediaRequestsAtOnce
      endTurn = await takeMediaTurn(provider.id, limit, signal, () => progress('waiting', { limit }))
      const appDir = paths.length > 0 ? await sbp('dez.native/getAppDir') as string : ''
      const sizeRules = provider.inputImageSize(kind, { ...(imageRules && { images: imageRules }) })
      const readImages = await Promise.all(paths.map(async (path, index): Promise<StoredImage> => {
        const { bytes, mediaType, size } = await requestImage(path, appDir, sizeRules)
        const problem = provider.inputImageProblem(kind, size, bytes.length) ?? imageBytesProblem(modelName, index + 1, bytes.length, imageRules?.maxBytes ?? Infinity, reader)
        if (problem !== null) throw new ExplainedError(problem)
        return { bytes, mediaType }
      }))
      const images = readImages.map(({ bytes, mediaType }): ChatImagePart => ({ type: 'image', mediaType, data: bytesToBase64(bytes) }))
      // The clips of a clip request go in an upload when the API takes the
      // input files only at a web address (an image request sends no clip,
      // and a text request sends its clip in the form or the body of its
      // request). An audio clip is decoded for its length when the price is
      // by it.
      const clipsUploaded = isClipKind(kind) && provider.uploadsInputFiles
      const entryPrice = isClipKind(kind) || isTextKind(kind) ? modelEntryPrice(provider, kind, modelId, values) : undefined
      const measureAudio = entryPrice !== undefined && 'byInputLength' in entryPrice && entryPrice.byInputLength.clipKind === 'audio'
      const { parts: clipParts, lengths: clipLengths } = await inputClipParts(modelName, cachedModel?.clips, clips, clipsUploaded, measureAudio, signal, reader)

      const { run, secret, apiRequest } = await startJobRun()
      // A text request that is no job has no time limit, as an image
      // request that is no job: `signal` ends it. A text job has the time
      // limit of `run`.
      if (isTextKind(kind)) {
        const request = provider.textRequest(kind, modelId, { prompt: input.prompt, images, clips: clipParts, values, ...(input.wordTimes && { wordTimes: true }) }, secret)
        const quote = await mediaRequestQuote(provider, input, values, cachedModel, { parts: clipParts, lengths: clipLengths })
        signal?.throwIfAborted()
        send(quote)
        const { response, chunks } = await sbp('dez.http/stream', request, requestId) as NativeHttpStreamResult
        await assertStreamResponseOk(provider, response, chunks)
        const answer = provider.textResult(kind, modelId, await readNativeChunkBytes(chunks))
        if (!('job' in answer)) return { media: [], clips: [], text: answer.text, ...(answer.times && { times: answer.times }), ...priced(answer.cost ?? quote) }

        return await followTextJob(run, kind, answer.job, apiRequest, quote, false)
      }

      // The uploads end before the quote and the last check (`send`), so
      // that no wait comes between that check and the paid request. The
      // check before them keeps the images and the clips on this computer
      // when the money limit of the tab refuses a request with no known
      // price. Their time counts in the time limit of `run`, which starts
      // before them: `timeoutMs` (the `timeout_seconds` of `model_invoke`,
      // whose job counts the uploads too) is not only the time of the
      // provider's job.
      const upload = provider.inputUpload(secret)
      // The clip parts that go in the upload: those with bytes (a `urlOnly`
      // clip goes by its own URL). The upload and the addresses of the
      // request both read this one list.
      const uploadedClips = clipsUploaded ? clipParts.filter((part) => 'bytes' in part) : []
      const uploadFiles: InputUploadFile[] = upload === null ? [] : [
        ...readImages.map((image): InputUploadFile => ({ kind: 'image', ...image })),
        ...uploadedClips.map((part): InputUploadFile => ({ kind: part.kind, bytes: part.bytes, mediaType: part.mediaType })),
      ]
      let imageUrls: string[] | undefined
      let sentClipParts = clipParts
      if (upload && uploadFiles.length > 0) {
        signal?.throwIfAborted()
        input.beforeSend?.(undefined)
        const urls = await uploadInputFiles(run, upload, uploadFiles, ({ cost }) => progress('uploaded', cost === undefined ? {} : { cost }))
        if (readImages.length > 0) imageUrls = urls.slice(0, readImages.length)
        // The addresses of the clips follow those of the images in `urls`,
        // in the order of `uploadedClips`.
        const clipUrls = new Map<InputClipPart, string>(uploadedClips.map((part, index) => [part, urls[readImages.length + index]]))
        sentClipParts = clipParts.map((part): InputClipPart => {
          const url = clipUrls.get(part)
          return url === undefined ? part : { kind: part.kind, use: part.use, url }
        })
      }

      if (!isClipKind(kind)) {
        const request = provider.imageRequest(kind, modelId, { prompt: input.prompt, images, values, ...(cachedModel?.parameters && { parameters: cachedModel.parameters }), ...(imageUrls && { imageUrls }) }, secret)
        const quote = await mediaRequestQuote(provider, input, values, cachedModel)
        signal?.throwIfAborted()
        send(quote)
        const { response, chunks } = await sbp('dez.http/stream', request, requestId) as NativeHttpStreamResult
        await assertStreamResponseOk(provider, response, chunks)
        const answer = provider.imageResult(kind, modelId, response, await readNativeChunkBytes(chunks))
        if (!('job' in answer)) return { media: answer.media, clips: [], ...priced(answer.cost ?? quote) }

        return await followImageJob(run, answer.job, apiRequest, quote, false)
      }

      // The links of the clips that go by a link (`clipLink`), which no
      // error text may hold. The addresses of the uploads are Dez's own.
      const clipRun: ClipRun = { ...run, kind, hiddenLinks: clipParts.flatMap((part) => ('url' in part ? [part.url] : [])) }
      const cacheDir = await sbp('dez.native/getAppDir', 'cache') as string
      const inputFields = {
        ...(imageRules?.fields && { images: imageRules.fields }),
        ...(cachedModel?.clips?.audio?.fields && { audio: cachedModel.clips.audio.fields }),
        ...(cachedModel?.clips?.video?.fields && { video: cachedModel.clips.video.fields }),
      }
      const clipInput = {
        prompt: input.prompt,
        images,
        clips: sentClipParts,
        values,
        ...(cachedModel?.parameters && { parameters: cachedModel.parameters }),
        ...(input.lyrics !== undefined && { lyrics: input.lyrics }),
        ...(imageRules?.references && { imagesAsReferences: true as const }),
        ...(imageUrls && { imageUrls }),
        ...(Object.keys(inputFields).length > 0 && { inputFields }),
      }
      // A refusal that tells that the model takes fewer images: the user
      // gets Dez's text, with the count, and the console the provider's;
      // the model cache keeps the count, so that the next message with as
      // many images gets no request (learnedImageLimit.ts). The request
      // never goes again with fewer images: the user would pay for a clip
      // that leaves out an image that they meant. A refusal that tells a
      // field value that the model needs: the request goes once more with
      // it (`Provider.clipRequestAfterRefusal`).
      const firstRequest = provider.clipRequest(kind, modelId, clipInput)
      const quote = await mediaRequestQuote(provider, input, values, cachedModel, { parts: clipParts, lengths: clipLengths })
      signal?.throwIfAborted()
      send(quote)
      const sentAt = Date.now()
      const first = await sendClipRequest(clipRun, apiRequest(firstRequest), null, cacheDir).catch(async (error: unknown) => {
        const refusal = provider.imageCountRefusal(kind, error, images.length)
        if (refusal) {
          console.error(`${provider.name} refused the images of a request to ${modelId}:`, error)
          sbp('dez.model/modelCache/learnImageLimit', provider.id, modelId, refusal.maxImages)
          throw refusal
        }
        const fixed = provider.clipRequestAfterRefusal(kind, firstRequest, error)
        if (!fixed) throw error
        console.error(`${provider.name} refused a request to ${modelId}, which goes once more with the fields that the refusal names:`, error)
        return sendClipRequest(clipRun, apiRequest(fixed), null, cacheDir)
      })
      if ('clip' in first) return { media: [], clips: [first.clip], ...priced(quote) }

      return await followClipJob(clipRun, provider.clipJob(kind, modelId, first.data, sentAt), apiRequest, cacheDir, quote, false, sentAt)
    } catch (error) {
      const explained = explainedProviderError(provider, error, reader)
      if (jobId === null) throw explained
      const stopped = signal?.aborted === true
      const made = isClipKind(kind) ? 'clip' : isTextKind(kind) ? 'text' : 'image'
      console.error(`The ${made} job ${jobId} of ${provider.name} (model ${modelId}) ${stopped ? 'was stopped' : 'failed'}:`, error)
      if (stopped) throw error
      // A provider takes the money for a job when it starts, so the text
      // gives the job id, before the details. Only the user can ask the
      // provider, so a model gets the id to pass on.
      const { explanation, details } = explainedError(explained)
      const askWith = reader === 'user'
        ? `To ask ${provider.name} about this ${made}, give its job id: ${jobId}.`
        : `${provider.name} ran this request as its job ${jobId}: give the user this id, with which the user can ask ${provider.name} about the ${made}.`
      throw new ExplainedError(`${explanation} ${askWith}`, details, { cause: error })
    } finally {
      endTurn?.()
      signal?.removeEventListener('abort', cancelRequest)
    }
  },

  // The provider's price in USD of the image, the clip, or the text that
  // dez.provider/generateMedia with the same `parameters` asks for, as far
  // as its data tells one, and the model's price records for a provider
  // whose model lists hold no prices. A clip's price comes from a price
  // request, which also reads `inputs` when the provider prices them, else
  // from the model's entries; a text's price comes from the model's
  // entries. When they hold prices that tell no one price, or the price
  // request needs other values (`QuoteNeeds`; no request goes), `error`
  // says why. Null when the provider tells none of these: its model
  // entries hold the prices then. The requests cost nothing. Rejects when
  // one fails.
  //
  // A price goes into the quote cache (dez.model/modelCache/keepQuote)
  // with the values that the request sends, so every caller fills it. The
  // records and the errors do not: model_cache.json holds no provider data.
  // Nor does a price that read `inputs`: it is no price of the values alone.
  async 'dez.provider/mediaQuote' (input: ProviderMediaQuoteInput): Promise<ProviderMediaQuote | null> {
    const provider = requireProvider(input.providerId)
    const { kind, modelId } = input
    const values = parameterValues(provider.id, modelId, input.parameters)
    const entry = sbp('dez.model/modelCache/rawModel', provider.id, modelId) as unknown
    let quote: ProviderMediaQuote | null
    let readsInputs = false
    if (isTextKind(kind)) {
      quote = modelEntryPrice(provider, kind, modelId, values) ?? null
    } else if (isClipKind(kind)) {
      const priceRequest = provider.clipQuote(kind, modelId, values, entry, await requestSecret(provider), input.inputs)
      if (priceRequest && 'needs' in priceRequest) {
        quote = { error: quoteNeedsText(provider, priceRequest.needs, values) }
      } else if (priceRequest) {
        readsInputs = priceRequest.readsInputs
        quote = { usd: priceRequest.usd(await jsonResponse(provider, priceRequest.request)) }
      } else {
        quote = modelEntryPrice(provider, kind, modelId, values) ?? null
      }
    } else {
      const imageQuote = provider.imageQuote(kind, modelId, values, await requestSecret(provider))
      if (!imageQuote) return null
      const [records, priceAnswer] = await Promise.all([imageQuote.recordsRequest, imageQuote.priceRequest]
        .map((request) => (request ? jsonResponse(provider, request) : undefined)))
      const mediaEntry = sbp('dez.model/modelCache/rawModel', provider.id, modelId, 'media') as unknown
      const usd = imageQuote.usd(kind, values, { entry, mediaEntry, records, priceAnswer })
      // The answer to the price request holds facts of the account, so it
      // is no price record: only the records go back to the caller.
      if (usd === undefined && records === undefined) return null
      quote = { ...(usd !== undefined && { usd }), ...(records !== undefined && { records }) }
    }
    if (quote?.usd !== undefined && !readsInputs) {
      sbp('dez.model/modelCache/keepQuote', {
        providerId: provider.id,
        modelId,
        kind,
        values,
        usd: quote.usd,
        ...(quote.note !== undefined && { note: quote.note }),
        at: Date.now(),
      } satisfies PriceQuote)
    }
    return quote
  },

  // What the price request of the provider (`modelPriceRequest` in
  // config.ts) tells of its chat model `modelId`: the token price and the
  // context window, each missing when the answer tells none. A 404 answer
  // tells that the provider has no price of the model (APIMart's
  // `model_not_found` and `no_valid_pricing`), so it gives neither. Null
  // for a provider with no price request. The request costs nothing.
  // Rejects when it fails.
  async 'dez.provider/modelPrice' (providerId: ProviderId, modelId: string): Promise<LoadedModelPrice | null> {
    const provider = requireProvider(providerId)
    const request = provider.modelPriceRequest(modelId)
    if (!request) return null
    const response = await providerResponse(provider, request)
    if (response.status === 404) return {}
    const model = sbp('dez.model/modelCache/model', provider.id, modelId) as ModelInfo | null
    return provider.loadedPrice(responseJson(provider, response), model ?? { id: modelId })
  },

  // The doc facts of the image or video model `modelId`: what the docs of
  // the provider's media API (`mediaApi.docsIndexUrl`) tell of its request
  // fields. The pages come from the index, best first; only those on the
  // origin of the index count, at most `MAX_DOC_PAGES` of them, and a page
  // that is not there (404, 410) is skipped. The facts are capped
  // (`cappedModelDocs`). Null when the provider reads no docs, the cache
  // has no such model, the model is of another kind, or no page is about
  // it. The requests hold no key and cost nothing. Rejects when a fetch
  // fails.
  async 'dez.provider/modelDocs' (providerId: ProviderId, modelId: string): Promise<ModelDocs | null> {
    const provider = requireProvider(providerId)
    const reader = provider.docsReader()
    const model = reader && sbp('dez.model/modelCache/model', provider.id, modelId) as ModelInfo | null
    if (!reader || !model || !provider.readsDocsOf(model)) return null
    // The index is text of the provider's server, and it can link a page
    // on any host: Dez fetches pages only on the host of the index, which
    // the config names.
    const origin = urlOrigin(reader.indexUrl)
    const pages = reader.pageCandidates(await docIndexText(provider, reader.indexUrl), reader.indexUrl, modelId)
      .filter((url) => urlOrigin(url) === origin)
      .slice(0, MAX_DOC_PAGES)
    for (const url of pages) {
      const result = await docResponse(provider, url)
      if (MISSING_DOC_STATUSES.has(result.response.status)) {
        await sbp('dez.http/cancelStream', result.requestId)
        continue
      }
      const facts = reader.pageFacts(await docBodyText(provider, url, result), modelId)
      if (facts) return cappedModelDocs(facts)
    }
    return null
  },
})
