import { ExplainedError } from '../../utils/errorText'
import type { ImageMediaType } from '../chat/images'
import type { MediaTagKind } from '../chat/mediaTags'
import type { ChatClipPart, RequestMessage, ThinkingReplay } from '../chat/types'
import { normalizeOutputs, type ModelOutput } from '../modelOutputs'
import type { StreamedToolCall, ToolDefinition } from '../tools/types'
import type { ChatUsage } from './chatUsage'
import { cloneInputClipRules, type InputClipRules } from './clipInputs'
import { cloneInputImageRules, type InputImageRules } from './clipImages'
import { cloneClipTextRules, type ClipTextRules } from './clipText'
import type { ImageSizeRules, InputImageLimits } from './imageSize'
import type { LearnedImageLimit } from './learnedImageLimit'
import type { ApiFormatId, ChatClipRules, ProviderAuth } from './config'
import { cloneModelParameter, type ModelParameter } from './modelParameters'
import type { ModelPrice } from './modelPrices'
import { cloneModelDocs, type ModelDocs } from './modelDocs'
import type { ModelToggles } from './modelToggles'

// Any id that passes `isValidProviderId()` in `config.ts`: built-in ids plus
// user-defined custom provider ids.
export type ProviderId = string

// The request kinds that go to the provider's media API (`mediaApi` in
// config.ts, mediaFormats.ts) instead of its chat API.
// `image`, `imageEdit`: the media API makes or edits an image.
// `upscale`: the media API changes one image: it makes it larger, or, for
// example, removes its background or turns it into vectors. The request
// takes that image and no text, so the text of the message does not go.
// `tts`, `music`, `video`, `imageToVideo`: the media API makes a clip:
// speech that reads the user's text, music or a sound, or a video. A
// `video` model makes its video from the text, and some also take an image
// as a frame of it (`ModelInfo.images`). An `imageToVideo` model makes no
// video without an image.
// `videoToVideo`, `voiceChange`: the media API makes a clip from a clip of
// the message: a new video from a video (an edit, a motion transfer, a
// larger copy), or the speech of an audio clip in another voice.
// `transcription`: the media API writes down the speech of an audio clip
// of the message, and the reply is that text.
// `lyrics`: the media API writes the lyrics of a song from the text of the
// message (a theme, or lyrics to go on from), and the reply is that text.
// It takes no clip.
// The clip that each of `videoToVideo`, `voiceChange`, and `transcription`
// needs is `NEEDS_INPUT_CLIP` (clipInputs.ts).
export const MEDIA_KINDS = ['image', 'imageEdit', 'upscale', 'tts', 'music', 'video', 'imageToVideo', 'videoToVideo', 'voiceChange', 'transcription', 'lyrics'] as const

export type MediaKind = (typeof MEDIA_KINDS)[number]

// How Dez sends a request to a model. `chat`: the API format's chat request.
// `none`: Dez has no request for the model yet, so a submit is refused
// (unusableModel.ts has the text).
export const MODEL_REQUESTS = ['chat', ...MEDIA_KINDS, 'none'] as const

export type ModelRequest = (typeof MODEL_REQUESTS)[number]

// The media kinds that make a clip, each with the kind of its clip (the
// name of the clip's tag, src/model/chat/mediaTags.ts).
export const CLIP_KINDS = {
  tts: 'audio',
  music: 'audio',
  video: 'video',
  imageToVideo: 'video',
  videoToVideo: 'video',
  voiceChange: 'audio',
} as const satisfies Partial<Record<MediaKind, MediaTagKind>>

export type ClipKind = keyof typeof CLIP_KINDS

export function isClipKind(kind: ModelRequest): kind is ClipKind {
  return Object.hasOwn(CLIP_KINDS, kind)
}

// The media kinds whose answer is text, which goes into the reply as the
// model's text (`MediaFormat.texts`): a transcription of a clip, and
// lyrics.
export const TEXT_KINDS = ['transcription', 'lyrics'] as const satisfies readonly MediaKind[]

export type TextKind = (typeof TEXT_KINDS)[number]

export function isTextKind(kind: ModelRequest): kind is TextKind {
  return (TEXT_KINDS as readonly ModelRequest[]).includes(kind)
}

// The media kinds whose request sends no text of the message: the model
// only changes or writes down its input (mediaFormats.ts). A Venice video
// upscale model (`videoToVideo` with an `upscale_factor`) sends no text
// either, but that comes from the parameter values of one model, not from
// its kind, so `videoToVideo` is not here.
export const NO_PROMPT_KINDS = ['upscale', 'voiceChange', 'transcription'] as const satisfies readonly MediaKind[]

export type NoPromptKind = (typeof NO_PROMPT_KINDS)[number]

export function sendsPrompt(kind: MediaKind): boolean {
  return !(NO_PROMPT_KINDS as readonly MediaKind[]).includes(kind)
}

// The media kinds that make image files.
export type ImageKind = Exclude<MediaKind, ClipKind | TextKind>

// One image file that a media model made.
export interface GeneratedMedia {
  bytes: Uint8Array
  mediaType: ImageMediaType
}

// One clip (audio or video) that a model made. The bytes of a media
// request's clip never come through the webview, as a video is too large
// for the HTTP bridge: the clip is at the provider's URL, or in a temp copy
// that Rust wrote. Only the audio of a chat answer comes in the stream, as
// base64 text (`chatAudio.ts` writes its temp copy).
export interface GeneratedClip {
  kind: MediaTagKind
  // The media type, such as `video/mp4`.
  mediaType: string
  // The source that plays: `url` when the provider gave one, else the
  // absolute path of the temp copy (`isTempMediaPath` in mediaTags.ts).
  src: string
  // The provider's URL of the clip. It is a signed URL, which is a secret:
  // it goes to a provider only as the input of a model that takes the
  // clip by its web address (`clipLink`, clipInputs.ts).
  url: string | null
  // The ISO time after which `src` stops working.
  expires: string
  // The link from which another service can download the clip with no
  // header, for a clip that Dez copied from a file URL of the provider
  // (`fetchUrl` of mediaTags.ts), and the ISO time when it stops working;
  // both null when the provider gave none, or told no end. A secret, as
  // `url` is: it goes only in the media request that sends the clip.
  fetchUrl: string | null
  fetchExpires: string | null
  // The provider's id of the job that made the clip, when it had one. The
  // provider can give the clip again for it while it keeps the clip.
  jobId: string | null
}

// The times that a transcription model gave with its text, in seconds from
// the start of the clip. The key names are those of the OpenAI and Venice
// answers, which a model knows. A model can give words, segments, or both.
export interface TranscriptTimes {
  // The length of the clip that the model heard; null when it tells none.
  duration: number | null
  words: TimedWord[]
  segments: TimedSegment[]
}

export interface TimedWord {
  word: string
  start: number
  end: number
}

export interface TimedSegment {
  text: string
  start: number
  end: number
}

export interface ModelInfo {
  id: string
  name: string
  provider: ProviderId
  // A readable name that the provider gives a model that is named by its id
  // (`modelReadableName` in config.ts): only the tooltips show it, after the
  // id (`modelTooltipName`). Never empty. Missing: none is known.
  readableName?: string
  // The date that the provider's model list gives the model (`modelReleased`
  // in config.ts), as `YYYY-MM-DD` (UTC): its release date, or for some
  // providers the day that the provider added it. Only `model_list` and
  // `model_info` show it. Missing: none is known.
  released?: string
  // true: the model reads images; false: it does not. Missing: unknown, and
  // the request sends the images.
  imageInput?: boolean
  // true: the model reads audio clips, or video clips; false: it does not.
  // Missing: unknown. Only a `model_invoke` request to a chat model sends a
  // clip, and only to a model whose flag is true (`takesChatClip`,
  // modelInputs.ts): an unknown flag counts as no.
  audioInput?: boolean
  videoInput?: boolean
  // true: the model calls tools; false: it does not, and the request sends
  // no tools. Missing: unknown, and the request sends the tools.
  toolCalling?: boolean
  // false: the model does not think, so it gets no Thinking toggle and its
  // requests send no thinking fields. Missing: unknown, and the provider's
  // `thinking` config decides, as for a model that thinks.
  thinking?: boolean
  // true: the chat requests to the model carry the cache marks of its
  // provider; false: they carry none. Set by the provider's rule of the
  // models that take them (`modelCacheMarks` in config.ts). Missing: the
  // provider has no such rule, and every model gets the marks; or it has
  // one, but the model cache does not have the model, and the model gets
  // none (`takesCacheMarks`, apiFormats.ts).
  cacheMarks?: boolean
  // The keys of the provider's config toggles (`settings` in config.ts) that
  // the model is known not to take: it gets neither their rows nor their
  // request fields. Never empty. Missing: none is known.
  unsupportedSettings?: string[]
  // What the model makes, each type once, in MODEL_OUTPUTS order. Missing:
  // the provider does not tell, and Dez counts it as a text model
  // (`effectiveOutputs` in modelOutputs.ts).
  outputs?: ModelOutput[]
  // How Dez sends the model a request. Missing: `chat` (`effectiveRequest`).
  request?: ModelRequest
  // What a request to the model can set (modelParameters.ts), for a model
  // of a media request kind whose provider tells it. Never empty. Missing:
  // none.
  parameters?: ModelParameter[]
  // What the model takes as the text of a request (clipText.ts): the
  // limits of the prompt's length, and whether it takes lyrics. For a model
  // of a clip request kind whose provider tells it. Missing: unknown, and
  // Dez checks no text.
  text?: ClipTextRules
  // What the model takes as the input images of a request (clipImages.ts):
  // how many, and the size rules of each one. For a model of a media
  // request kind whose provider tells it (an edit, a video, a new image
  // from reference images). Missing: an `imageEdit` model takes every
  // image, an `upscale` or `imageToVideo` model one image, and a `video`
  // or `image` model none (`maxInputImages`).
  images?: InputImageRules
  // What the model takes as the input clips of a request (clipInputs.ts):
  // the kinds, how many, their lengths, types, and sizes, and how it uses
  // them. For a model of a media request kind whose provider tells it (a
  // video model that takes reference clips or background audio, or a
  // model that changes or writes down its one source clip). Missing: it
  // takes no clip, as far as the provider tells.
  clips?: InputClipRules
  // The name of the file type of the images that the model makes (such as
  // `TIFF`), for a model of an image request kind that makes only types
  // that Dez does not store (`ImageFormat.unstoredOutput`). Dez sends it
  // no request (`unstoredOutputMessage`). Missing: it makes a type that
  // Dez stores, as far as the provider tells.
  unstoredOutput?: string
  // The most images that the provider's refusal of a request told
  // (learnedImageLimit.ts), while the model's raw entries stay the same as
  // at the refusal. The submit refuses a message with more. Not in
  // `images`, which each model check writes from the provider's data.
  // Missing: no refusal told one.
  learnedImageLimit?: LearnedImageLimit
  // The price of the model's requests (modelPrices.ts): token prices for a
  // chat model, else the price of one unit of a media request for the
  // default values of its parameters. The provider's model list gives it,
  // or, for a chat model whose list entry tells none, the config's price
  // table (`tokenPrices` in config.ts; Anthropic's prices). A chat model of
  // a provider with `modelPriceRequest` (config.ts) gets it from that
  // request instead (`priceLoadedAt`).
  // `model_list` and `model_info` show it, and the cost of a request whose
  // provider tells no price comes from it: the tokens of a chat request
  // (`chatRequestCost`, chatUsage.ts), the characters of a speech request
  // with no quote (`textLengthCost`). Missing: no source gives one.
  price?: ModelPrice
  // The time of the answer of the price request of the model
  // (`modelPriceRequest`, `dez.controller/modelCache/loadPrice`), which
  // gave `price` and `contextWindow`, or told that the provider has none.
  // Dez asks again when it is not fresh (PRICE_LIFETIME_MS). Missing: no
  // price request answered.
  priceLoadedAt?: number
  // The model's context window, in tokens, that the provider's model list,
  // the price request, or the config gives (`modelContextWindow`,
  // `modelPriceRequest.contextWindow`, `models[].contextWindow` in
  // config.ts): the most tokens of the prompt and the answer of one
  // request, or the provider's smaller limit of the prompt. A positive
  // whole number. Missing: the list gives none, and the model's family
  // gives one (`contextWindowOf`, modelFamilies.ts).
  contextWindow?: number
  // The most images of one chat request to the model, in all of its
  // messages, that the provider's model list gives (`modelImageLimit` in
  // config.ts). A positive whole number. Missing: the list gives none, and
  // the model's family gives one (`imageLimitOf`, modelFamilies.ts).
  imageLimit?: number
  // The most images of one message of a chat request to the model that
  // the provider's model list gives (`modelMessageImageLimit` in
  // config.ts). A positive whole number. Missing: the list gives none, and
  // a message can hold as many images as a request
  // (`messageImageLimitOf`, modelFamilies.ts).
  messageImageLimit?: number
  // What the API docs of the provider tell of the model (`ModelDocs`,
  // `dez.controller/modelCache/loadDocs`): the media format builds the
  // rows of `parameters` and the prompt limit of `text` with them
  // (`Provider.withDocRows`). A model list refresh keeps them. Missing: no
  // page names the model, or Dez did not read the docs.
  docs?: ModelDocs
  // The time that Dez read the docs, also when no page names the model.
  // Dez reads them again when it is not fresh (DOCS_LIFETIME_MS). Missing:
  // no read.
  docsLoadedAt?: number
  // The index of the list of the media API (`MediaFormat.modelLists`) that
  // gave the model, for a model that the provider's own list does not hold
  // (`MediaFormat.listModels`). A model check whose such list fails keeps
  // the model of the cache (`withKeptClipData`). Missing: the provider's
  // own list or the config holds the model.
  mediaList?: number
}

export type ModelCapabilities = Pick<ModelInfo, 'readableName' | 'released' | 'imageInput' | 'audioInput' | 'videoInput' | 'toolCalling' | 'thinking' | 'cacheMarks' | 'unsupportedSettings' | 'outputs' | 'request' | 'parameters' | 'text' | 'images' | 'clips' | 'unstoredOutput' | 'learnedImageLimit' | 'price' | 'priceLoadedAt' | 'contextWindow' | 'imageLimit' | 'messageImageLimit' | 'docs' | 'docsLoadedAt' | 'mediaList'>

// What a clip model takes as the input of a request, besides the values of
// its parameters.
export type ClipInputRules = Pick<ModelInfo, 'text' | 'images' | 'clips'>

// Display names for agent role pills and history rows: provider id ->
// provider name, `modelRefKey` -> model name, and `modelRefKey` -> the
// model's readable name (`ModelInfo.readableName`, for the pill's tooltip).
// Maps, not plain objects, because the ids come from files. A missing entry
// means the name is unknown.
export interface ModelDisplayNames {
  providers: Map<ProviderId, string>
  models: Map<string, string>
  readableNames: Map<string, string>
}

// What views and controllers know about a provider. Plain data, so it can be
// cloned and shown without the Provider class. Views learn about a provider
// (thinking support too) from this or ProviderSettingsDescriptor, never from
// registry imports.
export interface ProviderInfo {
  id: ProviderId
  name: string
  builtIn: boolean
  auth: ProviderAuth
  apiFormat: ApiFormatId
  baseUrl: string
  // A key is stored (for GitHub Copilot: the user is signed in).
  hasKey: boolean
  // The provider can be used: it has a key or does not need one.
  configured: boolean
  // The config has `thinking`, so the provider gets the Thinking toggle.
  supportsThinking: boolean
  // The audio and video clips that a chat request can carry
  // (`ProviderConfig.chatClips`), for a format that sends clips. Missing:
  // none.
  chatClips?: ChatClipRules
}

// What the provider settings popup shows for one model: the provider's name
// and the toggles that apply to the model.
export interface ProviderSettingsDescriptor extends ModelToggles {
  name: string
}

// The rules of each input image of a request to one model that its
// provider tells (dez.provider/inputImageRules). Each one is absent when
// the provider tells none.
export interface ProviderInputImageRules {
  // Dez sends a fitted copy of an image that breaks them.
  size?: ImageSizeRules
  // Dez refuses an image that breaks them.
  limits?: InputImageLimits
}

// Result of a provider model fetch. `ok` is the basis for a provider's
// "working" status: a fetch that fails (expired or invalid key, network)
// yields `ok = false` with no models. A provider that does not fetch models
// yields `ok = true` with its config models.
export interface ProviderModelsResult {
  ok: boolean
  models: ModelInfo[]
  // On success: the raw entry of each model, by model id
  // (`Provider.modelEntries`), for the `model_info` tool. The model cache
  // keeps it in memory only.
  entries?: ReadonlyMap<string, unknown>
  // On success, for a provider whose media API has own model lists
  // (`MediaFormat.modelLists`) of which one or more answered: the raw
  // entry of each model of those lists, by model id. In memory only, like
  // `entries`.
  mediaEntries?: ReadonlyMap<string, unknown>
  // On success: the indexes (in `MediaFormat.modelLists` order) of those
  // lists that did not load, so `models` can lack what only they tell (the
  // lengths of the OpenRouter video models, the NanoGPT media models). The
  // model cache then keeps what it knew of each model (keptClipData.ts).
  // Never empty. Missing: every list loaded.
  failedMediaLists?: number[]
  error?: string
}

// One part of a user message, as the wire formats need it: text, the bytes
// of a stored image in base64, or a clip that Dez read already (only the
// OpenAI format sends one; apiFormats.ts writes the wire block).
export type ChatPart =
  | { type: 'text', text: string }
  | { type: 'image', mediaType: ImageMediaType, data: string }
  | ChatClipPart

export type ChatImagePart = Extract<ChatPart, { type: 'image' }>

// A request message as the wire formats take it: an image part holds the
// image bytes.
export type ChatMessage = RequestMessage<ChatPart>

// What a chat request sends besides its messages. Every field is optional:
// a diagnostics probe sends none of them.
export interface ChatRequestContext {
  // The conversation of the request; see ProviderConfig.promptCacheKey.
  conversationId?: string
  // Dez's system prompt (src/model/systemPrompt).
  system?: string
  // The Dez tools that the model may call. None or an empty list sends no
  // `tools` field.
  tools?: readonly ToolDefinition[]
  // The model's known outputs hold `image` (ModelInfo.outputs): the body
  // gets the config's `imageOutputBody`, which asks for image output.
  imageOutput?: boolean
  // The model's known outputs hold `audio`: the body gets the `body` of the
  // config's `audioOutputs` entry of the model, which asks for audio output.
  audioOutput?: boolean
  // The provider's own system prompt goes on (an incognito tab): the body
  // gets the config's `providerSystemPrompt.onValue` in place of its
  // `offValue`. Only the chat rounds of a reply set it.
  providerSystemPrompt?: boolean
}

// One parsed SSE `data:` payload yields zero or more of these, in either
// API format. `token` is answer text and `thinking` is reasoning text.
// `image` is an image that the model made, at its place in the answer; its
// URL is a `data:` URL or an http(s) URL (`generatedImageFromUrl` in
// generatedImages.ts reads it). `audio` is the whole audio of the answer,
// as base64 text, after the answer text. `error` is a failure that the
// server reported inside a stream that it started with a good status:
// `status` is the HTTP status that the server gives the failure, `code` its
// own type of the failure (`overloaded_error`), and `message` its text (can
// be empty). A reader throws `providerStreamError` (errors.ts) at it.
export type SseTokenEvent =
  | { kind: 'token', token: string }
  | { kind: 'thinking', token: string }
  | { kind: 'image', url: string }
  | { kind: 'audio', data: string }
  | { kind: 'error', status?: number, code?: string, message: string }
  | { kind: 'done' }

export type SseErrorEvent = Extract<SseTokenEvent, { kind: 'error' }>

// Omit from each member of a union, not from the union as a whole.
type OmitEach<T, Key extends PropertyKey> = T extends unknown ? Omit<T, Key> : never

// A replay as a stream parser builds it. Only the request knows the
// messages before the reply, so the signed kinds get `prefixHash` later.
export type StreamedThinkingReplay = OmitEach<ThinkingReplay, 'prefixHash'>

export interface SseStreamEnd {
  // Text that the parser held back because it could still be part of an
  // inline `<think>` tag.
  events: SseTokenEvent[]
  // Absent when there was no thinking to send back, or when it is not
  // complete (the stream ended early).
  replay?: StreamedThinkingReplay
  // The tool calls of the reply, in stream order. Absent when there are
  // none, or when the stream was cut off or had an `error` event: the
  // arguments of a call could then be cut off too.
  toolCalls?: StreamedToolCall[]
  // What the provider told about the tokens and the price of the request.
  // Absent when it told nothing, or when the stream was cut off or had an
  // `error` event: the counts that came are then too low.
  usage?: ChatUsage
}

// Reads the SSE payloads of one response, in order. Parsers keep state
// between payloads (thinking blocks, a partial tag), so every response
// needs a new one.
export interface SseStreamParser {
  parse(data: string): SseTokenEvent[]
  // Call once, after the last payload.
  finish(): SseStreamEnd
}

// A text for the user about a provider (`ExplainedError`).
export class ProviderError extends ExplainedError {
  constructor(
    message: string,
    readonly providerId: ProviderId,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

// `signIn`: the provider takes a sign-in (`auth: 'githubCopilot'`), not an
// API key.
export class ProviderNotConfiguredError extends ProviderError {
  constructor(providerId: ProviderId, providerName: string, signIn: boolean) {
    super(signIn
      ? `You are not signed in to ${providerName}. Sign in with GitHub in Settings › Providers.`
      : `${providerName} has no API key. Add one in Settings › Providers.`, providerId)
    this.name = 'ProviderNotConfiguredError'
  }
}

// Leaves each capability out when it is unknown, so the model cache file and
// whole-object comparisons hold no `undefined` field. `outputs` becomes a new
// array in table order, `unsupportedSettings` a new array, and `parameters`,
// `text`, `images`, `clips`, `learnedImageLimit`, `price`, and `docs` deep
// copies, so two models never share one (a store copy and its snapshot, a
// config model and the cache).
export function providerModel(provider: ProviderId, id: string, name: string, capabilities: ModelCapabilities = {}): ModelInfo {
  const model: ModelInfo = { id, name, provider }
  if (capabilities.readableName !== undefined) model.readableName = capabilities.readableName
  if (capabilities.released !== undefined) model.released = capabilities.released
  if (capabilities.imageInput !== undefined) model.imageInput = capabilities.imageInput
  if (capabilities.audioInput !== undefined) model.audioInput = capabilities.audioInput
  if (capabilities.videoInput !== undefined) model.videoInput = capabilities.videoInput
  if (capabilities.toolCalling !== undefined) model.toolCalling = capabilities.toolCalling
  if (capabilities.thinking !== undefined) model.thinking = capabilities.thinking
  if (capabilities.cacheMarks !== undefined) model.cacheMarks = capabilities.cacheMarks
  if (capabilities.unsupportedSettings?.length) model.unsupportedSettings = [...capabilities.unsupportedSettings]
  if (capabilities.outputs !== undefined) model.outputs = normalizeOutputs(capabilities.outputs)
  if (capabilities.request !== undefined) model.request = capabilities.request
  if (capabilities.parameters !== undefined) model.parameters = capabilities.parameters.map(cloneModelParameter)
  if (capabilities.text !== undefined) model.text = cloneClipTextRules(capabilities.text)
  if (capabilities.images !== undefined) model.images = cloneInputImageRules(capabilities.images)
  if (capabilities.clips !== undefined) model.clips = cloneInputClipRules(capabilities.clips)
  if (capabilities.unstoredOutput !== undefined) model.unstoredOutput = capabilities.unstoredOutput
  if (capabilities.learnedImageLimit !== undefined) model.learnedImageLimit = { ...capabilities.learnedImageLimit }
  if (capabilities.price !== undefined) model.price = { ...capabilities.price }
  if (capabilities.priceLoadedAt !== undefined) model.priceLoadedAt = capabilities.priceLoadedAt
  if (capabilities.contextWindow !== undefined) model.contextWindow = capabilities.contextWindow
  if (capabilities.imageLimit !== undefined) model.imageLimit = capabilities.imageLimit
  if (capabilities.messageImageLimit !== undefined) model.messageImageLimit = capabilities.messageImageLimit
  if (capabilities.docs !== undefined) model.docs = cloneModelDocs(capabilities.docs)
  if (capabilities.docsLoadedAt !== undefined) model.docsLoadedAt = capabilities.docsLoadedAt
  if (capabilities.mediaList !== undefined) model.mediaList = capabilities.mediaList
  return model
}

/** How Dez sends the model a request; a model whose kind is unknown gets
 *  chat requests. */
export function effectiveRequest(model: Pick<ModelInfo, 'request'>): ModelRequest {
  return model.request ?? 'chat'
}
