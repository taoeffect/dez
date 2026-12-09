import sbp from '@sbp/sbp'
import '@sbp/okturtles.eventqueue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { DecodedAudio } from '../chat/audioCut'
import type { DrawnImage, DrawnMediaType, ImageDrawing, ImageSize } from '../chat/imageDrawing'
import { ClipReadError, MEDIA_TEMP_LIFETIME_MS } from '../chat/mediaFiles'
import { SHOWN_PICTURE_GONE_NOTE } from '../chat/shownPictures'
import type { ModelRef, Section } from '../chat/types'
import { toolBlockText } from '../chat/toolBlocks'
import type { ModelCache } from '../persistence/types'
import { sectionsToStreamMessages } from '../streams/messages'
import { base64ToBytes, bytesToBase64 } from '../../utils/base64'
import { ExplainedError } from '../../utils/errorText'
import type { NativeHttpDownload, NativeHttpRequest, NativeHttpResponse, NativeHttpStreamResult } from '../../utils/protocol/nativeHttp'
import { NativeHttpError } from '../../utils/protocol/errors'
import { chatImageCopies } from './chatImageCopies'
import { failedChatRequestCost } from './chatUsage'
import type { ProviderModelConfig } from './config'
import type { ClipAttachment, InputClipRules } from './clipInputs'
import { InputImageError } from './errors'
import type { KnownLimit } from './knownLimits'
import { takeMediaTurn } from './mediaTurns'
import type { ModelDocs } from './modelDocs'
import type { MediaProgress, ProviderGenerateMediaResult, ProviderMediaQuote } from './streamTypes'
import type { GeneratedClip, GeneratedMedia, ModelDisplayNames, ModelInfo, ProviderModelsResult, ProviderSettingsDescriptor } from './types'
import { wavFile } from './pcmAudio'
import docsIndex from './apimartDocs.index.fixture.txt?raw'
import magi2Page from './apimartDocs.magi-2.fixture.md?raw'
import minimaxH3MaxPage from './apimartDocs.minimax-h3-max.fixture.md?raw'
import minimaxH3Page from './apimartDocs.minimax-h3.fixture.md?raw'
import nanogptAudioList from './nanogptCatalog.audio.fixture.json'
import nanogptImageList from './nanogptCatalog.image.fixture.json'
import nanogptVideoList from './nanogptCatalog.video.fixture.json'
import { nanogptAudioEntry, nanogptVideoEntry } from './testing'
// Side-effect imports: register the dez.model/* selectors and the selectors
// under test.
import '../state/index'
import './selectors'

// The text Rust sends when provider_keys.json does not parse.
const KEY_STORE_ERROR = 'API error: Failed to parse provider_keys.json (line 1, column 2)'

// The text of an image reference whose file Dez cannot read.
const MISSING_IMAGE = (name: string) => `The image file ${name} is missing, or Dez cannot read it. Paste the image again, or remove its reference from the message.`
// The text of a stored SVG that the webview cannot draw as a PNG copy.
const SVG_NOT_DRAWN = (name: string) => `Dez cannot send the SVG image ${name}. Providers take no SVG images, so Dez sends a PNG copy, and it could not draw one: the file can be damaged, or it holds HTML, which a copy may not show. Remove its reference or mention from the message, or paste a PNG copy of the image in its place.`

// Requests the stubs below received, in order.
let httpRequests: NativeHttpRequest[] = []
let streamRequests: NativeHttpRequest[] = []
let streamRequestIds: string[] = []
// The ids of the requests that dez.http/cancelStream got.
let cancelledStreams: string[] = []
let imageReads: string[] = []
let downloadRequests: NativeHttpRequest[] = []
// The JSON body of a request that a stand-in got.
const jsonBody = (request: NativeHttpRequest) => JSON.parse(request.body as string) as Record<string, unknown>

// The app folder and its stored images.
const APP_DIR = '/home/u/.config/dez'
const CACHE_DIR = '/home/u/.cache/dez'
const STORED_IMAGE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255])
const STORED_SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 30"/>')
// The copy `wave.jpg` of a picture that a tool showed, in the views folder.
const SHOWN_PICTURE = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])
// The linked files that dez.controller/images/readFile reads, by path, with
// the type that the asset protocol gives; any other path fails to read.
let linkedImages: Record<string, File> = {}

const dataUrl = (mediaType: string, bytes: Uint8Array) => `data:${mediaType};base64,${bytesToBase64(bytes)}`

// The stand-in of the webview's canvas (dez.controller/images/redraw):
// every stored image has the size `storedImageSize` (null: a file that the
// webview cannot decode), and every drawing is the file `DRAWN_IMAGE`.
// `drawings` holds what each call drew, and the file type that it asked.
let storedImageSize: ImageSize | null
let drawings: Array<[ImageDrawing | null, string]> = []
const DRAWN_IMAGE = Uint8Array.from([1, 2, 3, 4])

// The stand-ins of the webview's clip reads (dez.controller/media/readClip,
// dez.controller/media/decodeAudio): each clip is the file of its id in
// `clipFiles`, unless no clip can be read (`clipReadError`). Every audio
// clip is `audioSeconds` long (an error: the webview cannot decode it), and
// its WAV copy is the file `WAV_COPY`. `clipReads` holds the id of each
// clip read, and `audioDecodes` counts the decodes.
let clipFiles: Record<string, Uint8Array> = {}
let clipReadError: ClipReadError | null
let clipReads: string[] = []
let audioSeconds: number | Error
let audioDecodes = 0
const WAV_COPY = new TextEncoder().encode('RIFF\x08\x00\x00\x00WAVEfmt ')

// A clip of the conversation, with a stored file and a link, whose bytes
// are `clipFiles[id]`.
const clip = (kind: 'audio' | 'video', id: string, type: string): ClipAttachment =>
  ({ kind, id, type, src: `${APP_DIR}/assets/generated/${kind}/${id}.bin`, url: `https://files.example.com/${id}.bin`, expires: null, fetchUrl: null, fetchExpires: null })

// An MP4 file of `seconds`: an `ftyp` box, then a `moov` box that holds
// only its movie header (`mvhd` version 0, with 1000 units in one second),
// which is all that mp4Duration.ts reads.
function mp4Video(seconds: number): Uint8Array {
  const bytes = new Uint8Array(52)
  const view = new DataView(bytes.buffer)
  const box = (offset: number, size: number, type: string) => {
    view.setUint32(offset, size)
    bytes.set(new TextEncoder().encode(type), offset + 4)
  }
  box(0, 16, 'ftyp')
  bytes.set(new TextEncoder().encode('isom'), 8)
  box(16, 36, 'moov')
  box(24, 28, 'mvhd')
  view.setUint32(44, 1000)
  view.setUint32(48, seconds * 1000)
  return bytes
}

// Requests to this base URL get HTTP 404; every other server answers.
const FAILING_BASE_URL = 'http://localhost:9090/v1'
// No server listens at this base URL, so the native layer gets no answer.
const CLOSED_BASE_URL = 'http://localhost:9/v1'
// This server answers every request with a web page.
const HTML_BASE_URL = 'http://localhost:8181/v1'
// This server thinks before it answers, then calls a tool.
const REASONING_BASE_URL = 'http://localhost:7070/v1'

const REASONING_STREAM = [
  'data: {"choices":[{"delta":{"reasoning_content":"Plan"}}]}',
  'data: {"choices":[{"delta":{"reasoning_content":" it."}}]}',
  'data: {"choices":[{"delta":{"content":"Hello"}}]}',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"model_list","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}',
  'data: [DONE]',
].join('\n\n') + '\n\n'
const STREAMED_TOOL_CALLS = [{ id: 'call_1', name: 'model_list', argumentsText: '{}' }]

// This server answers, then stops the stream with an OpenRouter error
// event, after a tool call that it never finishes.
const BROKEN_STREAM_BASE_URL = 'http://localhost:7171/v1'
const BROKEN_STREAM = [
  'data: {"choices":[{"delta":{"content":"Partial"}}]}',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"model_list","arguments":"{\\"fil"}}]}}]}',
  'data: {"error":{"code":502,"message":"Provider returned error","metadata":{"error_type":"provider_unavailable"}},"choices":[{"delta":{"content":""},"finish_reason":"error"}]}',
  'data: [DONE]',
].join('\n\n') + '\n\n'

// This media server answers a generate request with JSON, an edit and an
// upscale with the image's bytes, and a transcription with JSON, each in
// two chunks. The file host answers the same way. The OpenRouter-format
// image request (`/images`) gets JSON with the price of the request.
// Like Venice, it gives the times of a transcription only to a form that
// asks for them (`#timestamps`).
const MEDIA_BASE_URL = 'http://localhost:5050/api/v1'
const WEBP_IMAGE = new TextEncoder().encode('RIFF\x0c\x00\x00\x00WEBPVP8 ')
const JPEG_IMAGE = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 1])
const HOSTED_IMAGE_URL = 'https://files.example.com/cat.jpg'
const HOSTED_PAGE_URL = 'https://files.example.com/cat.html'
const ANSWERED_IMAGE_COST = 0.12
const MEDIA_ANSWERS = new Map([
  [`${MEDIA_BASE_URL}/image/generate`, { contentType: 'application/json', body: new TextEncoder().encode(JSON.stringify({ images: [bytesToBase64(WEBP_IMAGE)] })) }],
  [`${MEDIA_BASE_URL}/image/multi-edit`, { contentType: 'image/png', body: STORED_IMAGE }],
  [`${MEDIA_BASE_URL}/image/upscale`, { contentType: 'image/png', body: STORED_IMAGE }],
  [`${MEDIA_BASE_URL}/audio/transcriptions`, { contentType: 'application/json', body: new TextEncoder().encode(JSON.stringify({ text: ' Hello there. ', duration: 3 })) }],
  [`${MEDIA_BASE_URL}/audio/transcriptions#timestamps`, {
    contentType: 'application/json',
    body: new TextEncoder().encode(JSON.stringify({ text: ' Hello there. ', duration: 3, timestamps: { word: [{ word: 'Hello', start: 0.1, end: 0.4 }, { word: 'there.', start: 0.5, end: 0.9 }] } })),
  }],
  [`${MEDIA_BASE_URL}/images`, { contentType: 'application/json', body: new TextEncoder().encode(JSON.stringify({ data: [{ b64_json: bytesToBase64(WEBP_IMAGE) }], usage: { cost: ANSWERED_IMAGE_COST } })) }],
  [HOSTED_IMAGE_URL, { contentType: 'image/jpeg', body: JPEG_IMAGE }],
  [HOSTED_PAGE_URL, { contentType: 'image/jpeg', body: new TextEncoder().encode('<html>Not here</html>') }],
])

// The form of a multipart request, as a server reads it.
async function requestForm({ headers, body }: NativeHttpRequest): Promise<FormData> {
  return await new Response(typeof body === 'object' ? base64ToBytes(body.base64) : body, { headers }).formData()
}

// A provider with NanoGPT's media API: the base URL of its model lists.
const NANO_URL = 'http://localhost:6162/api/v1'

// Saves the custom provider `nano` with NanoGPT's media API at `baseUrl`.
function saveNano(baseUrl: string, models: ProviderModelConfig[] = []) {
  sbp('dez.model/customProviders/save', {
    id: 'nano',
    name: 'Nano',
    baseUrl,
    apiFormat: 'openai',
    models,
    fetchModels: true,
    auth: 'apiKey',
    mediaApi: { format: 'nanogpt' },
  })
}

// The reply of this chat server is text, then one image for each of
// `painterImageUrls` (each in a chunk of its own, as OpenRouter sends
// them), then more text.
const PAINTER_BASE_URL = 'http://localhost:6060/v1'
let painterImageUrls: string[] = []
function painterStream(): string {
  const chunk = (delta: Record<string, unknown>) => `data: ${JSON.stringify({ choices: [{ delta }] })}`
  return [
    chunk({ content: 'Two cats.' }),
    ...painterImageUrls.map((url) => chunk({ content: '', images: [{ type: 'image_url', image_url: { url } }] })),
    chunk({ content: 'Done.' }),
    'data: [DONE]',
  ].join('\n\n') + '\n\n'
}

// The reply of this chat server is one text chunk, then `usageChunk`.
const USAGE_BASE_URL = 'http://localhost:6161/v1'
let usageChunk: Record<string, unknown> = {}

// The reply of this chat server is the SSE `data:` payloads of
// `singerPayloads`, as it is: an audio answer.
const SINGER_BASE_URL = 'http://localhost:6262/v1'
let singerPayloads: string[] = []

// The answer of a server to a non-stream request, by URL: a status and the
// JSON of the body. A URL with no entry here gets the default answers of
// the stand-in below.
let httpAnswers = new Map<string, { status: number, json: unknown }>()
// The answer of a server to a stream request, by URL: a status and the
// JSON of the body (or `text`, a body that need not be JSON), made anew
// for each request. A URL with no entry here gets the default answers of
// the stand-in below.
let streamAnswers = new Map<string, () => { status: number, json?: unknown, text?: string }>()
// The files that dez.native/saveAppFile wrote, with their roots.
let savedFiles: Array<{ path: string, bytes: Uint8Array, root: string }> = []
let consoleError: MockInstance<typeof console.error>

// Stand-ins for the native layer: the key store cannot be read.
sbp('sbp/selectors/register', {
  async 'dez.native/getProviderSecret' (): Promise<string | null> {
    throw KEY_STORE_ERROR
  },
  async 'dez.native/httpRequest' (request: NativeHttpRequest): Promise<NativeHttpResponse> {
    httpRequests.push(request)
    const answer = httpAnswers.get(request.url)
    if (answer) return { status: answer.status, headers: {}, body: Array.from(new TextEncoder().encode(JSON.stringify(answer.json))) }
    // As Rust does: a request that gets no answer rejects with the text of
    // the error, which names the URL.
    if (request.url.startsWith(CLOSED_BASE_URL)) throw `error sending request for url (${request.url})`
    if (request.url.startsWith(HTML_BASE_URL)) return { status: 200, headers: {}, body: Array.from(new TextEncoder().encode('<html>Hi</html>')) }
    if (request.url.startsWith(FAILING_BASE_URL)) {
      return { status: 404, headers: {}, body: Array.from(new TextEncoder().encode('Not found')) }
    }
    const body = new TextEncoder().encode(JSON.stringify({ data: [{ id: 'served-model' }] }))
    return { status: 200, headers: {}, body: Array.from(body) }
  },
  async 'dez.native/getAppDir' (root = 'app'): Promise<string> {
    return root === 'cache' ? CACHE_DIR : APP_DIR
  },
  async 'dez.native/saveAppFile' (path: string, content: Uint8Array, root = 'app'): Promise<void> {
    savedFiles.push({ path, bytes: content, root })
  },
  async 'dez.native/loadAppFileBytes' (path: string): Promise<Uint8Array> {
    imageReads.push(path)
    if (path === 'assets/images/red.png' || path === 'assets/generated/images/red.png') return STORED_IMAGE
    if (path === 'assets/generated/images/logo.svg') return STORED_SVG
    if (path === 'assets/generated/views/wave.jpg') return SHOWN_PICTURE
    throw `Failed to read ${path}: No such file or directory (os error 2)`
  },
  async 'dez.controller/images/readFile' (path: string): Promise<File> {
    imageReads.push(path)
    const file = linkedImages[path]
    if (!file) throw new Error('The file cannot be read (HTTP 404).')
    return file
  },
  async 'dez.controller/images/redraw' (_file: Blob, plan: (size: ImageSize) => ImageDrawing | null, mediaType: DrawnMediaType): Promise<DrawnImage | null> {
    if (!storedImageSize) throw new Error('unknown image format')
    const drawing = plan(storedImageSize)
    drawings.push([drawing, mediaType])
    return drawing && { bytes: DRAWN_IMAGE, mediaType: drawing.mediaType ?? mediaType, width: drawing.width, height: drawing.height }
  },
  async 'dez.controller/media/readClip' (clip: ClipAttachment): Promise<Blob> {
    clipReads.push(clip.id)
    if (clipReadError) throw clipReadError
    return new Blob([clipFiles[clip.id]])
  },
  async 'dez.controller/media/decodeAudio' (_file: Blob, { wav }: { wav: boolean }): Promise<DecodedAudio> {
    audioDecodes += 1
    if (audioSeconds instanceof Error) throw audioSeconds
    return { seconds: audioSeconds, wav: wav ? WAV_COPY : null }
  },
  // Every clip request gets the clip as its answer.
  async 'dez.native/downloadAppFile' (request: NativeHttpRequest): Promise<NativeHttpDownload> {
    downloadRequests.push(request)
    return { status: 200, headers: { 'content-type': 'video/mp4' }, saved: true, body: [] }
  },
  async 'dez.native/moveAppFile' (): Promise<void> {},
  async 'dez.http/stream' (request: NativeHttpRequest, requestId: string): Promise<NativeHttpStreamResult> {
    streamRequests.push(request)
    streamRequestIds.push(requestId)
    if (request.url.startsWith(CLOSED_BASE_URL)) throw new NativeHttpError(`error sending request for url (${request.url})`)
    const answer = streamAnswers.get(request.url)?.()
    if (answer) {
      return {
        requestId,
        response: { status: answer.status, headers: { 'content-type': 'application/json' } },
        chunks: (async function * () {
          yield new TextEncoder().encode(answer.text ?? JSON.stringify(answer.json))
        })(),
      }
    }
    const timed = request.url === `${MEDIA_BASE_URL}/audio/transcriptions` && (await requestForm(request)).get('timestamps') === 'true'
    const media = MEDIA_ANSWERS.get(timed ? `${request.url}#timestamps` : request.url)
    if (media) {
      const half = media.body.length >> 1
      return {
        requestId,
        response: { status: 200, headers: { 'content-type': media.contentType } },
        chunks: (async function * () {
          yield media.body.slice(0, half)
          yield media.body.slice(half)
        })(),
      }
    }
    const failing = request.url.startsWith(FAILING_BASE_URL)
    return {
      requestId,
      response: { status: failing ? 404 : 200, headers: {} },
      chunks: (async function * () {
        yield new TextEncoder().encode(failing
          ? 'Not found'
          : request.url.startsWith(REASONING_BASE_URL)
            ? REASONING_STREAM
            : request.url.startsWith(BROKEN_STREAM_BASE_URL)
              ? BROKEN_STREAM
              : request.url.startsWith(PAINTER_BASE_URL)
                ? painterStream()
                : request.url.startsWith(SINGER_BASE_URL)
                  ? singerPayloads.map((payload) => `data: ${payload}\n\n`).join('')
                  : request.url.startsWith(USAGE_BASE_URL)
                    ? `data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: ${JSON.stringify(usageChunk)}\n\ndata: [DONE]\n\n`
                    : 'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n')
      })(),
    }
  },
  async 'dez.http/cancelStream' (requestId: string): Promise<void> {
    cancelledStreams.push(requestId)
  },
})

beforeEach(() => {
  setActivePinia(createPinia())
  chatImageCopies.clear()
  httpRequests = []
  httpAnswers = new Map()
  streamAnswers = new Map()
  streamRequests = []
  streamRequestIds = []
  cancelledStreams = []
  imageReads = []
  linkedImages = {}
  downloadRequests = []
  savedFiles = []
  storedImageSize = { width: 1024, height: 768 }
  drawings = []
  clipFiles = {}
  clipReadError = null
  clipReads = []
  audioSeconds = 10
  audioDecodes = 0
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  sbp('dez.model/customProviders/save', {
    id: 'local',
    name: 'Local',
    baseUrl: 'http://localhost:8080/v1',
    apiFormat: 'openai',
    models: [],
    fetchModels: true,
    auth: 'apiKey',
  })
})

// A new spy for each test: the log of one test is not in the next.
afterEach(() => {
  vi.restoreAllMocks()
})

describe('provider requests when provider_keys.json cannot be read', () => {
  it('still checks the models of a provider that needs no key, without a key', async () => {
    const result = await sbp('dez.provider/listModelsResult', 'local') as ProviderModelsResult

    expect(result).toEqual({
      ok: true,
      models: [{ id: 'served-model', name: 'served-model', provider: 'local' }],
      entries: new Map([['served-model', { id: 'served-model' }]]),
    })
    expect(httpRequests).toHaveLength(1)
    expect(httpRequests[0].url).toBe('http://localhost:8080/v1/models')
    expect(httpRequests[0].headers).not.toHaveProperty('Authorization')
  })

  it('still streams a chat with a provider that needs no key, without a key', async () => {
    const tokens: string[] = []
    await sbp('dez.provider/streamChat', {
      providerId: 'local',
      modelId: 'served-model',
      messages: [{ role: 'user', content: 'Hi' }],
      onToken: (token: string) => { tokens.push(token) },
    })

    expect(tokens).toEqual(['Hello'])
    expect(streamRequests).toHaveLength(1)
    expect(streamRequests[0].url).toBe('http://localhost:8080/v1/chat/completions')
    expect(streamRequests[0].headers).not.toHaveProperty('Authorization')
  })

  it('fails the model check of a provider that needs a key, with the fix first and the key store error last', async () => {
    const result = await sbp('dez.provider/listModelsResult', 'openrouter') as ProviderModelsResult

    expect(result).toEqual({
      ok: false,
      models: [],
      error: `Dez could not read the API key of OpenRouter. Enter the API key of OpenRouter again in Settings › Providers. If Dez cannot save it either, its key file is damaged or locked: the details below tell what failed.\n\nDetails: ${KEY_STORE_ERROR}`,
    })
    expect(httpRequests).toEqual([])
  })
})

describe('provider requests that get no answer that Dez can read', () => {
  const saveProvider = (id: string, baseUrl: string) => {
    sbp('dez.model/customProviders/save', { id, name: 'My server', baseUrl, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey' })
  }
  // A custom provider: the user wrote its base URL, so the text names it.
  const UNREACHED = 'Dez could not reach My server, or the connection broke before the answer was complete. Check the internet connection, then try again. If the error stays, check the base URL of My server in Settings › Providers (for a server on this computer: check that it runs).'

  // The reader of a `model_invoke` request is the model that called.
  it.each([
    ['the user', undefined, UNREACHED],
    ['a model that called', 'model', 'Dez could not reach My server, or the connection broke before the answer was complete. This is a problem of the network or of My server, not of the call. Call again once.'],
  ])('tells %s that Dez could not reach the server of a chat, with the native text last', async (_name, reader, explanation) => {
    saveProvider('closed', CLOSED_BASE_URL)

    const failure = sbp('dez.provider/streamChat', {
      providerId: 'closed',
      modelId: 'm',
      messages: [{ role: 'user', content: 'Hi' }],
      onToken: () => {},
      ...(reader !== undefined && { reader }),
    }) as Promise<void>

    await expect(failure).rejects.toMatchObject({ explanation, details: `error sending request for url (${CLOSED_BASE_URL}/chat/completions)` })
  })

  it('tells that Dez could not reach the server of a model check', async () => {
    saveProvider('closed', CLOSED_BASE_URL)

    const result = await sbp('dez.provider/listModelsResult', 'closed') as ProviderModelsResult

    expect(result).toStrictEqual({ ok: false, models: [], error: `${UNREACHED}\n\nDetails: error sending request for url (${CLOSED_BASE_URL}/models)` })
  })

  it('throws the provider\'s error event inside a stream, after the text before it', async () => {
    saveProvider('broken', BROKEN_STREAM_BASE_URL)
    const tokens: string[] = []

    const failure = sbp('dez.provider/streamChat', {
      providerId: 'broken',
      modelId: 'm',
      messages: [{ role: 'user', content: 'Hi' }],
      onToken: (token: string) => { tokens.push(token) },
    }) as Promise<void>

    await expect(failure).rejects.toMatchObject({
      explanation: 'My server stopped the answer with an error. This is a problem at My server, not in your message or in Dez. Try again later.',
      details: 'provider_unavailable: Provider returned error',
    })
    expect(tokens).toStrictEqual(['Partial'])
  })

  it('tells the user to check the base URL of a custom provider whose server answers with no JSON', async () => {
    saveProvider('html', HTML_BASE_URL)

    const { ok, error } = await sbp('dez.provider/listModelsResult', 'html') as ProviderModelsResult

    expect([ok, error?.split('\n\n')[0]]).toStrictEqual([false, 'My server sent an answer that is not JSON, so Dez cannot read it. Check the base URL of My server in Settings › Providers.'])
  })
})

describe('model checks of a provider with media model lists', () => {
  const ROUTER_URL = 'http://localhost:6161/api/v1'
  const speechEntry = { id: 'speech', supported_voices: ['af_alloy', 'af_bella'] }
  const videoEntry = { id: 'video' }
  const imageEntry = { id: 'image' }
  const videoMediaEntry = { id: 'video', supported_durations: [4, 1], pricing_skus: { cents_per_video_output_second: '2' } }
  const imageMediaEntry = { id: 'image', supported_parameters: { aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] } } }
  const speech = {
    id: 'speech',
    name: 'speech',
    provider: 'router',
    request: 'tts',
    parameters: [{ name: 'voice', label: 'Voice', options: ['af_alloy', 'af_bella'], default: 'af_alloy', custom: true }],
  }
  const video = { id: 'video', name: 'video', provider: 'router', request: 'video' }
  // The video list entry tells no frame: the model takes only references.
  const imagesAsReferences = { name: 'images_as', label: 'Images as', options: ['references'], default: 'references' }
  // The price is that of a clip of the default length.
  const videoData = {
    parameters: [{ name: 'duration', label: 'Length (seconds)', options: [1, 4], default: 1 }, imagesAsReferences],
    images: { maxImages: 16, references: {} },
    price: { unit: 'clip', usd: 0.02, note: '1 s' },
  }
  const image = { id: 'image', name: 'image', provider: 'router', request: 'image' }
  const imageParameters = [{ name: 'aspect_ratio', label: 'Aspect ratio', options: ['1:1', '16:9'] }]
  const listUrls = () => httpRequests.map(({ method, url }) => `${method} ${url}`).sort()

  function saveRouter(fetchModels = true) {
    sbp('dez.model/customProviders/save', {
      id: 'router',
      name: 'Router',
      baseUrl: ROUTER_URL,
      apiFormat: 'openai',
      models: [{ id: 'speech', request: 'tts' }, { id: 'video', request: 'video' }, { id: 'image', request: 'image' }],
      fetchModels,
      auth: 'apiKey',
      mediaApi: { format: 'openrouter' },
    })
  }

  beforeEach(() => {
    saveRouter()
    httpAnswers.set(`${ROUTER_URL}/models`, { status: 200, json: { data: [speechEntry, videoEntry, imageEntry] } })
    httpAnswers.set(`${ROUTER_URL}/images/models`, { status: 200, json: { data: [imageMediaEntry] } })
    httpAnswers.set(`${ROUTER_URL}/videos/models`, { status: 200, json: { data: [videoMediaEntry, { id: 'not-in-the-model-list' }] } })
  })

  it('reads every list, and gives each media model its parameters', async () => {
    const result = await sbp('dez.provider/listModelsResult', 'router') as ProviderModelsResult

    expect(result).toStrictEqual({
      ok: true,
      models: [speech, { ...video, ...videoData }, { ...image, parameters: imageParameters }],
      entries: new Map([['speech', speechEntry], ['video', videoEntry], ['image', imageEntry]]),
      mediaEntries: new Map<string, unknown>([['image', imageMediaEntry], ['video', videoMediaEntry], ['not-in-the-model-list', { id: 'not-in-the-model-list' }]]),
    })
    expect(listUrls()).toStrictEqual([`GET ${ROUTER_URL}/images/models`, `GET ${ROUTER_URL}/models`, `GET ${ROUTER_URL}/videos/models`])
  })

  // The chat models of the provider work without the media lists.
  it('still passes the check when a media list fails, and tells so: the models of that list then have no parameters', async () => {
    httpAnswers.set(`${ROUTER_URL}/videos/models`, { status: 503, json: { error: 'Busy' } })

    const result = await sbp('dez.provider/listModelsResult', 'router') as ProviderModelsResult

    expect(result).toStrictEqual({
      ok: true,
      models: [speech, video, { ...image, parameters: imageParameters }],
      entries: new Map([['speech', speechEntry], ['video', videoEntry], ['image', imageEntry]]),
      mediaEntries: new Map<string, unknown>([['image', imageMediaEntry]]),
      failedMediaLists: [1],
    })
    // The log also has the key store failure of this file's stand-in.
    expect(consoleError.mock.calls.map(([text]) => text)).toContain('Failed to list the media models of provider router:')
  })

  it('gives no media entries when every media list fails', async () => {
    httpAnswers.set(`${ROUTER_URL}/images/models`, { status: 503, json: { error: 'Busy' } })
    httpAnswers.set(`${ROUTER_URL}/videos/models`, { status: 503, json: { error: 'Busy' } })

    const result = await sbp('dez.provider/listModelsResult', 'router') as ProviderModelsResult

    expect([result.models, result.mediaEntries, result.failedMediaLists]).toStrictEqual([[speech, video, image], undefined, [0, 1]])
  })

  // A video model with no lengths gets no request, so a media list that
  // fails once must not take away the lengths of an earlier check.
  it('leaves in the model cache what an earlier check read from a media list, when that list then fails', async () => {
    const check = async () => sbp('dez.model/modelCache/applyProviderResult', 'router', await sbp('dez.provider/listModelsResult', 'router'))
    const cachedModels = () => (sbp('dez.model/modelCache/snapshot') as ModelCache).providers.router?.models

    await check()
    httpAnswers.set(`${ROUTER_URL}/videos/models`, { status: 503, json: { error: 'Busy' } })
    await check()
    expect(cachedModels()).toStrictEqual([speech, { ...video, ...videoData }, { ...image, parameters: imageParameters }])

    // The next good list wins over what the cache kept.
    const longer = { id: 'video', supported_durations: [8] }
    httpAnswers.set(`${ROUTER_URL}/videos/models`, { status: 200, json: { data: [longer] } })
    await check()
    expect(cachedModels()?.[1].parameters).toStrictEqual([{ name: 'duration', label: 'Length (seconds)', options: [8], default: 8 }, imagesAsReferences])
  })

  it('fails the check when the model list fails, whatever the media lists say', async () => {
    httpAnswers.set(`${ROUTER_URL}/models`, { status: 401, json: { error: 'No key' } })

    const result = await sbp('dez.provider/listModelsResult', 'router') as ProviderModelsResult

    expect({ ok: result.ok, models: result.models }).toStrictEqual({ ok: false, models: [] })
  })

  it('reads the media lists for a provider that does not fetch its models', async () => {
    saveRouter(false)

    const result = await sbp('dez.provider/listModelsResult', 'router') as ProviderModelsResult

    // With no model list, the speech model has no entry with voices: its
    // voice is a text.
    expect(result.models).toStrictEqual([
      { id: 'speech', name: 'speech', provider: 'router', request: 'tts', parameters: [{ name: 'voice', label: 'Voice', options: [], custom: true }] },
      { ...video, ...videoData },
      { ...image, parameters: imageParameters },
    ])
    expect(listUrls()).toStrictEqual([`GET ${ROUTER_URL}/images/models`, `GET ${ROUTER_URL}/videos/models`])
  })
})

// NanoGPT's own model list holds only text models: the media models come
// from the three lists of its media API.
describe('model checks of a provider with the NanoGPT media lists', () => {
  const VIDEO_LIST = `${NANO_URL}/video-models?detailed=true`
  const AUDIO_LIST = `${NANO_URL}/audio-models`
  const IMAGE_LIST = `${NANO_URL}/images/models`
  const chatEntry = { id: 'chat' }
  // Each model as [id, request kind, outputs, media list].
  const kinds = (models: readonly ModelInfo[]) => models.map(({ id, request, outputs, mediaList }) => [id, request, outputs, mediaList])
  const VIDEO_KINDS = [
    ['lightricks/ltx-2.5/upscale', 'videoToVideo', ['video'], 0],
    // It takes only an audio clip, which no kind of Dez tells.
    ['heygen/avatar-v', 'video', ['video'], 0],
    ['tbc/mischief-1', 'imageToVideo', ['video'], 0],
    ['longstories/story-fast', 'video', ['video'], 0],
    ['kling-v30-std-motion-control', 'videoToVideo', ['video'], 0],
    ['grok-imagine-video-extend', 'videoToVideo', ['video'], 0],
    // The audio list has it too: the video list is first.
    ['mirelo-ai/sfx2.0', 'videoToVideo', ['video'], 0],
    ['copycat/talking', 'video', ['video'], 0],
    ['pruna-ai/p-video-2-pro/text-to-video', 'video', ['video'], 0],
    ['latentsync', 'videoToVideo', ['video'], 0],
    ['kling-4.0', 'video', ['video'], 0],
    ['copycat/clone', 'videoToVideo', ['video'], 0],
    ['longcat-avatar-1.6', 'imageToVideo', ['video'], 0],
    ['minimax/h3-lite', 'video', ['video'], 0],
    // The models of `NANOGPT_VIDEO_INPUTS`: a row of the table sets the
    // kind of the first three.
    ['heygen/avatar-6', 'video', ['video'], 0],
    ['heygen/avatar-6/turbo', 'video', ['video'], 0],
    ['heygen/avatar-iv', 'video', ['video'], 0],
    ['longcat-avatar', 'imageToVideo', ['video'], 0],
    ['longcat-avatar-1.5', 'imageToVideo', ['video'], 0],
    ['longcat-avatar-1.5/multi', 'imageToVideo', ['video'], 0],
    ['infinitetalk', 'imageToVideo', ['video'], 0],
    ['minimax/h3-max/lip-sync/image-to-video', 'imageToVideo', ['video'], 0],
    ['bytedance/seedance-2.5/talking-avatar', 'imageToVideo', ['video'], 0],
    ['pruna-ai/p-video/avatar', 'imageToVideo', ['video'], 0],
    ['wan-s2v', 'imageToVideo', ['video'], 0],
    ['kling-lipsync-t2v', 'videoToVideo', ['video'], 0],
    ['kling-lipsync-a2v', 'videoToVideo', ['video'], 0],
    ['kling-v2-avatar-standard', 'imageToVideo', ['video'], 0],
    ['kling-v2-avatar-pro', 'imageToVideo', ['video'], 0],
    ['veed-fabric-1.0', 'imageToVideo', ['video'], 0],
    ['bytedance/omnihuman/v2', 'imageToVideo', ['video'], 0],
    ['bytedance-avatar-omni-human-1.5', 'imageToVideo', ['video'], 0],
    ['bytedance-waver-1.0', 'imageToVideo', ['video'], 0],
    ['davinci-magihuman', 'imageToVideo', ['video'], 0],
    ['veed/dubbing', 'videoToVideo', ['video'], 0],
    ['veed/dubbing/pro', 'videoToVideo', ['video'], 0],
    ['ai-video-editor/video-translator', 'videoToVideo', ['video'], 0],
    // Rows of the table only for the input clip of their price.
    ['ai-video-editor/video-captioner', 'videoToVideo', ['video'], 0],
    ['video-music-remover', 'videoToVideo', ['video'], 0],
    ['seedvr2-video-upscaler', 'videoToVideo', ['video'], 0],
    ['pruna-ai/p-video/animate', 'videoToVideo', ['video'], 0],
    ['pixverse/motion-control/mimic', 'videoToVideo', ['video'], 0],
  ]
  // A song that only a web address gives, a voice clone, and a model of the
  // video list are no models of Dez.
  const AUDIO_KINDS = [
    ['ACE-Step', 'music', ['audio'], 1],
    ['Elevenlabs-V3', 'tts', ['audio'], 1],
    ['mureka-ai/generate-lyrics', 'lyrics', ['text'], 1],
    ['mureka-ai/mureka-v7.6/recognize-song', 'transcription', ['text'], 1],
    ['mureka/api/generate/speech', 'tts', ['audio'], 1],
    ['whisper-1', 'transcription', ['text'], 1],
    ['Whisper-Large-V3', 'transcription', ['text'], 1],
    ['Wizper', 'transcription', ['text'], 1],
    ['Elevenlabs-STT', 'transcription', ['text'], 1],
    ['elevenlabs/scribe-v3', 'transcription', ['text'], 1],
    ['kotoba-technologies/kotoba-stt/v1/speech-to-text', 'transcription', ['text'], 1],
    ['voxtral-mini-transcribe-3-0', 'transcription', ['text'], 1],
    ['voxtral-small-transcribe-3-0', 'transcription', ['text'], 1],
    ['qwen/qwen3-asr-0.6b', 'transcription', ['text'], 1],
  ]
  // The erasers that need a mask are no models of Dez.
  const IMAGE_KINDS = [
    ['bria/rmbg-3', 'upscale', ['image'], 2],
    ['Upscaler', 'upscale', ['image'], 2],
    ['SDXL-ArliMix-v1', 'image', ['image'], 2],
    ['boltning', 'image', ['image'], 2],
    ['rev-animated', 'image', ['image'], 2],
    ['ideogram/v4/fast', 'image', ['image'], 2],
    ['pruna-ai/p-image/text-to-image', 'image', ['image'], 2],
    ['gpt-image-2.6-flare', 'image', ['image'], 2],
    ['recraft-ai/recraft-vectorize/image-to-vector', 'upscale', ['image'], 2],
    ['topaz-image-upscale', 'upscale', ['image'], 2],
    ['microsoft/mai-image-2.7', 'image', ['image'], 2],
    ['kitani/morgana-v1.2', 'image', ['image'], 2],
  ]
  const check = async () => sbp('dez.provider/listModelsResult', 'nano') as Promise<ProviderModelsResult>

  beforeEach(() => {
    saveNano(NANO_URL)
    httpAnswers.set(`${NANO_URL}/models`, { status: 200, json: { data: [chatEntry] } })
    httpAnswers.set(VIDEO_LIST, { status: 200, json: nanogptVideoList })
    httpAnswers.set(AUDIO_LIST, { status: 200, json: nanogptAudioList })
    httpAnswers.set(IMAGE_LIST, { status: 200, json: nanogptImageList })
  })

  it('gives each model of a media list its request kind and outputs, its name, and its release date', async () => {
    const result = await check()

    expect(kinds(result.models)).toStrictEqual([['chat', undefined, undefined, undefined], ...VIDEO_KINDS, ...AUDIO_KINDS, ...IMAGE_KINDS])
    expect(result.models.find(({ id }) => id === 'tbc/mischief-1')).toMatchObject({
      id: 'tbc/mischief-1',
      name: 'TBC Mischief 1',
      provider: 'nano',
      released: '2026-10-30',
      outputs: ['video'],
      request: 'imageToVideo',
      mediaList: 0,
      text: { minPromptLength: 1, maxPromptLength: 2000 },
    })
    expect(result.models.find(({ id }) => id === 'tbc/mischief-1')?.parameters?.map(({ name }) => name))
      .toStrictEqual(['duration', 'resolution', 'image_transform', 'prompt_processing', 'seed'])
    expect(result.failedMediaLists).toBeUndefined()
  })

  it('lets the provider\'s own list win for an id that a media list has too, and a model of the config win over both', async () => {
    saveNano(NANO_URL, [{ id: 'whisper-1', name: 'My Whisper' }])
    httpAnswers.set(`${NANO_URL}/models`, { status: 200, json: { data: [chatEntry, { id: 'boltning', name: 'Boltning Chat' }] } })

    const { models } = await check()

    expect(models.find(({ id }) => id === 'boltning')).toStrictEqual({ id: 'boltning', name: 'Boltning Chat', provider: 'nano' })
    expect(models[0]).toMatchObject({ id: 'whisper-1', name: 'My Whisper', request: 'transcription', outputs: ['text'], mediaList: 1 })
    expect(models.filter(({ id }) => id === 'boltning' || id === 'whisper-1')).toHaveLength(2)
  })

  // Else each media model would leave the picker when its list fails once.
  it('keeps in the model cache the models of a media list that then fails, until a check whose list loads drops them', async () => {
    const cachedIds = () => (sbp('dez.model/modelCache/snapshot') as ModelCache).providers.nano?.models.map(({ id }) => id)
    const apply = async () => sbp('dez.model/modelCache/applyProviderResult', 'nano', await check())
    const ids = (rows: readonly unknown[][]) => rows.map(([id]) => id)

    await apply()
    httpAnswers.set(AUDIO_LIST, { status: 503, json: { error: 'Busy' } })
    expect((await check()).failedMediaLists).toStrictEqual([1])
    await apply()
    expect(cachedIds()).toStrictEqual(['chat', ...ids(VIDEO_KINDS), ...ids(IMAGE_KINDS), ...ids(AUDIO_KINDS)])

    httpAnswers.set(AUDIO_LIST, { status: 200, json: { ...nanogptAudioList, data: nanogptAudioList.data.filter(({ id }) => id !== 'whisper-1') } })
    await apply()
    expect(cachedIds()).toStrictEqual(['chat', ...ids(VIDEO_KINDS), ...ids(AUDIO_KINDS).filter((id) => id !== 'whisper-1'), ...ids(IMAGE_KINDS)])
  })
})

describe('thinking in chat streams', () => {
  async function streamThinker(providerSettings?: Record<string, boolean>) {
    sbp('dez.model/customProviders/save', {
      id: 'thinker',
      name: 'Thinker',
      baseUrl: REASONING_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      thinking: {},
    })
    const calls: string[] = []
    const result = await sbp('dez.provider/streamChat', {
      providerId: 'thinker',
      modelId: 'm',
      messages: [{ role: 'user', content: 'Hi' }],
      requestId: 'request-1',
      ...(providerSettings && { providerSettings }),
      onToken: (token: string) => { calls.push(`token:${token}`) },
      onThinking: (token: string) => { calls.push(`thinking:${token}`) },
    })
    return { calls, result }
  }

  it('sends the thinking and the answer to their callbacks and returns the replay and the tool calls', async () => {
    const { calls, result } = await streamThinker()

    expect(calls).toEqual(['thinking:Plan', 'thinking: it.', 'token:Hello'])
    expect(result).toStrictEqual({
      requestId: 'request-1',
      thinkingReplay: { kind: 'field', field: 'reasoning_content' },
      toolCalls: STREAMED_TOOL_CALLS,
    })
  })

  it('drops the thinking and returns no replay, but the tool calls, when the toggle is off', async () => {
    const { calls, result } = await streamThinker({ thinking: false })

    expect(calls).toEqual(['token:Hello'])
    expect(result).toStrictEqual({ requestId: 'request-1', toolCalls: STREAMED_TOOL_CALLS })
  })

  it('shows no thinking for a provider without thinking support', async () => {
    const calls: string[] = []
    sbp('dez.model/customProviders/save', {
      id: 'plain',
      name: 'Plain',
      baseUrl: REASONING_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
    })
    const result = await sbp('dez.provider/streamChat', {
      providerId: 'plain',
      modelId: 'm',
      messages: [{ role: 'user', content: 'Hi' }],
      requestId: 'request-2',
      onToken: (token: string) => { calls.push(`token:${token}`) },
      onThinking: (token: string) => { calls.push(`thinking:${token}`) },
    })

    expect(calls).toEqual(['token:Hello'])
    expect(result).toStrictEqual({ requestId: 'request-2', toolCalls: STREAMED_TOOL_CALLS })
  })
})

describe('the stop of a chat stream', () => {
  const chat = (input: Record<string, unknown>) => sbp('dez.provider/streamChat', {
    providerId: 'local',
    modelId: 'served-model',
    requestId: 'chat-1',
    onToken: () => {},
    ...input,
  }) as Promise<unknown>

  // A cancel finds no request while Dez still reads the images.
  it('sends no request when the signal aborts while Dez reads the images of the message', async () => {
    const abort = new AbortController()
    const stream = chat({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Which color?' }, { type: 'image', path: `${APP_DIR}/assets/images/red.png` }] }],
      signal: abort.signal,
    })

    abort.abort()

    await expect(stream).rejects.toThrow('This operation was aborted')
    expect(streamRequests).toEqual([])
  })

  it('cancels the request when the signal aborts while the answer comes, and only then', async () => {
    const abort = new AbortController()

    await chat({ messages: [{ role: 'user', content: 'Hi' }], signal: abort.signal, onToken: () => abort.abort() })
    expect(cancelledStreams).toEqual(['chat-1'])

    // The request is over: its signal stops nothing any more.
    const later = new AbortController()
    await chat({ messages: [{ role: 'user', content: 'Hi' }], requestId: 'chat-2', signal: later.signal })
    later.abort()
    expect(cancelledStreams).toEqual(['chat-1'])
  })
})

// The caller counts the price of a request only once it went.
describe('the send of a chat request', () => {
  it('tells the caller that the request went, and never for one that failed before it went', async () => {
    let sends = 0
    const chat = (input: Record<string, unknown>) => sbp('dez.provider/streamChat', {
      providerId: 'local',
      modelId: 'served-model',
      messages: [{ role: 'user', content: 'Hi' }],
      onToken: () => {},
      onSent: () => { sends++ },
      ...input,
    }) as Promise<unknown>

    // The key store cannot be read, and OpenRouter needs a key.
    await expect(chat({ providerId: 'openrouter' })).rejects.toThrow('Dez could not read the API key of OpenRouter.')
    await expect(chat({ messages: [{ role: 'user', content: [{ type: 'image', path: `${APP_DIR}/assets/images/gone.png` }] }] })).rejects.toBeInstanceOf(InputImageError)
    await expect(chat({ signal: AbortSignal.abort() })).rejects.toThrow('This operation was aborted')
    expect([sends, streamRequests]).toStrictEqual([0, []])

    await chat({})
    expect([sends, streamRequests.length]).toStrictEqual([1, 1])
  })
})

describe('the price of a chat request', () => {
  const chat = () => sbp('dez.provider/streamChat', {
    providerId: 'counted',
    modelId: 'm',
    messages: [{ role: 'user', content: 'Hi' }],
    requestId: 'chat-1',
    onToken: () => {},
  })

  beforeEach(() => {
    sbp('dez.model/customProviders/save', { id: 'counted', name: 'Counted', baseUrl: USAGE_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey' })
    sbp('dez.model/modelCache/applyProviderResult', 'counted', {
      ok: true,
      models: [{ id: 'm', name: 'M', provider: 'counted', price: { unit: 'token', input: 2, output: 10 } }],
    })
  })

  it('gives the provider\'s own price, with the counts', async () => {
    usageChunk = { choices: [], usage: { prompt_tokens: 11, completion_tokens: 5 }, cost: { usd: 0.0003, diem: 0.0001 } }

    expect(await chat()).toStrictEqual({
      requestId: 'chat-1',
      usage: { inputTokens: 11, outputTokens: 5, providerCost: 0.0004 },
      cost: 0.0004,
    })
  })

  it('prices the counts at the list price of the model when the provider tells no price, and else gives none', async () => {
    usageChunk = { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500 } }

    expect(await chat()).toMatchObject({ cost: 0.007 })
    sbp('dez.model/modelCache/applyProviderResult', 'counted', { ok: true, models: [{ id: 'm', name: 'M', provider: 'counted' }] })
    expect(await chat()).not.toHaveProperty('cost')
  })
})

describe('the price request of a chat model', () => {
  const PRICE_URL = 'http://localhost:6262/api/pricing/model'
  const modelPrice = (modelId: string) => sbp('dez.provider/modelPrice', 'priced', modelId) as Promise<unknown>

  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'priced',
      name: 'Priced',
      baseUrl: 'http://localhost:6262/v1',
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      modelPriceRequest: { url: PRICE_URL, query: 'model', prices: { input: 'data.in', output: 'data.out', perTokens: 1_000_000 }, contextWindow: { paths: ['data.window'] } },
    })
  })

  it('gives the price and the window of the answer, from a request with no key', async () => {
    httpAnswers.set(`${PRICE_URL}?model=m`, { status: 200, json: { data: { in: 2, out: 10, window: 200_000 } } })

    expect(await modelPrice('m')).toStrictEqual({ price: { unit: 'token', input: 2, output: 10 }, contextWindow: 200_000 })
    expect(httpRequests).toStrictEqual([expect.objectContaining({ method: 'GET', url: `${PRICE_URL}?model=m`, headers: { Accept: 'application/json' } })])
  })

  it('gives nothing for a model that the provider has no price of, and rejects when the request fails', async () => {
    httpAnswers.set(`${PRICE_URL}?model=unpriced`, { status: 404, json: { success: false, error: { code: 'no_valid_pricing' } } })
    httpAnswers.set(`${PRICE_URL}?model=busy`, { status: 503, json: { error: 'Busy' } })

    expect(await modelPrice('unpriced')).toStrictEqual({})
    await expect(modelPrice('busy')).rejects.toThrow(ExplainedError)
  })

  it('is null for a provider with no price request', async () => {
    sbp('dez.model/customProviders/save', { id: 'unpriced', name: 'Unpriced', baseUrl: 'http://localhost:6262/v1', apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey' })

    expect(await sbp('dez.provider/modelPrice', 'unpriced', 'm')).toBeNull()
    expect(httpRequests).toStrictEqual([])
  })
})

describe('the doc facts of a media model', () => {
  const PAGES = 'https://docs.apimart.ai/en/api-reference/videos'
  const H3_PAGES = ['generation', 'max', 'context-ir', 'regeneration'].map((name) => `${PAGES}/minimax-h3/${name}.md`)
  const H3_IMAGE_PAGE = 'https://docs.apimart.ai/en/api-reference/images/minimax-h3-image/generation.md'
  // The index cache lives as long as the module, so each test has an index
  // URL of its own.
  let indexUrl = ''
  let tests = 0
  const modelDocs = (modelId: string, providerId = 'docs') => sbp('dez.provider/modelDocs', providerId, modelId) as Promise<ModelDocs | null>
  const answerText = (url: string, text: string, status = 200) => streamAnswers.set(url, () => ({ status, text }))
  const requestedUrls = () => streamRequests.map((request) => request.url)

  beforeEach(() => {
    tests += 1
    indexUrl = `https://docs.apimart.ai/_llms/en/api-manual-${tests}.txt`
    sbp('dez.model/customProviders/save', {
      id: 'docs', name: 'Docs', baseUrl: MEDIA_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey',
      headers: { 'X-Team': 'team-secret' },
      mediaApi: { format: 'apimart', docsIndexUrl: indexUrl },
    })
    sbp('dez.model/modelCache/applyProviderResult', 'docs', {
      ok: true,
      models: [
        { id: 'magi-2', name: 'MAGI-2', provider: 'docs', outputs: ['video'], request: 'video' },
        { id: 'MiniMax-H3', name: 'MiniMax-H3', provider: 'docs', outputs: ['video'], request: 'video' },
        { id: 'mirror-video', name: 'Mirror', provider: 'docs', outputs: ['video'], request: 'video' },
        { id: 'gpt-image-2', name: 'GPT Image 2', provider: 'docs', outputs: ['image'], request: 'image' },
        { id: 'magi-voice', name: 'Voice', provider: 'docs', outputs: ['audio'], request: 'tts' },
        { id: 'magi-chat', name: 'Chat', provider: 'docs' },
      ],
    })
    answerText(indexUrl, docsIndex)
  })

  it('reads the facts of the page of a model, with requests that hold no key and no header of the provider', async () => {
    answerText(`${PAGES}/magi-2/generation.md`, magi2Page)

    const docs = await modelDocs('magi-2')

    expect(docs?.fields).toContainEqual(expect.objectContaining({ name: 'duration', range: { min: 4, max: 30 } }))
    expect(docs?.maxPromptLength).toBe(15000)
    expect(streamRequests).toStrictEqual([indexUrl, `${PAGES}/magi-2/generation.md`].map((url) => (
      { method: 'GET', url, headers: { Accept: 'text/markdown, text/plain' }, timeoutMs: expect.any(Number) }
    )))
  })

  it('fetches no page on another host than the index', async () => {
    // The index links the page of `mirror-video` on mirror.example.net.
    expect(await modelDocs('mirror-video')).toBeNull()
    expect(requestedUrls()).toStrictEqual([indexUrl])
  })

  it('skips a page that is not there and a page of another model, and reads at most four pages', async () => {
    answerText(H3_PAGES[0], 'Not found', 404)
    answerText(H3_PAGES[1], minimaxH3MaxPage)
    answerText(H3_PAGES[2], minimaxH3Page)

    expect((await modelDocs('MiniMax-H3'))?.maxPromptLength).toBe(7000)
    expect(requestedUrls()).toStrictEqual([indexUrl, ...H3_PAGES.slice(0, 3)])
    expect(cancelledStreams).toStrictEqual([streamRequestIds[1]])

    // No page of the four names the model: the fifth is not fetched.
    streamRequests = []
    answerText(H3_PAGES[2], minimaxH3MaxPage)
    answerText(H3_PAGES[3], minimaxH3MaxPage)
    answerText(H3_IMAGE_PAGE, minimaxH3Page)
    expect(await modelDocs('MiniMax-H3')).toBeNull()
    expect(requestedUrls()).toStrictEqual(H3_PAGES)
  })

  it('fetches the index once for the models that ask at the same time', async () => {
    answerText(`${PAGES}/magi-2/generation.md`, magi2Page)

    await Promise.all([modelDocs('magi-2'), modelDocs('mirror-video')])
    await modelDocs('MiniMax-H3')

    expect(requestedUrls().filter((url) => url === indexUrl)).toHaveLength(1)
  })

  it('is null, with no request, for a model of no image or video kind, and for a provider with no docs index', async () => {
    sbp('dez.model/customProviders/save', { id: 'undocumented', name: 'Undocumented', baseUrl: MEDIA_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey', mediaApi: { format: 'apimart' } })
    sbp('dez.model/modelCache/applyProviderResult', 'undocumented', { ok: true, models: [{ id: 'magi-2', name: 'MAGI-2', provider: 'undocumented', outputs: ['video'], request: 'video' }] })

    expect(await modelDocs('magi-voice')).toBeNull()
    expect(await modelDocs('magi-chat')).toBeNull()
    expect(await modelDocs('not-cached')).toBeNull()
    expect(await modelDocs('magi-2', 'undocumented')).toBeNull()
    expect(streamRequests).toStrictEqual([])
  })

  // The errors of the docs go only to the log (`loadDocs`): they tell the
  // status or the failure and the URL, not the texts of other requests (a
  // 403 of a doc text is no expired file link, and its URL is no base URL).
  it('rejects, with the status and the URL, when the index cannot be fetched, and fetches it again on the next call', async () => {
    answerText(indexUrl, 'Forbidden', 403)
    await expect(modelDocs('magi-2')).rejects.toThrow(`The docs of Docs answered HTTP 403 for ${indexUrl}.`)
    expect(cancelledStreams).toStrictEqual([streamRequestIds[0]])

    answerText(indexUrl, docsIndex)
    answerText(`${PAGES}/magi-2/generation.md`, magi2Page)
    expect(await modelDocs('magi-2')).not.toBeNull()
    expect(requestedUrls().filter((url) => url === indexUrl)).toHaveLength(2)
  })

  it('rejects, with the URL and the native text, when the docs give no answer', async () => {
    const closedIndexUrl = `${CLOSED_BASE_URL}/api-manual-${tests}.txt`
    sbp('dez.model/customProviders/save', { id: 'closed', name: 'Closed', baseUrl: MEDIA_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey', mediaApi: { format: 'apimart', docsIndexUrl: closedIndexUrl } })
    sbp('dez.model/modelCache/applyProviderResult', 'closed', { ok: true, models: [{ id: 'magi-2', name: 'MAGI-2', provider: 'closed', outputs: ['video'], request: 'video' }] })

    await expect(modelDocs('magi-2', 'closed')).rejects.toThrow(`The docs of Closed gave no complete answer for ${closedIndexUrl}: error sending request for url (${closedIndexUrl})`)
  })

  it('rejects a page over the size cap, with its URL, and stops its stream', async () => {
    answerText(`${PAGES}/magi-2/generation.md`, `${magi2Page}${' '.repeat(1024 * 1024)}`)

    await expect(modelDocs('magi-2')).rejects.toThrow(`The docs of Docs sent more than 1.0 MB for ${PAGES}/magi-2/generation.md`)
    expect(cancelledStreams).toStrictEqual([streamRequestIds[1]])
  })
})

// The popup's rows and the chat request read one rule (modelToggles.ts) with
// the model of the model cache, so they agree for every model.
describe('the toggles of the request model', () => {
  const GATED_URL = 'http://localhost:4040/v1'
  const search = { key: 'search', label: 'Search', type: 'boolean', default: true, bodyPath: 'extra.search', modelSupport: { path: 'caps.search' } }
  const every = { name: 'Gated', thinking: true, tools: true, settings: [search] }
  const none = { name: 'Gated', thinking: false, tools: false, settings: [] }
  const descriptor = (modelId: string) => sbp('dez.provider/settingsDescriptor', 'gated', modelId) as ProviderSettingsDescriptor | null

  async function sentBody(modelId: string, providerSettings: Record<string, boolean> = {}): Promise<Record<string, unknown>> {
    streamRequests = []
    await sbp('dez.provider/streamChat', { providerId: 'gated', modelId, messages: [{ role: 'user', content: 'Hi' }], providerSettings, onToken: () => {} })
    return jsonBody(streamRequests[0])
  }

  // The model check puts the facts of the server's list into the cache.
  async function checkModels() {
    sbp('dez.model/modelCache/applyProviderResult', 'gated', await sbp('dez.provider/listModelsResult', 'gated'))
  }

  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'gated',
      name: 'Gated',
      baseUrl: GATED_URL,
      apiFormat: 'openai',
      models: [{ id: 'speech', request: 'tts' }],
      fetchModels: true,
      modelToolCalling: { path: 'caps.tools' },
      modelThinking: { path: 'caps.thinks' },
      auth: 'apiKey',
      settings: [search],
      thinking: { enabledBody: { reasoning: { enabled: true } }, disabledBody: { reasoning: { enabled: false } } },
    })
    httpAnswers.set(`${GATED_URL}/models`, {
      status: 200,
      json: {
        data: [
          { id: 'full', caps: { tools: true, thinks: true, search: true } },
          { id: 'bare', caps: { tools: false, thinks: false, search: false } },
          { id: 'untold' },
        ],
      },
    })
  })

  it('shows every toggle for a model that the cache does not have, and sends their fields', async () => {
    expect(descriptor('bare')).toStrictEqual(every)
    expect(await sentBody('bare')).toMatchObject({ model: 'bare', extra: { search: true }, reasoning: { enabled: true } })
    expect(await sentBody('bare', { search: false, thinking: false })).toMatchObject({ extra: { search: false }, reasoning: { enabled: false } })
  })

  it('shows and sends only what the cached model can use', async () => {
    await checkModels()

    // `bare` takes chat requests but none of the toggles; `speech` takes no
    // chat request.
    expect(['full', 'untold', 'bare', 'speech', 'not-listed'].map(descriptor)).toStrictEqual([every, every, none, none, every])
    expect(await sentBody('full')).toMatchObject({ extra: { search: true }, reasoning: { enabled: true } })
    // Neither the on nor the off value goes, whatever the stored toggles say.
    const storedValues: Array<Record<string, boolean>> = [{}, { search: true, thinking: true }, { search: false, thinking: false }]
    for (const stored of storedValues) {
      expect(await sentBody('bare', stored)).toStrictEqual({ model: 'bare', messages: [{ role: 'user', content: 'Hi' }], stream: true })
    }
  })

  it('gives null for a provider that does not exist', () => {
    expect(sbp('dez.provider/settingsDescriptor', 'no-such-provider', 'm')).toBeNull()
  })
})

describe('images in chat streams', () => {
  function streamImage(path: string) {
    return sbp('dez.provider/streamChat', {
      providerId: 'local',
      modelId: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Which color?' }, { type: 'image', path }] }],
      onToken: () => {},
    })
  }

  it.each(['assets/images', 'assets/generated/images'])('sends the bytes of a stored image in %s as base64, read through the app folder', async (folder) => {
    await streamImage(`${APP_DIR}/${folder}/red.png`)

    expect(imageReads).toEqual([`${folder}/red.png`])
    expect(streamRequests).toHaveLength(1)
    expect(JSON.parse(streamRequests[0].body as string).messages[0].content[1]).toEqual({
      type: 'image_url',
      image_url: { url: dataUrl('image/png', STORED_IMAGE) },
    })
  })

  it('fails before the request when the image file is missing, and tells how to fix the message', async () => {
    await expect(streamImage(`${APP_DIR}/assets/images/gone.png`)).rejects.toThrow(MISSING_IMAGE('gone.png'))

    expect(imageReads).toEqual(['assets/images/gone.png'])
    expect(streamRequests).toEqual([])
  })

  it('reads no file for an image of another Dez folder', async () => {
    await expect(streamImage('/home/other/.config/dez/assets/images/red.png')).rejects.toThrow(MISSING_IMAGE('red.png'))

    expect(imageReads).toEqual([])
    expect(streamRequests).toEqual([])
  })

  it('sends the bytes of a linked image, read where it is, with the type of its bytes, else of its extension', async () => {
    linkedImages = {
      '/home/u/Pictures/Fox (1).JPG': new File([STORED_IMAGE], 'Fox (1).JPG', { type: 'image/png' }),
      '/home/u/Pictures/b.WEBP': new File([STORED_IMAGE], 'b.WEBP', { type: '' }),
    }

    await streamImage('/home/u/Pictures/Fox (1).JPG')
    await streamImage('/home/u/Pictures/b.WEBP')

    expect(imageReads).toStrictEqual(['/home/u/Pictures/Fox (1).JPG', '/home/u/Pictures/b.WEBP'])
    expect(streamRequests.map((request) => JSON.parse(request.body as string).messages[0].content[1].image_url.url)).toStrictEqual([
      dataUrl('image/png', STORED_IMAGE),
      dataUrl('image/webp', STORED_IMAGE),
    ])
  })

  it('fails before the request when a linked image is gone, and tells how to fix the message', async () => {
    await expect(streamImage('/home/u/Pictures/gone.png')).rejects.toThrow(
      'The image file gone.png is gone or moved, or Dez cannot read it. Drop the image again, or remove its reference from the message.',
    )

    expect(imageReads).toStrictEqual(['/home/u/Pictures/gone.png'])
    expect(streamRequests).toEqual([])
  })

  // No provider is known to take SVG image parts.
  it('sends a stored SVG as a PNG drawing of the whole image, at its own size', async () => {
    storedImageSize = { width: 300, height: 150 }

    await streamImage(`${APP_DIR}/assets/generated/images/logo.svg`)

    expect(drawings).toStrictEqual([[{ crop: { x: 0, y: 0, width: 300, height: 150 }, width: 300, height: 150, mediaType: 'image/png' }, 'image/png']])
    expect(JSON.parse(streamRequests[0].body as string).messages[0].content[1]).toStrictEqual({
      type: 'image_url',
      image_url: { url: dataUrl('image/png', DRAWN_IMAGE) },
    })
  })

  // The fixed size of a chat image: the bytes of a request stay small, and
  // a provider resizes no image by a rule that Dez does not know.
  it('sends an image with a side over 1,568 px as a JPEG copy on white within that side', async () => {
    storedImageSize = { width: 3136, height: 1568 }

    await streamImage(`${APP_DIR}/assets/images/red.png`)

    expect(drawings).toStrictEqual([[
      { crop: { x: 0, y: 0, width: 3136, height: 1568 }, width: 1568, height: 784, background: '#ffffff', mediaType: 'image/jpeg' },
      'image/png',
    ]])
    expect(JSON.parse(streamRequests[0].body as string).messages[0].content[1]).toStrictEqual({
      type: 'image_url',
      image_url: { url: dataUrl('image/jpeg', DRAWN_IMAGE) },
    })
  })

  // The copy is kept by the bytes of the file, so a later request sends
  // the same bytes with no new draw.
  it('draws the copy of a file one time, also when another path holds the same bytes, and reads the file for each request', async () => {
    storedImageSize = { width: 3000, height: 2000 }
    const paths = [`${APP_DIR}/assets/images/red.png`, `${APP_DIR}/assets/images/red.png`, `${APP_DIR}/assets/generated/images/red.png`]

    for (const path of paths) await streamImage(path)

    expect(imageReads).toStrictEqual(['assets/images/red.png', 'assets/images/red.png', 'assets/generated/images/red.png'])
    expect(drawings).toHaveLength(1)
    expect(streamRequests.map((request) => JSON.parse(request.body as string).messages[0].content[1].image_url.url)).toStrictEqual(paths.map(() => dataUrl('image/jpeg', DRAWN_IMAGE)))
  })

  it('decodes a file that goes as it is one time', async () => {
    await streamImage(`${APP_DIR}/assets/images/red.png`)
    await streamImage(`${APP_DIR}/assets/images/red.png`)

    expect(drawings).toStrictEqual([[null, 'image/png']])
    expect(streamRequests).toHaveLength(2)
  })

  it('draws the two references of one image in a message one time', async () => {
    storedImageSize = { width: 3000, height: 2000 }
    const path = `${APP_DIR}/assets/images/red.png`

    await sbp('dez.provider/streamChat', {
      providerId: 'local',
      modelId: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'This' }, { type: 'image', path }, { type: 'text', text: 'and this' }, { type: 'image', path }] }],
      onToken: () => {},
    })

    expect(drawings).toHaveLength(1)
    const parts = JSON.parse(streamRequests[0].body as string).messages[0].content
    expect([parts[1], parts[3]]).toStrictEqual(Array(2).fill({ type: 'image_url', image_url: { url: dataUrl('image/jpeg', DRAWN_IMAGE) } }))
  })

  it('draws a new copy when the file at a path holds other bytes', async () => {
    storedImageSize = { width: 3000, height: 2000 }
    const path = '/home/u/Pictures/plan.png'
    linkedImages = { [path]: new File([STORED_IMAGE], 'plan.png', { type: 'image/png' }) }
    await streamImage(path)

    linkedImages = { [path]: new File([Uint8Array.from([137, 80, 78, 71, 1])], 'plan.png', { type: 'image/png' }) }
    await streamImage(path)

    expect(drawings).toHaveLength(2)
  })

  // The provider's answer then tells the user what is wrong with the file.
  it('sends an image that the webview cannot decode as its file, and keeps nothing of it', async () => {
    const path = `${APP_DIR}/assets/images/red.png`
    storedImageSize = null
    await streamImage(path)

    expect(JSON.parse(streamRequests[0].body as string).messages[0].content[1]).toStrictEqual({
      type: 'image_url',
      image_url: { url: dataUrl('image/png', STORED_IMAGE) },
    })
    expect(consoleError).toHaveBeenCalledWith('Failed to decode an image of a chat request, which goes as it is:', new Error('unknown image format'))

    // The next request decodes the file again.
    storedImageSize = { width: 3000, height: 2000 }
    await streamImage(path)

    expect(JSON.parse(streamRequests[1].body as string).messages[0].content[1].image_url.url).toBe(dataUrl('image/jpeg', DRAWN_IMAGE))
  })

  // WebKit draws no copy of an SVG with HTML in it, and the SVG itself
  // cannot go.
  it('fails before the request for an SVG that the webview cannot draw, and tells how to fix the message', async () => {
    storedImageSize = null

    await expect(streamImage(`${APP_DIR}/assets/generated/images/logo.svg`)).rejects.toThrow(`${SVG_NOT_DRAWN('logo.svg')}\n\nDetails: unknown image format`)

    expect(streamRequests).toEqual([])
    expect(consoleError).toHaveBeenCalledWith(`Failed to draw a PNG copy of the SVG image ${APP_DIR}/assets/generated/images/logo.svg:`, new Error('unknown image format'))
  })

  // The prompt cache needs the same bytes of a message in every later
  // request.
  it('sends the image of a user message in every later request as the same bytes, and an image one time in a request', async () => {
    const model = { providerId: 'local', modelId: 'm' }
    const path = `${APP_DIR}/assets/images/red.png`
    const turn1: Section[] = [{ id: 'u1', role: 'user', content: [{ kind: 'text', text: `Which color? ![id=a](${path})` }] }]
    const turn2: Section[] = [
      ...turn1,
      { id: 'a1', role: 'agent', model, content: [{ kind: 'text', text: `Red, as here: ![id=b](${path})` }] },
      { id: 'u2', role: 'user', content: [{ kind: 'text', text: `![id=c](${path}) And this one?` }] },
    ]
    const turn3: Section[] = [
      ...turn2,
      { id: 'a2', role: 'agent', model, content: [{ kind: 'text', text: 'Red too.' }] },
      { id: 'u3', role: 'user', content: [{ kind: 'text', text: 'Sure?' }] },
    ]
    for (const sections of [turn1, turn2, turn3]) {
      const { messages } = sectionsToStreamMessages(sections, model, { sendImages: true, sendTools: true })
      await sbp('dez.provider/streamChat', { providerId: 'local', modelId: 'm', messages, onToken: () => {} })
    }
    const [first, second, third] = streamRequests.map((request) => jsonBody(request).messages as unknown[])
    const imagePart = { type: 'image_url', image_url: { url: dataUrl('image/png', STORED_IMAGE) } }

    expect(first).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Which color? ![id=a](image)' }, imagePart] }])
    expect(second).toEqual([
      ...first,
      { role: 'assistant', content: 'Red, as here: ![id=b](image)' },
      { role: 'user', content: '![id=c](image) And this one?' },
    ])
    expect(third).toEqual([...second, { role: 'assistant', content: 'Red too.' }, { role: 'user', content: 'Sure?' }])
    // Providers reuse their prompt cache only for a prefix of the same
    // bytes.
    expect(JSON.stringify(third.slice(0, 3))).toBe(JSON.stringify(second))
    // Each request reads the file, and only the first one decodes it.
    expect(imageReads).toEqual(['assets/images/red.png', 'assets/images/red.png', 'assets/images/red.png'])
    expect(drawings).toHaveLength(1)
  })
})

describe('dez.provider/chatImageSizes', () => {
  const RED = `${APP_DIR}/assets/images/red.png`
  const LOGO = `${APP_DIR}/assets/generated/images/logo.svg`
  const sizes = async (paths: string[]) => Object.fromEntries(await sbp('dez.provider/chatImageSizes', paths) as Map<string, number>)

  it('gives the byte count that a chat request sends for each image: of its file, or of its copy', async () => {
    expect(await sizes([RED, LOGO, RED])).toStrictEqual({ [RED]: STORED_IMAGE.length, [LOGO]: DRAWN_IMAGE.length })
    expect(imageReads.sort()).toStrictEqual(['assets/generated/images/logo.svg', 'assets/images/red.png'])
  })

  it('reads no file for an image that a request sent', async () => {
    storedImageSize = { width: 3000, height: 2000 }
    await sbp('dez.provider/streamChat', {
      providerId: 'local',
      modelId: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Which color?' }, { type: 'image', path: RED }] }],
      onToken: () => {},
    })
    imageReads = []

    expect(await sizes([RED])).toStrictEqual({ [RED]: DRAWN_IMAGE.length })
    expect(imageReads).toStrictEqual([])
  })

  it('gives no entry for an image that Dez cannot read or cannot draw, and still gives the other ones', async () => {
    const gone = `${APP_DIR}/assets/images/gone.png`
    expect(await sizes([gone, RED])).toStrictEqual({ [RED]: STORED_IMAGE.length })

    storedImageSize = null
    expect(await sizes([LOGO])).toStrictEqual({})
    expect(consoleError).toHaveBeenCalledWith(`Failed to read the image ${gone}:`, expect.stringContaining('No such file'))
    expect(consoleError).toHaveBeenCalledWith(`Failed to draw a PNG copy of the SVG image ${LOGO}:`, new Error('unknown image format'))
  })
})

describe('pictures that a tool showed, in chat streams', () => {
  const label = 'asset_view: the wave of the audio clip @b.'
  // A later request of a reply whose `asset_view` call showed the picture
  // with the copy `file`.
  const stream = (file: string) => sbp('dez.provider/streamChat', {
    providerId: 'local',
    modelId: 'm',
    messages: [
      { role: 'user', content: 'Check @b.' },
      { role: 'agent', content: '', toolCalls: [{ id: 'call_1', name: 'asset_view', arguments: { assets: '@b' } }] },
      { role: 'tool', results: [{ callId: 'call_1', content: '@b | audio | WAV', isError: false }] },
      { role: 'user', content: [{ type: 'text', text: label }, { type: 'picture', picture: { file, label, width: 800, height: 200, bytes: SHOWN_PICTURE.length } }] },
    ],
    onToken: () => {},
  })
  const pictureMessage = () => (jsonBody(streamRequests[0]).messages as unknown[]).at(-1)

  it('sends the bytes of the saved copy as base64, read from the views folder, with the type of its extension', async () => {
    await stream('wave.jpg')

    expect(imageReads).toStrictEqual(['assets/generated/views/wave.jpg'])
    expect(pictureMessage()).toStrictEqual({
      role: 'user',
      content: [{ type: 'text', text: label }, { type: 'image_url', image_url: { url: dataUrl('image/jpeg', SHOWN_PICTURE) } }],
    })
  })

  // The user can delete the file by hand, and the reply must go on.
  it('sends a note in place of a picture whose copy is gone, and the request still goes', async () => {
    await stream('gone.jpg')

    expect(streamRequests).toHaveLength(1)
    expect(pictureMessage()).toStrictEqual({ role: 'user', content: [{ type: 'text', text: label }, { type: 'text', text: SHOWN_PICTURE_GONE_NOTE }] })
    expect(consoleError).toHaveBeenCalledWith('Failed to read the copy gone.jpg of a picture that a tool showed:', expect.stringContaining('No such file'))
  })

  it('reads no file for a copy of a type that Dez does not send', async () => {
    await stream('wave.txt')

    expect(imageReads).toStrictEqual([])
    expect(pictureMessage()).toStrictEqual({ role: 'user', content: [{ type: 'text', text: label }, { type: 'text', text: SHOWN_PICTURE_GONE_NOTE }] })
  })
})

describe('chat streams with image paths', () => {
  const path = `${APP_DIR}/assets/images/red.png`
  // Every form of an image path in a conversation: valid references, broken
  // ones, a bare path, a path in metadata, in a prompt body, in agent text,
  // in a tool call's arguments and result, and in thinking that would go
  // back.
  const toolCall = toolBlockText({
    id: 'call_1',
    name: 'model_list',
    status: 'success',
    arguments: { filter: `![id=a](${path})` },
    result: `Found ${path}.`,
  })
  const sections = (model: ModelRef): Section[] => [
    { id: 'u1', role: 'user', content: [{ kind: 'text', text: `Look: ![id=a](${path}) Why?` }] },
    {
      id: 'a1',
      role: 'agent',
      model,
      content: [{ kind: 'text', text: `This: ![id=a](${path})\n${toolCall}\nDone.` }],
      thinking: { text: `The user sent ${path}.`, replay: { kind: 'field', field: 'reasoning_content' } },
    },
    {
      id: 'u2',
      role: 'user',
      content: [
        { kind: 'text', text: [`![id=b](${path})`, `![id=a](${path}`, `[id=b](${path})`, `see ${path} now`, `![id=b|desc=a /home/bob/.config/dez/assets/images/b.png](${path})`, ''].join('\n') },
        { kind: 'prompt', id: 'p1', promptId: null, name: 'Ask', body: `Prompt: ![id=a](${path})`, expanded: false },
        { kind: 'text', text: '' },
      ],
    },
  ]

  it.each([
    ['openai', true, true],
    ['openai', false, false],
    ['anthropic', true, false],
    ['anthropic', false, true],
  ] as const)('sends no path in the %s format (images sent: %s, tools sent: %s), and sends the ids', async (apiFormat, sendImages, sendTools) => {
    // `anthropic` is the id of a built-in provider.
    const providerId = `local-${apiFormat}`
    sbp('dez.model/customProviders/save', {
      id: providerId,
      name: apiFormat,
      baseUrl: `http://localhost:6060/${apiFormat}`,
      apiFormat,
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      thinking: {},
    })
    const model = { providerId, modelId: 'm' }
    const { messages } = sectionsToStreamMessages(sections(model), model, { sendImages, sendTools })

    await sbp('dez.provider/streamChat', { providerId, modelId: 'm', messages, onToken: () => {} })

    const body = streamRequests[0].body as string
    expect(body).not.toContain('assets/images')
    expect(body).not.toContain('/home/u')
    expect(body).toContain('id=a')
    expect(body).toContain('id=b')
    expect(body).toContain('model_list')
    expect(body.includes(Buffer.from(STORED_IMAGE).toString('base64'))).toBe(sendImages)
  })
})

describe('images of a chat reply', () => {
  // A RIFF file that is not an image.
  const WAV = new TextEncoder().encode('RIFF\x0c\x00\x00\x00WAVEfmt ')

  // A provider whose chat models can make images, with a header that only
  // its own server may get.
  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'painter',
      name: 'Painter',
      baseUrl: PAINTER_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      headers: { 'X-Team': 'blue' },
      imageOutputBody: { modalities: ['image', 'text'] },
    })
  })

  // The answer text and the images, in the order that the callbacks got
  // them. `onImage` ends a macrotask later, as the save of a file does: a
  // stream that did not wait for it would give all its later text first.
  // The timer has no duration, so the test does not depend on speed.
  async function streamPainter(imageUrls: string[]): Promise<unknown[]> {
    painterImageUrls = imageUrls
    const calls: unknown[] = []
    await sbp('dez.provider/streamChat', {
      providerId: 'painter',
      modelId: 'm',
      messages: [{ role: 'user', content: 'Two cats' }],
      imageOutput: true,
      onToken: (token: string) => { calls.push(token) },
      onImage: async (image: GeneratedMedia) => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        calls.push(image)
      },
    })
    return calls
  }

  it('gives each image as bytes with the type of its bytes, in stream order with the text', async () => {
    const calls = await streamPainter([dataUrl('image/webp', STORED_IMAGE), HOSTED_IMAGE_URL])

    expect(calls).toStrictEqual([
      'Two cats.',
      { bytes: STORED_IMAGE, mediaType: 'image/png' },
      { bytes: JPEG_IMAGE, mediaType: 'image/jpeg' },
      'Done.',
    ])
  })

  it('fetches an image URL once, with no header of the provider', async () => {
    await streamPainter([HOSTED_IMAGE_URL])

    expect(streamRequests).toHaveLength(2)
    expect(streamRequests[0].headers).toMatchObject({ 'X-Team': 'blue' })
    expect(streamRequests[1]).toStrictEqual({ method: 'GET', url: HOSTED_IMAGE_URL })
  })

  it.each([
    ['bytes that are not an image', dataUrl('image/png', WAV), 'not a PNG, JPEG, GIF, WebP, or SVG image'],
    ['a data URL whose data is not base64', 'data:image/png;base64,***', 'not base64 text'],
    ['a data URL with no base64 mark', 'data:image/svg+xml,<svg/>', 'neither a base64 data URL nor an http(s) URL'],
    ['a URL of another scheme', 'file:///etc/passwd', 'neither a base64 data URL nor an http(s) URL'],
    ['a URL whose file is not an image', HOSTED_PAGE_URL, 'not a PNG, JPEG, GIF, WebP, or SVG image'],
    ['a URL that its server refuses', `${FAILING_BASE_URL}/cat.png`, 'The file that Painter made is not at its link any more: the link can have expired. Send the request again to make a new one.\n\nDetails: HTTP 404: Not found'],
  ])('fails the chat for %s', async (_name, url, message) => {
    await expect(streamPainter([url])).rejects.toThrow(message)
  })

  // The answer named the image, so its chat request went through, and the
  // provider took its money.
  it('has no known price for a request whose image URL its server refused, and 0 for a refused chat request', async () => {
    sbp('dez.model/customProviders/save', { id: 'broken', name: 'Broken server', baseUrl: FAILING_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey' })

    const imageRefused = await streamPainter([`${FAILING_BASE_URL}/cat.png`]).catch((error: unknown) => error)
    const chatRefused = await sbp('dez.provider/streamChat', { providerId: 'broken', modelId: 'm', messages: [{ role: 'user', content: 'Two cats' }], onToken: () => {} })
      .catch((error: unknown) => error)

    expect([failedChatRequestCost(imageRefused), failedChatRequestCost(chatRefused)]).toStrictEqual([null, 0])
  })
})

describe('the audio of a chat reply', () => {
  // Three 16-bit samples. Their base64 text, "AQACAAMA", comes in two
  // pieces that are no whole base64 groups: only the joined text decodes.
  const SAMPLES = Uint8Array.from([1, 0, 2, 0, 3, 0])
  const MP3 = Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0])
  const chunk = (delta: Record<string, unknown>, finishReason?: string) =>
    JSON.stringify({ choices: [{ delta, ...(finishReason && { finish_reason: finishReason }) }] })
  // The shape of a live GPT Audio Mini answer on OpenRouter (2026-11-14).
  const VOICE_ANSWER = [
    chunk({ content: '', audio: { transcript: 'Hello' } }),
    chunk({ audio: { transcript: ' there.' } }),
    chunk({ audio: { data: 'AQA' } }),
    chunk({ audio: { data: 'CAAMA' } }),
    chunk({ audio: { expires_at: 1763424000 } }, 'stop'),
    '[DONE]',
  ]

  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'singer',
      name: 'Singer',
      baseUrl: SINGER_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      audioOutputs: [
        { modelIdPrefix: 'voice', body: { modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'pcm16' } }, contentType: 'audio/pcm;rate=24000', pcmSampleBits: 16 },
        { modelIdPrefix: 'music', body: { modalities: ['text', 'audio'], audio: { format: 'mp3' } }, contentType: 'audio/mpeg' },
      ],
    })
  })

  // The answer text and the clips, in the order that the callbacks got them.
  async function streamSinger(modelId: string, audioOutput: boolean): Promise<unknown[]> {
    const calls: unknown[] = []
    await sbp('dez.provider/streamChat', {
      providerId: 'singer',
      modelId,
      messages: [{ role: 'user', content: 'Say hello' }],
      audioOutput,
      onToken: (token: string) => { calls.push(token) },
      onClip: (clip: GeneratedClip) => { calls.push(clip) },
    })
    return calls
  }

  it('gives the words as answer text, then the raw PCM of all pieces as a WAV temp copy, which lives as long as other temp copies', async () => {
    singerPayloads = VOICE_ANSWER
    const before = Date.now()

    const calls = await streamSinger('voice-mini', true)

    const path = savedFiles[0]?.path
    expect(path).toMatch(/^media\/[0-9a-f-]{36}\.wav$/)
    expect(savedFiles).toStrictEqual([{ path, bytes: wavFile(SAMPLES, { rate: 24000, channels: 1, sampleBits: 16 }), root: 'cache' }])
    expect(calls).toStrictEqual(['Hello', ' there.', { kind: 'audio', mediaType: 'audio/wav', src: `${CACHE_DIR}/${path}`, url: null, expires: expect.any(String), fetchUrl: null, fetchExpires: null, jobId: null }])
    const expires = Date.parse((calls[2] as GeneratedClip).expires)
    expect(expires).toBeGreaterThanOrEqual(before + MEDIA_TEMP_LIFETIME_MS)
    expect(expires).toBeLessThanOrEqual(Date.now() + MEDIA_TEMP_LIFETIME_MS)
    expect(jsonBody(streamRequests[0])).toMatchObject({ modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'pcm16' } })
  })

  it('keeps the bytes of an audio file type as they are', async () => {
    singerPayloads = [chunk({ content: '<instrumental>' }), chunk({ audio: { data: bytesToBase64(MP3) } }), chunk({}, 'stop'), '[DONE]']

    const calls = await streamSinger('music-clip', true)

    const path = savedFiles[0]?.path
    expect(path).toMatch(/^media\/[0-9a-f-]{36}\.mp3$/)
    expect(savedFiles).toStrictEqual([{ path, bytes: MP3, root: 'cache' }])
    expect(calls).toStrictEqual(['<instrumental>', expect.objectContaining({ mediaType: 'audio/mpeg', src: `${CACHE_DIR}/${path}` })])
  })

  it.each([
    ['a request that did not ask for audio', 'voice-mini', false, VOICE_ANSWER],
    ['a model that no audioOutputs entry names', 'other', true, VOICE_ANSWER],
    ['a stream that was cut off', 'voice-mini', true, VOICE_ANSWER.slice(0, 4)],
  ])('gives no clip and writes no file for %s', async (_name, modelId, audioOutput, payloads) => {
    singerPayloads = payloads

    expect(await streamSinger(modelId, audioOutput)).toStrictEqual(['Hello', ' there.'])
    expect(savedFiles).toStrictEqual([])
  })

  it('fails the chat for audio that is not base64 text', async () => {
    singerPayloads = [chunk({ audio: { data: '***' } }, 'stop'), '[DONE]']

    await expect(streamSinger('music-clip', true)).rejects.toThrow('Singer sent an answer that Dez cannot use.')
    expect(savedFiles).toStrictEqual([])
  })
})

describe('media requests', () => {
  // A media API in the Venice format, and chat fields (`requestBody`,
  // `providerSystemPrompt`, `settings`) that media requests must not take.
  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'media',
      name: 'Media server',
      baseUrl: MEDIA_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      headers: { 'X-Team': 'blue' },
      requestBody: { stream_options: { include_usage: true } },
      providerSystemPrompt: { bodyPath: 'venice_parameters.include_venice_system_prompt' },
      settings: [{ key: 'webSearch', label: 'Web search', type: 'boolean', default: true, bodyPath: 'venice_parameters.enable_web_search' }],
      mediaApi: { format: 'venice' },
    })
  })

  const generate = (input: Record<string, unknown>) =>
    sbp('dez.provider/generateMedia', { providerId: 'media', modelId: 'm', prompt: 'A red fox', ...input }) as Promise<ProviderGenerateMediaResult>

  it('makes an image through dez.http/stream with the request id and the config headers, and no chat fields', async () => {
    const result = await generate({ kind: 'image', requestId: 'reply-1' })

    expect(result).toStrictEqual({ media: [{ bytes: WEBP_IMAGE, mediaType: 'image/webp' }], clips: [] })
    expect(streamRequestIds).toEqual(['reply-1'])
    expect(streamRequests).toStrictEqual([{
      method: 'POST',
      url: `${MEDIA_BASE_URL}/image/generate`,
      headers: { 'Content-Type': 'application/json', 'X-Team': 'blue' },
      body: JSON.stringify({ model: 'm', prompt: 'A red fox', format: 'webp', hide_watermark: true, safe_mode: false }),
    }])
    expect(imageReads).toEqual([])
  })

  it('tells the caller when the request of an image goes', async () => {
    const steps: Array<[MediaProgress, number]> = []

    await generate({ kind: 'image', onProgress: (progress: MediaProgress) => steps.push([progress, streamRequests.length]) })

    expect(steps).toStrictEqual([[{ phase: 'sent', jobId: null }, 0]])
  })

  // The money limit of a tab checks there (stream.ts).
  it('calls the last check of the caller right before the request of an image goes, with no quote when Dez knows none', async () => {
    const checks: Array<[number | undefined, number]> = []

    await generate({ kind: 'image', beforeSend: (usd: number | undefined) => checks.push([usd, streamRequests.length]) })

    expect([checks, streamRequests.length]).toStrictEqual([[[undefined, 0]], 1])
  })

  describe('the cap of the requests of a provider at one time', () => {
    beforeEach(() => {
      sbp('dez.model/customProviders/save', {
        id: 'capped',
        name: 'Capped media server',
        baseUrl: MEDIA_BASE_URL,
        apiFormat: 'openai',
        models: [],
        fetchModels: true,
        auth: 'apiKey',
        mediaApi: { format: 'venice', maxRequestsAtOnce: 1 },
      })
    })

    // A turn of the capped provider that the test holds, as a request that
    // the provider still works on.
    const holdTurn = () => takeMediaTurn('capped', 1, undefined, () => { throw new Error('The test must get the free turn.') })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    it('waits for the end of the requests that run, before it reads the inputs, asks the last check of the caller, or sends', async () => {
      const steps: MediaProgress[] = []
      const checks: Array<number | undefined> = []
      const endHeld = await holdTurn()

      const request = generate({
        providerId: 'capped',
        kind: 'imageEdit',
        images: [`${APP_DIR}/assets/images/red.png`],
        beforeSend: (usd: number | undefined) => checks.push(usd),
        onProgress: (progress: MediaProgress) => steps.push(progress),
      })
      await settle()
      expect([steps, checks, imageReads, streamRequests]).toStrictEqual([[{ phase: 'waiting', jobId: null, limit: 1 }], [], [], []])

      endHeld()
      await request
      expect([steps.map(({ phase }) => phase), checks, imageReads, streamRequests.length]).toStrictEqual([['waiting', 'sent'], [undefined], ['assets/images/red.png'], 1])
      // The request gave its turn back at its end.
      ;(await holdTurn())()
    })

    it('rejects a request that stops while it waits, sends nothing, and keeps the place of the next request', async () => {
      const endHeld = await holdTurn()
      const stop = new AbortController()
      const stopped = generate({ providerId: 'capped', kind: 'image', signal: stop.signal })
      const next = generate({ providerId: 'capped', kind: 'image' })

      stop.abort(new DOMException('The reply stopped.', 'AbortError'))
      await expect(stopped).rejects.toThrow('The reply stopped.')
      expect(streamRequests).toStrictEqual([])

      endHeld()
      expect(await next).toStrictEqual({ media: [{ bytes: WEBP_IMAGE, mediaType: 'image/webp' }], clips: [] })
      expect(streamRequests.length).toBe(1)
    })
  })

  it('edits stored images of both folders, sent as data URLs, and returns the whole image of a binary answer', async () => {
    const result = await generate({ kind: 'imageEdit', images: [`${APP_DIR}/assets/generated/images/red.png`, `${APP_DIR}/assets/images/red.png`] })

    expect(result).toStrictEqual({ media: [{ bytes: STORED_IMAGE, mediaType: 'image/png' }], clips: [] })
    expect(imageReads).toEqual(['assets/generated/images/red.png', 'assets/images/red.png'])
    expect(streamRequests.map((request) => [request.url, jsonBody(request)])).toStrictEqual([
      [`${MEDIA_BASE_URL}/image/multi-edit`, { modelId: 'm', prompt: 'A red fox', images: [dataUrl('image/png', STORED_IMAGE), dataUrl('image/png', STORED_IMAGE)], safe_mode: false }],
    ])
  })

  it('sends nothing for a request that was stopped before it started', async () => {
    await expect(generate({ kind: 'image', signal: AbortSignal.abort() })).rejects.toThrow('This operation was aborted')

    expect(streamRequests).toEqual([])
  })

  // The submit refuses it first (thread.ts); the model is not in the model
  // cache, so the text names it by its id.
  it.each([
    ['imageEdit', 'm edits an image. Paste an image, or name one with @id.'],
    ['upscale', 'm changes an image. Paste an image, or name one with @id.'],
    ['imageToVideo', 'm makes a video from an image. Paste an image, or name one with @id.'],
  ] as const)('refuses a %s request with no image, before any request', async (kind, message) => {
    await expect(generate({ kind })).rejects.toStrictEqual(new ExplainedError(message))
    await expect(generate({ kind, images: [] })).rejects.toStrictEqual(new ExplainedError(message))

    expect(streamRequests).toEqual([])
    expect(downloadRequests).toEqual([])
  })

  // The image rules come from the model cache (an OpenRouter model whose
  // `input_references` start at 1, mediaFormats.ts).
  it.each([
    [1, [], 'Styles needs an input image. Paste an image, or name one with @id.'],
    [2, [`${APP_DIR}/assets/images/red.png`], 'Styles needs at least 2 images, and this message has 1. Paste more images, or name them with @id.'],
  ])('refuses an image request with fewer images than the %i that the model needs, before any request', async (minImages, images, message) => {
    sbp('dez.model/modelCache/applyProviderResult', 'media', {
      ok: true,
      models: [{ id: 'm', name: 'Styles', provider: 'media', request: 'image', images: { maxImages: 4, minImages } }],
    })

    await expect(generate({ kind: 'image', images })).rejects.toStrictEqual(new ExplainedError(message))
    expect([imageReads, streamRequests]).toStrictEqual([[], []])
  })

  // The answer would be billed, and Dez could not store it.
  it('refuses a request to a model that makes only a type that Dez does not store, before any request', async () => {
    sbp('dez.model/modelCache/applyProviderResult', 'media', {
      ok: true,
      models: [{ id: 'm', name: 'Scanner', provider: 'media', request: 'image', unstoredOutput: 'TIFF' }],
    })

    await expect(generate({ kind: 'image' })).rejects.toThrow('Scanner makes only TIFF images, and Dez cannot store TIFF images. Choose another image model.')
    expect(streamRequests).toEqual([])
  })

  it('reads no file of another Dez folder, and sends nothing', async () => {
    await expect(generate({ kind: 'imageEdit', images: ['/home/other/.config/dez/assets/images/red.png'] })).rejects.toThrow(MISSING_IMAGE('red.png'))

    expect(imageReads).toEqual([])
    expect(streamRequests).toEqual([])
  })

  // The file name of a linked image is private: a caller whose reader is
  // a model names the image by the id that it has for the path.
  it.each([
    ['a file that Dez cannot read', `${APP_DIR}/assets/images/gone.png`, 'unreadable'],
    ['an SVG that the webview cannot draw', `${APP_DIR}/assets/generated/images/logo.svg`, 'notDrawn'],
  ])('rejects with the path and the problem of %s, before any request', async (_name, path, problem) => {
    storedImageSize = null

    const error: unknown = await generate({ kind: 'imageEdit', images: [path] }).catch((error: unknown) => error)

    expect(error).toBeInstanceOf(InputImageError)
    expect(error).toMatchObject({ path, problem })
    expect(streamRequests).toEqual([])
  })

  // The model of a `model_invoke` call gave its inputs in `prompt`, and it
  // cannot paste an image or change a message.
  it('words an input that does not go for the model of a call, when the caller names that reader', async () => {
    const error = await generate({ kind: 'imageEdit', reader: 'model' }).catch((error: unknown) => error)

    expect((error as ExplainedError).explanation).toContain('`prompt`')
    expect((error as ExplainedError).explanation).not.toMatch(/\b(paste|message)\b/i)
  })

  it('names the provider of a refused request first, with the start of its answer in the details', async () => {
    sbp('dez.model/customProviders/save', {
      id: 'broken',
      name: 'Broken server',
      baseUrl: FAILING_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      mediaApi: { format: 'venice' },
    })

    await expect(generate({ providerId: 'broken', kind: 'image' })).rejects.toThrow(
      'Broken server has nothing for this request: the model can be gone, or it does not take this kind of request. Broken server tells its reason in the details below. Choose another model, or check the base URL of Broken server in Settings › Providers.\n\nDetails: HTTP 404: Not found',
    )
  })

  it('fails before any request for a provider with no media API', async () => {
    await expect(generate({ providerId: 'local', kind: 'image' })).rejects.toThrow('Local has no media API that Dez can use.')
    await expect(generate({ providerId: 'local', kind: 'tts' })).rejects.toThrow('Local has no media API that Dez can use.')

    expect([streamRequests, downloadRequests, httpRequests]).toStrictEqual([[], [], []])
  })

  describe('input images and the size rules of the request', () => {
    const path = `${APP_DIR}/assets/images/red.png`
    // The fields `fields` of the JSON body of each request.
    const bodyFields = (requests: NativeHttpRequest[], fields: string[]) => requests.map((request) => {
      const body = jsonBody(request)
      return fields.map((field) => body[field])
    })
    const editImages = () => bodyFields(streamRequests, ['images']).flat()
    const frames = () => bodyFields(downloadRequests, ['image_url', 'end_image_url'])

    // Puts the model `m` in the model cache as an image-to-video model
    // whose images have these size rules. The video request needs a
    // length.
    function useVideoModel(size?: Record<string, number>): void {
      sbp('dez.model/modelCache/applyProviderResult', 'media', {
        ok: true,
        models: [{
          id: 'm',
          name: 'M',
          provider: 'media',
          outputs: ['video'],
          request: 'imageToVideo',
          parameters: [{ name: 'duration', label: 'Length', options: ['5s'], default: '5s' }],
          images: { maxImages: 2, ...(size && { size }) },
        }],
      })
    }

    it('sends an edit image that is too small as a drawing with the least size of the edit request', async () => {
      storedImageSize = { width: 100, height: 50 }

      await generate({ kind: 'imageEdit', images: [path] })

      expect(drawings).toStrictEqual([[{ crop: { x: 0, y: 0, width: 100, height: 50 }, width: 512, height: 256 }, 'image/png']])
      expect(editImages()).toStrictEqual([[dataUrl('image/png', DRAWN_IMAGE)]])
    })

    it('sends an edit image that passes the rules as it is', async () => {
      await generate({ kind: 'imageEdit', images: [path] })

      expect(drawings).toStrictEqual([[null, 'image/png']])
      expect(editImages()).toStrictEqual([[dataUrl('image/png', STORED_IMAGE)]])
    })

    it('sends an image that the webview cannot decode as it is, and logs the cause', async () => {
      storedImageSize = null

      await generate({ kind: 'imageEdit', images: [path] })

      expect(editImages()).toStrictEqual([[dataUrl('image/png', STORED_IMAGE)]])
      expect(consoleError).toHaveBeenCalledWith('Failed to fit an image to the size rules of the request:', new Error('unknown image format'))
    })

    it('sends each frame of a video as a drawing that passes the size rules of the model', async () => {
      useVideoModel({ minShortSide: 300, minAspectRatio: 0.4, maxAspectRatio: 2.5 })
      storedImageSize = { width: 100, height: 1000 }

      await generate({ kind: 'imageToVideo', images: [path, path] })

      const drawing = { crop: { x: 0, y: 375, width: 100, height: 249 }, width: 300, height: 747 }
      expect(drawings).toStrictEqual([[drawing, 'image/png'], [drawing, 'image/png']])
      expect(frames()).toStrictEqual([[dataUrl('image/png', DRAWN_IMAGE), dataUrl('image/png', DRAWN_IMAGE)]])
    })

    it('sends the frame of a video model whose provider tells no size rule as it is, and does not decode it', async () => {
      useVideoModel()
      storedImageSize = { width: 100, height: 1000 }

      await generate({ kind: 'imageToVideo', images: [path] })

      expect(drawings).toStrictEqual([])
      expect(frames()).toStrictEqual([[dataUrl('image/png', STORED_IMAGE), undefined]])
    })

    describe('of an SVG', () => {
      const svgPath = `${APP_DIR}/assets/generated/images/logo.svg`
      const whole = (width: number, height: number) => ({ crop: { x: 0, y: 0, width, height }, width, height })

      it('sends an edit image that passes the rules as a PNG drawing of the whole image', async () => {
        await generate({ kind: 'imageEdit', images: [svgPath] })

        expect(drawings).toStrictEqual([[whole(1024, 768), 'image/png']])
        expect(editImages()).toStrictEqual([[dataUrl('image/png', DRAWN_IMAGE)]])
      })

      it('sends the frame of a video model whose provider tells no size rule as a PNG drawing', async () => {
        useVideoModel()
        storedImageSize = { width: 300, height: 150 }

        await generate({ kind: 'imageToVideo', images: [svgPath] })

        expect(drawings).toStrictEqual([[whole(300, 150), 'image/png']])
        expect(frames()).toStrictEqual([[dataUrl('image/png', DRAWN_IMAGE), undefined]])
      })

      it('sends an edit image that is too small as a drawing with the least size of the edit request', async () => {
        storedImageSize = { width: 100, height: 50 }

        await generate({ kind: 'imageEdit', images: [svgPath] })

        expect(drawings).toStrictEqual([[{ crop: { x: 0, y: 0, width: 100, height: 50 }, width: 512, height: 256 }, 'image/png']])
      })

      it('refuses an image that the webview cannot draw before any request', async () => {
        storedImageSize = null

        await expect(generate({ kind: 'imageEdit', images: [svgPath] })).rejects.toThrow(SVG_NOT_DRAWN('logo.svg'))

        expect(streamRequests).toEqual([])
      })
    })

    // Puts the model `m` in the model cache as an upscale model with the
    // parameters of the Venice format.
    function useUpscaleModel(): void {
      sbp('dez.model/modelCache/applyProviderResult', 'media', {
        ok: true,
        models: [{
          id: 'm',
          name: 'M',
          provider: 'media',
          outputs: ['image'],
          request: 'upscale',
          parameters: [
            { name: 'scale', label: 'Scale', options: [2, 4], default: 2 },
            { name: 'creativity', label: 'Creativity', min: 0, max: 0.02, step: 0.001, default: 0.01 },
          ],
        }],
      })
    }

    // A value that the model does not take gets the default.
    it('upscales a stored image with the chosen values that the model takes, else the defaults, and no prompt', async () => {
      useUpscaleModel()

      const result = await generate({ kind: 'upscale', images: [path], parameters: { scale: 4, creativity: 0.5 } })

      expect(result).toStrictEqual({ media: [{ bytes: STORED_IMAGE, mediaType: 'image/png' }], clips: [] })
      expect(streamRequests.map((request) => [request.url, jsonBody(request)])).toStrictEqual([
        [`${MEDIA_BASE_URL}/image/upscale`, { scale: 4, creativity: 0.01, image: bytesToBase64(STORED_IMAGE) }],
      ])
    })

    it('sends an upscale image that is too small as a drawing with the least size of the upscale request', async () => {
      useUpscaleModel()
      storedImageSize = { width: 200, height: 100 }

      await generate({ kind: 'upscale', images: [path] })

      expect(drawings).toStrictEqual([[{ crop: { x: 0, y: 0, width: 200, height: 100 }, width: 512, height: 256 }, 'image/png']])
      expect(bodyFields(streamRequests, ['image'])).toStrictEqual([[bytesToBase64(DRAWN_IMAGE)]])
    })

    // The size is the decoded one: no drawing makes an image smaller for an
    // upscale.
    it('refuses an upscale of an image at the pixel cap before any request, and tells what to do', async () => {
      useUpscaleModel()
      storedImageSize = { width: 4096, height: 4096 }

      await expect(generate({ kind: 'upscale', images: [path] })).rejects.toThrow('The image has 4096 × 4096 pixels, and an upscale makes images of at most 16,777,216 pixels (4096 × 4096), so this image cannot get larger. Use an image with fewer pixels.')

      expect(drawings).toStrictEqual([[null, 'image/png']])
      expect(streamRequests).toEqual([])
    })
  })

  describe('input clips of a clip or text request', () => {
    const VIDEO_LENGTH = [{ name: 'duration', label: 'Length', options: ['5s'], default: '5s' }]
    // A Venice reference-to-video model, whose family takes its reference
    // clips in fields of their own (veniceReferences.ts).
    const REFERENCE_MODEL = 'seedance-2-0-reference-to-video'
    const OGG_AUDIO = new TextEncoder().encode('OggS')
    const MP3_AUDIO = new TextEncoder().encode('ID3\x04')
    const BACKGROUND_AUDIO: InputClipRules = { audio: { use: 'background', maxClips: 1, types: ['audio/wav', 'audio/mpeg'] } }

    // Puts the video model `modelId` in the model cache with the clip
    // rules `clips`, as a model of the request kind `request`. The video
    // request needs a length.
    function useClipModel(modelId: string, clips: InputClipRules, request: 'video' | 'imageToVideo' = 'video'): void {
      sbp('dez.model/modelCache/applyProviderResult', 'media', {
        ok: true,
        models: [{ id: modelId, name: 'M', provider: 'media', outputs: ['video'], request, parameters: VIDEO_LENGTH, clips }],
      })
    }

    // The model needs an image, and the video clip is its reference. The
    // model takes WAV and MP3 audio, so the OGG clip goes as a WAV copy.
    it('sends a reference video in place of the image that the model needs, and an audio clip of a type that it does not take as a WAV copy of the whole clip', async () => {
      useClipModel(REFERENCE_MODEL, {
        video: { use: 'reference', maxClips: 3, types: ['video/mp4', 'video/quicktime'] },
        audio: { use: 'reference', maxClips: 3, types: ['audio/wav', 'audio/mpeg'] },
        audioNeedsVisual: true,
      }, 'imageToVideo')
      const video = mp4Video(12)
      clipFiles = { v1: video, a1: OGG_AUDIO }
      audioSeconds = 12

      await generate({ modelId: REFERENCE_MODEL, kind: 'imageToVideo', clips: [clip('video', 'v1', 'video/mp4'), clip('audio', 'a1', 'audio/ogg')] })

      expect(downloadRequests.map(jsonBody)).toStrictEqual([{
        duration: '5s',
        model: REFERENCE_MODEL,
        prompt: 'A red fox',
        reference_video_urls: [dataUrl('video/mp4', video)],
        reference_audio_urls: [dataUrl('audio/wav', WAV_COPY)],
      }])
    })

    // Its length is then unknown, and the provider checks it.
    it('sends a background audio clip that the webview cannot decode as it is, with no length check, when the model takes its type', async () => {
      useClipModel('m', { audio: { use: 'background', maxClips: 1, maxSeconds: 1, types: ['audio/wav', 'audio/mpeg'] } })
      clipFiles = { a1: MP3_AUDIO }
      audioSeconds = new Error('EncodingError: Unable to decode audio data')

      await generate({ kind: 'video', clips: [clip('audio', 'a1', 'audio/mp3')] })

      expect(downloadRequests.map(jsonBody)).toStrictEqual([{ duration: '5s', model: 'm', prompt: 'A red fox', audio_url: dataUrl('audio/mpeg', MP3_AUDIO) }])
    })

    // A decode holds all samples of the clip in memory, and a long
    // recording has many.
    it('sends an audio clip of a type that the model takes as it is, with no decode, when the model has no length rule', async () => {
      useClipModel('m', BACKGROUND_AUDIO)
      clipFiles = { a1: MP3_AUDIO }

      await generate({ kind: 'video', clips: [clip('audio', 'a1', 'audio/mpeg')] })

      expect(audioDecodes).toBe(0)
      expect(downloadRequests.map(jsonBody)).toStrictEqual([{ duration: '5s', model: 'm', prompt: 'A red fox', audio_url: dataUrl('audio/mpeg', MP3_AUDIO) }])
    })

    it('refuses an audio clip that needs a WAV copy and that the webview cannot decode, before any request', async () => {
      useClipModel('m', BACKGROUND_AUDIO)
      clipFiles = { a1: OGG_AUDIO }
      audioSeconds = new Error('EncodingError: Unable to decode audio data')

      await expect(generate({ kind: 'video', clips: [clip('audio', 'a1', 'audio/ogg')] })).rejects.toThrow(
        'Dez sends the audio clip @a1 as a WAV copy, because M takes no audio clip of the type audio/ogg. This app cannot decode its audio, so Dez cannot make the copy. Use another audio clip.\n\nDetails: EncodingError: Unable to decode audio data',
      )
      expect(downloadRequests).toEqual([])
    })

    // readClip's details hold no path and no URL either (media.ts).
    it.each([
      ['deleted', '', 'The audio clip @a1 is gone'],
      ['expired', 'HTTP 404: Not Found', 'The audio clip @a1 has expired'],
      ['unreadable', 'No such file or directory (os error 2) HTTP 403: Forbidden', 'Dez could not read the audio clip @a1'],
    ] as const)('refuses a clip that is %s with a text that names its id and no path or URL, before any request', async (problem, details, start) => {
      useClipModel('m', BACKGROUND_AUDIO)
      clipReadError = new ClipReadError(problem, details)
      const audio = clip('audio', 'a1', 'audio/mpeg')

      const error = await generate({ kind: 'video', clips: [audio] }).then(() => null, (error: unknown) => error)

      expect(error).toBeInstanceOf(ExplainedError)
      const { explanation, details: shownDetails, message } = error as ExplainedError
      expect(explanation.startsWith(start)).toBe(true)
      expect(shownDetails).toBe(details)
      expect(message).not.toContain(audio.src)
      expect(message).not.toContain(audio.url)
      expect([downloadRequests, streamRequests, httpRequests]).toStrictEqual([[], [], []])
    })

    it.each(['deleted', 'expired', 'unreadable'] as const)('tells the model of a call that named a clip that is %s to tell the user, and how to call again', async (problem) => {
      useClipModel('m', BACKGROUND_AUDIO)
      clipReadError = new ClipReadError(problem, '')

      const error = await generate({ kind: 'video', clips: [clip('audio', 'a1', 'audio/mpeg')], reader: 'model' }).catch((error: unknown) => error)

      const { explanation } = error as ExplainedError
      expect(explanation).toContain('This is not a fault of the call')
      expect(explanation).toContain('another clip in place of @a1')
      expect(explanation).not.toMatch(/\bmessage\b/)
      expect(downloadRequests).toEqual([])
    })

    // The size is that of the file that goes: the WAV copy.
    it.each([
      ['an audio clip too long, by its decode', { audio: { use: 'background', maxSeconds: 30 } }, { a1: MP3_AUDIO }, [clip('audio', 'a1', 'audio/mpeg')], 'The audio clip @a1 is 31 seconds long, and M takes audio clips of at most 30 seconds.'],
      ['a video clip too long, by its MP4 header', { video: { use: 'reference', maxSeconds: 15 } }, { v1: mp4Video(15.5) }, [clip('video', 'v1', 'video/mp4')], 'The video clip @v1 is 15.5 seconds long, and M takes video clips of at most 15 seconds.'],
      ['a video clip too short', { video: { use: 'reference', minSeconds: 2 } }, { v1: mp4Video(1.5) }, [clip('video', 'v1', 'video/mp4')], 'The video clip @v1 is 1.5 seconds long, and M takes video clips of at least 2 seconds.'],
      ['video clips too long together', { video: { use: 'reference', maxTotalSeconds: 15 } }, { v1: mp4Video(8), v2: mp4Video(8) }, [clip('video', 'v1', 'video/mp4'), clip('video', 'v2', 'video/mp4')], 'The video clips of this message are 16 seconds long together, and M takes at most 15 seconds of video clips in one request.'],
      ['a WAV copy too large', { audio: { use: 'background', maxBytes: 10, types: ['audio/wav'] } }, { a1: OGG_AUDIO }, [clip('audio', 'a1', 'audio/ogg')], 'The copy is 16 B, and M takes audio clips of at most 10 B.'],
    ] as Array<[string, InputClipRules, Record<string, Uint8Array>, ClipAttachment[], string]>)('refuses %s, before any request', async (_case, rules, files, clips, message) => {
      useClipModel('m', rules)
      clipFiles = files
      audioSeconds = 31

      await expect(generate({ kind: 'video', clips })).rejects.toThrow(message)
      expect(downloadRequests).toEqual([])
    })

    it('refuses a clip of a kind that the model does not take before it reads any clip', async () => {
      useClipModel('m', { video: { use: 'reference' } })

      await expect(generate({ kind: 'video', clips: [clip('video', 'v1', 'video/mp4'), clip('audio', 'a1', 'audio/mpeg')] })).rejects.toThrow('M takes no audio clip, and this message has 1 audio clip.')
      expect([clipReads, downloadRequests]).toStrictEqual([[], []])
    })

    it('sends a clip of a kind that the model takes only by web address by its URL, unread, and reads the clips of the other kind', async () => {
      useClipModel(REFERENCE_MODEL, { video: { use: 'reference', urlOnly: true }, audio: { use: 'reference', types: ['audio/mpeg'] } }, 'imageToVideo')
      clipFiles = { a1: MP3_AUDIO }
      audioSeconds = 3

      await generate({ modelId: REFERENCE_MODEL, kind: 'imageToVideo', clips: [clip('video', 'v1', 'video/mp4'), clip('audio', 'a1', 'audio/mpeg')] })

      expect(clipReads).toStrictEqual(['a1'])
      expect(downloadRequests.map(jsonBody)).toStrictEqual([{
        duration: '5s',
        model: REFERENCE_MODEL,
        prompt: 'A red fox',
        reference_video_urls: ['https://files.example.com/v1.bin'],
        reference_audio_urls: [dataUrl('audio/mpeg', MP3_AUDIO)],
      }])
    })

    it('refuses a clip with no web address to a model that takes its kind only by one, before it reads any clip', async () => {
      useClipModel('m', { video: { use: 'reference', urlOnly: true } })

      await expect(generate({ kind: 'video', clips: [{ ...clip('video', 'v1', 'video/mp4'), url: null }] })).rejects.toThrow('M takes video clips only by a web address that its provider downloads, and @v1 has none')
      expect([clipReads, downloadRequests]).toStrictEqual([[], []])
    })

    describe('of a model that takes a larger clip by its link', () => {
      const HOUR_MS = 60 * 60 * 1000
      const video = mp4Video(3)
      const useLinkModel = (maxBytes: number) => useClipModel(REFERENCE_MODEL, { video: { use: 'reference', maxBytes, takesLinks: true } }, 'imageToVideo')
      const sentVideos = () => downloadRequests.map((request) => jsonBody(request).reference_video_urls)
      const fileOnly = (fetchExpires: string | null = null): ClipAttachment => ({
        ...clip('video', 'v1', 'video/mp4'),
        url: null,
        fetchUrl: fetchExpires === null ? null : 'https://files.example.com/fetch/v1.mp4',
        fetchExpires,
      })

      beforeEach(() => {
        clipFiles = { v1: video }
      })

      it('sends a clip within the size limit as its bytes, and a larger one by its link', async () => {
        useLinkModel(video.length)
        await generate({ modelId: REFERENCE_MODEL, kind: 'imageToVideo', clips: [clip('video', 'v1', 'video/mp4')] })
        useLinkModel(video.length - 1)
        await generate({ modelId: REFERENCE_MODEL, kind: 'imageToVideo', clips: [clip('video', 'v1', 'video/mp4')] })
        await generate({ modelId: REFERENCE_MODEL, kind: 'imageToVideo', clips: [fileOnly(new Date(Date.now() + 2 * HOUR_MS).toISOString())] })

        expect(sentVideos()).toStrictEqual([[dataUrl('video/mp4', video)], ['https://files.example.com/v1.bin'], ['https://files.example.com/fetch/v1.mp4']])
      })

      // Only the refusal of a clip that has a link tells why the link
      // cannot go.
      it.each([
        ['whose link ends within an hour', new Date(Date.now() + HOUR_MS / 2).toISOString(), ' M takes a larger clip by its web address, but that of @v1 has ended, or ends within an hour.'],
        ['with no link', null, ''],
      ])('refuses a larger clip %s, with the size limit and the fix', async (_name, fetchExpires, linkSentence) => {
        useLinkModel(video.length - 1)

        const failure = generate({ modelId: REFERENCE_MODEL, kind: 'imageToVideo', clips: [fileOnly(fetchExpires)] })

        await expect(failure).rejects.toHaveProperty('message', `The video clip @v1 is ${video.length} B, and M takes video clips of at most ${video.length - 1} B.${linkSentence} Ask the chat model to make its file smaller (a cut, a smaller picture, or a lower bit rate) with the video tool (\`video ffmpeg\`), then name the new clip.`)
        expect(downloadRequests).toStrictEqual([])
      })

      it('sends a clip to a model that takes its kind only by a web address by its fetch link, unread', async () => {
        useClipModel(REFERENCE_MODEL, { video: { use: 'reference', urlOnly: true } }, 'imageToVideo')

        await generate({ modelId: REFERENCE_MODEL, kind: 'imageToVideo', clips: [fileOnly(new Date(Date.now() + 2 * HOUR_MS).toISOString())] })

        expect([clipReads, sentVideos()]).toStrictEqual([[], [['https://files.example.com/fetch/v1.mp4']]])
      })

      // The fields come from the rows of the model's entry (nanogptFormat.ts).
      it('sends the image and the clips in the fields that the model cache keeps', async () => {
        saveNano(NANO_URL)
        sbp('dez.model/modelCache/applyProviderResult', 'nano', {
          ok: true,
          models: [{
            id: 'avatar',
            name: 'Avatar',
            provider: 'nano',
            outputs: ['video'],
            request: 'imageToVideo',
            images: { maxImages: 1, maxBytes: 100, fields: [{ name: 'imageUrl', dataName: 'imageDataUrl', frame: 'first' }] },
            clips: {
              audio: { use: 'background', maxClips: 1, maxBytes: 2, takesLinks: true, fields: [{ name: 'audio', dataName: 'audioDataUrl' }] },
              video: { use: 'source', maxClips: 1, maxBytes: 100, takesLinks: true, fields: [{ name: 'videoUrl', dataName: 'videoDataUrl' }] },
            },
          }],
        })
        clipFiles = { a1: MP3_AUDIO, v1: video }

        await sbp('dez.provider/generateMedia', {
          providerId: 'nano',
          modelId: 'avatar',
          prompt: 'A red fox',
          kind: 'imageToVideo',
          images: [`${APP_DIR}/assets/images/red.png`],
          clips: [clip('audio', 'a1', 'audio/mpeg'), clip('video', 'v1', 'video/mp4')],
        })

        expect(downloadRequests.map(jsonBody)).toStrictEqual([{
          model: 'avatar',
          prompt: 'A red fox',
          imageDataUrl: dataUrl('image/png', STORED_IMAGE),
          audio: 'https://files.example.com/a1.bin',
          videoDataUrl: dataUrl('video/mp4', video),
        }])
      })
    })

    // Puts the transcription model `whisper` in the model cache, with the
    // clip rules of the Venice format.
    function useTranscriptionModel(): void {
      sbp('dez.model/modelCache/applyProviderResult', 'media', {
        ok: true,
        models: [{ id: 'whisper', name: 'Whisper', provider: 'media', outputs: ['text'], request: 'transcription', clips: { audio: { use: 'source', maxClips: 1, types: ['audio/wav', 'audio/mpeg'] } } }],
      })
    }

    it('sends the audio clip of a transcription as the file of a form through dez.http/stream, and gives the text of the answer as it is', async () => {
      useTranscriptionModel()
      clipFiles = { a1: MP3_AUDIO }
      audioSeconds = 3

      const result = await generate({ modelId: 'whisper', kind: 'transcription', clips: [clip('audio', 'a1', 'audio/mpeg')], requestId: 'reply-1' })
      const [request] = streamRequests
      const form = await requestForm(request)
      const file = form.get('file')

      expect(result).toStrictEqual({ media: [], clips: [], text: ' Hello there. ' })
      expect([streamRequestIds, request.url, downloadRequests]).toStrictEqual([['reply-1'], `${MEDIA_BASE_URL}/audio/transcriptions`, []])
      expect(file instanceof Blob && new Uint8Array(await file.arrayBuffer())).toStrictEqual(MP3_AUDIO)
      expect(form.get('timestamps')).toBeNull()
    })

    it('asks for the times of the words of a transcription that wants them, and gives them with the text', async () => {
      useTranscriptionModel()
      clipFiles = { a1: MP3_AUDIO }
      audioSeconds = 3

      const result = await generate({ modelId: 'whisper', kind: 'transcription', clips: [clip('audio', 'a1', 'audio/mpeg')], wordTimes: true })

      expect((await requestForm(streamRequests[0])).get('timestamps')).toBe('true')
      expect(result).toStrictEqual({
        media: [],
        clips: [],
        text: ' Hello there. ',
        times: { duration: 3, words: [{ word: 'Hello', start: 0.1, end: 0.4 }, { word: 'there.', start: 0.5, end: 0.9 }], segments: [] },
      })
    })

    it('refuses a transcription with no audio clip before any request', async () => {
      useTranscriptionModel()

      await expect(generate({ modelId: 'whisper', kind: 'transcription', clips: [clip('video', 'v1', 'video/mp4')] })).rejects.toThrow(
        'Whisper writes down the speech of an audio clip, and this message has no audio clip.',
      )
      expect([clipReads, streamRequests, downloadRequests]).toStrictEqual([[], [], []])
    })
  })
})

describe('the price of a clip', () => {
  const QUOTE_URL = `${MEDIA_BASE_URL}/video/quote`
  const quote = (input: Record<string, unknown>) =>
    sbp('dez.provider/mediaQuote', { providerId: 'media', modelId: 'm', kind: 'video', ...input }) as Promise<ProviderMediaQuote | null>

  // The model `m` in the model cache, as a model check leaves it.
  function cacheModel(entry: unknown = { id: 'm' }) {
    sbp('dez.model/modelCache/applyProviderResult', 'media', {
      ok: true,
      models: [{
        id: 'm',
        name: 'M',
        provider: 'media',
        parameters: [
          { name: 'duration', label: 'Length', options: ['4s', '8s'], default: '4s' },
          { name: 'aspect_ratio', label: 'Aspect ratio', options: ['16:9', '1:1'], default: '16:9' },
          { name: 'duration_seconds', label: 'Length (seconds)', min: 1, max: 30, default: 5 },
        ],
      }],
      entries: new Map([['m', entry]]),
    })
  }

  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'media',
      name: 'Media server',
      baseUrl: MEDIA_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      mediaApi: { format: 'venice' },
    })
    httpAnswers.set(QUOTE_URL, { status: 200, json: { quote: 0.07 } })
  })

  it('asks the provider for the price of a request with the chosen values, and the defaults of the others', async () => {
    cacheModel()

    expect(await quote({ parameters: { duration: '8s' } })).toStrictEqual({ usd: 0.07 })
    expect(httpRequests).toStrictEqual([{
      method: 'POST',
      url: QUOTE_URL,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duration: '8s', aspect_ratio: '16:9', duration_seconds: 5, model: 'm' }),
      timeoutMs: 20_000,
    }])
  })

  it('gives no price, and sends no request, where the provider has no price request', async () => {
    cacheModel({ id: 'm', model_spec: { pricing: { per_thousand_characters: { usd: 0.1 } } } })

    expect([
      await quote({ kind: 'tts' }),
      // The model's entry tells that its price is by the length of the text.
      await quote({ kind: 'music' }),
      await quote({ kind: 'image' }),
      await quote({ providerId: 'local' }),
    ]).toStrictEqual([null, null, null, null])
    expect(httpRequests).toEqual([])
  })

  it('rejects when the provider refuses the price request', async () => {
    cacheModel()
    httpAnswers.set(QUOTE_URL, { status: 400, json: { error: 'Bad model' } })

    await expect(quote({})).rejects.toThrow('Details: HTTP 400: Bad model')
  })

  // APIMart prices a video only for a length of 1 or more: its price
  // request refuses `-1`, the length that the model picks.
  it('tells which value the price needs, with the value that has no price, and sends no request', async () => {
    sbp('dez.model/customProviders/save', {
      id: 'mart', name: 'Mart', baseUrl: MEDIA_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey', mediaApi: { format: 'apimart' },
    })
    sbp('dez.model/modelCache/applyProviderResult', 'mart', {
      ok: true,
      models: [{ id: 'm', name: 'M', provider: 'mart', request: 'video', parameters: [{ name: 'duration', label: 'Length', options: [4, 5, -1], custom: true }] }],
    })

    expect([await quote({ providerId: 'mart' }), await quote({ providerId: 'mart', parameters: { duration: -1 } })]).toStrictEqual([
      { error: expect.stringMatching(/values have no `duration`/) },
      { error: expect.stringMatching(/values have `duration` -1/) },
    ])
    expect(httpRequests).toStrictEqual([])
  })

  // The quote cache holds no provider data: only the price and its note.
  it('keeps a price in the quote cache with the values that the request sends, and keeps no refusal and no missing price', async () => {
    cacheModel()

    await quote({ parameters: { duration: '8s' } })
    expect(sbp('dez.model/modelCache/snapshot').quotes).toStrictEqual([{
      providerId: 'media',
      modelId: 'm',
      kind: 'video',
      values: { duration: '8s', aspect_ratio: '16:9', duration_seconds: 5 },
      usd: 0.07,
      at: expect.any(Number),
    }])

    httpAnswers.set(QUOTE_URL, { status: 400, json: { error: 'Bad model' } })
    await expect(quote({})).rejects.toThrow()
    await quote({ kind: 'tts' })
    expect(sbp('dez.model/modelCache/snapshot').quotes).toHaveLength(1)
  })

  // OpenRouter's video list holds the prices (`ClipFormat.entryPrice`).
  it('gives the price from the media entry, for the defaults of the values that the request leaves out, and sends no request', async () => {
    sbp('dez.model/customProviders/save', {
      id: 'routed', name: 'Router', baseUrl: MEDIA_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey', mediaApi: { format: 'openrouter' },
    })
    sbp('dez.model/modelCache/applyProviderResult', 'routed', {
      ok: true,
      models: [{
        id: 'tbc/mischief-1',
        name: 'Mischief',
        provider: 'routed',
        request: 'video',
        parameters: [
          { name: 'duration', label: 'Length', options: [3, 5], default: 3 },
          { name: 'resolution', label: 'Resolution', options: ['480p', '720p'], default: '480p' },
        ],
      }],
      entries: new Map([['tbc/mischief-1', { id: 'tbc/mischief-1' }]]),
      mediaEntries: new Map([['tbc/mischief-1', { id: 'tbc/mischief-1', pricing_skus: { cents_per_video_output_second_480p: '0.5', cents_per_video_output_second_720p: '1' } }]]),
    })
    const routed = (parameters: Record<string, unknown>) => quote({ providerId: 'routed', modelId: 'tbc/mischief-1', parameters })

    expect([await routed({}), await routed({ duration: 5, resolution: '720p' })]).toStrictEqual([{ usd: 0.015 }, { usd: 0.05 }])
    expect(httpRequests).toStrictEqual([])
  })

  // The money limit of a tab checks there (stream.ts).
  it('gives the quote to the last check of the caller before the request goes, and sends no request when the check throws', async () => {
    cacheModel()
    const refusal = new ExplainedError('Over the money limit.')
    const checks: Array<number | undefined> = []
    const steps: MediaProgress[] = []
    const beforeSend = (usd: number | undefined) => {
      checks.push(usd)
      throw refusal
    }

    const request = sbp('dez.provider/generateMedia', { providerId: 'media', modelId: 'm', kind: 'video', prompt: 'A red fox', beforeSend, onProgress: (progress: MediaProgress) => steps.push(progress) })

    await expect(request).rejects.toBe(refusal)
    expect([checks, steps, downloadRequests]).toStrictEqual([[0.07], [], []])
  })

  // NanoGPT's latentsync bills each second of its input speech, at least 3
  // seconds (nanogptPrices.ts): Dez decodes the clip for its length, though
  // the model takes its type.
  it('gives the check the price by the length of the input clip, from its decode', async () => {
    saveNano(MEDIA_BASE_URL)
    sbp('dez.model/modelCache/applyProviderResult', 'nano', {
      ok: true,
      models: [{ id: 'latentsync', name: 'LatentSync', provider: 'nano', request: 'video', clips: { audio: { use: 'background', maxClips: 1, types: ['audio/mpeg'] } } }],
      mediaEntries: new Map([['latentsync', nanogptVideoEntry('latentsync')]]),
    })
    clipFiles = { m1: new TextEncoder().encode('ID3\x04') }
    const speech: ClipAttachment = { kind: 'audio', id: 'm1', type: 'audio/mpeg', src: `${APP_DIR}/assets/audio/m1.mp3`, url: null, expires: null, fetchUrl: null, fetchExpires: null }
    const refusal = new ExplainedError('Over the money limit.')
    const checks: Array<number | undefined> = []
    const generate = () => sbp('dez.provider/generateMedia', {
      providerId: 'nano',
      modelId: 'latentsync',
      kind: 'video',
      prompt: '',
      clips: [speech],
      beforeSend: (usd: number | undefined) => {
        checks.push(usd)
        throw refusal
      },
    })

    audioSeconds = 12.3
    await expect(generate()).rejects.toBe(refusal)
    audioSeconds = 1
    await expect(generate()).rejects.toBe(refusal)

    expect([checks, audioDecodes, httpRequests, downloadRequests]).toStrictEqual([[0.13, 0.03], 2, [], []])
  })

  // A media request to the custom provider whose last check keeps the
  // price that it gets, then refuses the request, so that no paid request
  // goes. Gives the prices of the checks.
  async function checkedPrices(input: Record<string, unknown>): Promise<Array<number | undefined>> {
    const refusal = new ExplainedError('Over the money limit.')
    const checks: Array<number | undefined> = []
    const beforeSend = (usd: number | undefined) => {
      checks.push(usd)
      throw refusal
    }
    await expect(sbp('dez.provider/generateMedia', { providerId: 'media', prompt: 'Paint it', ...input, beforeSend })).rejects.toBe(refusal)
    return checks
  }

  // Puts the video-to-video model `edit` in the model cache, which takes
  // its clip with the use `use`.
  function useEditModel(use: 'source' | 'reference'): void {
    sbp('dez.model/modelCache/applyProviderResult', 'media', {
      ok: true,
      models: [{
        id: 'edit',
        name: 'Edit',
        provider: 'media',
        outputs: ['video'],
        request: 'videoToVideo',
        parameters: [{ name: 'duration', label: 'Length', options: ['Auto'], default: 'Auto' }],
        clips: { video: { use, maxClips: 1, types: ['video/mp4'] } },
      }],
    })
  }

  // Venice prices Seedance 2.5 Edit by the length of its reference clip.
  it('gives the price request of a video-to-video request the length of its reference clip, and no clip, and keeps its price in no cache', async () => {
    useEditModel('reference')
    clipFiles = { v1: mp4Video(5) }

    const checks = await checkedPrices({ modelId: 'edit', kind: 'videoToVideo', clips: [clip('video', 'v1', 'video/mp4')] })
    const kept = sbp('dez.model/modelCache/quote', { providerId: 'media', modelId: 'edit', kind: 'videoToVideo', values: { duration: 'Auto' } })

    expect([checks, httpRequests, downloadRequests, kept]).toStrictEqual([[0.07], [{
      method: 'POST',
      url: QUOTE_URL,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duration: 'Auto', model: 'edit', reference_video_total_duration: 5 }),
      timeoutMs: 20_000,
    }], [], null])
  })

  // Venice's quote of a source clip needs the clip itself.
  it('sends no price request with a source clip, which only an upload of the clip would price', async () => {
    useEditModel('source')
    clipFiles = { v1: mp4Video(5) }

    const checks = await checkedPrices({ modelId: 'edit', kind: 'videoToVideo', clips: [clip('video', 'v1', 'video/mp4')] })

    expect([checks, httpRequests, downloadRequests]).toStrictEqual([[undefined], [], []])
  })

  // Venice bills the started minutes of the source clip, and its price
  // request takes whole seconds.
  it('gives the price request of a voice change the started seconds of the source clip, from its decode', async () => {
    sbp('dez.model/modelCache/applyProviderResult', 'media', {
      ok: true,
      models: [{ id: 'changer', name: 'Changer', provider: 'media', outputs: ['audio'], request: 'voiceChange', clips: { audio: { use: 'source', maxClips: 1, maxSeconds: 300, types: ['audio/mpeg'] } } }],
    })
    httpAnswers.set(`${MEDIA_BASE_URL}/audio/voice-changer/quote`, { status: 200, json: { quote: 0.35 } })
    clipFiles = { a1: new TextEncoder().encode('ID3\x04') }
    audioSeconds = 30.2

    const checks = await checkedPrices({ modelId: 'changer', kind: 'voiceChange', clips: [clip('audio', 'a1', 'audio/mpeg')] })

    expect([checks, audioDecodes, httpRequests.map(jsonBody), downloadRequests]).toStrictEqual([[0.35], 1, [{ model: 'changer', duration_seconds: 31 }], []])
  })

  // The entry of a Venice transcription model tells a price per second of
  // the clip, so the clip is decoded for its length.
  it('gives the check the price of a transcription by the length of its audio clip, from its decode', async () => {
    sbp('dez.model/modelCache/applyProviderResult', 'media', {
      ok: true,
      models: [{ id: 'whisper', name: 'Whisper', provider: 'media', outputs: ['text'], request: 'transcription', clips: { audio: { use: 'source', maxClips: 1, types: ['audio/mpeg'] } } }],
      entries: new Map([['whisper', { id: 'whisper', model_spec: { pricing: { per_audio_second: { usd: 0.0001, diem: 0.0001 } } } }]]),
    })
    clipFiles = { a1: new TextEncoder().encode('ID3\x04') }
    audioSeconds = 12.3

    const checks = await checkedPrices({ modelId: 'whisper', kind: 'transcription', clips: [clip('audio', 'a1', 'audio/mpeg')] })

    expect([checks, audioDecodes, httpRequests, streamRequests]).toStrictEqual([[0.0013], 1, [], []])
  })
})

// Elevenlabs-STT answers a transcription with a job (202): Dez asks for
// its state at the status route of the transcription route, with the
// ticket of the submit. A model that writes lyrics answers with a job of
// the speech route.
describe('a text that the provider writes as a job', () => {
  const NANO_ROOT = MEDIA_BASE_URL.replace(/\/v1$/, '')
  const TICKET = { runId: 'run-1', cost: 0.0085, paymentSource: 'USD' }
  const LYRICS = 'mureka-ai/generate-lyrics'

  beforeEach(() => {
    vi.useFakeTimers()
    saveNano(MEDIA_BASE_URL)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks for the state of the job, and gives its text at the cost that the done answer tells', async () => {
    sbp('dez.model/modelCache/applyProviderResult', 'nano', {
      ok: true,
      models: [{ id: 'Elevenlabs-STT', name: 'Elevenlabs STT', provider: 'nano', outputs: ['text'], request: 'transcription', clips: { audio: { use: 'source', maxClips: 1, types: ['audio/mpeg'] } } }],
      mediaEntries: new Map([['Elevenlabs-STT', nanogptAudioEntry('Elevenlabs-STT')]]),
    })
    clipFiles = { m1: new TextEncoder().encode('ID3\x04') }
    audioSeconds = 9.8
    streamAnswers.set(`${NANO_ROOT}/transcribe`, () => ({ status: 202, json: { ...TICKET, status: 'pending', isApiRequest: true } }))
    streamAnswers.set(`${NANO_ROOT}/transcribe/status`, () => ({ status: 200, json: { status: 'completed', transcription: 'Twinkle', metadata: { cost: 0.0083, currency: 'USD' } } }))
    const speech: ClipAttachment = { kind: 'audio', id: 'm1', type: 'audio/mpeg', src: `${APP_DIR}/assets/audio/m1.mp3`, url: null, expires: null, fetchUrl: null, fetchExpires: null }
    const checks: Array<number | undefined> = []
    const steps: MediaProgress[] = []

    const result = sbp('dez.provider/generateMedia', {
      providerId: 'nano',
      modelId: 'Elevenlabs-STT',
      kind: 'transcription',
      prompt: '',
      clips: [speech],
      beforeSend: (usd: number | undefined) => checks.push(usd),
      onProgress: (progress: MediaProgress) => steps.push(progress),
    }) as Promise<ProviderGenerateMediaResult>
    await vi.advanceTimersByTimeAsync(5000)

    // $0.051 a minute, for 10 whole seconds.
    expect([await result, checks]).toStrictEqual([{ media: [], clips: [], text: 'Twinkle', cost: 0.0083 }, [0.0085]])
    expect(streamRequests.map(({ url }) => url)).toStrictEqual([`${NANO_ROOT}/transcribe`, `${NANO_ROOT}/transcribe/status`])
    const form = await requestForm(streamRequests[0])
    expect([form.get('model'), (form.get('audio') as File).name, jsonBody(streamRequests[1])]).toStrictEqual(['Elevenlabs-STT', 'clip.mp3', { ...TICKET, isApiRequest: true }])
    expect(steps.filter(({ phase }) => phase === 'queued')).toStrictEqual([{ phase: 'queued', jobId: 'run-1', resume: TICKET }])
  })

  // The done answer holds the lyrics as JSON text, and tells no cost. The
  // submit cost is not the list price ($0.015), so that the test tells the
  // two apart.
  it('sends the text of the message to a model that writes lyrics, and gives the title and the lyrics at the price of the submit', async () => {
    sbp('dez.model/modelCache/applyProviderResult', 'nano', {
      ok: true,
      models: [{ id: LYRICS, name: 'Mureka Generate Lyrics', provider: 'nano', outputs: ['text'], request: 'lyrics' }],
      mediaEntries: new Map([[LYRICS, nanogptAudioEntry(LYRICS)]]),
    })
    const ticket = { runId: 'run-2', cost: 0.012, paymentSource: 'USD' }
    const poll = `${NANO_ROOT}/tts/status?runId=run-2&model=mureka-ai%2Fgenerate-lyrics&cost=0.012&paymentSource=USD&isApiRequest=true`
    const output = JSON.stringify({ title: 'Sunny Purr', lyrics: '[Verse]\nLa la' })
    streamAnswers.set(`${NANO_ROOT}/tts`, () => ({ status: 202, json: { ...ticket, status: 'pending', model: LYRICS, charged: true, isApiRequest: true } }))
    streamAnswers.set(poll, () => ({ status: 200, json: { status: 'completed', output, outputs: [output], contentType: 'application/json', model: LYRICS, cost: null } }))
    const checks: Array<number | undefined> = []

    const result = sbp('dez.provider/generateMedia', {
      providerId: 'nano',
      modelId: LYRICS,
      kind: 'lyrics',
      prompt: 'A cat in the sun',
      beforeSend: (usd: number | undefined) => checks.push(usd),
    }) as Promise<ProviderGenerateMediaResult>
    await vi.advanceTimersByTimeAsync(5000)

    expect([await result, checks]).toStrictEqual([{ media: [], clips: [], text: 'Sunny Purr\n\n[Verse]\nLa la', cost: 0.012 }, [0.015]])
    expect(streamRequests.map(({ url }) => url)).toStrictEqual([`${NANO_ROOT}/tts`, poll])
    expect(jsonBody(streamRequests[0])).toStrictEqual({ model: LYRICS, prompt: 'A cat in the sun' })
  })

  // NanoGPT's state rule of a text job is that of its speech jobs, whose
  // error names a clip.
  it('tells that the provider did not make the text of a job that failed', async () => {
    sbp('dez.model/modelCache/applyProviderResult', 'nano', {
      ok: true,
      models: [{ id: LYRICS, name: 'Mureka Generate Lyrics', provider: 'nano', outputs: ['text'], request: 'lyrics' }],
      mediaEntries: new Map([[LYRICS, nanogptAudioEntry(LYRICS)]]),
    })
    const ticket = { runId: 'run-3', cost: 0.015, paymentSource: 'USD' }
    streamAnswers.set(`${NANO_ROOT}/tts`, () => ({ status: 202, json: { ...ticket, status: 'pending', model: LYRICS, charged: true, isApiRequest: true } }))
    streamAnswers.set(`${NANO_ROOT}/tts/status?runId=run-3&model=mureka-ai%2Fgenerate-lyrics&cost=0.015&paymentSource=USD&isApiRequest=true`, () => ({ status: 200, json: { status: 'error' } }))

    const failure = sbp('dez.provider/generateMedia', { providerId: 'nano', modelId: LYRICS, kind: 'lyrics', prompt: 'A cat in the sun' }) as Promise<ProviderGenerateMediaResult>
    const told = expect(failure).rejects.toThrow('Nano did not make the text. ')
    await vi.advanceTimersByTimeAsync(5000)

    await told
    await expect(failure).rejects.toThrow('To ask Nano about this text, give its job id: run-3.')
  })
})

// APIMart takes the input images and clips of an image or video request
// only at a web address: Dez uploads each one first
// (`MediaFormat.inputUpload`).
describe('input files that the provider takes only at a web address', () => {
  const UPLOAD_URL = `${MEDIA_BASE_URL}/uploads/images?retention_days=3`
  const AUDIO_UPLOAD_URL = `${MEDIA_BASE_URL}/uploads/audios?retention_days=3`
  const PRICE_URL = `${MEDIA_BASE_URL}/pricing/model?model=m&duration=4`
  const UPLOADED = ['https://cdn.example.com/u/1.png', 'https://cdn.example.com/u/2.png']
  const path = `${APP_DIR}/assets/images/red.png`
  // An OGG clip: the model takes WAV and MP3, so it goes as a WAV copy.
  const AUDIO: ClipAttachment = { kind: 'audio', id: 'a1', type: 'audio/ogg', src: `${APP_DIR}/assets/audio/a1.ogg`, url: null, expires: null, fetchUrl: null, fetchExpires: null }
  // An MP3 clip, of a type that the model takes.
  const MP3: ClipAttachment = { kind: 'audio', id: 'm1', type: 'audio/mpeg', src: `${APP_DIR}/assets/audio/m1.mp3`, url: null, expires: null, fetchUrl: null, fetchExpires: null }
  const MP3_BYTES = new TextEncoder().encode('ID3\x04')
  const generate = (input: Record<string, unknown>) =>
    sbp('dez.provider/generateMedia', { providerId: 'mart', modelId: 'm', kind: 'video', prompt: 'A red fox', images: [path, path], requestId: 'reply-1', ...input }) as Promise<ProviderGenerateMediaResult>
  const uploads = () => streamRequests.filter((request) => request.url === UPLOAD_URL)
  const uploadedFiles = () => Promise.all(streamRequests.map(async (request) => {
    const file = (await requestForm(request)).get('file') as File
    return [request.url, file.name, file.type, new Uint8Array(await file.arrayBuffer())]
  }))

  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'mart', name: 'Mart', baseUrl: MEDIA_BASE_URL, apiFormat: 'openai', models: [], fetchModels: true, auth: 'apiKey', mediaApi: { format: 'apimart' },
    })
    sbp('dez.model/modelCache/applyProviderResult', 'mart', {
      ok: true,
      models: [{
        id: 'm',
        name: 'M',
        provider: 'mart',
        outputs: ['video'],
        request: 'video',
        parameters: [
          { name: 'duration', label: 'Length', min: 4, max: 10, default: 4 },
          { name: 'images_as', label: 'Images as', options: ['frames', 'references'], default: 'frames' },
        ],
        images: { maxImages: 2, whenParameter: { name: 'images_as', value: 'references', rules: { maxImages: 5, references: {} } } },
        clips: { audio: { use: 'reference', maxClips: 5, minSeconds: 2, maxSeconds: 30, types: ['audio/wav', 'audio/mpeg'] } },
      }],
    })
    httpAnswers.set(PRICE_URL, { status: 200, json: { total_usd: 0.2 } })
    // The first upload is free, and the second one is paid.
    let count = 0
    streamAnswers.set(UPLOAD_URL, () => {
      count += 1
      return { status: 200, json: { url: UPLOADED[count - 1], ...(count === 2 && { overage: { charged: true, cost_usd: 0.001 } }) } }
    })
    clipFiles = { a1: new TextEncoder().encode('OggS'), m1: MP3_BYTES }
    streamAnswers.set(AUDIO_UPLOAD_URL, () => ({ status: 200, json: { url: 'https://cdn.example.com/u/a1.wav' } }))
  })

  // The check before the uploads has no price: Dez cannot know the price
  // of an upload before it. The check before the request has the quote,
  // in the same tick as the `sent` step.
  it('checks, then uploads each image with a neutral name, then checks the quote and sends the web addresses as frames', async () => {
    const steps: unknown[] = []
    const result = await generate({
      beforeSend: (usd: number | undefined) => steps.push(['check', usd, uploads().length]),
      onProgress: ({ phase, cost, quote }: MediaProgress) => steps.push([phase, cost ?? quote, uploads().length, downloadRequests.length]),
    })

    expect(steps).toStrictEqual([
      ['check', undefined, 0],
      ['uploaded', 0, 1, 0],
      ['uploaded', 0.001, 2, 0],
      ['check', 0.2, 2],
      ['sent', 0.2, 2, 0],
    ])
    const files = await Promise.all(uploads().map(async (request) => (await requestForm(request)).get('file') as File))
    expect(files.map((file) => [file.name, file.type, file.size])).toStrictEqual([['image-1.png', 'image/png', STORED_IMAGE.length], ['image-2.png', 'image/png', STORED_IMAGE.length]])
    expect(streamRequestIds).toStrictEqual(['reply-1', 'reply-1'])
    expect(downloadRequests.map((request) => jsonBody(request))).toStrictEqual([{
      duration: 4,
      image_with_roles: [{ url: UPLOADED[0], role: 'first_frame' }, { url: UPLOADED[1], role: 'last_frame' }],
      model: 'm',
      prompt: 'A red fox',
    }])
    expect(result.cost).toBe(0.2)
  })

  it('sends the web addresses as references when the user chose references', async () => {
    await generate({ parameters: { images_as: 'references' } })

    expect(jsonBody(downloadRequests[0])).toStrictEqual({ duration: 4, image_urls: UPLOADED, model: 'm', prompt: 'A red fox' })
  })

  it('uploads nothing and sends nothing when the check before the uploads refuses', async () => {
    const refusal = new ExplainedError('Over the money limit.')

    await expect(generate({ beforeSend: () => { throw refusal } })).rejects.toBe(refusal)
    expect([streamRequests, downloadRequests, httpRequests]).toStrictEqual([[], [], []])
  })

  it('tells why Dez uploaded an image, and the cause of the refusal, and sends no request', async () => {
    streamAnswers.set(UPLOAD_URL, () => ({ status: 429, json: { error: { type: 'rate_limit_exceeded', message: 'Free quota used' } } }))
    const steps: string[] = []
    const lead = 'Dez could not upload an input image to Mart, which takes the images of this model only at a web address.'

    await expect(generate({ onProgress: ({ phase }: MediaProgress) => steps.push(phase) })).rejects.toThrow(`${lead} The free uploads of your Mart account are used up for now`)
    await expect(generate({ reader: 'model' })).rejects.toThrow(`${lead} The free uploads of the Mart account of the user are used up for now`)
    expect([steps, uploads().length, downloadRequests]).toStrictEqual([[], 2, []])
  })

  it('gives the provider\'s own text for a refusal whose cause Dez does not know', async () => {
    streamAnswers.set(UPLOAD_URL, () => ({ status: 400, json: { error: { type: 'invalid_request_error', message: 'Damaged file' } } }))

    const error = await generate({}).catch((thrown: unknown) => thrown) as ExplainedError
    expect(error.message).toMatch(/^Dez could not upload an input image to Mart, which takes the images of this model only at a web address\. /)
    expect(error.details).toContain('Damaged file')
  })

  // The provider holds the image from its 2xx answer on, and took the
  // money of a paid upload then: an answer that Dez cannot use still
  // counts, at the price that it tells, or at an unknown price when Dez
  // cannot read it.
  it.each([
    ['a charge and no web address', { json: { overage: { charged: true, cost_usd: 0.001 } } }, { cost: 0.001 }],
    ['a body that is not JSON', { text: '<html>Uploaded</html>' }, {}],
  ])('counts an upload whose 2xx answer holds %s, and sends no request', async (_name, body, cost) => {
    streamAnswers.set(UPLOAD_URL, () => ({ status: 200, ...body }))
    const steps: MediaProgress[] = []

    await expect(generate({ onProgress: (progress: MediaProgress) => steps.push(progress) })).rejects.toThrow('Dez could not upload an input image to Mart')
    expect([steps, uploads().length, downloadRequests]).toStrictEqual([[{ phase: 'uploaded', jobId: null, ...cost }], 1, []])
  })

  // The check before the upload keeps the clip on this computer when the
  // money limit of the tab refuses a request with no known price.
  it('checks, then uploads the audio clip of a video request with no image, then checks the quote and sends its web address', async () => {
    const steps: unknown[] = []
    await generate({
      images: [],
      clips: [AUDIO],
      beforeSend: (usd: number | undefined) => steps.push(['check', usd, streamRequests.length]),
      onProgress: ({ phase, cost, quote }: MediaProgress) => steps.push([phase, cost ?? quote, streamRequests.length, downloadRequests.length]),
    })

    expect(steps).toStrictEqual([
      ['check', undefined, 0],
      ['uploaded', 0, 1, 0],
      ['check', 0.2, 1],
      ['sent', 0.2, 1, 0],
    ])
    expect(await uploadedFiles()).toStrictEqual([[AUDIO_UPLOAD_URL, 'audio-1.wav', 'audio/wav', WAV_COPY]])
    expect(downloadRequests.map((request) => jsonBody(request))).toStrictEqual([{ duration: 4, audio_urls: ['https://cdn.example.com/u/a1.wav'], model: 'm', prompt: 'A red fox' }])
  })

  // A clip makes the request one of references, so its image goes as a
  // reference, though the user left "Images as" at frames.
  it('uploads the images, then the clips, each with the number of its kind, and sends the web addresses of both, the images as references', async () => {
    await generate({ images: [path], clips: [AUDIO] })

    expect(await uploadedFiles()).toStrictEqual([[UPLOAD_URL, 'image-1.png', 'image/png', STORED_IMAGE], [AUDIO_UPLOAD_URL, 'audio-1.wav', 'audio/wav', WAV_COPY]])
    expect(jsonBody(downloadRequests[0])).toStrictEqual({ duration: 4, image_urls: [UPLOADED[0]], audio_urls: ['https://cdn.example.com/u/a1.wav'], model: 'm', prompt: 'A red fox' })
  })

  it('uploads no clip and sends nothing when the check before the uploads refuses', async () => {
    const refusal = new ExplainedError('Over the money limit.')

    await expect(generate({ images: [], clips: [AUDIO], beforeSend: () => { throw refusal } })).rejects.toBe(refusal)
    expect([streamRequests, downloadRequests, httpRequests]).toStrictEqual([[], [], []])
  })

  it('names the audio clip when its upload fails, and sends no request', async () => {
    streamAnswers.set(AUDIO_UPLOAD_URL, () => ({ status: 400, json: { error: { type: 'invalid_request_error', message: 'Damaged file' } } }))

    const error = await generate({ images: [], clips: [AUDIO] }).catch((thrown: unknown) => thrown) as ExplainedError
    expect(error.message).toMatch(/^Dez could not upload an input audio clip to Mart, which takes the audio clips of this model only at a web address\. /)
    expect(error.details).toContain('Damaged file')
    expect(downloadRequests).toStrictEqual([])
  })

  // An upload is public: a clip of a type that the model takes goes as a
  // copy too, with no metadata of its file.
  it('uploads an audio clip of a type that the model takes as a WAV copy', async () => {
    await generate({ images: [], clips: [MP3] })

    expect(await uploadedFiles()).toStrictEqual([[AUDIO_UPLOAD_URL, 'audio-1.wav', 'audio/wav', WAV_COPY]])
    expect(jsonBody(downloadRequests[0])).toStrictEqual({ duration: 4, audio_urls: ['https://cdn.example.com/u/a1.wav'], model: 'm', prompt: 'A red fox' })
  })

  it('refuses an audio clip that goes in an upload and that the webview cannot decode, before any upload', async () => {
    audioSeconds = new Error('EncodingError: Unable to decode audio data')

    await expect(generate({ images: [], clips: [MP3] })).rejects.toThrow(
      'Dez sends the audio clip @m1 as a WAV copy, with no metadata of its file, because the clip goes to a public web address. This app cannot decode its audio, so Dez cannot make the copy. Use another audio clip.\n\nDetails: EncodingError: Unable to decode audio data',
    )
    expect([streamRequests, downloadRequests]).toStrictEqual([[], []])
  })

  // The transcription endpoint takes the clip as a form file, which goes
  // to the provider alone: so only a clip of a type that the model does
  // not take goes as a copy.
  it.each<[string, ClipAttachment, [string, string, Uint8Array]]>([
    ['an MP3 clip as it is', MP3, ['clip.mp3', 'audio/mpeg', MP3_BYTES]],
    ['an OGG clip as a WAV copy', AUDIO, ['clip.wav', 'audio/wav', WAV_COPY]],
  ])('uploads nothing for a transcription, and sends %s in the form of the request', async (_name, clip, file) => {
    sbp('dez.model/modelCache/applyProviderResult', 'mart', {
      ok: true,
      models: [{ id: 'whisper-1', name: 'Whisper', provider: 'mart', outputs: ['text'], request: 'transcription', clips: { audio: { use: 'source', maxClips: 1, types: ['audio/wav', 'audio/mpeg'] } } }],
    })

    const result = await generate({ modelId: 'whisper-1', kind: 'transcription', images: [], clips: [clip] })

    expect(result.text).toBe(' Hello there. ')
    expect(await uploadedFiles()).toStrictEqual([[`${MEDIA_BASE_URL}/audio/transcriptions`, ...file]])
  })

  // An image request of APIMart is a task: Dez asks for its state, then
  // copies its image from the file URL, with no header.
  it('uploads the images of an image edit, then sends their web addresses in the request of its task', async () => {
    vi.useFakeTimers()
    try {
      sbp('dez.model/modelCache/applyProviderResult', 'mart', {
        ok: true,
        models: [{ id: 'e', name: 'E', provider: 'mart', outputs: ['image'], request: 'image', images: { maxImages: 4 } }],
      })
      httpAnswers.set(`${MEDIA_BASE_URL}/pricing/model?model=e`, { status: 200, json: { total_usd: 0.01 } })
      streamAnswers.set(`${MEDIA_BASE_URL}/images/generations`, () => ({ status: 200, json: { code: 200, data: [{ status: 'submitted', task_id: 'task-1' }] } }))
      streamAnswers.set(`${MEDIA_BASE_URL}/tasks/task-1?language=en`, () => ({
        status: 200,
        json: { code: 200, data: { id: 'task-1', status: 'completed', cost: 0.012, result: { images: [{ url: [HOSTED_IMAGE_URL] }] } } },
      }))

      const result = sbp('dez.provider/generateMedia', { providerId: 'mart', modelId: 'e', kind: 'image', prompt: 'Make it blue', images: [path, path], requestId: 'reply-1' }) as Promise<ProviderGenerateMediaResult>
      await vi.advanceTimersByTimeAsync(5000)

      expect(await result).toStrictEqual({ media: [{ bytes: JPEG_IMAGE, mediaType: 'image/jpeg' }], clips: [], cost: 0.012 })
      expect(streamRequests.map(({ url }) => url)).toStrictEqual([UPLOAD_URL, UPLOAD_URL, `${MEDIA_BASE_URL}/images/generations`, `${MEDIA_BASE_URL}/tasks/task-1?language=en`, HOSTED_IMAGE_URL])
      expect(jsonBody(streamRequests[2])).toStrictEqual({ model: 'e', prompt: 'Make it blue', image_urls: UPLOADED })
      expect(streamRequests[4].headers).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the price of an image', () => {
  const quote = (providerId: string, modelId: string, kind: string, parameters: Record<string, unknown> = {}) =>
    sbp('dez.provider/mediaQuote', { providerId, modelId, kind, parameters }) as Promise<ProviderMediaQuote | null>
  // An image request, and each step of it with the count of the image
  // requests that went before it.
  async function generateImage(providerId: string, modelId: string): Promise<[ProviderGenerateMediaResult, Array<[MediaProgress, number]>]> {
    const steps: Array<[MediaProgress, number]> = []
    const onProgress = (progress: MediaProgress) => steps.push([progress, streamRequests.length])
    const result = await sbp('dez.provider/generateMedia', { providerId, modelId, kind: 'image', prompt: 'A red fox', onProgress }) as ProviderGenerateMediaResult
    return [result, steps]
  }

  // A model in the model cache, as a model check leaves it.
  function cacheModel(providerId: string, model: Record<string, unknown>, entry: unknown, mediaEntry?: unknown) {
    sbp('dez.model/modelCache/applyProviderResult', providerId, {
      ok: true,
      models: [{ name: 'M', provider: providerId, ...model }],
      entries: new Map([[model.id, entry]]),
      ...(mediaEntry !== undefined && { mediaEntries: new Map([[model.id, mediaEntry]]) }),
    })
  }

  beforeEach(() => {
    for (const [id, format] of [['media', 'venice'], ['routed', 'openrouter']]) {
      sbp('dez.model/customProviders/save', {
        id,
        name: 'Media server',
        baseUrl: MEDIA_BASE_URL,
        apiFormat: 'openai',
        models: [],
        fetchModels: true,
        auth: 'apiKey',
        mediaApi: { format },
      })
    }
  })

  describe('from the prices of the model entry', () => {
    // Every Venice image model repeats the upscale prices.
    const upscale = { '2x': { usd: 0.02, diem: 0.02 }, '4x': { usd: 0.08, diem: 0.08 } }
    const pricing = (prices: Record<string, unknown>) => ({ id: 'm', model_spec: { pricing: { ...prices, upscale } } })

    it('gives the price of the scale of an upscale, and sends no request', async () => {
      cacheModel('media', { id: 'm', request: 'upscale', parameters: [{ name: 'scale', label: 'Scale', options: [2, 4], default: 2 }] }, pricing({ generation: { usd: 0.01 } }))

      expect([await quote('media', 'm', 'upscale'), await quote('media', 'm', 'upscale', { scale: 4 })]).toStrictEqual([{ usd: 0.02 }, { usd: 0.08 }])
      expect(httpRequests).toStrictEqual([])
    })

    it('gives the one price of a new image or an edit', async () => {
      cacheModel('media', { id: 'm', request: 'image' }, pricing({ generation: { usd: 0.01 }, inpaint: { usd: 0.04 } }))
      expect(await quote('media', 'm', 'image')).toStrictEqual({ usd: 0.01 })

      cacheModel('media', { id: 'm', request: 'imageEdit' }, pricing({ inpaint: { usd: 0.04 } }))
      expect(await quote('media', 'm', 'imageEdit')).toStrictEqual({ usd: 0.04 })
    })

    // The values of the request choose the price, as the model check left
    // the parameter of the resolution with no default.
    it('gives the price of the resolution of the request, and none with no resolution', async () => {
      cacheModel('media', { id: 'm', request: 'image', parameters: [{ name: 'resolution', label: 'Resolution', options: ['1K', '4K'] }] }, pricing({ resolutions: { '1K': { usd: 0.01 }, '4K': { usd: 0.05 } } }))

      expect([await quote('media', 'm', 'image', { resolution: '4K' }), await quote('media', 'm', 'image')]).toStrictEqual([{ usd: 0.05 }, null])
      expect(httpRequests).toStrictEqual([])
    })

    it('tells the price of a request when it goes, and gives it as the cost of the request', async () => {
      cacheModel('media', { id: 'm', request: 'image' }, pricing({ generation: { usd: 0.01 } }))

      const [result, steps] = await generateImage('media', 'm')

      expect([result.cost, steps]).toStrictEqual([0.01, [[{ phase: 'sent', jobId: null, quote: 0.01 }, 0]]])
      expect(httpRequests).toStrictEqual([])
    })
  })

  describe('from the price records of the model', () => {
    const RECORDS_URL = `${MEDIA_BASE_URL}/images/models/acme/pic/endpoints`
    const mediaEntry = { id: 'acme/pic', supported_parameters: { resolution: { type: 'enum', values: ['1K', '2K', '4K'] } } }
    const record = (cost: number, variant?: string) => ({ billable: 'output_image', unit: 'image', cost_usd: cost, ...(variant && { variant }) })
    const endpoints = (pricing: unknown[]) => ({ id: 'acme/pic', endpoints: [{ pricing }, { pricing }] })

    beforeEach(() => {
      cacheModel('routed', { id: 'acme/pic', request: 'image', parameters: [{ name: 'resolution', label: 'Resolution', options: ['1K', '2K', '4K'] }] }, { id: 'acme/pic' }, mediaEntry)
    })

    it('asks for the records, and gives them with the price of the request\'s resolution, else of the resolutions with no record', async () => {
      const records = endpoints([record(0.13), record(0.17, '4k'), { billable: 'input_image', unit: 'image', cost_usd: 0 }])
      httpAnswers.set(RECORDS_URL, { status: 200, json: records })

      expect([
        await quote('routed', 'acme/pic', 'image', { resolution: '4K' }),
        await quote('routed', 'acme/pic', 'image', { resolution: '2K' }),
        await quote('routed', 'acme/pic', 'image'),
      ]).toStrictEqual([{ usd: 0.17, records }, { usd: 0.13, records }, { usd: 0.13, records }])
      expect(httpRequests.map(({ method, url, timeoutMs }) => [method, url, timeoutMs])).toStrictEqual(Array(3).fill(['GET', RECORDS_URL, 20_000]))
    })

    it.each([
      ['a record that costs by another unit', [record(0.04), { billable: 'input_image', unit: 'image', cost_usd: 0.01 }]],
      ['a variant that is no resolution of the model', [record(0.04), record(0.08, 'high_resolution')]],
      ['two records of one variant', [record(0.04, '1k'), record(0.08, '1k')]],
    ])('gives only the records for %s', async (_name, pricing) => {
      const records = endpoints(pricing)
      httpAnswers.set(RECORDS_URL, { status: 200, json: records })

      expect(await quote('routed', 'acme/pic', 'image', { resolution: '1K' })).toStrictEqual({ records })
    })

    it('gives only the records when the providers of the model have different prices', async () => {
      const records = { id: 'acme/pic', endpoints: [{ pricing: [record(0.04)] }, { pricing: [record(0.05)] }] }
      httpAnswers.set(RECORDS_URL, { status: 200, json: records })

      expect(await quote('routed', 'acme/pic', 'image')).toStrictEqual({ records })
    })

    it('rejects when the provider refuses the records request', async () => {
      httpAnswers.set(RECORDS_URL, { status: 404, json: { error: 'No model' } })

      await expect(quote('routed', 'acme/pic', 'image')).rejects.toThrow('Details: HTTP 404: No model')
    })

    it('asks for the records before an image request, and gives the price that the answer tells over the quote', async () => {
      httpAnswers.set(RECORDS_URL, { status: 200, json: endpoints([record(0.13)]) })

      const [result, steps] = await generateImage('routed', 'acme/pic')

      expect([result.cost, steps]).toStrictEqual([ANSWERED_IMAGE_COST, [[{ phase: 'sent', jobId: null, quote: 0.13 }, 0]]])
      expect(httpRequests.map(({ url }) => url)).toStrictEqual([RECORDS_URL])
    })
  })
})

describe('known model limits', () => {
  const WAN = { id: 'wan-2-7-text-to-video', name: 'Wan 2.7', request: 'video' }
  const limits = (providerId: string) => (sbp('dez.provider/knownLimits', providerId, WAN.id) as KnownLimit[]).map(({ limit }) => limit)

  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'proxy',
      name: 'Proxy',
      baseUrl: MEDIA_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
      mediaApi: { format: 'venice' },
    })
  })

  // The limit of the Venice video queue is for the video request kinds.
  it('gives the limits of the provider\'s media format for the request kind of the cached model', () => {
    expect(limits('proxy')).toStrictEqual([])

    for (const providerId of ['proxy', 'local']) {
      sbp('dez.model/modelCache/applyProviderResult', providerId, { ok: true, models: [{ ...WAN, provider: providerId }] })
    }

    expect([limits('proxy'), limits('local')]).toStrictEqual([[{ maxBodyMB: 35 }], []])
  })

  // The row tells the model why Dez refuses a message with more images.
  it('gives last the image count that a refusal of the provider told, with the name of the provider', () => {
    sbp('dez.model/modelCache/applyProviderResult', 'proxy', {
      ok: true,
      models: [{ ...WAN, provider: 'proxy' }],
      entries: new Map([[WAN.id, { id: WAN.id }]]),
    })
    sbp('dez.model/modelCache/learnImageLimit', 'proxy', WAN.id, 1)
    const rows = sbp('dez.provider/knownLimits', 'proxy', WAN.id) as KnownLimit[]

    expect(rows.map(({ limit }) => limit)).toStrictEqual([{ maxBodyMB: 35 }, { maxImages: 1 }])
    expect(rows[1].source).toContain('Proxy')
  })
})

describe('provider error messages', () => {
  // Settings gives custom providers UUID ids, which the user never sees.
  const uuid = 'b7e3a1c2-5d4f-4e6a-9c8b-1a2b3c4d5e6f'

  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: uuid,
      name: 'Broken server',
      baseUrl: FAILING_BASE_URL,
      apiFormat: 'openai',
      models: [],
      fetchModels: true,
      auth: 'apiKey',
    })
  })

  const chatInput = {
    providerId: uuid,
    modelId: 'served-model',
    messages: [{ role: 'user', content: 'Hi' }],
    onToken: () => {},
  }

  it('name a custom provider whose server fails by its name, not its id', async () => {
    const result = await sbp('dez.provider/listModelsResult', uuid) as ProviderModelsResult
    const chatError = await sbp('dez.provider/streamChat', chatInput).catch((error: Error) => error)

    expect(result.ok).toBe(false)
    expect(result.error).toContain('Broken server')
    expect(result.error).not.toContain(uuid)
    expect(chatError).toBeInstanceOf(Error)
    expect((chatError as Error).message).toContain('Broken server')
    expect((chatError as Error).message).not.toContain(uuid)
  })

  it('do not show the id of a deleted provider that a tab still uses', async () => {
    sbp('dez.model/customProviders/remove', uuid)
    const chatError = await sbp('dez.provider/streamChat', chatInput).catch((error: Error) => error)

    expect(chatError).toBeInstanceOf(Error)
    expect((chatError as Error).message).not.toContain(uuid)
    expect(streamRequests).toEqual([])
  })
})

describe('model display names', () => {
  beforeEach(() => {
    sbp('dez.model/customProviders/save', {
      id: 'named',
      name: 'Named server',
      baseUrl: 'http://localhost:8081/v1',
      apiFormat: 'openai',
      models: [{ id: 'alpha', name: 'Alpha One' }, { id: 'beta' }],
      fetchModels: true,
      auth: 'apiKey',
    })
    // As if the last fetch ran before the config named `alpha`.
    sbp('dez.model/modelCache/applyProviderResult', 'named', {
      ok: true,
      models: [
        { id: 'alpha', name: 'alpha (served)', provider: 'named', readableName: 'Alpha Readable' },
        { id: 'beta', name: 'Beta Two', provider: 'named' },
        { id: 'vendor/gamma', name: 'Gamma', provider: 'named' },
      ],
    })
    sbp('dez.model/modelCache/applyProviderResult', 'gone', {
      ok: true,
      models: [{ id: 'delta', name: 'Delta', provider: 'gone' }],
    })
  })

  const names = () => sbp('dez.provider/modelDisplayNames') as ModelDisplayNames

  it('prefer a name set in the provider config over the cached name', () => {
    expect(names().models.get('named/alpha')).toBe('Alpha One')
  })

  it('use the cached name when the config sets none', () => {
    expect(names().models.get('named/beta')).toBe('Beta Two')
    expect(names().models.get('named/vendor/gamma')).toBe('Gamma')
  })

  it('have no entry for a model that is neither configured nor cached', () => {
    expect(names().models.has('named/epsilon')).toBe(false)
  })

  it('take the readable names from the cache, also for a model that the config names', () => {
    expect([...names().readableNames]).toStrictEqual([['named/alpha', 'Alpha Readable']])
  })

  it('name known providers and have no entry for an unknown provider', () => {
    expect(names().providers.get('named')).toBe('Named server')
    expect(names().providers.get('openrouter')).toBe('OpenRouter')
    expect(names().providers.has('gone')).toBe(false)
  })
})
