import * as z from 'zod'
import { isRegExpSource } from '../../utils/regExpSource'
import { MODEL_OUTPUT_IDS } from '../modelOutputs'
import { BUILT_IN_PROVIDER_IDS } from './builtins'
import { clipFileType } from './pcmAudio'
import { THINKING_SETTING_KEY } from './thinking'
import { TOOLS_SETTING_KEY } from './toolsSetting'
import { MEDIA_KINDS, MODEL_REQUESTS } from './types'

// Provider ids are JSON keys in provider_keys.json, the `provider` half of a
// conversation header's `model: provider/model` (split at the first `/`), and
// model picker group keys, so they use a small charset with no `/`. The key
// store (`is_valid_provider_id`, src-tauri/src/key_store.rs) checks the same
// charset and length, so a change here must change it there too.
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

// Ids are also keys of plain objects (model cache, errors, provider
// settings) and of the picker's Favorites group. `Object.prototype` names
// such as `__proto__` and `constructor` would replace or read inherited
// members instead of an entry.
const RESERVED_PROVIDER_IDS = new Set(['__favorites__'])

export function isValidProviderId(value: string): boolean {
  return PROVIDER_ID_PATTERN.test(value)
    && !(value in Object.prototype)
    && !RESERVED_PROVIDER_IDS.has(value)
}

// Request paths are added to the base URL as text, so a query or fragment
// would swallow them. Test the text for `?` and `#`: an empty query or
// fragment (`…/v1?`) has `URL.search`/`URL.hash` of ''. The base URL is saved
// in plain text in app_state.json, so it must not hold a user name or password.
function isValidBaseUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && !/[?#]/.test(value)
      && !url.username
      && !url.password
  } catch {
    return false
  }
}

export function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

export const API_FORMAT_IDS = ['openai', 'anthropic'] as const

// Wire formats of a provider's own image, audio, and video API (`mediaApi`;
// mediaFormats.ts tells which request kinds each one serves).
export const MEDIA_API_FORMAT_IDS = ['venice', 'openrouter', 'apimart', 'nanogpt'] as const

const providerIdSchema = z.string().refine(
  isValidProviderId,
  'Provider id must be 1-64 letters, digits, "-" or "_", and not a reserved name',
)

export const providerModelConfigSchema = z.object({
  id: z.string().trim().min(1, 'Model id must not be empty'),
  // Display name; the id is shown when it is missing.
  name: z.string().trim().min(1).optional(),
  // Whether the model reads images. Wins over the flag the server reports
  // (`modelImageInput`); missing: the server's flag, or unknown.
  imageInput: z.boolean().optional(),
  // Whether the model reads audio clips, and video clips. Each wins over
  // the flag the server reports (`modelAudioInput`, `modelVideoInput`);
  // missing: the server's flag, or unknown.
  audioInput: z.boolean().optional(),
  videoInput: z.boolean().optional(),
  // Whether the model calls tools. Wins over the flag the server reports
  // (`modelToolCalling`); missing: the server's flag, or unknown.
  toolCalling: z.boolean().optional(),
  // Whether the model thinks, for a provider with `thinking`. Wins over the
  // flag the server reports (`modelThinking`); missing: the server's flag,
  // or unknown.
  thinking: z.boolean().optional(),
  // What the model makes. Wins over what the server reports; missing: the
  // server's outputs, or unknown. A listed config model must make at least
  // one type. An empty list is allowed only with `fetchedOnly`: it hides the
  // server's model of its id (`Provider.mergeModels`), for a server that
  // lists a model that Dez cannot use (an embedding) with its chat models.
  outputs: z.array(z.enum(MODEL_OUTPUT_IDS)).optional(),
  // How Dez sends the model a request. Wins over the server's kind; missing:
  // the server's kind, or `chat`.
  request: z.enum(MODEL_REQUESTS).optional(),
  // The model's context window, in tokens (`ModelInfo.contextWindow`), for
  // a model whose server tells none. Wins over the server's number
  // (`modelContextWindow`); missing: the server's number, or unknown.
  contextWindow: z.number().int().positive().optional(),
  // true: the entry only corrects the facts of the server's model of this
  // id. Dez lists the model only while the server's list has it, in the
  // server's place, not first (`Provider.mergeModels`); a model that the
  // server drops does not stay listed with requests that fail.
  fetchedOnly: z.boolean().optional(),
}).refine(
  (model) => model.fetchedOnly === true || model.outputs?.length !== 0,
  { message: 'Model outputs must not be empty', path: ['outputs'] },
)

// A dot path into one `/models` entry, such as
// 'architecture.input_modalities' (modelParsing.ts).
const modelEntryPathSchema = z.string().refine(
  (path) => path.split('.').every((segment) => segment.length > 0),
  'Model entry path must be dot-separated names, none empty',
)

// The source of a regular expression, such as '^claude-opus-5(-\d{8})?$'.
// A config is plain JSON (custom providers are in app_state.json), so it
// keeps the text, and its reader makes the expression (`tokenPrices`).
const regExpSourceSchema = z.string().min(1).refine(isRegExpSource, 'Match must be a regular expression')

// A price in USD per 1M tokens (`tokenPrices`).
const tokenRateSchema = z.number().nonnegative()

// Where a `/models` entry holds a count of its model (`modelContextWindow`,
// `modelImageLimit`, `modelMessageImageLimit`). A server can give the same
// limit in more than one place with different numbers (OpenRouter: the
// largest window of a model's providers, and the window of its main
// provider), so the paths are a list and the smallest number counts: a
// request that fits it fits them all.
const modelCountPathsSchema = z.object({ paths: z.array(modelEntryPathSchema).min(1, 'Paths must not be empty') })

// One path, or a list of paths; each field that takes it tells how it
// reads a list.
const modelEntryPathsSchema = z.union([modelEntryPathSchema, z.array(modelEntryPathSchema).min(1, 'Paths must not be empty')])

// Where a JSON object holds the token prices of a chat model
// (modelPrices.ts): the input, output, cached input, and cache write
// price, each a number or a text of a number, in USD per `perTokens`
// tokens (1 for a price per token, 1000000 for a price per 1M tokens).
// `cachePerTokens`: the tokens of the two cache prices, when the object
// tells them in another scale (NanoGPT: input and output per 1M tokens,
// the cache per 1K); `perTokens` with none.
// `cacheWrite` is the price of the input tokens that a request puts into
// the prompt cache for 5 minutes, the lifetime of Dez's cache marks
// (apiFormats.ts). It can be a list of paths, and the first path that
// holds a price counts: a provider can name that price differently for
// each model (APIMart's `cache_write_5m` and `cache_write`). `otherRates`:
// where the object tells other rates of some requests (a long prompt, a
// time of day, a request with a video), so that the price is only the
// base rate; with a list of paths, a value at any of them tells it.
// `imageOutput` and `audioOutput`: where it holds the price of the image
// and the audio tokens that a chat model makes.
const tokenPricePathsSchema = z.object({
  input: modelEntryPathSchema,
  output: modelEntryPathSchema,
  cachedInput: modelEntryPathSchema.optional(),
  cacheWrite: modelEntryPathsSchema.optional(),
  perTokens: z.number().positive(),
  cachePerTokens: z.number().positive().optional(),
  otherRates: modelEntryPathsSchema.optional(),
  // Where an entry tells a second, higher rate of the same tokens (the
  // dearest model that a router can pick). Such a price is not one
  // number, so with a price at this path Dez knows none, as with
  // OpenRouter's `-1`.
  variableRate: modelEntryPathSchema.optional(),
  // For the entries whose price is not one number but that tell no
  // `variableRate` (a panel of models whose list price is 0): a value at
  // `path` that `values` holds makes the price unknown too.
  variableRateBy: z.object({
    path: modelEntryPathSchema,
    values: z.array(z.string()).min(1, 'Values must not be empty'),
  }).optional(),
  imageOutput: modelEntryPathSchema.optional(),
  audioOutput: modelEntryPathSchema.optional(),
})

// The formats of a release date in a `/models` entry (`modelReleased`).
const MODEL_RELEASED_FORMATS = ['unixSeconds', 'rfc3339'] as const

// Where a `/models` entry says whether the model has a capability. A boolean
// there is the flag; a list means "has it" when it holds the capability's
// list value ("image" for `modelImageInput`, "audio" for `modelAudioInput`,
// "video" for `modelVideoInput`, "tools" for `modelToolCalling`,
// "reasoning" for `modelThinking`, "available" for `modelAvailable`, and
// the first name of the toggle's `bodyPath` for `settings[].modelSupport`);
// anything else is unknown (modelParsing.ts). `missing` is the flag of an
// entry with no value at the path, for a server that leaves out a
// capability the model lacks; without it, no value is unknown.
const modelCapabilityPathSchema = z.object({
  path: modelEntryPathSchema,
  missing: z.boolean().optional(),
})

const settingBodyValueSchema = z.union([z.string(), z.number(), z.boolean()])

// Dot path in the chat request body, e.g. 'venice_parameters.enable_web_search'.
// A `__proto__` segment would make the body writer in provider.ts assign
// the object's prototype instead of a JSON field, so the value would be lost.
const bodyPathSchema = z.string().refine(
  (path) => path.split('.').every((segment) => segment.length > 0 && segment !== '__proto__'),
  'Body path must be dot-separated names, none empty or "__proto__"',
)

// One toggle in the model picker's provider settings popup. The toggle state
// is stored under `key` in settings.providerSettings[providerId], and a chat
// request to a model that the toggle applies to writes the matching value at
// `bodyPath` (`modelToggles` in modelToggles.ts). The Thinking and Tools
// toggles are stored there too, so their keys are reserved.
export const providerSettingDefSchema = z.object({
  key: z.string().min(1)
    .refine((key) => key !== THINKING_SETTING_KEY, `Setting key "${THINKING_SETTING_KEY}" is reserved for the Thinking toggle`)
    .refine((key) => key !== TOOLS_SETTING_KEY, `Setting key "${TOOLS_SETTING_KEY}" is reserved for the Tools toggle`),
  label: z.string().trim().min(1),
  type: z.literal('boolean'),
  default: z.boolean(),
  bodyPath: bodyPathSchema,
  // Written when the toggle is on (default true) / off (default false).
  onValue: settingBodyValueSchema.optional(),
  offValue: settingBodyValueSchema.optional(),
  // The toggle applies only to model ids that start with this prefix.
  modelIdPrefix: z.string().min(1).optional(),
  // Where the server's model list says whether a model takes the toggle. It
  // does not apply to a model that is known not to take it
  // (`ModelInfo.unsupportedSettings`).
  modelSupport: modelCapabilityPathSchema.optional(),
})

// The native HTTP bridge (reqwest) cannot send a header whose name is not an
// HTTP token, or whose value has a control character other than tab. It then
// fails every request with only "builder error", so reject such headers here.
// Zod reports a bad record key as "Invalid key in record" and drops the key
// schema's own message, so the record's `error` option sets that message.
const headersSchema = z.record(
  z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/),
  z.string().refine(
    (value) => !/[\x00-\x08\x0A-\x1F\x7F]/.test(value),
    'Header value must not contain a line break or a control character other than tab',
  ),
  {
    error: (issue) => issue.code === 'invalid_key'
      ? 'Header name must not be empty and may use only letters, digits, and !#$%&\'*+-.^_`|~'
      : undefined,
  },
)

// Object.prototype names. A request body part may not use them as keys at any
// depth, and the merge into the chat body and the stream parsers skip them,
// so neither reads or sets an inherited member.
export const FORBIDDEN_BODY_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function hasForbiddenBodyKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasForbiddenBodyKey)
  if (value === null || typeof value !== 'object') return false
  return Object.entries(value).some(([key, entry]) => FORBIDDEN_BODY_KEYS.has(key) || hasForbiddenBodyKey(entry))
}

// A JSON object that is deep-merged into the chat request body. Zod's record
// and JSON schemas silently drop a `__proto__` key (JSON.parse makes it an
// own property), so the raw input is checked before them.
const requestBodyPartSchema = z.unknown()
  .refine((value) => !hasForbiddenBodyKey(value), 'Body keys must not be "__proto__", "constructor", or "prototype"')
  .pipe(z.record(z.string(), z.json()))

// Present: the provider supports thinking. Dez asks for it as the user's
// Thinking toggle says, and shows the thinking the provider streams. Absent:
// Dez sends no thinking fields, ignores reasoning in replies, and shows no
// toggle.
const thinkingConfigSchema = z.object({
  // Merged when the toggle is on. Absent: the API format's default request
  // (adaptive, summarized thinking for Anthropic; nothing for OpenAI).
  enabledBody: requestBodyPartSchema.optional(),
  // Merged when the toggle is off. Absent: nothing, because many models
  // refuse a request that turns thinking off.
  disabledBody: requestBodyPartSchema.optional(),
})

// What a model makes and how Dez sends it a request, from the type that its
// `/models` entry reports at `path` (a string is one type, a list is many).
// `values` maps each raw type to its outputs and request kind. A type with
// no `request` gives `none` (Dez cannot use the model yet); a model whose
// types make no outputs (embeddings) is left out of the list. Types
// missing from `values` are skipped, and an entry with no known type stays
// unknown (a chat model, as with no config). How many types combine:
// modelParsing.ts.
const modelOutputsConfigSchema = z.object({
  path: modelEntryPathSchema,
  values: z.record(z.string(), z.object({
    outputs: z.array(z.enum(MODEL_OUTPUT_IDS)),
    request: z.enum(MODEL_REQUESTS).optional(),
    // The type counts only for an entry that has a value at this path;
    // else it is skipped, like a type that `values` does not name. For a
    // server that reports a type that the model cannot make: OpenRouter's
    // routers (`openrouter/auto`) report "image", but they have no image
    // price, and they refuse a request that asks for image output.
    requiredPath: modelEntryPathSchema.optional(),
    // For a server whose type does not tell the request kind: a second
    // value of the entry, at `path`, does. A value that `values` names
    // gives its kind (a boolean value by its text, `true` or `false`); any
    // other value, or none, gives `request`. Venice reports every video
    // model as `video`, and only `model_spec.constraints.model_type` tells
    // a model that needs just a text (`text-to-video`) from one that needs
    // an image or a video.
    requestBy: z.object({
      path: modelEntryPathSchema,
      values: z.record(z.string(), z.enum(MODEL_REQUESTS)),
    }).optional(),
    // The type's request wins over chat: when an entry has a known type
    // with this flag, only such types count, for its outputs and its
    // request kind. For a server whose chat cannot give what the type
    // makes: TrustedRouter's chat refuses to make images (501 for
    // `modalities`), so an image + text model there takes the image API.
    exclusive: z.literal(true).optional(),
  })),
})

/** The names of the audio formats of an OpenAI-format `input_audio` part
 *  that `chatClips.audioFormats` can list. Dez makes each of them from a
 *  clip of its own type, or makes an MP3 or a WAV copy
 *  (tools/chatClips.ts). */
export const CHAT_AUDIO_FORMATS = ['wav', 'mp3', 'aiff', 'aac', 'ogg', 'flac', 'm4a'] as const

/** The media types of the video data URLs that `chatClips.videoTypes` can
 *  list: the video types of Dez's clips (chat/mediaFiles.ts). */
export const CHAT_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'] as const

// What a chat request to the provider can carry of audio and video clips,
// for a `model_invoke` call to a text model that reads them
// (`ModelInfo.audioInput`, `videoInput`). Only the OpenAI format has the
// parts of a clip (apiFormats.ts). A clip of a type that a list does not
// hold goes as a copy that Dez makes: MP3 (else WAV) for audio, MP4 for
// video, so each list must hold that type.
const chatClipsSchema = z.object({
  // The `input_audio.format` names that the server takes. Missing: no
  // audio clip goes.
  audioFormats: z.array(z.enum(CHAT_AUDIO_FORMATS))
    .refine((formats) => formats.includes('mp3') || formats.includes('wav'), 'Audio formats must hold mp3 or wav')
    .optional(),
  // The media types of the `video_url` data URLs that the server takes.
  // Missing: no video clip goes.
  videoTypes: z.array(z.enum(CHAT_VIDEO_TYPES))
    .refine((types) => types.includes('video/mp4'), 'Video types must hold video/mp4')
    .optional(),
  // The most video clips of one request. Missing: no known limit.
  maxVideos: z.number().int().positive().optional(),
  // The most bytes of the files of all clips of one request together.
  // Missing: no known limit, and only Dez's own limit counts.
  maxBytes: z.number().int().positive().optional(),
})

// The whole definition of a provider. Built-ins are literals of this type and
// custom providers are the same JSON in app_state.json, so one Provider class
// serves both. Put every difference between providers in this data (headers,
// maxOutputTokens, settings, thinking), never in a branch on the provider id.
// Behavior that depends on the sign-in reads `auth` ('githubCopilot').
export const providerConfigSchema = z.object({
  id: providerIdSchema,
  name: z.string().trim().min(1, 'Name must not be empty'),
  // OpenAI format: include `/v1`. Anthropic format: SDK style, without `/v1`.
  baseUrl: z.string()
    .trim()
    .overwrite(trimTrailingSlashes)
    .refine(isValidBaseUrl, 'Base URL must be an http:// or https:// URL with no query, fragment, user name, or password'),
  apiFormat: z.enum(API_FORMAT_IDS).default('openai'),
  // Always listed, in front of the models the server reports; an entry with
  // `fetchedOnly` only corrects the server's model of its id.
  models: z.array(providerModelConfigSchema).default(() => []),
  // false: never call the models endpoint, list only `models`.
  fetchModels: z.boolean().default(true),
  // Query parameters of the model-list request, for a server that lists only
  // its chat models unless asked (Venice `type=all`). A field of its own,
  // because `baseUrl` may not hold a query.
  modelListQuery: z.record(z.string(), z.string()).optional(),
  modelImageInput: modelCapabilityPathSchema.optional(),
  // Which models read audio clips, and video clips. Only a chat request of
  // `model_invoke` sends one, as `chatClips` lets it.
  modelAudioInput: modelCapabilityPathSchema.optional(),
  modelVideoInput: modelCapabilityPathSchema.optional(),
  modelToolCalling: modelCapabilityPathSchema.optional(),
  // Which models think, for a provider with `thinking`: a model that is known
  // not to think gets no Thinking toggle and no thinking fields.
  modelThinking: modelCapabilityPathSchema.optional(),
  // Where a `/models` entry tells whether its model takes requests now
  // (NanoGPT's `available`). Dez does not list a model that is known not
  // to (`Provider.parseModels`); one with no answer stays listed.
  modelAvailable: modelCapabilityPathSchema.optional(),
  // The end of the id of a server's copy of a model that always thinks
  // (NanoGPT's `:thinking`), for a provider with `thinking`. Dez does not
  // list such a copy while it lists the model of the id without the end,
  // and that model thinks (`modelThinking`): its Thinking toggle does what
  // the copy does. A copy of a model that does not think, or that is not
  // listed, stays: it is the only way to make that model think. A copy
  // that `models` names stays too (`Provider.mergeModels`).
  thinkingCopySuffix: z.string().min(1).optional(),
  modelOutputs: modelOutputsConfigSchema.optional(),
  // Where a `/models` entry holds a readable name of the model, for a server
  // whose entries are named by their ids (Venice). Only the tooltips of the
  // picker and the agent pill show it, after the id; no request holds it.
  modelReadableName: z.object({ path: modelEntryPathSchema }).optional(),
  // Where a `/models` entry holds the date that the provider gives the model
  // (OpenRouter's and Venice's `created`), and its format: `unixSeconds` (a
  // number) or `rfc3339` (a text, such as Anthropic's `created_at`).
  // `model_list` and `model_info` show it as the model's release date.
  modelReleased: z.object({ path: modelEntryPathSchema, format: z.enum(MODEL_RELEASED_FORMATS) }).optional(),
  // Where a `/models` entry holds the token prices of a chat model, at the
  // paths of `tokenPricePathsSchema`. `model_list` and `model_info` show
  // the price.
  modelTokenPrices: tokenPricePathsSchema.optional(),
  // The token prices of the chat models, for a provider whose model list
  // tells none (Anthropic's), in USD per 1M tokens, with the fields of a
  // price of `modelTokenPrices`, and a `note` that tells what the price
  // does not hold (a rate for a long prompt). The first row whose `match`,
  // a regular expression read with no case, finds the model id gives the
  // price (modelPrices.ts). A model that no row finds has an unknown price,
  // never the price of an older model, so an expression ends the version
  // of the model id (`-5` must not find `-5-5`). A price that the model
  // list tells wins.
  tokenPrices: z.array(z.object({
    match: regExpSourceSchema,
    input: tokenRateSchema,
    output: tokenRateSchema,
    cachedInput: tokenRateSchema.optional(),
    cacheWrite: tokenRateSchema.optional(),
    note: z.string().trim().min(1).optional(),
  })).optional(),
  // A request that tells the price of one chat model, for a provider whose
  // model list tells no price (APIMart). Dez sends `GET <url>?<query>=<model
  // id>` when the price of a model is older than PRICE_LIFETIME_MS
  // (modelPrices.ts) and Dez needs it: before a chat request to the model,
  // and when the user picks the model. The request goes with no API key and
  // no `headers`: a price is no secret, and the key goes only to the URLs
  // of `baseUrl`. `prices` are the paths of the token prices in the JSON of
  // the answer (`tokenPricePathsSchema`), and `contextWindow` the paths of
  // the context window of the model (as `modelContextWindow`). `note` is
  // added to the note of each price (a list price, which some accounts pay
  // less than). A 404 answer tells that the provider has no price of the
  // model. With this field, the model list gives no price and no context
  // window, so that each has one source.
  modelPriceRequest: z.object({
    url: z.string()
      .trim()
      .refine(isValidBaseUrl, 'Price URL must be an http:// or https:// URL with no query, fragment, user name, or password'),
    query: z.string().trim().min(1, 'Query must not be empty'),
    prices: tokenPricePathsSchema,
    contextWindow: modelCountPathsSchema.optional(),
    note: z.string().trim().min(1).optional(),
  }).optional(),
  // Where a `/models` entry holds the context window of its model, in
  // tokens: the most tokens of the prompt and the answer of one request
  // (OpenRouter's `context_length`, a vLLM server's `max_model_len`). A
  // server that tells a smaller limit of the prompt alone (Copilot's
  // `max_prompt_tokens`) gets that path too. Dez takes the size of a
  // conversation's context against it.
  modelContextWindow: modelCountPathsSchema.optional(),
  // Where a `/models` entry holds the most images that one chat request to
  // its model can hold, in all of its messages together (Copilot's
  // `max_prompt_images`).
  modelImageLimit: modelCountPathsSchema.optional(),
  // Where a `/models` entry holds the most images that one message of a
  // chat request to its model can hold (Venice's `maxImages`). A request
  // can then hold more images in all, in several messages.
  modelMessageImageLimit: modelCountPathsSchema.optional(),
  auth: z.enum(['apiKey', 'githubCopilot']).default('apiKey'),
  // Static headers added to every request.
  headers: headersSchema.optional(),
  // Added only to a chat request that sends an image, after `headers`.
  imageRequestHeaders: headersSchema.optional(),
  // Anthropic `max_tokens`; the OpenAI format ignores it.
  maxOutputTokens: z.number().int().positive().optional(),
  // OpenAI format: mark the last two user messages (or tool results) with
  // Anthropic's `cache_control`, for a server that passes the marks on to the
  // models that cache only a marked prompt (Claude). The Anthropic format
  // always marks them (apiFormats.ts).
  cacheBreakpoints: z.boolean().optional(),
  // OpenAI format with `cacheBreakpoints`: where a `tool` message takes its
  // mark. `part` (the default): on its content as one text part, as a user
  // message does. `message`: on the message itself, the content staying a
  // string. Servers differ: Venice drops a part mark on a tool message and
  // uses a message mark (checked live); OpenRouter uses a part mark, and a
  // message mark on a tool message can hang the request there (live report:
  // https://github.com/NousResearch/hermes-agent/issues/57845).
  toolMessageCacheMark: z.enum(['part', 'message']).optional(),
  // OpenAI format: send the conversation id as `prompt_cache_key`, so the
  // server sends all the requests of a conversation to the machine that
  // holds its prompt cache. The Anthropic format ignores it.
  promptCacheKey: z.boolean().optional(),
  // Mark the end of the fixed start of every chat request (the tools, then
  // the system prompt) with `cache_control`: the system prompt, sent as one
  // text block (in the OpenAI format, the system message as one text
  // part), or the last tool when the request has no system prompt. Claude
  // reads only a cache entry that an earlier request wrote at a mark, and
  // the marks of the last messages (`cacheBreakpoints`, and the Anthropic
  // format's own) are new in each conversation, so without this mark a new
  // conversation pays the full price for its tools and system prompt.
  prefixCacheMark: z.boolean().optional(),
  // OpenAI format, for a server that passes the cache marks
  // (`cacheBreakpoints`, `prefixCacheMark`) on to only some of its models,
  // or that bills a request with marks in another way: only a model whose
  // id starts with one of `modelIdPrefixes`, and whose `/models` entry does
  // not tell `true` at `unlessPath`, gets them (`ModelInfo.cacheMarks`). A
  // `models` entry that the list does not have follows the prefixes alone;
  // a model that the model cache does not have gets none. Missing: every
  // model gets them. The Anthropic format ignores it.
  modelCacheMarks: z.object({
    modelIdPrefixes: z.array(z.string().min(1)).min(1, 'Model id prefixes must not be empty'),
    unlessPath: modelEntryPathSchema.optional(),
  }).optional(),
  // A fixed part of every chat request body, merged right after the API
  // format's body and before the settings and the thinking body, so those can
  // add keys to the same objects. A server that tells the token counts of a
  // stream only when the request asks for them gets its ask here
  // (`stream_options: { include_usage: true }`): no format sends that field
  // by itself, as a server that does not know it can refuse the request.
  requestBody: requestBodyPartSchema.optional(),
  // The provider's own system prompt, which the server adds to a chat
  // request by itself (Venice). A chat request writes `offValue` (default
  // false) at `bodyPath`, so Dez's system prompt is the only one; an
  // incognito tab sends no system prompt of Dez and writes `onValue`
  // (default true), as an app with no system prompt of its own gets it
  // (`requestParts`, chat/incognito.ts). Written right after `requestBody`
  // and before the settings, which can write into the same object.
  providerSystemPrompt: z.object({
    bodyPath: bodyPathSchema,
    onValue: settingBodyValueSchema.optional(),
    offValue: settingBodyValueSchema.optional(),
  }).optional(),
  // The audio and video clips that a chat request can carry (a
  // `model_invoke` call to a text model). Missing: no chat request carries
  // a clip. The Anthropic format has no clip parts, so it ignores this
  // (`ApiFormat.sendsClips`).
  chatClips: chatClipsSchema.optional(),
  // Merged into the body of a chat request to a model whose known outputs
  // hold `image` (ModelInfo.outputs), after `requestBody` and
  // `providerSystemPrompt`: the part asks the server for image output
  // (OpenRouter's `modalities`). Missing: no chat request asks for images.
  // Only the OpenAI format reads the images of a reply (openaiSse.ts).
  imageOutputBody: requestBodyPartSchema.optional(),
  // The chat models whose known outputs hold `audio` answer with audio only
  // when their request asks for it, and models differ in the fields of
  // that ask. An entry is for the models whose ids start with
  // `modelIdPrefix` (the first entry that matches wins): its `body` is
  // merged into their chat requests right after `imageOutputBody`, and
  // `contentType` is the type of the audio that comes back, a file type
  // (`audio/mpeg`), or raw PCM with its rate and channels
  // (`audio/pcm;rate=24000`, pcmAudio.ts) and `pcmSampleBits`. An entry
  // whose audio Dez cannot store (`clipFileType`) is refused here: the
  // save of the audio would fail only after the provider billed the
  // request. A chat model that no entry names gets no ask, and its `audio`
  // output does not count (Provider.parseModels). Only the OpenAI format
  // reads the audio of a reply (openaiSse.ts).
  audioOutputs: z.array(z.object({
    modelIdPrefix: z.string().min(1),
    body: requestBodyPartSchema,
    contentType: z.string().toLowerCase().startsWith('audio/'),
    pcmSampleBits: z.number().int().positive().optional(),
  }).refine(
    (entry) => clipFileType(entry.contentType, entry.pcmSampleBits) !== null,
    'Audio output type must be one that Dez can store: a file type such as audio/mpeg, or audio/pcm with its rate (audio/pcm;rate=24000) and pcmSampleBits',
  )).optional(),
  // The wire format of the provider's own image, audio, and video requests.
  // Missing: the provider has none, so its media models get no requests. A
  // request of a kind that the format does not serve fails the same way.
  mediaApi: z.object({
    format: z.enum(MEDIA_API_FORMAT_IDS),
    // The most media requests (`dez.provider/generateMedia`) that Dez
    // sends the provider at one time, of all tabs together: more wait for
    // their turn, in the order of their calls (mediaTurns.ts). A provider
    // limits the requests of one API key, and a script that starts many
    // clip jobs must not hit that limit. `DEFAULT_MEDIA_REQUESTS_AT_ONCE`
    // with none.
    maxRequestsAtOnce: z.number().int().positive().optional(),
    // The URL of the provider's plain-text index of its API docs, for a
    // format with a doc reader (`MediaFormat.docs`). Dez finds the doc page
    // of an image or video model in it, and reads the parameters of the
    // model from that page (`dez.provider/modelDocs`). Dez reads only pages
    // of the index's origin, with no API key and no `headers`: docs are no
    // secret, and the key goes only to the URLs of `baseUrl`.
    docsIndexUrl: z.string()
      .trim()
      .refine(isValidBaseUrl, 'Docs index URL must be an http:// or https:// URL with no query, fragment, user name, or password')
      .optional(),
    // Fixed parts of the body of the request that asks for an image or a
    // clip, for a fact about a model that no model list tells. A part is
    // merged (as `requestBody` is) into a request of the kind `request` to a
    // model whose id starts with `modelIdPrefix`, after the format's own
    // fields and the values of the model's parameters, so it wins over
    // both. The parts go in list order. A form request (a transcription, a
    // Venice voice change) takes only the top-level scalars of a part, as
    // text fields (`withFormParts`, provider.ts). OpenRouter's entries do
    // not tell which speech models answer only with raw PCM.
    modelRequestBodies: z.array(z.object({
      request: z.enum(MEDIA_KINDS),
      modelIdPrefix: z.string().min(1),
      body: requestBodyPartSchema,
    })).optional(),
    // Dot paths in the entries of a media model, for facts that the
    // format's own fields do not tell (`ClipFormat.parameters`,
    // `ClipFormat.textRules`, `ClipFormat.entryPrice`,
    // `MediaFormat.clipRules`, and `MediaFormat.listPrice` read them,
    // mediaFormats.ts). The `video` ones are in the model's entry of a list
    // of the media API (`mediaEntry`, `MediaFormat.modelLists`); the others
    // in its `/models` entry (`entry`). A value that is not of its form
    // counts as none. TrustedRouter tells them under `trustedrouter.*` and
    // in its own price tables, which the format does not know.
    modelEntryPaths: z.object({
      // A list of the names of the speech formats that the model makes
      // (`mp3`, `wav`): the choices of the Format row.
      speechFormats: modelEntryPathSchema.optional(),
      // The speeds of a speech model, as an object `{ min, max, default }`
      // (1 is the normal speed): a Speed row when `min` is less than `max`.
      speechSpeed: modelEntryPathSchema.optional(),
      // The most characters of the text of a speech request: a positive
      // whole number.
      speechMaxCharacters: modelEntryPathSchema.optional(),
      // The price in USD of each character of the text of a speech
      // request: a number, or a text of a number.
      speechCharacterPrice: modelEntryPathSchema.optional(),
      // A list of the names of the file formats that a transcription model
      // reads (`mp3`, `wav`).
      transcriptionFormats: modelEntryPathSchema.optional(),
      // The most bytes of the clip of a transcription: a positive whole
      // number.
      transcriptionMaxBytes: modelEntryPathSchema.optional(),
      // The most seconds of the clip of a transcription: a positive
      // number.
      transcriptionMaxSeconds: modelEntryPathSchema.optional(),
      // The price in USD of each minute of the clip of a transcription: a
      // number, or a text of a number.
      transcriptionMinutePrice: modelEntryPathSchema.optional(),
      // The price in USD of one speech or transcription request, whatever
      // the length of its text or clip: a number, or a text of a number.
      requestPrice: modelEntryPathSchema.optional(),
      // The sound of the videos of a video model: the text `configurable`
      // (the request can turn it off: an Audio switch, on by default),
      // `always`, or `none`. With no path, the format's own flag tells it.
      videoAudioMode: modelEntryPathSchema.optional(),
      // The prices of a video model, as an object with one entry for each
      // route of the provider that can serve the request. With this path,
      // these are the prices of the provider's video models: the format's
      // own price list is not read.
      videoRoutePrices: modelEntryPathSchema.optional(),
      // The name of the route that a request of a video model takes, when
      // `videoRoutePrices` has it. Else, or with no path, only a price
      // object with one route tells a price.
      videoRoute: modelEntryPathSchema.optional(),
    }).optional(),
  }).optional(),
  settings: z.array(providerSettingDefSchema).optional(),
  thinking: thinkingConfigSchema.optional(),
}).refine(
  (config) => config.modelPriceRequest === undefined || (config.modelTokenPrices === undefined && config.tokenPrices === undefined),
  { message: 'A provider with modelPriceRequest takes no modelTokenPrices and no tokenPrices: a price has one source', path: ['modelPriceRequest'] },
).refine(
  (config) => config.modelPriceRequest?.contextWindow === undefined || config.modelContextWindow === undefined,
  { message: 'A provider with modelPriceRequest.contextWindow takes no modelContextWindow: a context window has one source', path: ['modelPriceRequest', 'contextWindow'] },
)

// Custom providers come from app_state.json or Settings. They cannot take a
// built-in id, and GitHub Copilot sign-in exists only for the built-in.
// `safeExtend` keeps the refinements of the built-in schema (`extend`
// refuses to change the keys of a schema that has them).
export const customProviderConfigSchema = providerConfigSchema.safeExtend({
  id: providerIdSchema.refine(
    (id) => !BUILT_IN_PROVIDER_IDS.includes(id),
    'Provider id belongs to a built-in provider',
  ),
  auth: z.literal('apiKey', 'Custom providers use API key auth').default('apiKey'),
})

// Zod issues as "path: message" text. Zod messages name the expected type or
// values, never the input, so this is safe to log for configs that hold keys
// (a hand-added `apiKey`, or a key in `headers`).
export function configIssueText(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(entry)'}: ${issue.message}`)
    .join('; ')
}

export type ApiFormatId = (typeof API_FORMAT_IDS)[number]
export type ProviderSettingDef = z.infer<typeof providerSettingDefSchema>
export type TokenPricePaths = z.infer<typeof tokenPricePathsSchema>
export type ProviderConfig = z.infer<typeof providerConfigSchema>
export type ProviderModelConfig = ProviderConfig['models'][number]
export type ProviderThinkingConfig = z.infer<typeof thinkingConfigSchema>
export type ModelCapabilityPath = z.infer<typeof modelCapabilityPathSchema>
export type ModelCountPaths = z.infer<typeof modelCountPathsSchema>
export type ModelOutputsConfig = z.infer<typeof modelOutputsConfigSchema>
export type AudioOutputConfig = NonNullable<ProviderConfig['audioOutputs']>[number]
export type MediaApiFormatId = (typeof MEDIA_API_FORMAT_IDS)[number]
export type MediaEntryPaths = NonNullable<NonNullable<ProviderConfig['mediaApi']>['modelEntryPaths']>
export type ProviderAuth = ProviderConfig['auth']
export type ChatClipRules = z.infer<typeof chatClipsSchema>
