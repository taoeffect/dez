import type http from 'node:http'
import { startEventStream, type HeldRequest, type MockProvider } from './mockServer'

// A custom provider with the config of the built-in NanoGPT provider on the
// mock (`startMockProviderApp(NANO, nanoConfig, { heldPaths: [CHAT_PATH, …],
// jsonAnswers: MODEL_LISTS })`): the chat model list, the lists of its
// media API (video, audio, image) in the forms of NanoGPT's live lists,
// the paths of its requests, and the answers of its jobs. A spec holds the
// paths of the requests that it answers, and answers each one.
//
// The routes are those of the real API under `/nano`: the base URL is
// `/nano/api/v1`, and the video, job, and transcription routes are under
// `/nano/api`. Two routes are not under it, as in the real API: the image
// route (`/nano/v1/images/generations`, beside `/api`) and the clip of a
// done video job, whose answer holds a path on the origin
// (`/api/generate-video/content?…`).

// Not `nanogpt`: that is the id of the built-in provider.
export const NANO: MockProvider = { id: 'nano', name: 'Nano Mock', modelId: 'anthropic/claude-haiku-5.5', modelName: 'Claude Haiku 5.5' }

// A key of the config, which the app moves into its key store at the
// start: the requests to NanoGPT's own routes carry it, and a download of
// a URL of an answer must not.
export const NANO_API_KEY = 'sk-e2e-nano'

// A video model that changes a video: its one video field is required, so
// a message must name a clip. Its rows show the forms of the list: a
// switch with a default, a list that shows only while the switch is on
// (`showWhen`), and a required list with no default.
export const RESTYLE = { id: 'mock/restyle', name: 'Mock Restyle' }
export const LYRICS = { id: 'mureka-ai/generate-lyrics', name: 'Mureka Generate Lyrics' }
export const WHISPER = { id: 'Whisper-Large-V3', name: 'Whisper Large V3' }
export const SPEECH = { id: 'Elevenlabs-V3', name: 'ElevenLabs v3' }
export const IMAGE_MODEL = { id: 'kitani/morgana-v1.2', name: 'Morgana v1.2' }

const BASE_PATH = `/${NANO.id}/api/v1`
const NATIVE_PATH = `/${NANO.id}/api`

/** The path of the chat requests: under the base URL, not the
 *  `mockChatPath` of the mock, so a spec holds it. */
export const CHAT_PATH = `${BASE_PATH}/chat/completions`
export const VIDEO_SUBMIT_PATH = `${NATIVE_PATH}/generate-video`
/** The text jobs of the lyrics models go to the speech job route. */
export const LYRICS_PATH = `${NATIVE_PATH}/tts`
export const TRANSCRIBE_PATH = `${NATIVE_PATH}/transcribe`
export const SPEECH_PATH = `${BASE_PATH}/audio/speech`
export const IMAGE_PATH = `/${NANO.id}/v1/images/generations`

/** The path of the state of the video job `runId`, which the app asks 5
 *  seconds after the submit answer, and again 5 seconds after each answer
 *  that tells that the job runs. */
export function videoStatusPath (runId: string): string {
  return `${NATIVE_PATH}/video/status?requestId=${encodeURIComponent(runId)}`
}

/** The path of the clip of the done video job `runId` of `RESTYLE`, as
 *  NanoGPT's done answer holds it (a path on the origin, with no `/nano`),
 *  and as the app asks for it. `expires` is in Unix seconds. */
export function videoContentPath (runId: string, expires: number): string {
  return `/api/generate-video/content?runId=${encodeURIComponent(runId)}&model=${encodeURIComponent(RESTYLE.id)}&variant=video-0&expires=${expires}&sig=e2e`
}

/** The path of the state of the lyrics job `runId`, with the ticket of
 *  its submit (`lyricsSubmitted`). */
export function lyricsStatusPath (runId: string): string {
  return `${NATIVE_PATH}/tts/status?${new URLSearchParams({ runId, model: LYRICS.id, cost: String(LYRICS_COST), paymentSource: 'USD', isApiRequest: 'true' })}`
}

// The entry of Claude Haiku 5.5 in the chat list (`?detailed=true`; the
// live list of 2026-12-07, with some fields cut).
const CHAT_ENTRY = {
  id: NANO.modelId,
  object: 'model',
  created: 1791331200,
  owned_by: 'anthropic',
  name: NANO.modelName,
  context_length: 1000000,
  architecture: { modality: 'text+image->text', input_modalities: ['text', 'image'], output_modalities: ['text'] },
  capabilities: { vision: true, video_input: false, audio_input: false, reasoning: true, tool_calling: true },
  pricing: { prompt: 0.1, completion: 0.5, cacheReadInputPer1kTokens: 0.00001, cacheWriteInputPer1kTokens: 0.000125, currency: 'USD', unit: 'per_million_tokens' },
}

// The entry of `RESTYLE` in the video list (`?detailed=true`), in the form
// of the rows of the live list (2026-12-07). The video row is the generic
// field of the docs, with the field of a data URL as an alias.
const RESTYLE_ENTRY = {
  id: RESTYLE.id,
  object: 'model',
  created: 1796693883,
  owned_by: 'mock',
  name: RESTYLE.name,
  architecture: { modality: 'text+video->video', input_modalities: ['text', 'video'], output_modalities: ['video'] },
  pricing: { per_video: 0.2, currency: 'USD' },
  supported_parameters: {
    parameters: {
      prompt: { type: 'string', label: 'Prompt' },
      videoUrl: { type: 'string', label: 'Video', required: true, aliases: ['video', 'video_url', 'videoDataUrl'] },
      captions: { type: 'switch', label: 'Captions', default: true },
      caption_style: { type: 'select', label: 'Caption style', default: 'bold', options: [{ value: 'bold', label: 'Bold' }, { value: 'plain', label: 'Plain' }], showWhen: { captions: true } },
      style: { type: 'select', label: 'Style', required: true, options: [{ value: 'anime', label: 'Anime' }, { value: 'film', label: 'Film' }] },
    },
  },
}

/** The list price of a lyrics job (`per_generation`). */
const LYRICS_PRICE = 0.015
/** The cost that the submit answer of a lyrics job tells: not the list
 *  price, so that a spec tells which of the two the tab counts. */
export const LYRICS_COST = 0.012

// The entries of the audio list (live, 2026-12-07; some fields cut). The
// speech model lists two voices, the first one its default.
const LYRICS_ENTRY = {
  id: LYRICS.id,
  object: 'model',
  created: 1796693883,
  owned_by: 'mureka',
  name: LYRICS.name,
  architecture: { modality: 'text->text', input_modalities: ['text'], output_modalities: ['text'] },
  pricing: { per_generation: LYRICS_PRICE, currency: 'USD' },
  capabilities: { text_to_lyrics: true },
  supported_parameters: {},
  category: 'audio_lyrics',
}
const WHISPER_ENTRY = {
  id: WHISPER.id,
  object: 'model',
  created: 1796693883,
  owned_by: 'openai',
  name: WHISPER.name,
  architecture: { modality: 'audio->text', input_modalities: ['audio'], output_modalities: ['text'] },
  pricing: { per_minute: 0.000495, currency: 'USD' },
  capabilities: { speech_to_text: true, word_timestamps: true },
  supported_parameters: { max_request_body_mb: 4, max_file_size_mb: 500, supported_formats: ['MP3', 'OGG', 'WAV', 'M4A', 'AAC'] },
  category: 'audio_stt',
}
const SPEECH_ENTRY = {
  id: SPEECH.id,
  object: 'model',
  created: 1796693883,
  owned_by: 'elevenlabs',
  name: SPEECH.name,
  architecture: { modality: 'text->audio', input_modalities: ['text'], output_modalities: ['audio'] },
  pricing: { per_thousand_chars: 0.17, currency: 'USD' },
  capabilities: { text_to_speech: true },
  supported_parameters: { max_chars: 3000, voices: ['Aria', 'Roger'], default_voice: 'Aria' },
  category: 'audio_tts',
}

// The entry of an image model of the image list (live, 2026-12-08; some
// fields cut): one size, so no size row.
const IMAGE_ENTRY = {
  id: IMAGE_MODEL.id,
  object: 'model',
  created: 1793404800,
  owned_by: 'kitani',
  name: IMAGE_MODEL.name,
  architecture: { modality: 'text->image', input_modalities: ['text'], output_modalities: ['image'] },
  pricing: { per_image: { '1024x1024': 0.01 }, currency: 'USD' },
  capabilities: { image_generation: true, image_to_image: false, inpainting: false, nsfw: false },
  supported_parameters: {
    max_prompt_characters: 4000,
    min_prompt_characters: 1,
    quality: { values: ['low', 'medium', 'high'], default: 'medium' },
    resolutions: ['1024x1024'],
    max_images: 1,
    max_output_images: 1,
  },
}

const list = (...data: unknown[]) => ({ object: 'list', data })

/** The `jsonAnswers` of the model lists: the chat list, and the three
 *  lists of the media API that the app reads at each model check. */
export const MODEL_LISTS: Readonly<Record<string, unknown>> = {
  [`${BASE_PATH}/models?detailed=true`]: list(CHAT_ENTRY),
  [`${BASE_PATH}/video-models?detailed=true`]: list(RESTYLE_ENTRY),
  [`${BASE_PATH}/audio-models`]: list(LYRICS_ENTRY, WHISPER_ENTRY, SPEECH_ENTRY),
  [`${BASE_PATH}/images/models`]: list(IMAGE_ENTRY),
}

/** The config of the provider on the mock at `serverUrl` (the `config` of
 *  `startMockProviderApp`): the fields of the built-in NanoGPT config that
 *  the specs reach, written out here so that a spec does not take them
 *  from the code under test. */
export const nanoConfig = (serverUrl: string): Record<string, unknown> => ({
  baseUrl: `${serverUrl}${BASE_PATH}`,
  apiKey: NANO_API_KEY,
  fetchModels: true,
  models: [],
  modelListQuery: { detailed: 'true' },
  modelImageInput: { path: 'capabilities.vision' },
  modelAudioInput: { path: 'capabilities.audio_input' },
  modelVideoInput: { path: 'capabilities.video_input' },
  modelToolCalling: { path: 'capabilities.tool_calling' },
  modelThinking: { path: 'capabilities.reasoning' },
  thinking: { enabledBody: { reasoning: { enabled: true } } },
  modelOutputs: { path: 'architecture.output_modalities', values: { text: { outputs: ['text'], request: 'chat' } } },
  modelContextWindow: { paths: ['context_length'] },
  modelTokenPrices: {
    input: 'pricing.prompt',
    output: 'pricing.completion',
    cachedInput: 'pricing.cacheReadInputPer1kTokens',
    cacheWrite: 'pricing.cacheWriteInputPer1kTokens',
    perTokens: 1_000_000,
    cachePerTokens: 1000,
  },
  requestBody: { stream_options: { include_usage: true } },
  mediaApi: { format: 'nanogpt' },
  chatClips: { audioFormats: ['wav', 'mp3'], videoTypes: ['video/mp4'], maxVideos: 2, maxBytes: 20_000_000 },
  cacheBreakpoints: true,
  prefixCacheMark: true,
  modelCacheMarks: { modelIdPrefixes: ['anthropic/'], unlessPath: 'subscription.included' },
})

/** The answer of a video submit that started the job `runId` (live,
 *  2026-12-07), paid in USD. */
export function videoSubmitted (runId: string, cost: number): string {
  return JSON.stringify({ runId, id: runId, model: RESTYLE.id, status: 'pending', cost, paymentSource: 'USD', remainingBalance: 5 })
}

/** The state of a video job that runs (live, 2026-12-07). */
export function videoRunning (runId: string): string {
  return JSON.stringify({ requestId: runId, data: { status: 'IN_PROGRESS', request_id: runId }, model: RESTYLE.id })
}

/** The state of a done video job (live, 2026-12-07): its one clip at
 *  `contentPath` (`videoContentPath`), and its final `cost`. */
export function videoDone (runId: string, contentPath: string, cost: number): string {
  return JSON.stringify({
    data: { status: 'COMPLETED', request_id: runId, cost, output: { video: { url: contentPath }, videoUrls: [contentPath] }, video_url: contentPath, videoUrl: contentPath },
  })
}

/** The answer of a lyrics submit that started the job `runId` (live,
 *  2026-12-07). */
export function lyricsSubmitted (runId: string): string {
  return JSON.stringify({ status: 'pending', runId, model: LYRICS.id, cost: LYRICS_COST, paymentSource: 'USD' })
}

/** The state of a done lyrics job (live, 2026-12-07): the song as a JSON
 *  text in `output`. */
export function lyricsDone (title: string, lyrics: string): string {
  return JSON.stringify({ status: 'completed', output: JSON.stringify({ title, lyrics }) })
}

/** What `sendThinkingReply` streams. */
export interface ThinkingReply {
  /** The pieces of the thinking text. */
  thinking: string[]
  /** The pieces of the reply text. */
  text: string[]
  /** The counts and the price of the request, as the chunk of the end
   *  tells them. */
  usage: { promptTokens: number, completionTokens: number, cacheWrite: number, cacheRead: number, usd: number }
}

/** Streams a reply of Claude with thinking, in the form of NanoGPT's live
 *  stream (2026-12-07): the thinking in `delta.reasoning` pieces, then one
 *  chunk that holds the whole thinking again in `reasoning_details` (with
 *  its signature), then the text, then the chunk of the end with the
 *  usage, whose cache counts are at the top of `usage`. Then `[DONE]`. */
export function sendThinkingReply (res: http.ServerResponse, { thinking, text, usage }: ThinkingReply): void {
  const write = (chunk: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ object: 'chat.completion.chunk', model: NANO.modelId, ...chunk })}\n\n`)
  const delta = (fields: Record<string, unknown>) => write({ choices: [{ index: 0, delta: fields, finish_reason: null }] })
  startEventStream(res)
  delta({ role: 'assistant' })
  for (const piece of thinking) delta({ reasoning: piece })
  delta({ reasoning: null, reasoning_details: [{ type: 'reasoning.text', text: thinking.join(''), format: 'anthropic-claude-v1', index: 0, signature: 'e2e-signature' }] })
  for (const piece of text) delta({ content: piece })
  const promptTokens = usage.promptTokens + usage.cacheWrite + usage.cacheRead
  write({
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: usage.completionTokens,
      total_tokens: promptTokens + usage.completionTokens,
      cost: usage.usd,
      currency: 'USD',
      cache_creation_input_tokens: usage.cacheWrite,
      cache_read_input_tokens: usage.cacheRead,
      prompt_tokens_details: { cached_tokens: usage.cacheRead },
    },
  })
  res.end('data: [DONE]\n\n')
}

/** How a media field of a request holds its file: a data URL (its media
 *  type and its size in bytes), or a link. */
export type MediaField = { dataType: string, bytes: number } | { link: string }

/** The media fields of the JSON request `request`, by field name: each
 *  field whose value is a data URL or a web address. The mock never
 *  fetches a link. */
export function mediaFields (request: HeldRequest): Record<string, MediaField> {
  const body = JSON.parse(request.body) as Record<string, unknown>
  const fields: Record<string, MediaField> = {}
  for (const [name, value] of Object.entries(body)) {
    if (typeof value !== 'string') continue
    const data = /^data:([^;,]+);base64,(.*)$/s.exec(value)
    if (data) fields[name] = { dataType: data[1], bytes: Buffer.from(data[2], 'base64').length }
    else if (/^https?:\/\//.test(value)) fields[name] = { link: value }
  }
  return fields
}
