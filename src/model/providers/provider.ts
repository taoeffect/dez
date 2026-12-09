import { bytesToBase64 } from '../../utils/base64'
import type { JsonObject } from '../../utils/json'
import type { NativeHttpHeaders, NativeHttpRequest, NativeHttpResponseHead } from '../../utils/protocol/nativeHttp'
import type { Secret } from '../../utils/secret'
import type { ImageSize } from '../chat/imageDrawing'
import { effectiveOutputs } from '../modelOutputs'
import { API_FORMATS, type ApiFormat } from './apiFormats'
import { TooManyImagesError } from './clipImages'
import { FORBIDDEN_BODY_KEYS, type AudioOutputConfig, type MediaEntryPaths, type ProviderConfig, type ProviderModelConfig } from './config'
import { ProviderHttpError } from './errors'
import type { ImageSizeRules, InputImageLimits } from './imageSize'
import { jsonBody } from './mediaFormatParts'
import { MEDIA_FORMATS, type AnswerCost, type ClipEntryPrice, type ClipFormat, type ClipInput, type ClipJob, type ImageFormat, type ImageJob, type ImageQuoteFormat, type InputUploadFile, type MediaFormat, type MediaInput, type MediaWireRequest, type QuoteInputs, type QuoteNeeds, type TextFormat, type TextJob, type TextResult, type UploadRefusal } from './mediaFormats'
import { DEFAULT_MEDIA_REQUESTS_AT_ONCE } from './mediaTurns'
import { effectiveParameterValues, type ParameterValues } from './modelParameters'
import { modelTokenPrice, tokenTablePrice, type LoadedModelPrice } from './modelPrices'
import { isRecord, modelCacheMarks, modelCapability, modelCount, modelData, modelOutputsAndRequest, modelReadableName, modelReleased, unsupportedSettings } from './modelParsing'
import { isThinkingEnabled, modelToggles, toggleValue, type ToggleModel } from './modelToggles'
import { multipartBody, type MultipartField } from './multipart'
import { CLIP_KINDS, ProviderError, effectiveRequest, isClipKind, isTextKind, providerModel, type ChatMessage, type ChatRequestContext, type ClipKind, type GeneratedMedia, type ImageKind, type MediaKind, type ModelInfo, type ProviderInfo, type TextKind } from './types'

export interface ProviderOptions {
  builtIn: boolean
}

export interface ProviderChatRequest {
  request: NativeHttpRequest
  // Set only when the request asks for thinking: then the reply's thinking
  // is shown and kept. `prefixHash` (thinking.ts) goes into a signed replay
  // that the reply makes.
  thinking?: { prefixHash: string }
}

// What a chat request reads of its model: the toggles that apply to it
// (modelToggles.ts), and whether it takes the cache marks.
export type ChatRequestModel = ToggleModel & Pick<ModelInfo, 'cacheMarks'>

// A server that accepts the connection but never answers (a stuck local
// server, a dead SSH tunnel) would otherwise keep the provider "Checking…"
// and hold the shared model-cache refresh forever.
const MODEL_LIST_TIMEOUT_MS = 20_000

// One LLM provider, defined entirely by its ProviderConfig. Built-in and
// custom providers are the same class; `builtIn` only decides whether a key
// is required and (in the UI) whether the provider can be deleted.
export class Provider {
  readonly id: string
  readonly name: string
  readonly builtIn: boolean
  readonly format: ApiFormat

  constructor(readonly config: ProviderConfig, options: ProviderOptions) {
    this.id = config.id
    this.name = config.name
    this.builtIn = options.builtIn
    this.format = API_FORMATS[config.apiFormat]
  }

  // Custom providers often point at local servers that take no key; every
  // built-in (GitHub Copilot included) needs one.
  get requiresKey(): boolean {
    return this.builtIn
  }

  // An empty `thinking` object counts: it asks for the format's default
  // request.
  get supportsThinking(): boolean {
    return this.config.thinking !== undefined
  }

  // The most media requests that Dez sends the provider at one time
  // (`mediaApi.maxRequestsAtOnce`, mediaTurns.ts).
  get mediaRequestsAtOnce(): number {
    return this.config.mediaApi?.maxRequestsAtOnce ?? DEFAULT_MEDIA_REQUESTS_AT_ONCE
  }

  // `keyIds`: the providers with a stored key, as dez.native/getConfiguredProviderIds
  // reports them (GitHub Copilot counts when the user is signed in).
  info(keyIds: ReadonlySet<string>): ProviderInfo {
    const hasKey = keyIds.has(this.id)

    return {
      id: this.id,
      name: this.name,
      builtIn: this.builtIn,
      auth: this.config.auth,
      apiFormat: this.config.apiFormat,
      baseUrl: this.config.baseUrl,
      hasKey,
      configured: hasKey || !this.requiresKey,
      supportsThinking: this.supportsThinking,
      ...(this.format.sendsClips && this.config.chatClips && { chatClips: this.config.chatClips }),
    }
  }

  modelListRequest(secret: Secret<string> | null): NativeHttpRequest | null {
    if (!this.config.fetchModels) return null

    return {
      method: 'GET',
      url: withQuery(this.format.modelsUrl(this.config.baseUrl), this.config.modelListQuery),
      headers: this.requestHeaders(secret, {}),
      timeoutMs: MODEL_LIST_TIMEOUT_MS,
    }
  }

  // Reads the `{ data: [...] }` model list both formats return. The name
  // falls back from `name` (OpenAI-style servers) to `display_name`
  // (Anthropic-style) to the id (servers that report only ids). The readable
  // name, the release date, the image, audio, video, tool, and thinking
  // flags, the toggles that the model does not take, the outputs, the
  // request kind, the context window, the image limits, and the cache
  // marks are read only where the config's `modelReadableName`,
  // `modelReleased`, `modelImageInput`, `modelAudioInput`,
  // `modelVideoInput`, `modelToolCalling`, `modelThinking`,
  // `settings[].modelSupport`, `modelOutputs`, `modelContextWindow`,
  // `modelImageLimit`, `modelMessageImageLimit`, and `modelCacheMarks`
  // point. A chat model makes `audio` only with an `audioOutputs` entry:
  // with none, Dez cannot ask it for audio, so the model lists, the
  // picker, and the tools do not offer it as an audio model. A model that
  // its entry tells is not available (`modelAvailable`) makes nothing, as
  // a config model with `outputs: []`.
  // Models that make nothing stay in this list; `mergeModels` drops them, so
  // the diagnostics report shows what the server sent.
  parseModels(data: unknown): ModelInfo[] {
    const models: ModelInfo[] = []

    for (const model of modelData(data)) {
      const id = entryId(model)
      if (id === null) continue

      const name = [model.name, model.display_name]
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      const { outputs, request } = modelOutputsAndRequest(model, this.config.modelOutputs)
      const unavailable = modelCapability(model, this.config.modelAvailable, 'available') === false
      const madeOutputs = unavailable ? [] : request === 'chat' && this.audioOutput(id) === undefined ? outputs?.filter((output) => output !== 'audio') : outputs
      models.push(providerModel(this.id, id, name?.trim() ?? id, {
        readableName: modelReadableName(model, this.config.modelReadableName),
        released: modelReleased(model, this.config.modelReleased),
        imageInput: modelCapability(model, this.config.modelImageInput, 'image'),
        audioInput: modelCapability(model, this.config.modelAudioInput, 'audio'),
        videoInput: modelCapability(model, this.config.modelVideoInput, 'video'),
        toolCalling: modelCapability(model, this.config.modelToolCalling, 'tools'),
        thinking: modelCapability(model, this.config.modelThinking, 'reasoning'),
        cacheMarks: modelCacheMarks(id, model, this.config.modelCacheMarks),
        unsupportedSettings: unsupportedSettings(model, this.config.settings),
        outputs: madeOutputs,
        request,
        contextWindow: modelCount(model, this.config.modelContextWindow),
        imageLimit: modelCount(model, this.config.modelImageLimit),
        messageImageLimit: modelCount(model, this.config.modelMessageImageLimit),
      }))
    }

    return models
  }

  // Config models come first, in config order, then the fetched models the
  // config does not list. Each id appears once. A name, capability flag,
  // outputs list, request kind, or context window set in the config wins
  // over the fetched one for the same id; the readable name, the release
  // date, the image limits, and the cache marks are always the fetched
  // ones. A fetched model that is known to make none of the output types
  // (embeddings, rerank) is left out, and so is a copy that only makes a
  // listed model think (`thinkingCopies`); a config model is always
  // listed. A `fetchedOnly` config model is not: its facts win over those
  // of the fetched model of its id, in the fetched model's place, and only
  // while the server lists it.
  mergeModels(fetched: ModelInfo[]): ModelInfo[] {
    const fetchedById = new Map<string, ModelInfo>()
    for (const model of fetched) {
      if (!fetchedById.has(model.id)) fetchedById.set(model.id, model)
    }

    const merged = new Map<string, ModelInfo>()
    const corrections = new Map<string, ProviderModelConfig>()
    for (const model of this.config.models) {
      if (merged.has(model.id) || corrections.has(model.id)) continue
      if (model.fetchedOnly) corrections.set(model.id, model)
      else merged.set(model.id, this.configModel(model, fetchedById.get(model.id)))
    }

    for (const [id, model] of fetchedById) {
      if (merged.has(id)) continue
      const correction = corrections.get(id)
      const listed = correction ? this.configModel(correction, model) : providerModel(this.id, id, model.name, model)
      if (listed.outputs?.length !== 0) merged.set(id, listed)
    }

    const listed = [...merged.values()]
    const copies = this.thinkingCopies(listed)
    return copies.size === 0 ? listed : listed.filter((model) => !copies.has(model.id))
  }

  // The ids of the fetched models of `models` that are copies of a listed
  // model that thinks (`thinkingCopySuffix`), for a provider with a
  // Thinking toggle. A model that the config names is no such copy.
  private thinkingCopies(models: readonly ModelInfo[]): Set<string> {
    const suffix = this.config.thinkingCopySuffix
    const copies = new Set<string>()
    if (suffix === undefined || !this.supportsThinking) return copies

    const thinkingIds = new Set(models.filter((model) => model.thinking === true).map((model) => model.id))
    for (const { id } of models) {
      if (id.endsWith(suffix) && thinkingIds.has(id.slice(0, -suffix.length)) && !this.config.models.some((model) => model.id === id)) copies.add(id)
    }
    return copies
  }

  // A config model (`models[]` entry) with the facts of the fetched model of
  // its id that the entry does not set (`mergeModels`). With no fetched
  // model, the cache marks follow the rule of the config by the id alone.
  private configModel(model: ProviderModelConfig, fetchedModel: ModelInfo | undefined): ModelInfo {
    return providerModel(this.id, model.id, model.name ?? fetchedModel?.name ?? model.id, {
      readableName: fetchedModel?.readableName,
      released: fetchedModel?.released,
      imageInput: model.imageInput ?? fetchedModel?.imageInput,
      audioInput: model.audioInput ?? fetchedModel?.audioInput,
      videoInput: model.videoInput ?? fetchedModel?.videoInput,
      toolCalling: model.toolCalling ?? fetchedModel?.toolCalling,
      thinking: model.thinking ?? fetchedModel?.thinking,
      cacheMarks: fetchedModel ? fetchedModel.cacheMarks : modelCacheMarks(model.id, {}, this.config.modelCacheMarks),
      unsupportedSettings: fetchedModel?.unsupportedSettings,
      outputs: model.outputs ?? fetchedModel?.outputs,
      request: model.request ?? fetchedModel?.request,
      contextWindow: model.contextWindow ?? fetchedModel?.contextWindow,
      imageLimit: fetchedModel?.imageLimit,
      messageImageLimit: fetchedModel?.messageImageLimit,
      mediaList: fetchedModel?.mediaList,
    })
  }

  configModels(): ModelInfo[] {
    return this.mergeModels([])
  }

  // The raw entry of each model of `models` (a `mergeModels` list), by model
  // id, for the `model_info` tool: the first entry of its id in the
  // `/models` response `data` (the one that `parseModels` and `mergeModels`
  // read), else the model's config entry (a model that only the config
  // lists, also when there is no response).
  modelEntries(models: readonly ModelInfo[], data?: unknown): Map<string, unknown> {
    const fetched = new Map<string, Record<string, unknown>>()
    for (const entry of modelData(data)) {
      const id = entryId(entry)
      if (id !== null && !fetched.has(id)) fetched.set(id, entry)
    }

    const entries = new Map<string, unknown>()
    for (const model of models) {
      const entry = fetched.get(model.id) ?? this.config.models.find((configModel) => configModel.id === model.id)
      if (entry !== undefined) entries.set(model.id, entry)
    }
    return entries
  }

  // The requests for the model lists that only the media API has
  // (`MediaFormat.modelLists`); none when it has none. Each one ends like a
  // model list request (`MODEL_LIST_TIMEOUT_MS`).
  mediaModelListRequests(secret: Secret<string> | null): NativeHttpRequest[] {
    const lists = this.mediaFormatOrNone()?.modelLists?.(this.config.baseUrl) ?? []
    return lists.map((list) => ({ ...this.mediaApiRequest(list, secret), timeoutMs: MODEL_LIST_TIMEOUT_MS }))
  }

  // The raw entries of the responses `lists` to `mediaModelListRequests`
  // (the lists that loaded, in request order), by model id: the first
  // entry of an id.
  mediaModelEntries(lists: readonly unknown[]): Map<string, unknown> {
    const entries = new Map<string, unknown>()
    for (const entry of lists.flatMap((list) => modelData(list))) {
      const id = entryId(entry)
      if (id !== null && !entries.has(id)) entries.set(id, entry)
    }
    return entries
  }

  // The models that only the lists of the media API hold
  // (`MediaFormat.listModels`), from the answers `lists` to
  // `mediaModelListRequests`, in request order, with `undefined` for a
  // list that did not load; each one with the index of its list
  // (`ModelInfo.mediaList`). These go into `mergeModels` after the models
  // of the provider's own list.
  mediaListModels(lists: readonly unknown[]): ModelInfo[] {
    const listModels = this.mediaFormatOrNone()?.listModels
    if (!listModels) return []
    return lists.flatMap((data, list) => data === undefined
      ? []
      : listModels(list, data).map(({ id, name, ...facts }) => providerModel(this.id, id, name, { ...facts, mediaList: list })))
  }

  // `models` (a `mergeModels` list), each model of a media request kind
  // with its parameters (`ImageFormat.parameters`, `ClipFormat.parameters`)
  // and the rules of its input images and clips (`MediaFormat.imageRules`,
  // `MediaFormat.clipRules`), each one of a clip request kind also with the
  // rules of its text (`ClipFormat.textRules`), and each one of an image
  // request kind also with the file type that it makes when Dez cannot
  // store it (`ImageFormat.unstoredOutput`), read from its raw entries
  // (`modelEntries`, `mediaModelEntries`) and its docs (`ModelInfo.docs`).
  // This comes after the merge, because a config model can set the request
  // kind. A new field here needs a line in `withKeptClipData`
  // (keptClipData.ts), which keeps these fields, and the price of
  // `withPrices`, when a media list does not load.
  withClipData(models: readonly ModelInfo[], entries: ReadonlyMap<string, unknown>, mediaEntries: ReadonlyMap<string, unknown>): ModelInfo[] {
    const format = this.mediaFormatOrNone()
    if (!format) return [...models]
    const { images: imageFormat, clips, texts, imageRules, clipRules } = format
    const paths = this.mediaEntryPaths
    return models.map((model) => {
      const kind = effectiveRequest(model)
      if (kind === 'chat' || kind === 'none') return model
      const entry = entries.get(model.id)
      const mediaEntry = mediaEntries.get(model.id)
      const images = imageRules?.(kind, entry, mediaEntry)
      const inputClips = clipRules?.(kind, entry, mediaEntry, paths)
      const parameters = (isClipKind(kind)
        ? clips?.parameters(kind, entry, mediaEntry, paths, model.docs)
        : isTextKind(kind) ? texts?.parameters?.(kind, entry, mediaEntry, paths, model.docs) : imageFormat?.parameters?.(kind, entry, mediaEntry, model.docs)) ?? []
      const text = isClipKind(kind) ? clips?.textRules?.(kind, entry, mediaEntry, paths, model.docs) : undefined
      const unstoredOutput = isClipKind(kind) || isTextKind(kind) ? undefined : imageFormat?.unstoredOutput?.(kind, entry, mediaEntry)
      return {
        ...model,
        ...(parameters.length > 0 && { parameters }),
        ...(text && { text }),
        ...(images && { images }),
        ...(inputClips && { clips: inputClips }),
        ...(unstoredOutput !== undefined && { unstoredOutput }),
      }
    })
  }

  // `models` (a `withClipData` list), each one with the price that its raw
  // entries tell (`ModelInfo.price`): the token prices of a chat model
  // (`modelTokenPrices` in config.ts), else those of the config's price
  // table (`tokenPrices`), the list price of a model of a media request
  // kind for the default values of its parameters
  // (`MediaFormat.listPrice`). This comes after `withClipData`, which gives
  // those parameters.
  withPrices(models: readonly ModelInfo[], entries: ReadonlyMap<string, unknown>, mediaEntries: ReadonlyMap<string, unknown>): ModelInfo[] {
    const listPrice = this.mediaFormatOrNone()?.listPrice
    const paths = this.mediaEntryPaths
    return models.map((model) => {
      const kind = effectiveRequest(model)
      const entry = entries.get(model.id)
      const price = kind === 'chat'
        ? (isRecord(entry) ? modelTokenPrice(entry, this.config.modelTokenPrices, effectiveOutputs(model)) : undefined) ?? tokenTablePrice(model.id, this.config.tokenPrices)
        : kind === 'none' ? undefined : listPrice?.(kind, effectiveParameterValues(model.parameters ?? []), entry, mediaEntries.get(model.id), paths)
      return price ? { ...model, price } : model
    })
  }

  // `model`, a model of the cache with new docs (`ModelInfo.docs`), with
  // its parameters, the rules of its text, and its list price built again
  // from its raw entries and those docs (`withClipData`, `withPrices`). The
  // other facts stay: the docs tell none of them.
  withDocRows(model: ModelInfo, entry: unknown, mediaEntry: unknown): ModelInfo {
    const { parameters: _parameters, text: _text, ...base } = model
    // A chat model keeps its price: no list price takes its place.
    if (effectiveRequest(model) !== 'chat') delete base.price
    const entries = new Map(entry === undefined ? [] : [[model.id, entry]])
    const mediaEntries = new Map(mediaEntry === undefined ? [] : [[model.id, mediaEntry]])
    const [rebuilt] = this.withPrices(this.withClipData([base], entries, mediaEntries), entries, mediaEntries)
    return rebuilt
  }

  // `models`, the list of a model check, each model of which Dez reads the
  // docs (`readsDocsOf`) with what `cached` (the models that the model
  // cache has of the provider) tells of its docs: `docsLoadedAt`, the doc
  // facts, and the rows built with them (`withDocRows`), from the raw
  // entries of the check (`entries`, `mediaEntries`). A model list tells no
  // docs, so without this each check would drop the doc rows until the
  // next load of the docs. Only a model of the same request kind keeps
  // them: the docs of another kind tell other fields.
  //
  // The result shares the kept docs with `cached`: the caller copies the
  // models before it stores them.
  withKeptDocs(models: readonly ModelInfo[], cached: readonly ModelInfo[], entries: ReadonlyMap<string, unknown> | undefined, mediaEntries: ReadonlyMap<string, unknown> | undefined): ModelInfo[] {
    const cachedById = new Map(cached.map((model) => [model.id, model]))
    return models.map((model) => {
      const known = cachedById.get(model.id)
      if (known?.docsLoadedAt === undefined || effectiveRequest(known) !== effectiveRequest(model) || !this.readsDocsOf(model)) return model
      const kept = { ...model, docsLoadedAt: known.docsLoadedAt, ...(known.docs && { docs: known.docs }) }
      return known.docs ? this.withDocRows(kept, entries?.get(model.id), mediaEntries?.get(model.id)) : kept
    })
  }

  // The request for the price of the chat model `modelId`
  // (`modelPriceRequest` in config.ts); null when the provider has none.
  // It holds no key and no config header: a price is no secret, and the
  // key goes only to the URLs of `baseUrl`. It ends like a model list
  // request (`MODEL_LIST_TIMEOUT_MS`).
  modelPriceRequest(modelId: string): NativeHttpRequest | null {
    const config = this.config.modelPriceRequest
    if (!config) return null
    return {
      method: 'GET',
      url: withQuery(config.url, { [config.query]: modelId }),
      headers: { Accept: 'application/json' },
      timeoutMs: MODEL_LIST_TIMEOUT_MS,
    }
  }

  // What the JSON `data` of a 2xx answer of `modelPriceRequest` tells of
  // `model`: its token price, with the note of the config after the note of
  // the price, and its context window. Each is missing when the answer
  // tells none. A context window of the config's model wins, as over the
  // model list's (`configModel`), so the answer gives none then.
  loadedPrice(data: unknown, model: Pick<ModelInfo, 'id' | 'outputs'>): LoadedModelPrice {
    const config = this.config.modelPriceRequest
    if (!config || !isRecord(data)) return {}
    const price = modelTokenPrice(data, config.prices, effectiveOutputs(model))
    const note = [price?.note, config.note].filter((text) => text !== undefined).join('; ')
    const configWindow = this.config.models.some((entry) => entry.id === model.id && entry.contextWindow !== undefined)
    const contextWindow = configWindow ? undefined : modelCount(data, config.contextWindow)
    return {
      ...(price && { price: { ...price, ...(note && { note }) } }),
      ...(contextWindow !== undefined && { contextWindow }),
    }
  }

  // The reader of the docs of the media API: the address of their index
  // (`mediaApi.docsIndexUrl`) and the reader of the format
  // (`MediaFormat.docs`); null when the provider has either one not.
  docsReader(): (NonNullable<MediaFormat['docs']> & { indexUrl: string }) | null {
    const indexUrl = this.config.mediaApi?.docsIndexUrl
    const docs = this.mediaFormatOrNone()?.docs
    return indexUrl && docs ? { ...docs, indexUrl } : null
  }

  // Whether Dez reads the docs of `model` (`dez.provider/modelDocs`): the
  // provider has a reader (`docsReader`), and the model makes images or
  // videos. The docs of the API tell the fields of those kinds only.
  readsDocsOf(model: Pick<ModelInfo, 'request'>): boolean {
    if (!this.docsReader()) return false
    const kind = effectiveRequest(model)
    return isClipKind(kind) ? CLIP_KINDS[kind] === 'video' : kind !== 'chat' && kind !== 'none' && !isTextKind(kind)
  }

  // The request for a text of the docs (`docsReader`). It holds no key and
  // no config header: the docs are public, and the key goes only to the
  // URLs of `baseUrl`. It ends like a model list request
  // (`MODEL_LIST_TIMEOUT_MS`).
  docRequest(url: string): NativeHttpRequest {
    return { method: 'GET', url, headers: { Accept: 'text/markdown, text/plain' }, timeoutMs: MODEL_LIST_TIMEOUT_MS }
  }

  // `model`: the model of the request, with what the model cache knows of
  // it; only its id for a model that the cache does not have, and for a
  // diagnostics probe. The toggles that apply to it (`modelToggles`) decide
  // the thinking and settings fields, so the body holds what the provider
  // settings popup shows for the model, and its `cacheMarks` the cache
  // marks of a provider with `modelCacheMarks`.
  //
  // `overrides` are the user's stored toggle values for this provider
  // (settings.providerSettings[id]); missing keys use the setting default.
  // The Thinking toggle is one of them (thinking.ts).
  chatRequest(
    messages: ChatMessage[],
    model: ChatRequestModel,
    secret: Secret<string> | null,
    overrides: Record<string, boolean> = {},
    context: ChatRequestContext = {},
  ): ProviderChatRequest {
    const toggles = modelToggles(this.config, model)
    // A model that is known not to think is like a provider with no
    // `thinking`: neither thinking body goes, and the reply keeps none.
    const thinking = toggles.thinking ? this.config.thinking : undefined
    const thinkingOn = thinking !== undefined && isThinkingEnabled(overrides)
    // Earlier thinking goes back only in a request that asks for thinking.
    const sentMessages = thinkingOn ? messages : messages.map(withoutThinking)
    const { body, prefixHash } = this.format.chatBody(sentMessages, model, this.config, context)
    if (this.config.requestBody) mergeBodyPart(body, this.config.requestBody)
    const ownPrompt = this.config.providerSystemPrompt
    if (ownPrompt) {
      writeBodyPath(body, ownPrompt.bodyPath, context.providerSystemPrompt ? (ownPrompt.onValue ?? true) : (ownPrompt.offValue ?? false))
    }
    // A fixed part for a model, so the body stays the same in every request
    // of a conversation with that model (the prompt cache).
    if (context.imageOutput && this.config.imageOutputBody) mergeBodyPart(body, this.config.imageOutputBody)
    const audioOutput = context.audioOutput ? this.audioOutput(model.id) : undefined
    if (audioOutput) mergeBodyPart(body, audioOutput.body)

    for (const setting of toggles.settings) {
      const enabled = toggleValue(setting, overrides)
      writeBodyPath(body, setting.bodyPath, enabled ? (setting.onValue ?? true) : (setting.offValue ?? false))
    }

    // After the settings, so a thinking body can add to an object that a
    // setting made, such as Venice's `venice_parameters`.
    const thinkingBody = thinkingOn ? (thinking.enabledBody ?? this.format.thinkingBody) : thinking?.disabledBody
    if (thinkingBody) mergeBodyPart(body, thinkingBody)

    // Some providers need a header to accept images (GitHub Copilot).
    const hasImages = messages.some((message) =>
      message.role === 'user' && typeof message.content !== 'string' && message.content.some((part) => part.type === 'image'))

    return {
      request: {
        method: 'POST',
        url: this.format.chatUrl(this.config.baseUrl),
        headers: this.requestHeaders(secret, { 'Content-Type': 'application/json' }, hasImages ? this.config.imageRequestHeaders : undefined),
        body: JSON.stringify(body),
      },
      ...(thinkingOn && { thinking: { prefixHash } }),
    }
  }

  // A request to the provider's media API (`mediaApi`): a POST of the JSON
  // body or of the form (multipart/form-data, as base64 bytes), or a GET
  // when it has neither. It takes the headers of a chat request, but no
  // `requestBody`, settings, or thinking body: those are chat fields.
  mediaApiRequest({ url, body, form }: MediaWireRequest, secret: Secret<string> | null): NativeHttpRequest {
    if (form !== undefined) {
      const multipart = multipartBody(form)
      return { method: 'POST', url, headers: this.requestHeaders(secret, { 'Content-Type': multipart.contentType }), body: { base64: bytesToBase64(multipart.body) } }
    }
    if (body === undefined) return { method: 'GET', url, headers: this.requestHeaders(secret, {}) }
    return {
      method: 'POST',
      url,
      headers: this.requestHeaders(secret, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    }
  }

  // The request for a model of an image request kind.
  imageRequest(kind: ImageKind, modelId: string, input: MediaInput, secret: Secret<string> | null): NativeHttpRequest {
    return this.mediaApiRequest(this.withModelBody(kind, modelId, this.imageFormat().request(kind, this.config.baseUrl, modelId, input)), secret)
  }

  // What a 2xx response to `imageRequest` holds: the images, with the
  // price of the request when the answer tells it, or the job that makes
  // them, for an API whose answer names a job (`ImageJobFormat`).
  imageResult(kind: ImageKind, modelId: string, head: NativeHttpResponseHead, body: Uint8Array): ({ media: GeneratedMedia[] } & AnswerCost) | { job: ImageJob } {
    const format = this.imageFormat()
    if (format.job) return { job: format.job(kind, this.config.baseUrl, modelId, jsonBody(body)) }
    return format.parseResponse(kind, head, body)
  }

  // The request for a model of a text request kind (a transcription, or
  // lyrics).
  textRequest(kind: TextKind, modelId: string, input: MediaInput, secret: Secret<string> | null): NativeHttpRequest {
    return this.mediaApiRequest(this.withModelBody(kind, modelId, this.textFormat().request(kind, this.config.baseUrl, modelId, input)), secret)
  }

  // What the body of a 2xx response to `textRequest` holds: the text, with
  // the times of its words and segments when the request asked for them
  // (`MediaInput.wordTimes`) and the answer holds some, and the price of
  // the request when the answer tells it; or the job that writes the text
  // (`TextFormat.job`).
  textResult(kind: TextKind, modelId: string, body: Uint8Array): TextResult | { job: TextJob } {
    const format = this.textFormat()
    const data = jsonBody(body)
    const job = format.job?.(kind, this.config.baseUrl, modelId, data)
    return job ? { job } : format.parseResponse(kind, data)
  }

  // The size rules (imageSize.ts) of each input image of a request of
  // `kind`: the rules of the model when it has its own (`model`: what the
  // model cache knows of it, or null; a video model, or a NanoGPT image
  // model), else, for an edit or an upscale, the rules of the media API's
  // request (`ImageFormat.inputImageSize`). Undefined when the provider
  // tells none.
  inputImageSize(kind: MediaKind, model: Pick<ModelInfo, 'images'> | null): ImageSizeRules | undefined {
    const own = model?.images?.size
    if (own || isClipKind(kind) || isTextKind(kind)) return own
    return this.mediaFormatOrNone()?.images?.inputImageSize?.[kind]
  }

  // The limits of each input image of a request of `kind` that no fit can
  // meet (`ImageFormat.inputImageLimits`); undefined when the provider
  // tells none.
  inputImageLimits(kind: MediaKind): InputImageLimits | undefined {
    if (isClipKind(kind) || isTextKind(kind)) return undefined
    return this.mediaFormatOrNone()?.images?.inputImageLimits?.[kind]
  }

  // Why the media API refuses an input image of a request of `kind` that
  // has the size `size` (null when not known) and a file of `byteLength`
  // bytes (`ImageFormat.inputImageProblem`); undefined when it takes it, as
  // far as Dez knows.
  inputImageProblem(kind: MediaKind, size: ImageSize | null, byteLength: number): string | undefined {
    if (isClipKind(kind) || isTextKind(kind)) return undefined
    return this.mediaFormatOrNone()?.images?.inputImageProblem?.(kind, size, byteLength)
  }

  // The parts of a clip request kind (`ClipFormat` in mediaFormats.ts), for
  // this provider's base URL. The selectors of the provider send their
  // requests through `mediaApiRequest`.

  clipRequest(kind: ClipKind, modelId: string, input: ClipInput): MediaWireRequest {
    return this.withModelBody(kind, modelId, this.clipFormat().request(kind, this.config.baseUrl, modelId, input))
  }

  // Whether the media API takes the input files of an image or a clip
  // request only at a web address, so that each one goes in an upload
  // first (`inputUpload`).
  get uploadsInputFiles(): boolean {
    return this.mediaFormatOrNone()?.inputUpload !== undefined
  }

  // The upload of the input files of an image or a clip request, for an
  // API that takes them only at a web address (`MediaFormat.inputUpload`):
  // the request of `file`, the file number `number` of its kind (1 for the
  // first one), with the key, as Dez builds its URL; the readers of the
  // price and of the web address in the JSON of its 2xx response; and the
  // cause of a refusal, when the answer tells one (`UploadRefusal`). Null
  // when the API takes the files as data (`uploadsInputFiles`).
  inputUpload(secret: Secret<string> | null): {
    request(file: InputUploadFile, number: number): NativeHttpRequest
    cost(data: unknown): AnswerCost
    url(data: unknown): string
    refusal(error: unknown): UploadRefusal | undefined
  } | null {
    const upload = this.mediaFormatOrNone()?.inputUpload
    if (!upload) return null
    return {
      request: (file, number) => this.mediaApiRequest(upload.request(this.config.baseUrl, file, number), secret),
      cost: (data) => upload.cost(data),
      url: (data) => upload.url(data),
      refusal: (error) => (error instanceof ProviderHttpError && error.keyed ? upload.refusal?.(error.status, error.bodyJson) : undefined),
    }
  }

  // The size of a sample of the raw PCM audio that the media API can
  // answer with (`ClipFormat.pcmSampleBits`).
  pcmSampleBits(): number | undefined {
    return this.mediaFormatOrNone()?.clips?.pcmSampleBits
  }

  // The `audioOutputs` entry of a chat model (config.ts): the body that
  // asks it for audio, and the type of the audio that it gives. The first
  // entry whose prefix matches wins; undefined when none does.
  audioOutput(modelId: string): AudioOutputConfig | undefined {
    return this.config.audioOutputs?.find((entry) => modelId.startsWith(entry.modelIdPrefix))
  }

  // The job that the answer `data` of a clip request names; `sentAt` as
  // for `ClipFormat.job`.
  clipJob(kind: ClipKind, modelId: string, data: unknown, sentAt?: number): ClipJob {
    return this.clipFormat().job(kind, this.config.baseUrl, modelId, data, sentAt)
  }

  // The job of an image request that a resume names (`ImageJob.resume`),
  // for an API whose answer names a job (`ImageJobFormat`).
  imageJob(kind: ImageKind, modelId: string, data: unknown): ImageJob {
    const format = this.imageFormat()
    if (!format.job) throw new ProviderError(`${this.name} makes its images with no job, so Dez cannot ask it for the images of a job.`, this.id)
    return format.job(kind, this.config.baseUrl, modelId, data)
  }

  // The job of a text request that a resume names (`TextJob.resume`).
  textJob(kind: TextKind, modelId: string, data: unknown): TextJob {
    const job = this.textFormat().job?.(kind, this.config.baseUrl, modelId, data)
    if (!job) throw new ProviderError(`${this.name} writes its texts with no job, so Dez cannot ask it for the text of a job.`, this.id)
    return job
  }

  // The refusal `error` of a first clip request with `imageCount` input
  // images, as the error that tells that the model takes fewer images
  // (`ClipFormat.refusedImages`). Null for any other error.
  imageCountRefusal(kind: ClipKind, error: unknown, imageCount: number): TooManyImagesError | null {
    if (!(error instanceof ProviderHttpError)) return null
    const maxImages = this.mediaFormatOrNone()?.clips?.refusedImages?.(kind, error.status, error.bodyJson)
    return maxImages !== undefined && maxImages < imageCount ? new TooManyImagesError(maxImages, imageCount, { cause: error }) : null
  }

  // `wire` (a first clip request) with the body fields that its refusal
  // `error` tells (`ClipFormat.refusalBody`), to send once more. Null when
  // the refusal tells none, or none that the body lacks.
  clipRequestAfterRefusal(kind: ClipKind, wire: MediaWireRequest, error: unknown): MediaWireRequest | null {
    if (!(error instanceof ProviderHttpError) || wire.body === undefined) return null
    const fields = this.mediaFormatOrNone()?.clips?.refusalBody?.(kind, error.status, error.bodyJson)
    if (!fields || Object.entries(fields).every(([name, value]) => wire.body?.[name] === value)) return null
    return { ...wire, body: { ...wire.body, ...fields } }
  }

  // How to ask the provider for the price of the clip that `clipRequest`
  // with the same values asks for (`ClipQuoteFormat`): the request (it ends
  // like a model list request, `MODEL_LIST_TIMEOUT_MS`), and the reader of
  // the JSON of its 2xx response, which gives the price in USD; or the
  // fields that the price request needs other values of. Null when the
  // provider tells no price this way. `entry`: the model's raw entry
  // (`modelEntries`). `readsInputs`: the request reads `inputs`, so its
  // price is no price of the values alone.
  clipQuote(
    kind: ClipKind,
    modelId: string,
    values: ParameterValues,
    entry: unknown,
    secret: Secret<string> | null,
    inputs?: QuoteInputs,
  ): { request: NativeHttpRequest, usd(data: unknown): number, readsInputs: boolean } | QuoteNeeds | null {
    const quote = this.mediaFormatOrNone()?.clips?.quote
    const wire = quote?.request(kind, this.config.baseUrl, modelId, values, entry, inputs)
    if (!quote || !wire) return null
    if ('needs' in wire) return wire
    const readsInputs = 'withInputs' in wire
    return {
      request: { ...this.mediaApiRequest(readsInputs ? wire.withInputs : wire, secret), timeoutMs: MODEL_LIST_TIMEOUT_MS },
      usd: (data) => quote.usd(data, values),
      readsInputs,
    }
  }

  // The price of the clip or the text that `clipRequest` or `textRequest`
  // with the same values asks for, from the model's raw entries
  // (`ClipFormat.entryPrice`, `TextFormat.entryPrice`); undefined when they
  // tell none.
  entryPrice(kind: ClipKind | TextKind, values: ParameterValues, entry: unknown, mediaEntry: unknown): ClipEntryPrice | undefined {
    const format = this.mediaFormatOrNone()
    return isTextKind(kind)
      ? format?.texts?.entryPrice?.(kind, values, entry, mediaEntry, this.mediaEntryPaths)
      : format?.clips?.entryPrice?.(kind, values, entry, mediaEntry, this.mediaEntryPaths)
  }

  // How to tell the price of one image request of `kind` with `values`
  // (`ImageQuoteFormat`): the request for the model's price records
  // (`recordsRequest`), the request for the price of the one request
  // (`priceRequest`; each one ends like a model list request; null when
  // the format has none), and the reader of the price. Null when the
  // provider tells no price of an image request.
  imageQuote(
    kind: ImageKind,
    modelId: string,
    values: ParameterValues,
    secret: Secret<string> | null,
  ): { recordsRequest: NativeHttpRequest | null, priceRequest: NativeHttpRequest | null, usd: ImageQuoteFormat['usd'] } | null {
    const quote = this.mediaFormatOrNone()?.images?.quote
    if (!quote) return null
    const keyed = (wire: MediaWireRequest | null | undefined) => (wire ? { ...this.mediaApiRequest(wire, secret), timeoutMs: MODEL_LIST_TIMEOUT_MS } : null)
    return {
      recordsRequest: keyed(quote.recordsRequest?.(kind, this.config.baseUrl, modelId)),
      priceRequest: keyed(quote.priceRequest?.(kind, this.config.baseUrl, modelId, values)),
      usd: quote.usd,
    }
  }

  // `wire`, the request of a media format for an image or a clip of `kind`,
  // with the fixed body parts that the config has for the model
  // (`mediaApi.modelRequestBodies`).
  private withModelBody(kind: MediaKind, modelId: string, wire: MediaWireRequest): MediaWireRequest {
    const parts = (this.config.mediaApi?.modelRequestBodies ?? [])
      .filter((part) => part.request === kind && modelId.startsWith(part.modelIdPrefix))
    if (parts.length === 0) return wire
    if (wire.form !== undefined) return { ...wire, form: withFormParts(wire.form, parts.map((part) => part.body)) }
    if (wire.body === undefined) return wire
    const body = { ...wire.body }
    for (const part of parts) mergeBodyPart(body, part.body)
    return { ...wire, body }
  }

  // A config can give a model a media request kind (`models[].request`)
  // without a `mediaApi`, or with one that does not serve the kind; its
  // requests then fail with one of these errors. The fix of the config is
  // the `mediaApi` row of docs/CUSTOM_PROVIDERS.md.
  private mediaFormat(): MediaFormat {
    const format = this.mediaFormatOrNone()
    if (!format) throw new ProviderError(`${this.name} has no media API that Dez can use. Choose another model.`, this.id)
    return format
  }

  private imageFormat(): ImageFormat {
    const { images } = this.mediaFormat()
    if (!images) throw new ProviderError(`${this.name} has no image API that Dez can use. Choose another model.`, this.id)
    return images
  }

  private clipFormat(): ClipFormat {
    const { clips } = this.mediaFormat()
    if (!clips) throw new ProviderError(`${this.name} has no audio or video API that Dez can use. Choose another model.`, this.id)
    return clips
  }

  private textFormat(): TextFormat {
    const { texts } = this.mediaFormat()
    if (!texts) throw new ProviderError(`${this.name} has no API for transcriptions or lyrics that Dez can use. Choose another model.`, this.id)
    return texts
  }

  // The provider's media format; undefined when it has no `mediaApi`. For
  // the parts of a media format that a provider can be without.
  private mediaFormatOrNone(): MediaFormat | undefined {
    const mediaApi = this.config.mediaApi
    return mediaApi ? MEDIA_FORMATS[mediaApi.format] : undefined
  }

  // The dot paths of `mediaApi.modelEntryPaths`; none when it is not set.
  private get mediaEntryPaths(): MediaEntryPaths {
    return this.config.mediaApi?.modelEntryPaths ?? {}
  }

  // The native bridge appends every header entry and header names are
  // case-insensitive, so the layers merge by lower-cased name to never send
  // a name twice. Later layers win: request defaults, the format's fixed
  // headers, the config's static headers, the config's image headers (only
  // on a chat request with an image), then the stored key, so a static
  // header never replaces a key the user saved.
  private requestHeaders(
    secret: Secret<string> | null,
    requestDefaults: NativeHttpHeaders,
    imageHeaders: NativeHttpHeaders = {},
  ): NativeHttpHeaders {
    const layers = [
      requestDefaults,
      this.format.headers,
      this.config.headers ?? {},
      imageHeaders,
      secret ? this.format.authHeaders(secret) : {},
    ]
    const merged = new Map<string, [string, string]>()

    for (const layer of layers) {
      for (const [name, value] of Object.entries(layer)) {
        merged.set(name.toLowerCase(), [name, value])
      }
    }

    return Object.fromEntries(merged.values())
  }
}

// The model id of a `/models` entry; null when it has none, and the entry
// is not a model. `parseModels` and `modelEntries` must agree on it, so that
// every listed model has its entry.
function entryId(entry: Record<string, unknown>): string | null {
  return typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : null
}

// The message without its thinking; its text and tool calls stay.
function withoutThinking(message: ChatMessage): ChatMessage {
  if (message.role !== 'agent' || !message.thinking) return message
  const { thinking: _dropped, ...rest } = message
  return rest
}

// Writes `value` at a dot path such as 'venice_parameters.enable_web_search',
// creating nested objects on the way. Only own properties count as existing,
// so a segment can never walk into an inherited object such as
// Object.prototype.
function writeBodyPath(body: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split('.')
  let target = body

  for (const segment of segments.slice(0, -1)) {
    const existing = Object.hasOwn(target, segment) ? target[segment] : undefined
    if (isRecord(existing)) {
      target = existing
    } else {
      const created: Record<string, unknown> = {}
      target[segment] = created
      target = created
    }
  }

  target[segments[segments.length - 1]] = value
}

// Deep-merges a config body part into the chat body: plain objects merge key
// by key, and other values (scalars, arrays) replace. Nested objects of the
// part are merged into new objects of the body, never put into it, so a
// later write cannot change the config. Arrays are put in as they are, as
// nothing writes into them before the body is serialized.
function mergeBodyPart(target: Record<string, unknown>, part: JsonObject): void {
  for (const [key, value] of Object.entries(part)) {
    if (FORBIDDEN_BODY_KEYS.has(key)) continue

    if (isRecord(value)) {
      const existing = Object.hasOwn(target, key) ? target[key] : undefined
      const nested = isRecord(existing) ? existing : {}
      target[key] = nested
      mergeBodyPart(nested, value as JsonObject)
    } else {
      target[key] = value
    }
  }
}

// A form (`multipart/form-data`) with the config body parts of its request.
// A form has only text and file fields, so only the top-level text, number,
// and `true` values of a part go, as text fields; an object or an array does
// not. A value replaces a text field of the same name, and `false` or `null`
// leaves the field out, as a form sends a switch that is off as no field.
// File fields stay, and new fields go before the first one, as the media
// formats put their text fields first.
function withFormParts(form: readonly MultipartField[], parts: readonly JsonObject[]): MultipartField[] {
  const values = new Map<string, string | null>()
  for (const part of parts) {
    for (const [name, value] of Object.entries(part)) {
      if (value === false || value === null) values.set(name, null)
      else if (typeof value !== 'object') values.set(name, String(value))
    }
  }
  const kept = form.filter((field) => 'file' in field || !values.has(field.name))
  const added = [...values].flatMap(([name, value]) => (value === null ? [] : [{ name, value }]))
  const firstFile = kept.findIndex((field) => 'file' in field)
  const at = firstFile === -1 ? kept.length : firstFile
  return [...kept.slice(0, at), ...added, ...kept.slice(at)]
}

// Adds query parameters to a URL of the config (a model list, a price
// request), after the URL's own query if it has one (the Anthropic
// `?limit=1000`). No parameters: the URL as it is.
function withQuery(url: string, query: Record<string, string> | undefined): string {
  const search = new URLSearchParams(query).toString()
  if (!search) return url
  return `${url}${url.includes('?') ? '&' : '?'}${search}`
}
