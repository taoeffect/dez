import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExplainedError } from '../../utils/errorText'
import { base64ToBytes, bytesToBase64 } from '../../utils/base64'
import type { NativeHttpResponseHead } from '../../utils/protocol/nativeHttp'
import type { MediaEntryPaths } from './config'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import { MEDIA_FORMATS, NO_VIDEO_LENGTH_MESSAGE, type ClipFormat, type ClipQuoteFormat, type ImageAnswerFormat, type InputClipPart } from './mediaFormats'
import { effectiveParameterValues, type ModelParameter, type ParameterValues } from './modelParameters'
import { thrownError } from './testing'
import type { ChatImagePart, ClipKind, MediaKind } from './types'

const venice = MEDIA_FORMATS.venice.images as ImageAnswerFormat
const veniceClips = MEDIA_FORMATS.venice.clips as ClipFormat
const openRouterClips = MEDIA_FORMATS.openrouter.clips as ClipFormat
const openRouterImages = MEDIA_FORMATS.openrouter.images as ImageAnswerFormat

const VENICE_URL = 'https://api.venice.ai/api/v1'
const OPENROUTER_URL = 'https://openrouter.ai/api/v1'

// The first bytes of each stored image type, and a few more.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 1])
const GIF = new TextEncoder().encode('GIF89a\x01\x00')
const WEBP = new TextEncoder().encode('RIFF\x0c\x00\x00\x00WEBPVP8 ')
// A RIFF file that is not an image.
const WAV = new TextEncoder().encode('RIFF\x0c\x00\x00\x00WAVEfmt ')

const head = (contentType: string): NativeHttpResponseHead => ({ status: 200, headers: { 'content-type': contentType } })
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

// The parameters with no labels: a label is UI text.
function withoutLabels(parameters: ModelParameter[]): Omit<ModelParameter, 'label'>[] {
  return parameters.map(({ label: _label, ...parameter }) => parameter)
}

// The parameters of a model with no labels; `paths` as the provider's
// `mediaApi.modelEntryPaths` give them.
function parameters(format: ClipFormat, kind: ClipKind, entry: unknown, mediaEntry?: unknown, paths: MediaEntryPaths = {}): Omit<ModelParameter, 'label'>[] {
  return withoutLabels(format.parameters(kind, entry, mediaEntry, paths))
}

// Two input images, and each one as the data URL that a request sends.
const IMAGES: ChatImagePart[] = [
  { type: 'image', mediaType: 'image/png', data: bytesToBase64(PNG) },
  { type: 'image', mediaType: 'image/jpeg', data: bytesToBase64(JPEG) },
]
const PNG_URL = `data:image/png;base64,${bytesToBase64(PNG)}`
const JPEG_URL = `data:image/jpeg;base64,${bytesToBase64(JPEG)}`

// The "Images as" parameter of an OpenRouter video model, with no label.
const IMAGES_AS_FRAMES = { name: 'images_as', options: ['frames', 'references'], default: 'frames' }
const IMAGES_AS_REFERENCES = { name: 'images_as', options: ['references'], default: 'references' }

// Two video and two audio clips of a video request: their bytes as base64,
// and each one as the data URL that a JSON request sends. Each test gives a
// clip its use.
const VIDEOS = ['VjE=', 'VjI=']
const AUDIOS = ['QTE=', 'QTI=']
const VIDEO_URLS = VIDEOS.map((data) => `data:video/mp4;base64,${data}`)
const AUDIO_URLS = AUDIOS.map((data) => `data:audio/mpeg;base64,${data}`)
const clip = (kind: InputClipPart['kind'], use: InputClipPart['use'], data: string): InputClipPart =>
  ({ kind, use, mediaType: kind === 'audio' ? 'audio/mpeg' : 'video/mp4', bytes: base64ToBytes(data) })

// A Venice price record: the same number in USD and in DIEM.
const venicePrice = (usd: number) => ({ usd, diem: usd })
// The upscale prices of a Venice image model.
const VENICE_UPSCALE = { '2x': venicePrice(0.02), '4x': venicePrice(0.08) }

describe('venice media requests', () => {
  it('asks /image/generate for a WebP image with no watermark and no safe mode', () => {
    expect(venice.request('image', 'https://api.venice.ai/api/v1/', 'z-image-turbo', { prompt: 'A red fox', images: [], values: {} })).toStrictEqual({
      url: 'https://api.venice.ai/api/v1/image/generate',
      body: { model: 'z-image-turbo', prompt: 'A red fox', format: 'webp', hide_watermark: true, safe_mode: false },
    })
  })

  // The endpoint has no `hide_watermark` field, and its schema takes no
  // unknown field.
  it('sends an edit to /image/multi-edit with `modelId`, the images as data URLs in order, and no safe mode', () => {
    expect(venice.request('imageEdit', 'https://api.venice.ai/api/v1', 'qwen-image-2-1-turbo-edit', { prompt: 'Make it blue', images: IMAGES, values: {} })).toStrictEqual({
      url: 'https://api.venice.ai/api/v1/image/multi-edit',
      body: { modelId: 'qwen-image-2-1-turbo-edit', prompt: 'Make it blue', images: [PNG_URL, JPEG_URL], safe_mode: false },
    })
  })

  it.each([
    ['image', '/image/generate', { model: 'krea-3', prompt: 'A red fox', format: 'webp', hide_watermark: true, safe_mode: false }],
    ['imageEdit', '/image/multi-edit', { modelId: 'krea-3', prompt: 'A red fox', images: [PNG_URL], safe_mode: false }],
  ] as const)('sends the parameter values of a %s request with its fixed fields', (kind, path, fixed) => {
    const values = { aspect_ratio: '16:9', resolution: '2K', quality: 'high' }

    expect(venice.request(kind, VENICE_URL, 'krea-3', { prompt: 'A red fox', images: [IMAGES[0]], values })).toStrictEqual({
      url: `${VENICE_URL}${path}`,
      body: { ...fixed, ...values },
    })
  })

  // The schema has no prompt and no model field.
  it('sends an upscale to /image/upscale with the image as bare base64 and the values, and no prompt or model', () => {
    const input = { prompt: 'Make it larger', images: [IMAGES[1]], values: { scale: 4, creativity: 0.005 } }

    expect(venice.request('upscale', `${VENICE_URL}/`, 'upscaler', input)).toStrictEqual({
      url: `${VENICE_URL}/image/upscale`,
      body: { scale: 4, creativity: 0.005, image: bytesToBase64(JPEG) },
    })
  })
})

describe('venice image parameters', () => {
  // Rules of the request (the docs), so a model with no entry has them too.
  it('gives an upscale model a scale of 2 or 4 and a creativity of 0 to 0.02, whose defaults a request sends', () => {
    const upscale = venice.parameters?.('upscale', undefined, undefined) ?? []

    expect(withoutLabels(upscale)).toStrictEqual([
      { name: 'scale', options: [2, 4], default: 2 },
      { name: 'creativity', min: 0, max: 0.02, step: 0.001, anyNumber: true, default: 0.01 },
    ])
    expect(effectiveParameterValues(upscale)).toStrictEqual({ scale: 2, creativity: 0.01 })
  })

  // The constraints of `krea-3` (2026-11-11), with fewer aspect ratios.
  const KREA = {
    aspectRatios: ['1:1', '16:9', '9:16'],
    resolutions: ['1K', '2K', '4K'],
    qualities: ['medium', 'high'],
    defaultAspectRatio: '1:1',
    defaultResolution: '1K',
    defaultQuality: 'high',
  }
  const imageParameters = (kind: 'image' | 'imageEdit', constraints: Record<string, unknown>) =>
    withoutLabels(venice.parameters?.(kind, { id: 'm', model_spec: { constraints } }, undefined) ?? [])

  it.each(['image', 'imageEdit'] as const)('gives a %s model the aspect ratios, resolutions, and qualities of its entry, with their defaults', (kind) => {
    expect(imageParameters(kind, KREA)).toStrictEqual([
      { name: 'aspect_ratio', options: ['1:1', '16:9', '9:16'], default: '1:1' },
      { name: 'resolution', options: ['1K', '2K', '4K'], default: '1K' },
      { name: 'quality', options: ['medium', 'high'], default: 'high' },
    ])
  })

  // `qwen-image-2-1-turbo-edit` (2026-11-11): an edit with no aspect ratio
  // takes the one of its first image, so the list names no default.
  it('gives a list with no default no default', () => {
    expect(imageParameters('imageEdit', { aspectRatios: ['auto', '1:1'], resolutions: ['1K', '2K'], defaultResolution: '1K', maxInputImages: 6 })).toStrictEqual([
      { name: 'aspect_ratio', options: ['auto', '1:1'] },
      { name: 'resolution', options: ['1K', '2K'], default: '1K' },
    ])
  })

  it('gives no default that is not in its list, and no row for an empty list', () => {
    expect(imageParameters('image', { aspectRatios: ['1:1', '16:9'], defaultAspectRatio: '4:3', resolutions: [], defaultResolution: '1K', qualities: ['low'] })).toStrictEqual([
      { name: 'aspect_ratio', options: ['1:1', '16:9'] },
      { name: 'quality', options: ['low'] },
    ])
  })

  // The constraints of `venice-sd35` and `z-image-turbo` (2026-11-14): a
  // size in pixels, a multiple of the divisor, at most 1280.
  it.each([
    [16, 1280],
    [8, 1280],
    [24, 1272],
  ])('gives an image model with a size in pixels (divisor %i) a width and a height up to %i, with the default 1024 on a step', (divisor, max) => {
    const side = { min: divisor, max, step: divisor, ...(1024 % divisor === 0 && { default: 1024 }) }
    expect(imageParameters('image', { promptCharacterLimit: 1500, steps: { default: 25, max: 30 }, widthHeightDivisor: divisor })).toStrictEqual([
      { name: 'width', ...side },
      { name: 'height', ...side },
    ])
  })

  // The Qwen family lists aspect ratios with a divisor of 1, and refuses a
  // width and a height.
  it('gives no width and no height to a model with aspect ratios, to an edit, and to a model with no divisor', () => {
    expect(imageParameters('image', { aspectRatios: ['1:1', '16:9'], widthHeightDivisor: 1 }).map((row) => row.name)).toStrictEqual(['aspect_ratio'])
    expect(imageParameters('imageEdit', { widthHeightDivisor: 16 })).toStrictEqual([])
    for (const kind of ['image', 'imageEdit'] as const) expect(venice.parameters?.(kind, { id: 'm', model_spec: {} }, undefined)).toStrictEqual([])
  })
})

describe('venice image quotes', () => {
  const usd = (kind: 'image' | 'imageEdit', pricing: Record<string, unknown>, values: ParameterValues = {}) =>
    venice.quote?.usd(kind, values, { entry: { id: 'm', model_spec: { pricing } }, mediaEntry: undefined, records: undefined, priceAnswer: undefined })
  // The prices of `krea-3` (2026-11-11).
  const KREA_PRICES = {
    resolutions: { '1K': venicePrice(0.07), '2K': venicePrice(0.1), '4K': venicePrice(0.15) },
    quality: {
      '1K': { medium: venicePrice(0.04), high: venicePrice(0.07) },
      '2K': { medium: venicePrice(0.08), high: venicePrice(0.1) },
      '4K': { medium: venicePrice(0.13), high: venicePrice(0.15) },
    },
    upscale: VENICE_UPSCALE,
  }
  // The prices of `seedream-v5-5` (2026-11-11): no `generation` price.
  const SEEDREAM_PRICES = { resolutions: { '1K': venicePrice(0.0255), '1.5K': venicePrice(0.034), '2K': venicePrice(0.051) }, upscale: VENICE_UPSCALE }

  it('gives the price of the resolution and the quality of a request', () => {
    expect([
      usd('image', KREA_PRICES, { resolution: '1K', quality: 'high' }),
      usd('image', KREA_PRICES, { resolution: '4K', quality: 'medium' }),
    ]).toStrictEqual([0.07, 0.13])
  })

  // A resolution such as `1.5K` holds a dot.
  it('gives the price of the resolution of a request', () => {
    expect([
      usd('image', SEEDREAM_PRICES, { resolution: '1.5K' }),
      usd('imageEdit', { inpaint: venicePrice(0.02), resolutions: { '1K': venicePrice(0.02), '2K': venicePrice(0.03) } }, { resolution: '2K' }),
    ]).toStrictEqual([0.034, 0.03])
  })

  it.each([
    ['with no resolution', SEEDREAM_PRICES, {}],
    ['with a resolution that the table does not have', SEEDREAM_PRICES, { resolution: '4K' }],
    ['with no quality', KREA_PRICES, { resolution: '1K' }],
    ['with a resolution that is a key of every object', SEEDREAM_PRICES, { resolution: 'constructor' }],
  ])('gives no price of a request %s', (_name, pricing, values) => {
    expect(usd('image', pricing, values)).toBeUndefined()
  })

  // `seedream-v5-5-edit` (2026-11-11): each image past the included ones
  // costs more, and a quote does not know the count of the images.
  it('gives no price for a model whose price depends on the count of the input images', () => {
    const pricing = {
      inpaint: venicePrice(0.0255),
      resolutions: { '1K': venicePrice(0.0255), '2K': venicePrice(0.051) },
      inputImages: { included: 0, additional: venicePrice(0.0102) },
    }

    expect(usd('imageEdit', pricing, { resolution: '1K' })).toBeUndefined()
  })
})

describe('venice input image limits', () => {
  const MAX_BYTES = 25 * 1024 ** 2

  it.each([
    ['an image just under the pixel cap', { width: 4096, height: 4095 }, MAX_BYTES],
    ['an image whose size is not known', null, 1000],
  ])('takes %s', (_name, size, byteLength) => {
    expect(venice.inputImageProblem?.('upscale', size, byteLength)).toBeUndefined()
  })

  it('refuses an upscale of an image that is at the pixel cap, and tells what to do', () => {
    expect(venice.inputImageProblem?.('upscale', { width: 2048, height: 8192 }, 1000))
      .toBe('The image has 2048 × 8192 pixels, and an upscale makes images of at most 16,777,216 pixels (4096 × 4096), so this image cannot get larger. Use an image with fewer pixels.')
  })

  it('refuses an upscale of a file over 25 MB, and tells what to do', () => {
    expect(venice.inputImageProblem?.('upscale', { width: 512, height: 512 }, MAX_BYTES + 200_000))
      .toBe('The image file has 25.2 MB, and the upscale API takes files of at most 25 MB. Use a smaller file of the image, such as a JPEG.')
  })

  it('has no limit of its own for an edit', () => {
    expect(venice.inputImageProblem?.('imageEdit', { width: 8192, height: 8192 }, MAX_BYTES * 2)).toBeUndefined()
  })
})

describe('venice media responses', () => {
  it('reads every image of a JSON answer, each with the type of its bytes', () => {
    const body = json({ id: 'generate-1', images: [bytesToBase64(WEBP), bytesToBase64(PNG)], timing: {} })

    expect(venice.parseResponse('image', head('application/json; charset=utf-8'), body)).toStrictEqual({
      media: [
        { bytes: WEBP, mediaType: 'image/webp' },
        { bytes: PNG, mediaType: 'image/png' },
      ],
    })
  })

  it.each([
    ['image/png', PNG],
    ['image/jpeg', JPEG],
    ['image/gif', GIF],
    ['image/webp', WEBP],
  ] as const)('takes a binary answer as one %s image', (mediaType, bytes) => {
    expect(venice.parseResponse('imageEdit', head(mediaType), bytes)).toStrictEqual({ media: [{ bytes, mediaType }] })
  })

  it('takes the type of a binary answer from its bytes, not from its header', () => {
    expect(venice.parseResponse('imageEdit', head('image/png'), JPEG)).toStrictEqual({ media: [{ bytes: JPEG, mediaType: 'image/jpeg' }] })
    expect(venice.parseResponse('imageEdit', { status: 200, headers: {} }, PNG)).toStrictEqual({ media: [{ bytes: PNG, mediaType: 'image/png' }] })
  })

  it.each([
    ['a JSON answer with no images', head('application/json'), json({ id: 'generate-1', images: [] }), 'The answer holds no image.'],
    ['a JSON answer with no images list', head('application/json'), json({ error: 'busy' }), 'The answer holds no image.'],
    ['a JSON answer that does not parse', head('application/json'), new TextEncoder().encode('{"images": ['), 'The answer is not valid JSON.'],
    ['an image that is not base64', head('application/json'), json({ images: [`data:image/png;base64,${bytesToBase64(PNG)}`] }), 'The image is not base64 text.'],
    ['an image that is not a string', head('application/json'), json({ images: [{ url: 'https://example.com/a.png' }] }), 'The image is not base64 text.'],
    ['a JSON image of a type that Dez does not store', head('application/json'), json({ images: [bytesToBase64(WAV)] }), 'The image is not a PNG, JPEG, GIF, WebP, or SVG image.'],
    ['a binary answer that is not an image', head('audio/wav'), WAV, 'The image is not a PNG, JPEG, GIF, WebP, or SVG image.'],
    ['an empty binary answer', head('image/png'), new Uint8Array(), 'The image is not a PNG, JPEG, GIF, WebP, or SVG image.'],
  ])('refuses %s as an answer that Dez cannot use', (_name, responseHead, body, message) => {
    expect(thrownError(() => venice.parseResponse('image', responseHead, body))).toStrictEqual(new UnusableAnswerError(message))
  })
})

describe('venice clip parameters', () => {
  const spec = (modelSpec: Record<string, unknown>) => ({ id: 'm', model_spec: modelSpec })
  const videoModel = (constraints: Record<string, unknown>) => spec({ constraints: { model_type: 'text-to-video', ...constraints } })
  // Every speech model takes the speed of the speech request's schema,
  // which has no step.
  const SPEECH_SPEED = { name: 'speed', min: 0.25, max: 4, step: 0.05, anyNumber: true }

  it('gives a speech model its voices, with no default voice', () => {
    expect(parameters(veniceClips, 'tts', spec({ voices: ['af_alloy', 'af_bella', 'af_alloy'] }))).toStrictEqual([
      { name: 'voice', options: ['af_alloy', 'af_bella'] },
      SPEECH_SPEED,
    ])
  })

  // `supports_custom_voice_id` of the entry: the model also takes a voice
  // id of its provider that the list does not hold. A model with a
  // `voice_cloning` record takes the handle of a cloned voice.
  it.each([
    ['says that it takes other voice ids', { supports_custom_voice_id: true }],
    ['can clone a voice', { supports_custom_voice_id: false, voice_cloning: { mode: 'zero_shot', retention_days: 7 } }],
  ])('gives a speech model that %s a voice list that takes another text', (_name, fields) => {
    expect(parameters(veniceClips, 'tts', spec({ voices: ['Aria', 'Roger'], ...fields }))).toStrictEqual([
      { name: 'voice', options: ['Aria', 'Roger'], custom: true },
      SPEECH_SPEED,
    ])
  })

  // The API answers 400 for another voice.
  it('gives a speech model that says that it takes no other voice id a closed voice list', () => {
    expect(parameters(veniceClips, 'tts', spec({ voices: ['Aria', 'Roger'], supports_custom_voice_id: false, voice_cloning: null }))).toStrictEqual([
      { name: 'voice', options: ['Aria', 'Roger'] },
      SPEECH_SPEED,
    ])
  })

  it('gives a speech model its formats that have a file type, with its own default format', () => {
    const model = spec({ voices: ['af_alloy'], default_format: 'wav', supported_formats: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'] })

    expect(parameters(veniceClips, 'tts', model)).toStrictEqual([
      { name: 'voice', options: ['af_alloy'] },
      { name: 'response_format', options: ['mp3', 'opus', 'aac', 'flac', 'wav'], default: 'wav' },
      SPEECH_SPEED,
    ])
  })

  // With no format, Venice answers in the model's default, which can be a
  // type that Dez cannot make a file of (raw PCM).
  it.each([
    ['has no file type', 'pcm'],
    ['is not in the list of the model', 'mp3'],
    ['is not a format that Dez knows', 'ogg'],
    ['is missing', undefined],
  ])('gives a speech format the first format that has a file type when the default of the model %s', (_name, defaultFormat) => {
    expect(parameters(veniceClips, 'tts', spec({ default_format: defaultFormat, supported_formats: ['pcm', 'ogg', 'flac', 'wav'] }))).toStrictEqual([
      { name: 'response_format', options: ['flac', 'wav'], default: 'flac' },
      SPEECH_SPEED,
    ])
  })

  // The speed is a field of the speech request, not of the entry.
  it('gives a speech model with no entry only the speed, with no default', () => {
    expect(parameters(veniceClips, 'tts', undefined)).toStrictEqual([SPEECH_SPEED])
  })

  it.each(['music', 'video', 'imageToVideo'] as const)('gives a %s model with no entry no parameters', (kind) => {
    expect(parameters(veniceClips, kind, undefined)).toStrictEqual([])
  })

  it('gives a music model the speed range of its entry, with its own default speed', () => {
    expect(parameters(veniceClips, 'music', spec({ supports_speed: true, min_speed: 0.7, max_speed: 1.2, default_speed: 1 }))).toStrictEqual([
      { name: 'speed', min: 0.7, max: 1.2, step: 0.05, anyNumber: true, default: 1 },
    ])
  })

  it.each([
    ['does not say that it takes a speed', { min_speed: 0.7, max_speed: 1.2, default_speed: 1 }],
    ['says that it takes no speed', { supports_speed: false, min_speed: 0.7, max_speed: 1.2 }],
    ['has only one end of the range', { supports_speed: true, min_speed: 0.7 }],
    ['has a range that ends where it starts', { supports_speed: true, min_speed: 1, max_speed: 1 }],
    ['has a range from zero', { supports_speed: true, min_speed: 0, max_speed: 2 }],
  ])('gives a music model that %s no speed', (_name, modelSpec) => {
    expect(parameters(veniceClips, 'music', spec(modelSpec))).toStrictEqual([])
  })

  it('gives a music speed no default when the default of the model is out of the range', () => {
    expect(parameters(veniceClips, 'music', spec({ supports_speed: true, min_speed: 0.5, max_speed: 2, default_speed: 3 }))).toStrictEqual([
      { name: 'speed', min: 0.5, max: 2, step: 0.05, anyNumber: true },
    ])
  })

  it('gives a music model a switch for each on/off field that its entry says it takes, with no default', () => {
    const model = spec({ supports_force_instrumental: true, supports_lyrics_optimizer: true, supports_loop: true })

    expect(parameters(veniceClips, 'music', model)).toStrictEqual([
      { name: 'force_instrumental' },
      { name: 'lyrics_optimizer' },
      { name: 'loop' },
    ])
  })

  // The API refuses a field that the model does not take.
  it('gives a music model no switch for a field that its entry does not say it takes', () => {
    const model = spec({ supports_force_instrumental: false, supports_lyrics_optimizer: 'yes', supports_lyrics: true, lyrics_required: true })

    expect(parameters(veniceClips, 'music', model)).toStrictEqual([])
  })

  it('orders the parameters of a music model: length, voice, speed, switches', () => {
    const model = spec({
      supports_loop: true,
      supports_speed: true,
      min_speed: 0.5,
      max_speed: 2,
      voices: ['Aria'],
      min_duration: 1,
      max_duration: 22,
    })

    expect(parameters(veniceClips, 'music', model).map((parameter) => parameter.name)).toStrictEqual(['duration_seconds', 'voice', 'speed', 'loop'])
  })

  it('gives a music model each whole second of its range, with its own default length', () => {
    expect(parameters(veniceClips, 'music', spec({ min_duration: 1, max_duration: 30, default_duration: 5 }))).toStrictEqual([
      { name: 'duration_seconds', min: 1, max: 30, default: 5 },
    ])
  })

  it('gives a music model its list of lengths in place of the range', () => {
    expect(parameters(veniceClips, 'music', spec({ min_duration: 60, max_duration: 210, default_duration: 90, duration_options: [60, 90, 120] }))).toStrictEqual([
      { name: 'duration_seconds', options: [60, 90, 120], default: 90 },
    ])
  })

  it.each([
    ['out of the range', { min_duration: 3, max_duration: 10, default_duration: 60 }],
    ['not there', { min_duration: 3, max_duration: 10 }],
  ])('gives a music length no default when the default of the model is %s', (_name, modelSpec) => {
    expect(parameters(veniceClips, 'music', spec(modelSpec))).toStrictEqual([{ name: 'duration_seconds', min: 3, max: 10 }])
  })

  it.each([
    ['no range', {}],
    ['only one end of the range', { min_duration: 1 }],
    ['a range that ends before it starts', { min_duration: 10, max_duration: 1 }],
    ['a range of part seconds', { min_duration: 0.5, max_duration: 10 }],
  ])('gives a music model with %s no length', (_name, modelSpec) => {
    expect(parameters(veniceClips, 'music', spec(modelSpec))).toStrictEqual([])
  })

  it('gives a music model its voices, with its default voice when the list has it', () => {
    expect([
      parameters(veniceClips, 'music', spec({ voices: ['Aria', 'Kai'], default_voice: 'Kai' })),
      parameters(veniceClips, 'music', spec({ voices: ['Aria', 'Kai'], default_voice: 'Zed' })),
    ]).toStrictEqual([
      [{ name: 'voice', options: ['Aria', 'Kai'], default: 'Kai' }],
      [{ name: 'voice', options: ['Aria', 'Kai'] }],
    ])
  })

  // The ElevenLabs speech models of the queue request (2026-11-15).
  it('gives a music model that takes other voice ids a voice list that takes another text, and a closed list without that', () => {
    const voices = { voices: ['Aria', 'Roger'], default_voice: 'Aria' }

    expect([
      parameters(veniceClips, 'music', spec({ ...voices, supports_custom_voice_id: true })),
      parameters(veniceClips, 'music', spec({ ...voices, supports_custom_voice_id: false })),
    ]).toStrictEqual([
      [{ name: 'voice', options: ['Aria', 'Roger'], default: 'Aria', custom: true }],
      [{ name: 'voice', options: ['Aria', 'Roger'], default: 'Aria' }],
    ])
  })

  it('gives a video model its lengths and resolutions from low to high with the lowest as the default, and its first aspect ratio', () => {
    const model = videoModel({ durations: ['10s', '5s', '8s'], aspect_ratios: ['16:9', '9:16'], resolutions: ['1080p', '480p', '720p'] })

    expect(parameters(veniceClips, 'video', model)).toStrictEqual([
      { name: 'duration', options: ['5s', '8s', '10s'], default: '5s' },
      { name: 'resolution', options: ['480p', '720p', '1080p'], default: '480p' },
      { name: 'aspect_ratio', options: ['16:9', '9:16'], default: '16:9' },
    ])
  })

  it.each([
    ['line names in upper case and thousands', ['4K', '2k', '768P'], ['768P', '2k', '4K'], '768P'],
    ['names with no place in the order, which come last', ['true_1080p', '2x', '1080p', '720p'], ['720p', '1080p', 'true_1080p', '2x'], '720p'],
  ])('orders resolutions with %s', (_name, resolutions, options, lowest) => {
    expect(parameters(veniceClips, 'video', videoModel({ resolutions }))).toStrictEqual([{ name: 'resolution', options, default: lowest }])
  })

  it('gives a resolution no default when no name has a place in the order', () => {
    expect(parameters(veniceClips, 'video', videoModel({ resolutions: ['1x', '2x'] }))).toStrictEqual([{ name: 'resolution', options: ['1x', '2x'] }])
  })

  it('gives a video model that lists no resolution no resolution parameter', () => {
    expect(parameters(veniceClips, 'video', videoModel({ durations: ['5s'], aspect_ratios: ['auto'], resolutions: [] }))).toStrictEqual([
      { name: 'duration', options: ['5s'], default: '5s' },
      { name: 'aspect_ratio', options: ['auto'], default: 'auto' },
    ])
  })

  // Half of the image-to-video models list no aspect ratio, and the API
  // refuses the field for them.
  it('gives an image-to-video model that lists no aspect ratio no aspect ratio parameter', () => {
    const model = spec({ constraints: { model_type: 'image-to-video', durations: ['5s', '10s'], aspect_ratios: [], resolutions: ['720p', '1080p'] } })

    expect(parameters(veniceClips, 'imageToVideo', model)).toStrictEqual([
      { name: 'duration', options: ['5s', '10s'], default: '5s' },
      { name: 'resolution', options: ['720p', '1080p'], default: '720p' },
    ])
  })

  // The API makes sound when a request has no `audio` field.
  it.each(['video', 'imageToVideo'] as const)('gives a %s model that can leave the sound out an Audio switch that is on', (kind) => {
    expect(parameters(veniceClips, kind, videoModel({ audio: true, audio_configurable: true }))).toStrictEqual([{ name: 'audio', default: true }])
  })

  // The API refuses the field for these models.
  it.each([
    ['always makes sound', { audio: true, audio_configurable: false }],
    ['makes no sound', { audio: false, audio_configurable: false }],
    ['does not tell', { audio: true }],
  ])('gives a video model that %s no Audio switch', (_name, constraints) => {
    expect(parameters(veniceClips, 'video', videoModel(constraints))).toStrictEqual([])
  })

  // Most video-to-video models list only `Auto`, the length of the source
  // clip. The request leaves it out where the queue refuses it.
  it('gives a video-to-video model its one length as the default when no length has seconds', () => {
    const model = videoModel({ model_type: 'video', durations: ['Auto'], resolutions: ['1080p', '720p'], video_input: true })

    expect(parameters(veniceClips, 'videoToVideo', model)).toStrictEqual([
      { name: 'duration', options: ['Auto'], default: 'Auto' },
      { name: 'resolution', options: ['720p', '1080p'], default: '720p' },
    ])
  })

  // "Use upscale_factor instead of resolution for upscale models." The
  // entry lists no `1x`: "`1`, `2` (default), or `4`".
  it('gives a video upscale model its factors as numbers in place of resolutions, with the factor 1 of the same size', () => {
    const upscale = (resolutions: string[]) => videoModel({ model_type: 'video', durations: ['Auto'], resolutions, video_input: true })

    expect(parameters(veniceClips, 'videoToVideo', upscale(['2x', '4x']))).toStrictEqual([
      { name: 'duration', options: ['Auto'], default: 'Auto' },
      { name: 'upscale_factor', options: [1, 2, 4], default: 2 },
    ])
    expect(parameters(veniceClips, 'videoToVideo', upscale(['1x', '4x']))[1]).toStrictEqual({ name: 'upscale_factor', options: [1, 4], default: 1 })
  })

  it('gives the voice changer its voices with its default voice, and a noise switch that is off only when the entry tells of one', () => {
    const voices = { voice_changer: true, voices: ['Aria', 'Roger'], default_voice: 'Aria' }

    expect([
      parameters(veniceClips, 'voiceChange', spec({ ...voices, supports_background_noise_removal: true })),
      parameters(veniceClips, 'voiceChange', spec(voices)),
    ]).toStrictEqual([
      [{ name: 'voice', options: ['Aria', 'Roger'], default: 'Aria' }, { name: 'remove_background_noise' }],
      [{ name: 'voice', options: ['Aria', 'Roger'], default: 'Aria' }],
    ])
  })

  it('gives a voice changer that takes other voice ids a voice list that takes another text', () => {
    const model = spec({ voice_changer: true, voices: ['Aria', 'Roger'], default_voice: 'Aria', supports_custom_voice_id: true })

    expect(parameters(veniceClips, 'voiceChange', model)).toStrictEqual([{ name: 'voice', options: ['Aria', 'Roger'], default: 'Aria', custom: true }])
  })
})

describe('venice image rules', () => {
  const rules = (kind: MediaKind, constraints?: Record<string, unknown>) =>
    MEDIA_FORMATS.venice.imageRules?.(kind, constraints && { id: 'm', model_spec: { constraints } }, undefined)

  // https://docs.venice.ai/api-reference/endpoint/image/multi-edit
  it.each([
    ['tells its count', { maxInputImages: 6, combineImages: true }, 6],
    ['tells no count', { combineImages: true }, 3],
    ['tells no count and combines no images', { combineImages: false }, 1],
    ['tells a count that is not a whole number above 0', { maxInputImages: 0 }, 3],
    ['tells a count that is text', { maxInputImages: '6', combineImages: false }, 1],
  ])('takes as many images as the docs tell for an edit model that %s', (_name, constraints, maxImages) => {
    expect(rules('imageEdit', constraints)).toStrictEqual({ maxImages })
  })

  it('takes 3 images for an edit model with no entry', () => {
    expect(rules('imageEdit')).toStrictEqual({ maxImages: 3 })
  })

  it('takes a first and a last frame for an image-to-video model', () => {
    expect(rules('imageToVideo')).toStrictEqual({ maxImages: 2 })
  })

  // The counts and names of veniceReferences.ts; the entry tells neither.
  it.each([
    ['grok-imagine-1-5-reference-to-video', { maxImages: 7, references: { promptName: '@Image{n}' } }],
    ['seedance-2-0-fast-reference-to-video', { maxImages: 9, references: { promptName: '<Image {n}>' } }],
    ['seedance-2-5-reference-to-video', { maxImages: 30, references: { promptName: '<Image {n}>' } }],
    ['kling-o3-pro-reference-to-video', { maxImages: 4, references: { promptName: '@Element{n}' } }],
    ['wan-2-7-reference-to-video', { maxImages: 5, references: { promptName: '@Image{n}' } }],
    // A family that the table does not know yet.
    ['acme-1-reference-to-video', { maxImages: 30, references: { promptName: '@Image{n}' } }],
  ])('takes the references of %s, with their names in the prompt', (id, expected) => {
    const entry = { id, model_spec: { constraints: { model_type: 'image-to-video', reference_image_min_short_side_pixels: 300 } } }

    expect(MEDIA_FORMATS.venice.imageRules?.('imageToVideo', entry, undefined)).toStrictEqual({ ...expected, size: { minShortSide: 300 } })
  })

  it('reads the size rules of the images from the entry of the model', () => {
    expect([
      rules('imageToVideo', { reference_image_min_short_side_pixels: 300, reference_image_min_aspect_ratio: 0.4, reference_image_max_aspect_ratio: 2.5 }),
      rules('imageToVideo', { reference_image_min_short_side_pixels: 240, aspect_ratios: ['16:9'] }),
    ]).toStrictEqual([
      { maxImages: 2, size: { minShortSide: 300, minAspectRatio: 0.4, maxAspectRatio: 2.5 } },
      { maxImages: 2, size: { minShortSide: 240 } },
    ])
  })

  it('takes no size rule from a value that cannot be a limit, and keeps the other rules', () => {
    expect([
      rules('imageToVideo', { reference_image_min_short_side_pixels: '300', reference_image_max_aspect_ratio: 2.5 }),
      rules('imageToVideo', { reference_image_min_short_side_pixels: 0, reference_image_min_aspect_ratio: null }),
    ]).toStrictEqual([
      { maxImages: 2, size: { maxAspectRatio: 2.5 } },
      { maxImages: 2 },
    ])
  })

  // Free refusals of 40 images (2026-11-12): a video-to-video model takes
  // reference images only when its entry tells their size.
  it('takes the references of a video-to-video model whose entry tells their size, else one image, and none for an upscale model', () => {
    const entry = (id: string, constraints: Record<string, unknown>) =>
      MEDIA_FORMATS.venice.imageRules?.('videoToVideo', { id, model_spec: { constraints: { model_type: 'video', video_input: true, ...constraints } } }, undefined)

    expect([
      entry('kling-v4-flash-video-to-video', { reference_image_min_short_side_pixels: 300, resolutions: ['720p'] }),
      entry('kling-v3-pro-motion-control', { resolutions: [] }),
      entry('topaz-video-upscale', { reference_image_min_short_side_pixels: 300, resolutions: ['2x', '4x'] }),
    ]).toStrictEqual([
      { maxImages: 10, references: { promptName: '@Image{n}' }, size: { minShortSide: 300 } },
      { maxImages: 1 },
      undefined,
    ])
  })

  it.each(['image', 'video', 'tts', 'music'] as const)('takes no image for a %s model', (kind) => {
    expect(rules(kind, { maxInputImages: 6 })).toBeUndefined()
  })
})

// https://docs.venice.ai/api-reference/endpoint/video/queue
describe('venice clip rules', () => {
  const rules = (kind: MediaKind, id: string, constraints: Record<string, unknown> = {}) =>
    MEDIA_FORMATS.venice.clipRules?.(kind, { id, model_spec: { constraints: { model_type: 'image-to-video', ...constraints } } }, undefined, {})
  const VIDEO_TYPES = ['video/mp4', 'video/quicktime']
  const AUDIO_TYPES = ['audio/wav', 'audio/mpeg']
  const MB = 1024 ** 2

  // The rules of the family win over `audio_input`, which would make an
  // audio clip the sound of the video.
  it('takes the reference clips of a seedance 2.0 model, and its audio clips only with an image or a video', () => {
    const seconds = { minSeconds: 2, maxSeconds: 15, maxTotalSeconds: 15 }

    expect(rules('imageToVideo', 'seedance-2-0-reference-to-video', { audio_input: true })).toStrictEqual({
      video: { use: 'reference', maxClips: 3, ...seconds, maxBytes: 50 * MB, types: VIDEO_TYPES, promptName: '<Video {n}>' },
      audio: { use: 'reference', maxClips: 3, ...seconds, maxBytes: 15 * MB, types: AUDIO_TYPES, promptName: '<Audio {n}>' },
      audioNeedsVisual: true,
    })
  })

  it('takes the voice of each reference for a wan 2.7 model whose entry says so, and no audio clip without it', () => {
    const video = { use: 'reference', maxClips: 5, maxBytes: 50 * MB, types: VIDEO_TYPES }

    expect([
      rules('imageToVideo', 'wan-2-7-reference-to-video', { per_reference_audio: true }),
      rules('imageToVideo', 'wan-2-7-reference-to-video'),
    ]).toStrictEqual([
      { video, audio: { use: 'voice', types: AUDIO_TYPES } },
      { video },
    ])
  })

  it.each([
    ['video', 'wan-2-5-preview-text-to-video'],
    // A reference family that takes no clip.
    ['imageToVideo', 'grok-imagine-1-5-reference-to-video'],
  ] as const)('takes one audio clip as the sound of the %s model %s, whose entry says that it takes audio', (kind, id) => {
    expect(rules(kind, id, { audio_input: true })).toStrictEqual({
      audio: { use: 'background', maxClips: 1, maxSeconds: 30, maxBytes: 15 * MB, types: AUDIO_TYPES },
    })
  })

  it('takes no clip for a video model whose entry says that it takes no audio', () => {
    expect(rules('imageToVideo', 'wan-2-5-preview-image-to-video', { audio_input: false })).toBeUndefined()
  })

  it.each(['music', 'imageEdit'] as const)('takes no clip for a %s model', (kind) => {
    expect(rules(kind, 'seedance-2-0-reference-to-video', { audio_input: true })).toBeUndefined()
  })

  // Live entries of 2026-11-12: Seedance 2.5 Edit is the one model with
  // `video_input: false`, and it refuses `video_url`.
  it('takes the one video of a video-to-video model as its source, or as a reference video when the model refuses video_url', () => {
    expect([
      rules('videoToVideo', 'wan-2-7-video-to-video', { model_type: 'video', video_input: true }),
      rules('videoToVideo', 'seedance-2-5-edit-video-basic', { model_type: 'video', video_input: false }),
    ]).toStrictEqual([
      { video: { use: 'source', maxClips: 1, types: [...VIDEO_TYPES, 'video/webm'] } },
      { video: { use: 'reference', maxClips: 1, minSeconds: 2, maxSeconds: 30, maxTotalSeconds: 30, maxBytes: 50 * MB, types: VIDEO_TYPES, promptName: '<Video {n}>' } },
    ])
  })

  // An Opus file is an Ogg file, and Venice reads the container from the
  // bytes.
  it('takes one audio clip of the types and the length of the voice changer\'s entry, at most 25 MB', () => {
    const entry = { id: 'elevenlabs-voice-changer', model_spec: { voice_changer: true, accepted_audio_formats: ['mp3', 'wav', 'ogg', 'flac'], max_source_audio_duration_seconds: 300 } }

    expect(MEDIA_FORMATS.venice.clipRules?.('voiceChange', entry, undefined, {})).toStrictEqual({
      audio: { use: 'source', maxClips: 1, maxSeconds: 300, maxBytes: 25 * MB, types: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/opus'] },
    })
  })

  it('takes one audio clip of a type that the transcription endpoint reads and Dez stores', () => {
    expect(MEDIA_FORMATS.venice.clipRules?.('transcription', { id: 'openai/whisper-large-v3', model_spec: {} }, undefined, {})).toStrictEqual({
      audio: { use: 'source', maxClips: 1, types: ['audio/wav', 'audio/flac', 'audio/mp4', 'audio/aac', 'audio/mpeg', 'audio/ogg'] },
    })
  })
})

describe('venice refusals of images', () => {
  // The body of a live refusal (2026-11-11), with the details of the other
  // fields cut.
  const refusal = {
    details: { _errors: [], end_image_url: { _errors: ['This model does not support end_image_url'] } },
    error: 'Invalid request parameters',
  }

  it('tells that an image-to-video model that refuses a last frame takes only one image', () => {
    expect(veniceClips.refusedImages?.('imageToVideo', 400, refusal)).toBe(1)
  })

  // Live texts (2026-11-11), one for each field that Dez sends.
  it.each([
    ['reference_image_urls', 'reference_image_urls must have at most 7 images', 7],
    ['image_references', 'image_references must have at most 5 entries', 5],
    ['elements', 'elements must have at most 4 items', 4],
  ])('tells the count of a reference-to-video model that refuses more `%s`', (field, text, count) => {
    expect(veniceClips.refusedImages?.('imageToVideo', 400, { details: { _errors: [], [field]: { _errors: [text] } }, error: 'Invalid request parameters' })).toBe(count)
  })

  it.each([
    ['another status', 'imageToVideo', 422, refusal],
    ['another kind', 'video', 400, refusal],
    ['a refusal of another field', 'imageToVideo', 400, { details: { duration: { _errors: ['Invalid option'] } }, error: 'Invalid request parameters' }],
    ['a count refusal of a field that Dez does not send', 'imageToVideo', 400, { details: { scene_image_urls: { _errors: ['scene_image_urls must have at most 4 images'] } }, error: 'Invalid request parameters' }],
    ['a body that is not JSON', 'imageToVideo', 400, undefined],
  ] as const)('tells nothing for %s', (_name, kind, status, body) => {
    expect(veniceClips.refusedImages?.(kind, status, body)).toBeUndefined()
  })
})

describe('venice clip text rules', () => {
  const spec = (modelSpec: Record<string, unknown>) => ({ id: 'm', model_spec: modelSpec })
  const rules = (kind: ClipKind, entry: unknown) => veniceClips.textRules?.(kind, entry, undefined, {})

  it('gives every speech model the text limits of the speech request', () => {
    expect(rules('tts', undefined)).toStrictEqual({ minPromptLength: 1, maxPromptLength: 4096 })
  })

  it('reads the prompt and lyrics limits of a music model that needs lyrics', () => {
    const model = spec({ supports_lyrics: true, lyrics_required: true, min_prompt_length: 10, prompt_character_limit: 300, lyrics_character_limit: 3000 })

    expect(rules('music', model)).toStrictEqual({ minPromptLength: 10, maxPromptLength: 300, lyrics: { required: true, maxLength: 3000 } })
  })

  it('tells lyrics that a model takes from lyrics that it needs', () => {
    expect(rules('music', spec({ supports_lyrics: true, lyrics_required: false }))).toStrictEqual({ lyrics: { required: false } })
  })

  it('gives a music model that takes no lyrics only its prompt limits, also when its entry has a lyrics limit', () => {
    const model = spec({ supports_lyrics: false, min_prompt_length: 0, prompt_character_limit: 450, lyrics_character_limit: 3000 })

    expect(rules('music', model)).toStrictEqual({ minPromptLength: 0, maxPromptLength: 450 })
  })

  it.each([
    ['a text', '300'],
    ['a part number', 300.5],
    ['under zero', -1],
  ])('does not know a limit that is %s', (_name, limit) => {
    expect(rules('music', spec({ prompt_character_limit: limit, min_prompt_length: 10 }))).toStrictEqual({ minPromptLength: 10 })
  })

  // A video entry has its limit under `constraints`, and no other rule.
  it.each(['video', 'imageToVideo'] as const)('reads the prompt limit of a %s model', (kind) => {
    expect(rules(kind, spec({ constraints: { prompt_character_limit: 2000 }, min_prompt_length: 10, supports_lyrics: true })))
      .toStrictEqual({ maxPromptLength: 2000 })
  })

  it.each([
    ['a music model whose entry tells nothing', 'music', spec({})],
    ['a music model with no entry', 'music', undefined],
    ['a video model whose entry tells no limit', 'video', spec({ constraints: { durations: ['5s'] } })],
    ['a video model with no entry', 'video', undefined],
    // No model takes no text at all.
    ['a video model with a limit of 0', 'video', spec({ constraints: { prompt_character_limit: 0 } })],
    ['a video model with a limit that is a text', 'imageToVideo', spec({ constraints: { prompt_character_limit: '2000' } })],
    // Only a music entry has its limit at this place.
    ['a video model with the limit of a music entry', 'imageToVideo', spec({ prompt_character_limit: 300 })],
  ] as const)('has no rules for %s', (_name, kind, entry) => {
    expect(rules(kind, entry)).toBeUndefined()
  })
})

describe('venice clip requests', () => {
  it('sends speech text as `input`, with the voice and the format', () => {
    expect(veniceClips.request('tts', `${VENICE_URL}/`, 'tts-kokoro', { prompt: 'Hi', images: [], values: { voice: 'af_bella', response_format: 'mp3' } })).toStrictEqual({
      url: `${VENICE_URL}/audio/speech`,
      body: { voice: 'af_bella', response_format: 'mp3', model: 'tts-kokoro', input: 'Hi' },
    })
  })

  it('queues music with only the model and the prompt when no parameter has a value', () => {
    expect(veniceClips.request('music', VENICE_URL, 'mmaudio-v2-text-to-audio', { prompt: 'Rain', images: [], values: {} })).toStrictEqual({
      url: `${VENICE_URL}/audio/queue`,
      body: { model: 'mmaudio-v2-text-to-audio', prompt: 'Rain' },
    })
  })

  it('queues a song with the style as the prompt and the lyrics as `lyrics_prompt`', () => {
    const input = { prompt: 'Slow piano ballad', images: [], lyrics: '[Verse]\nRain on the roof', values: { force_instrumental: false, duration_seconds: 60 } }

    expect(veniceClips.request('music', VENICE_URL, 'minimax-music-v2', input)).toStrictEqual({
      url: `${VENICE_URL}/audio/queue`,
      body: { force_instrumental: false, duration_seconds: 60, model: 'minimax-music-v2', prompt: 'Slow piano ballad', lyrics_prompt: '[Verse]\nRain on the roof' },
    })
  })

  // The API takes no `lyrics_prompt` with `lyrics_optimizer: true`.
  it('leaves the lyrics optimizer out of a request that has lyrics, and keeps it in one that has none', () => {
    const values = { lyrics_optimizer: true, loop: true }

    expect([
      veniceClips.request('music', VENICE_URL, 'm', { prompt: 'Pop', images: [], lyrics: 'La la', values }).body,
      veniceClips.request('music', VENICE_URL, 'm', { prompt: 'Pop', images: [], values }).body,
    ]).toStrictEqual([
      { loop: true, model: 'm', prompt: 'Pop', lyrics_prompt: 'La la' },
      { lyrics_optimizer: true, loop: true, model: 'm', prompt: 'Pop' },
    ])
  })

  it.each(['tts', 'video', 'imageToVideo'] as const)('sends no lyrics in a %s request', (kind) => {
    const values = { duration: '5s', aspect_ratio: '16:9' }

    expect(veniceClips.request(kind, VENICE_URL, 'm', { prompt: 'Hi', images: [], lyrics: 'La la', values }).body).not.toHaveProperty('lyrics_prompt')
  })

  it.each([
    ['tts', { model: 'm', input: 'Hi' }],
    ['music', { model: 'm', prompt: 'Hi' }],
  ] as const)('sends no image in a %s request', (kind, body) => {
    expect(veniceClips.request(kind, VENICE_URL, 'm', { prompt: 'Hi', images: IMAGES, values: {} }).body).toStrictEqual(body)
  })

  it('queues a video from a text with each value as its request field, and no image field', () => {
    const values = { duration: '5s', resolution: '480p', aspect_ratio: '16:9', audio: false }

    expect(veniceClips.request('video', VENICE_URL, 'wan', { prompt: 'A red fox', images: [], values })).toStrictEqual({
      url: `${VENICE_URL}/video/queue`,
      body: { duration: '5s', resolution: '480p', aspect_ratio: '16:9', audio: false, model: 'wan', prompt: 'A red fox' },
    })
  })

  it('queues a video from an image with the image as a data URL in `image_url`, and no last frame', () => {
    const values = { duration: '5s', resolution: '480p' }

    expect(veniceClips.request('imageToVideo', VENICE_URL, 'wan-i2v', { prompt: 'It runs', images: [IMAGES[0]], values })).toStrictEqual({
      url: `${VENICE_URL}/video/queue`,
      body: { duration: '5s', resolution: '480p', model: 'wan-i2v', prompt: 'It runs', image_url: PNG_URL },
    })
  })

  it('sends a second image as the last frame, in `end_image_url`', () => {
    expect(veniceClips.request('imageToVideo', VENICE_URL, 'wan-i2v', { prompt: 'It runs', images: IMAGES, values: { duration: '5s' } }).body).toStrictEqual({
      duration: '5s', model: 'wan-i2v', prompt: 'It runs', image_url: PNG_URL, end_image_url: JPEG_URL,
    })
  })

  // https://docs.venice.ai/api-reference/endpoint/video/queue
  it.each([
    ['grok-imagine-1-5-reference-to-video', { reference_image_urls: [PNG_URL, JPEG_URL] }],
    ['wan-2-7-reference-to-video', { image_references: [{ image_url: PNG_URL }, { image_url: JPEG_URL }] }],
    ['kling-o3-standard-reference-to-video', { elements: [{ frontal_image_url: PNG_URL }, { frontal_image_url: JPEG_URL }] }],
  ])('queues the images of %s as references in the field of its family, and no frame', (modelId, references) => {
    expect(veniceClips.request('imageToVideo', VENICE_URL, modelId, { prompt: '@Image1 meets @Image2', images: IMAGES, values: { duration: '5s' } }).body).toStrictEqual({
      duration: '5s', model: modelId, prompt: '@Image1 meets @Image2', ...references,
    })
  })

  it('queues the reference clips of a seedance 2.0 model in the field of their kind, each list in the user\'s order', () => {
    const clips = [clip('video', 'reference', VIDEOS[0]), clip('audio', 'reference', AUDIOS[0]), clip('video', 'reference', VIDEOS[1])]
    const prompt = '<Image 1> dances to <Audio 1>'

    expect(veniceClips.request('imageToVideo', VENICE_URL, 'seedance-2-0-reference-to-video', { prompt, images: IMAGES, clips, values: { duration: '5s' } }).body).toStrictEqual({
      duration: '5s',
      model: 'seedance-2-0-reference-to-video',
      prompt,
      reference_image_urls: [PNG_URL, JPEG_URL],
      reference_video_urls: VIDEO_URLS,
      reference_audio_urls: [AUDIO_URLS[0]],
    })
  })

  it('sends no image field and no audio field in a reference request with only a video clip', () => {
    const input = { prompt: 'Like <Video 1>', images: [], clips: [clip('video', 'reference', VIDEOS[0])], values: { duration: '5s' } }

    expect(veniceClips.request('imageToVideo', VENICE_URL, 'seedance-2-0-reference-to-video', input).body).toStrictEqual({
      duration: '5s', model: 'seedance-2-0-reference-to-video', prompt: 'Like <Video 1>', reference_video_urls: [VIDEO_URLS[0]],
    })
  })

  // The n-th voice is the voice of the n-th reference: the images first,
  // then the videos.
  it('queues each voice of a wan 2.7 model as the `audio_url` of one reference, and none on a reference with no voice', () => {
    const clips = [clip('video', 'reference', VIDEOS[0]), clip('audio', 'voice', AUDIOS[0]), clip('video', 'reference', VIDEOS[1]), clip('audio', 'voice', AUDIOS[1])]

    expect(veniceClips.request('imageToVideo', VENICE_URL, 'wan-2-7-reference-to-video', { prompt: 'They talk', images: [IMAGES[0]], clips, values: { duration: '5s' } }).body).toStrictEqual({
      duration: '5s',
      model: 'wan-2-7-reference-to-video',
      prompt: 'They talk',
      image_references: [{ image_url: PNG_URL, audio_url: AUDIO_URLS[0] }],
      video_references: [{ video_url: VIDEO_URLS[0], audio_url: AUDIO_URLS[1] }, { video_url: VIDEO_URLS[1] }],
    })
  })

  it('queues the sound of the video as `audio_url`, next to the first frame', () => {
    const input = { prompt: 'It sings', images: [IMAGES[0]], clips: [clip('audio', 'background', AUDIOS[0])], values: { duration: '5s' } }

    expect(veniceClips.request('imageToVideo', VENICE_URL, 'wan-2-5-preview-image-to-video', input).body).toStrictEqual({
      duration: '5s', model: 'wan-2-5-preview-image-to-video', prompt: 'It sings', image_url: PNG_URL, audio_url: AUDIO_URLS[0],
    })
  })

  // https://docs.venice.ai/guides/media/video-upscaling
  // The queue refuses `duration: "Auto"` with a source clip, and measures
  // the clip when the body has no `duration`.
  it('queues the source clip of a video-to-video model as `video_url`, with its one image as `image_url`, and no length for `Auto`', () => {
    const input = { prompt: 'Make it rain', images: [IMAGES[0]], clips: [clip('video', 'source', VIDEOS[0])], values: { duration: 'Auto', resolution: '720p' } }

    expect(veniceClips.request('videoToVideo', `${VENICE_URL}/`, 'kling-v3-pro-motion-control', input)).toStrictEqual({
      url: `${VENICE_URL}/video/queue`,
      body: { resolution: '720p', model: 'kling-v3-pro-motion-control', prompt: 'Make it rain', video_url: VIDEO_URLS[0], image_url: PNG_URL },
    })
  })

  it('queues the length in seconds of a video-to-video model with a source clip', () => {
    const input = { prompt: 'It goes on', images: [], clips: [clip('video', 'source', VIDEOS[0])], values: { duration: '5s', resolution: '720p' } }

    expect(veniceClips.request('videoToVideo', VENICE_URL, 'happywan-extend-video', input).body).toStrictEqual({
      duration: '5s', resolution: '720p', model: 'happywan-extend-video', prompt: 'It goes on', video_url: VIDEO_URLS[0],
    })
  })

  it('queues the images of a video-to-video model that takes references as `reference_image_urls`, and a reference video as `reference_video_urls` with the length `Auto`', () => {
    const input = { prompt: '<Video 1> like <Image 1>', images: IMAGES, imagesAsReferences: true as const, clips: [clip('video', 'reference', VIDEOS[0])], values: { duration: 'Auto' } }

    expect(veniceClips.request('videoToVideo', VENICE_URL, 'seedance-2-5-edit-video-basic', input).body).toStrictEqual({
      duration: 'Auto',
      model: 'seedance-2-5-edit-video-basic',
      prompt: '<Video 1> like <Image 1>',
      reference_video_urls: [VIDEO_URLS[0]],
      reference_image_urls: [PNG_URL, JPEG_URL],
    })
  })

  // "Upscaling does not use text prompts … will return an error if
  // provided". "The `duration` parameter is also ignored", but the queue
  // still refuses `Auto`.
  it('queues a video upscale with its factor, and no prompt and no length', () => {
    const input = { prompt: 'Sharper', images: [], clips: [clip('video', 'source', VIDEOS[0])], values: { duration: 'Auto', upscale_factor: 2 } }

    expect(veniceClips.request('videoToVideo', VENICE_URL, 'topaz-video-upscale', input).body).toStrictEqual({
      upscale_factor: 2, model: 'topaz-video-upscale', video_url: VIDEO_URLS[0],
    })
  })

  // https://docs.venice.ai/guides/media/voice-changer
  it('queues a voice change as a form with the model, the values, and the clip as a file, with no prompt and no switch that is off', () => {
    const input = { prompt: 'Make it deep', images: [], clips: [clip('audio', 'source', AUDIOS[0])], values: { voice: 'Roger', remove_background_noise: false, seed: 7 } }

    expect(veniceClips.request('voiceChange', `${VENICE_URL}/`, 'elevenlabs-voice-changer', input)).toStrictEqual({
      url: `${VENICE_URL}/audio/voice-changer/queue`,
      form: [
        { name: 'model', value: 'elevenlabs-voice-changer' },
        { name: 'voice', value: 'Roger' },
        { name: 'seed', value: '7' },
        { name: 'file', file: { bytes: base64ToBytes(AUDIOS[0]), mediaType: 'audio/mpeg', fileName: 'clip.mp3' } },
      ],
    })
  })

  it.each(['video', 'imageToVideo', 'videoToVideo'] as const)('refuses a %s request with no length', (kind) => {
    expect(thrownError(() => veniceClips.request(kind, VENICE_URL, 'wan', { prompt: 'A red fox', images: [], values: { aspect_ratio: '16:9' } })))
      .toStrictEqual(new ExplainedError(NO_VIDEO_LENGTH_MESSAGE))
  })
})

describe('venice clip quotes', () => {
  const quote = veniceClips.quote as ClipQuoteFormat
  // The entry of a music model with a price by the length of the text.
  const pricedByText = { id: 'm', model_spec: { pricing: { per_thousand_characters: { usd: 0.1 } } } }

  it.each(['video', 'imageToVideo'] as const)('asks the video quote endpoint with the fields of the %s request, and no prompt', (kind) => {
    const values = { duration: '5s', resolution: '480p', aspect_ratio: '16:9' }

    expect(quote.request(kind, `${VENICE_URL}/`, 'wan', values, undefined)).toStrictEqual({
      url: `${VENICE_URL}/video/quote`,
      body: { duration: '5s', resolution: '480p', aspect_ratio: '16:9', model: 'wan' },
    })
  })

  it('asks the audio quote endpoint with only the length of a music request', () => {
    expect([
      quote.request('music', VENICE_URL, 'm', { duration_seconds: 5, voice: 'Aria' }, undefined),
      quote.request('music', VENICE_URL, 'm', { voice: 'Aria' }, undefined),
    ]).toStrictEqual([
      { url: `${VENICE_URL}/audio/quote`, body: { model: 'm', duration_seconds: 5 } },
      { url: `${VENICE_URL}/audio/quote`, body: { model: 'm' } },
    ])
  })

  it('has no quote for speech, and none with no inputs for music with a price by the length of the text or for a voice change', () => {
    expect([
      quote.request('tts', VENICE_URL, 'tts-kokoro', { voice: 'af_bella' }, undefined),
      quote.request('music', VENICE_URL, 'm', {}, pricedByText),
      quote.request('voiceChange', VENICE_URL, 'elevenlabs-voice-changer', { voice: 'Aria' }, undefined),
    ]).toStrictEqual([null, null, null])
  })

  // A person counts the emoji as one character, and UTF-16 as two.
  it('asks the audio quote endpoint with the characters of the prompt for music with a price by the length of the text, and marks that it read them', () => {
    expect(quote.request('music', VENICE_URL, 'm', { voice: 'Aria' }, pricedByText, { prompt: 'Hi 👋', clips: [] })).toStrictEqual({
      withInputs: { url: `${VENICE_URL}/audio/quote`, body: { model: 'm', character_count: 4 } },
    })
  })

  // Seedance 2.5 Edit takes its clip as a reference, and its quote takes
  // only the length.
  it('asks the video quote endpoint with the length of the reference clips of a video-to-video request, and no clip', () => {
    const inputs = { prompt: 'Paint it', clips: [{ kind: 'video', use: 'reference', seconds: 5.04 }, { kind: 'video', use: 'reference', seconds: 2 }] } as const

    expect(quote.request('videoToVideo', VENICE_URL, 'seedance-2-5-edit-video-basic', { duration: 'Auto' }, undefined, inputs)).toStrictEqual({
      withInputs: { url: `${VENICE_URL}/video/quote`, body: { duration: 'Auto', model: 'seedance-2-5-edit-video-basic', reference_video_total_duration: 7.04 } },
    })
  })

  // The quote of a source clip needs the clip itself, and a price request
  // uploads no file.
  it('has no quote for a video-to-video request with a source clip, with no inputs, or with a reference clip of an unknown length', () => {
    const source = { prompt: 'Paint it', clips: [{ kind: 'video', use: 'source', seconds: 5 }] } as const
    const unknownLength = { prompt: 'Paint it', clips: [{ kind: 'video', use: 'reference', seconds: null }] } as const

    expect([
      quote.request('videoToVideo', VENICE_URL, 'happywan-video-to-video', { duration: 'Auto' }, undefined, source),
      quote.request('videoToVideo', VENICE_URL, 'happywan-video-to-video', { duration: 'Auto' }, undefined),
      quote.request('videoToVideo', VENICE_URL, 'seedance-2-5-edit-video-basic', { duration: 'Auto' }, undefined, unknownLength),
    ]).toStrictEqual([null, null, null])
  })

  // The quote takes only whole seconds.
  it('asks the voice changer quote endpoint with the started seconds of the source clip, and has no quote for a clip of an unknown length', () => {
    const inputs = (seconds: number | null) => ({ prompt: '', clips: [{ kind: 'audio', use: 'source', seconds }] } as const)

    expect([
      quote.request('voiceChange', VENICE_URL, 'elevenlabs-voice-changer', { voice: 'Aria' }, undefined, inputs(30.2)),
      quote.request('voiceChange', VENICE_URL, 'elevenlabs-voice-changer', { voice: 'Aria' }, undefined, inputs(null)),
    ]).toStrictEqual([
      { withInputs: { url: `${VENICE_URL}/audio/voice-changer/quote`, body: { model: 'elevenlabs-voice-changer', duration_seconds: 31 } } },
      null,
    ])
  })

  it('reads the price in USD', () => {
    expect(quote.usd({ quote: 0.02 }, {})).toBe(0.02)
  })

  it.each([
    ['no price', {}],
    ['a price that is no number', { quote: '0.02' }],
    ['no object', null],
  ])('refuses an answer with %s', (_name, data) => {
    expect(thrownError(() => quote.usd(data, {}))).toStrictEqual(new UnusableAnswerError('The answer holds no price.'))
  })
})

// Price tables of the live model list (2026-11-13), with short tier lists.
// https://docs.venice.ai/pricing
describe('venice list prices', () => {
  const listPrice = (kind: MediaKind, pricing: Record<string, unknown>, values: ParameterValues = {}) =>
    MEDIA_FORMATS.venice.listPrice?.(kind, values, { id: 'm', model_spec: { pricing } }, undefined, {})
  // The tiers of `ace-step-15` and of `elevenlabs-voice-changer`.
  const SONG_TIERS = {
    60: { ...venicePrice(0.03), min_seconds: 60, max_seconds: 60 },
    90: { ...venicePrice(0.04), min_seconds: 61, max_seconds: 90 },
  }
  const VOICE_TIERS = {
    120: { ...venicePrice(0.69), min_seconds: 61, max_seconds: 120 },
    60: { ...venicePrice(0.35), min_seconds: 1, max_seconds: 60 },
  }
  // The edit prices of `grok-imagine-image-2-0-edit`, with the price of
  // each input image.
  const editPrices = (inputImages: unknown) => ({
    inpaint: venicePrice(0.07),
    resolutions: { '1K': venicePrice(0.07), '2K': venicePrice(0.1) },
    quality: { '1K': { low: venicePrice(0.05), medium: venicePrice(0.07) } },
    inputImages,
  })

  it('gives an image model the price of one image for the values, which the note names', () => {
    expect([
      listPrice('image', { resolutions: { '1K': venicePrice(0.27) }, quality: { '1K': { high: venicePrice(0.26), low: venicePrice(0.02) } }, upscale: VENICE_UPSCALE }, { resolution: '1K', quality: 'high' }),
      listPrice('image', { resolutions: { '1K': venicePrice(0.0255), '1.5K': venicePrice(0.034) }, upscale: VENICE_UPSCALE }, { resolution: '1.5K' }),
      listPrice('image', { generation: venicePrice(0.01), upscale: VENICE_UPSCALE }),
    ]).toStrictEqual([
      { unit: 'image', usd: 0.26, note: '1K, high' },
      { unit: 'image', usd: 0.034, note: '1.5K' },
      { unit: 'image', usd: 0.01 },
    ])
  })

  it('tells the price of each input image of an edit that the price does not hold', () => {
    expect([
      listPrice('imageEdit', editPrices({ included: 0, additional: venicePrice(0.011500000000000002) }), { resolution: '1K', quality: 'low' }),
      listPrice('imageEdit', editPrices({ included: 1, additional: venicePrice(0.02499985) }), { resolution: '1K', quality: 'medium' }),
    ]).toStrictEqual([
      { unit: 'image', usd: 0.05, note: '1K, low; +$0.0115 per input image' },
      { unit: 'image', usd: 0.07, note: '1K, medium; +$0.025 per input image over 1' },
    ])
  })

  it.each([
    ['an edit whose included count is no whole number', 'imageEdit', editPrices({ included: 0.5, additional: venicePrice(0.01) })],
    ['an edit with no price of an extra image', 'imageEdit', editPrices({ included: 1 })],
    // Only an edit takes input images.
    ['an image model with input image prices', 'image', { generation: venicePrice(0.01), inputImages: { included: 0, additional: venicePrice(0.01) } }],
    ['a table with a key that Dez does not know', 'image', { generation: venicePrice(0.01), per_megapixel: venicePrice(0.01) }],
  ] as const)('gives no price for %s', (_name, kind, pricing) => {
    expect(listPrice(kind, pricing, { resolution: '1K', quality: 'low' })).toBeUndefined()
  })

  it('gives an upscale model the price of its scale', () => {
    const pricing = { generation: venicePrice(0.01), upscale: VENICE_UPSCALE }

    expect([listPrice('upscale', pricing, { scale: 2 }), listPrice('upscale', pricing, { scale: 4 })]).toStrictEqual([
      { unit: 'image', usd: 0.02, note: '2x' },
      { unit: 'image', usd: 0.08, note: '4x' },
    ])
  })

  it.each([
    ['speech per 1M characters', 'tts', { input: venicePrice(3.5) }, { unit: 'character', usd: 3.5 }],
    ['music per 1K characters as per 1M', 'music', { per_thousand_characters: venicePrice(0.11500000000000002) }, { unit: 'character', usd: 115 }],
    ['music per second', 'music', { per_second: venicePrice(0.0028750000000000004) }, { unit: 'second', usd: 0.002875 }],
    ['music per clip', 'music', { generation: venicePrice(0.04) }, { unit: 'clip', usd: 0.04 }],
    ['a transcription per second of the clip', 'transcription', { per_audio_second: venicePrice(0.0001) }, { unit: 'second', usd: 0.0001 }],
  ] as const)('gives %s', (_name, kind, pricing, expected) => {
    expect(listPrice(kind, pricing)).toStrictEqual(expected)
  })

  it('gives music the price of the tier of its length, or the cheapest tier with no length', () => {
    expect([
      listPrice('music', { durations: SONG_TIERS }, { duration_seconds: 60 }),
      listPrice('music', { durations: SONG_TIERS }, { duration_seconds: 90 }),
      listPrice('music', { durations: SONG_TIERS }),
      listPrice('music', { durations: SONG_TIERS }, { duration_seconds: 30 }),
    ]).toStrictEqual([
      { unit: 'clip', usd: 0.03, note: '60 s' },
      { unit: 'clip', usd: 0.04, note: '90 s' },
      { unit: 'clip', usd: 0.03, note: 'up to 60 s' },
      undefined,
    ])
  })

  // The tier of a voice change is the length of its source clip, which the
  // list price does not know.
  it('gives a voice changer its cheapest tier, whatever the values', () => {
    expect(listPrice('voiceChange', { durations: VOICE_TIERS }, { duration_seconds: 90 }))
      .toStrictEqual({ unit: 'clip', usd: 0.35, note: 'a source clip of up to 60 s' })
  })

  it.each([
    ['a table with two prices', 'music', { generation: venicePrice(0.04), per_second: venicePrice(0.001) }],
    ['a price of another kind', 'tts', { generation: venicePrice(0.04) }],
    ['a price that is no number', 'tts', { input: { usd: '3.5' } }],
    ['a video model', 'video', {}],
  ] as const)('gives no clip price for %s', (_name, kind, pricing) => {
    expect(listPrice(kind, pricing)).toBeUndefined()
  })
})

describe('venice transcription prices', () => {
  const entryPrice = (pricing: Record<string, unknown>) =>
    MEDIA_FORMATS.venice.texts?.entryPrice?.('transcription', {}, { id: 'm', model_spec: { pricing } }, undefined, {})

  // The price of `stt-xai-v1` in the live list (2026-12-08).
  it('prices a transcription by the whole seconds of its audio clip', () => {
    expect(entryPrice({ per_audio_second: venicePrice(0.000031480000000000004) }))
      .toStrictEqual({ byInputLength: { clipKind: 'audio', usdPerSecond: 0.00003148, stepSeconds: 1 } })
  })

  it.each([
    ['a table with two prices', { per_audio_second: venicePrice(0.0001), generation: venicePrice(0.01) }],
    ['a price of another kind', { generation: venicePrice(0.01) }],
  ])('has no price for %s', (_name, pricing) => {
    expect(entryPrice(pricing)).toBeUndefined()
  })
})

describe('venice clip jobs', () => {
  const DOWNLOAD_URL = 'https://cdn.venice.ai/v/clip.mp4?sig=1'
  const videoJob = (queued: Record<string, unknown>) => veniceClips.job('video', `${VENICE_URL}/`, 'wan', queued)

  it.each([
    ['music', 'audio'],
    ['video', 'video'],
    ['imageToVideo', 'video'],
    ['videoToVideo', 'video'],
    // The voice changer has its own endpoint.
    ['voiceChange', 'audio/voice-changer'],
  ] as const)('asks the %s retrieve endpoint for the queue id of the job', (kind, path) => {
    const job = veniceClips.job(kind, VENICE_URL, 'm', { model: 'm', queue_id: 'q-1', status: 'QUEUED' })

    expect({ id: job.id, poll: job.poll }).toStrictEqual({
      id: 'q-1',
      poll: { url: `${VENICE_URL}/${path}/retrieve`, body: { model: 'm', queue_id: 'q-1' } },
    })
  })

  it('runs while the job is queued or in work', () => {
    const job = videoJob({ queue_id: 'q-1', download_url: DOWNLOAD_URL })

    expect(['QUEUED', 'PROCESSING'].map((status) => job.state({ status }))).toStrictEqual(['running', 'running'])
  })

  // The server of the URL answers no range request, so no player can seek
  // in a clip that plays from it. The URL is the fetch link of the clip
  // until 24 hours after the request; a job whose send time Dez does not
  // know (a resume from before Dez kept it) gives no end.
  it('gives the download URL of the queue answer as a file to copy when the job is done, with the end of its link', () => {
    const sentAt = Date.parse('2026-11-12T10:00:00.000Z')

    expect([
      veniceClips.job('video', VENICE_URL, 'wan', { queue_id: 'q-1', download_url: DOWNLOAD_URL }, sentAt).state({ status: 'COMPLETED' }),
      videoJob({ queue_id: 'q-1', download_url: DOWNLOAD_URL }).state({ status: 'COMPLETED' }),
    ]).toStrictEqual([{ fileUrls: [DOWNLOAD_URL], fetchExpires: sentAt + 24 * 60 * 60 * 1000 }, { fileUrls: [DOWNLOAD_URL] }])
  })

  it.each([
    ['a finished job that gave no download URL', { queue_id: 'q-1' }],
    ['a download URL that is not http or https', { queue_id: 'q-1', download_url: 'file:///etc/passwd' }],
    ['a download URL with a line break', { queue_id: 'q-1', download_url: `${DOWNLOAD_URL}\n<dez:video/>` }],
  ])('finds no clip in %s', (_name, queued) => {
    expect(thrownError(() => videoJob(queued).state({ status: 'COMPLETED' })))
      .toStrictEqual(new UnusableAnswerError('The job is done, and its answer holds no clip and no download URL.'))
  })

  it.each([
    ['a state that it does not know', { status: 'FAILED' }, 'State: FAILED'],
    ['an answer with no state', [], 'State: none'],
  ])('tells that the provider did not make the clip, for %s', (_name, poll, message) => {
    expect(thrownError(() => videoJob({ queue_id: 'q-1', download_url: DOWNLOAD_URL }).state(poll))).toStrictEqual(new JobNotMadeError(message))
  })

  it.each([
    ['a queue answer with no queue id', 'music', { model: 'm', status: 'QUEUED' }],
    ['a queue answer that is no object', 'video', 'QUEUED'],
    ['a JSON answer to a speech request', 'tts', { queue_id: 'q-1' }],
  ] as const)('finds no job in %s', (_name, kind, queued) => {
    expect(thrownError(() => veniceClips.job(kind, VENICE_URL, 'm', queued)))
      .toStrictEqual(new UnusableAnswerError('The answer to the clip request is neither a clip nor a job.'))
  })

  // A restart of Dez asks for the job again from its resume value
  // (`ClipJob.resume`), which holds only the queue id and the URL.
  it.each([
    ['with', { model: 'wan', queue_id: 'q-1', status: 'QUEUED', download_url: DOWNLOAD_URL }],
    ['without', { model: 'wan', queue_id: 'q-1', status: 'QUEUED' }],
  ])('gives the same job again from its resume value, %s a download URL', (_name, queued) => {
    const first = videoJob(queued)
    const again = veniceClips.job('video', `${VENICE_URL}/`, 'wan', JSON.parse(JSON.stringify(first.resume)))

    expect(first.resume).toStrictEqual({ queue_id: 'q-1', ...('download_url' in queued && { download_url: DOWNLOAD_URL }) })
    expect([again.id, again.poll, again.resume]).toStrictEqual([first.id, first.poll, first.resume])
    const done = (job: typeof first) => (job.resume.download_url === undefined ? thrownError(() => job.state({ status: 'COMPLETED' })) : job.state({ status: 'COMPLETED' }))
    expect([again.state({ status: 'QUEUED' }), done(again)]).toStrictEqual([first.state({ status: 'QUEUED' }), done(first)])
  })

  // The docs tell a client to try these answers to a retrieve request
  // again; the poll loop holds the budget of the tries.
  describe('a poll answer to try again', () => {
    const NOW = Date.parse('2026-12-08T10:00:00.000Z')
    const retryPoll = (kind: ClipKind, status: number, headers: Record<string, string> = {}) =>
      veniceClips.job(kind, VENICE_URL, 'm', { queue_id: 'q-1' }).retryPoll?.({ status, headers })

    beforeEach(() => {
      vi.useFakeTimers({ now: NOW })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it.each(['music', 'video', 'voiceChange'] as const)('lets Dez ask again after a 409, 429, 502, or 503 to a %s job, with its own wait', (kind) => {
      expect([409, 429, 502, 503].map((status) => retryPoll(kind, status))).toStrictEqual([{}, {}, {}, {}])
    })

    it.each([
      ['seconds', { 'Retry-After': '30' }, 30_000],
      ['an HTTP date', { 'retry-after': new Date(NOW + 90_000).toUTCString() }, 90_000],
      ['a date that is over', { 'Retry-After': new Date(NOW - 60_000).toUTCString() }, 0],
      ['seconds, with the name in upper case', { 'RETRY-AFTER': '2' }, 2_000],
    ])('takes the wait of a Retry-After in %s', (_name, headers, waitMs) => {
      expect(retryPoll('video', 503, headers)).toStrictEqual({ waitMs })
    })

    it('takes the end of the rate window as the wait of a 429 only, and a Retry-After over it', () => {
      const reset = { 'x-ratelimit-reset-requests': String(NOW + 45_000) }

      expect([
        retryPoll('video', 429, reset),
        retryPoll('video', 503, reset),
        retryPoll('video', 429, { ...reset, 'Retry-After': '10' }),
      ]).toStrictEqual([{ waitMs: 45_000 }, {}, { waitMs: 10_000 }])
    })

    it.each(['soon', 'later 5', '-5'])('takes a Retry-After of "%s" for no wait', (value) => {
      expect(retryPoll('video', 429, { 'Retry-After': value })).toStrictEqual({})
    })

    it.each([400, 404, 413, 422, 500, 504])('ends the job at an answer of HTTP %i', (status) => {
      expect(retryPoll('video', status, { 'Retry-After': '5' })).toBeUndefined()
    })
  })
})

describe('openrouter clip parameters', () => {
  // No list of OpenRouter is closed: the API takes `voice` as a text, and
  // some models take a voice id that their list does not hold.
  it('gives a speech model its voices, with the first one as the default, and takes another text', () => {
    expect(parameters(openRouterClips, 'tts', { id: 'elevenlabs/eleven-v4', supported_voices: ['george', 'sarah'] })).toStrictEqual([
      { name: 'voice', options: ['george', 'sarah'], default: 'george', custom: true },
    ])
  })

  // The Fish Audio models take the id of a voice of the provider.
  it.each([
    ['lists no voices', { id: 'fish-audio/s2.1-pro', supported_voices: null }],
    ['the model list does not have', undefined],
  ])('gives a speech model that %s a voice that takes a text, with no default', (_name, entry) => {
    expect(parameters(openRouterClips, 'tts', entry)).toStrictEqual([{ name: 'voice', options: [], custom: true }])
  })

  // The format lists of a provider whose entries tell them, at the paths
  // of its config (TrustedRouter's live lists, 2026-11-20).
  const SPEECH_PATHS = { speechFormats: 'own.speech.formats' }
  const formatRow = (formats: unknown) => parameters(openRouterClips, 'tts', { id: 'm', own: { speech: { formats } } }, undefined, SPEECH_PATHS)
    .filter((parameter) => parameter.name === 'response_format')

  it.each([
    ['mp3 and pcm', ['pcm', 'mp3'], 'mp3'],
    ['only mp3', ['mp3'], 'mp3'],
    ['pcm and wav', ['pcm', 'wav'], 'wav'],
    ['only wav', ['wav'], 'wav'],
    ['only pcm', ['pcm'], 'pcm'],
  ])('gives a speech model whose entry lists %s a Format row of them, with mp3, else wav, else the first as the default', (_name, formats, expected) => {
    expect(formatRow(formats)).toStrictEqual([{ name: 'response_format', options: formats, default: expected }])
  })

  it('leaves the formats that Dez does not store out of the Format row, and gives no row when none is left or the entry lists none', () => {
    expect([formatRow(['flac', 'wav', 'opus']), formatRow(['flac', 'opus']), formatRow(null), formatRow(undefined)]).toStrictEqual([
      [{ name: 'response_format', options: ['wav'], default: 'wav' }],
      [],
      [],
      [],
    ])
  })

  it('gives a speech model no Format row when the provider tells no path of the formats', () => {
    expect(parameters(openRouterClips, 'tts', { id: 'm', own: { speech: { formats: ['wav'] } } }).map((parameter) => parameter.name)).toStrictEqual(['voice'])
  })

  // Grok's voice (TrustedRouter, 2026-11-21); its other speech models
  // list 1 to 1.
  const speedRow = (speed: unknown, paths: MediaEntryPaths = { speechSpeed: 'own.speech.speed' }) =>
    parameters(openRouterClips, 'tts', { id: 'm', own: { speech: { speed } } }, undefined, paths).filter((parameter) => parameter.name === 'speed')

  it('gives a speech model whose entry tells a range of speeds a Speed row, with its default', () => {
    expect(speedRow({ min: 0.7, max: 1.5, default: 1 })).toStrictEqual([{ name: 'speed', min: 0.7, max: 1.5, step: 0.05, anyNumber: true, default: 1 }])
  })

  it.each([
    ['one speed', { min: 1, max: 1, default: 1 }, undefined],
    ['no speeds', undefined, undefined],
    ['no path', { min: 0.7, max: 1.5, default: 1 }, {}],
  ])('gives a speech model with %s no Speed row', (_name, speed, paths) => {
    expect(speedRow(speed, paths)).toStrictEqual([])
  })

  // The text limits of TrustedRouter's speech models (2026-11-21).
  const textRules = (kind: ClipKind, maxCharacters: unknown, paths: MediaEntryPaths = { speechMaxCharacters: 'own.speech.max_characters' }) =>
    openRouterClips.textRules?.(kind, { id: 'm', own: { speech: { max_characters: maxCharacters } } }, undefined, paths)

  it('gives a speech model the most characters of its text that its entry tells', () => {
    expect(textRules('tts', 4096)).toStrictEqual({ maxPromptLength: 4096 })
  })

  it.each([
    ['with no path', 'tts', 4096, {}],
    ['with no positive whole number', 'tts', '4096', undefined],
    ['of video', 'video', 4096, undefined],
  ] as const)('gives a model %s no text rules', (_name, kind, maxCharacters, paths) => {
    expect(textRules(kind, maxCharacters, paths)).toBeUndefined()
  })

  it('gives a video model the lengths and resolutions of its video list entry, lowest first and as the default, and no default aspect ratio', () => {
    const mediaEntry = {
      id: 'x-ai/grok-imagine-video-1.5-lite',
      supported_durations: [8, 1, 15, 4],
      supported_resolutions: ['720p', '480p'],
      supported_aspect_ratios: ['16:9', '1:1'],
      supported_frame_images: ['first_frame'],
    }

    // The entry of the model list has no say.
    expect(parameters(openRouterClips, 'video', { id: mediaEntry.id, supported_durations: [30] }, mediaEntry)).toStrictEqual([
      { name: 'duration', options: [1, 4, 8, 15], default: 1 },
      { name: 'resolution', options: ['480p', '720p'], default: '480p' },
      { name: 'aspect_ratio', options: ['16:9', '1:1'] },
      // Frames by default, as before the choice came.
      IMAGES_AS_FRAMES,
    ])
  })

  it('gives a video model that the video list does not have no parameters', () => {
    expect(parameters(openRouterClips, 'video', { id: 'm' }, undefined)).toStrictEqual([])
  })

  // Every video model takes references; a model that lists no frame takes
  // its images only as references.
  it.each([
    ['lists nothing', { id: 'm', supported_durations: null, supported_resolutions: null, supported_aspect_ratios: [], supported_frame_images: null }],
    ['lists only a last frame', { id: 'm', supported_frame_images: ['last_frame'] }],
  ])('gives a video model that %s only references', (_name, mediaEntry) => {
    expect(parameters(openRouterClips, 'video', { id: 'm' }, mediaEntry)).toStrictEqual([IMAGES_AS_REFERENCES])
  })

  // A request with no `generate_audio` field gets sound from such a model.
  it('gives a video model that can make sound an Audio switch that is on', () => {
    expect(parameters(openRouterClips, 'video', { id: 'm' }, { id: 'm', generate_audio: true })).toStrictEqual([{ name: 'generate_audio', default: true }, IMAGES_AS_REFERENCES])
  })

  it.each([false, null])('gives a video model whose `generate_audio` is %s no Audio switch', (generateAudio) => {
    expect(parameters(openRouterClips, 'video', { id: 'm' }, { id: 'm', generate_audio: generateAudio })).toStrictEqual([IMAGES_AS_REFERENCES])
  })

  it('has no price request: the prices are in the entries', () => {
    expect(openRouterClips.quote).toBeUndefined()
  })
})

// `pricing_skus` shapes of the live video list (2026-11-13).
describe('openrouter clip prices', () => {
  const price = (skus: Record<string, unknown>, values: ParameterValues, kind: ClipKind = 'video') =>
    openRouterClips.entryPrice?.(kind, values, { id: 'm' }, { id: 'm', pricing_skus: skus }, {})
  const VEO_LITE = { duration_seconds_with_audio: '0.08', duration_seconds_without_audio: '0.05', duration_seconds_with_audio_720p: '0.05', duration_seconds_without_audio_720p: '0.03' }
  const SEEDANCE = {
    video_tokens: '0.000007',
    video_tokens_4k: '0.000004',
    video_tokens_1080p: '0.0000077',
    video_tokens_without_audio: '0.000007',
    video_tokens_with_video_input: '0.0000043',
    video_tokens_1080p_with_video_input: '0.0000047',
  }

  it.each([
    ['a price in cents of the resolution', { cents_per_video_output_second_480p: '0.5', cents_per_video_output_second_720p: '1' }, { duration: 5, resolution: '480p' }, 0.025],
    ['the price of the resolution over the price of any', { cents_per_second_output: '17', cents_per_second_output_1080p: '29' }, { duration: 5, resolution: '1080P' }, 1.45],
    ['the price of any resolution', { cents_per_second_output: '17', cents_per_second_output_1080p: '29' }, { duration: 5, resolution: '720p' }, 0.85],
    ['a price of any sound, with the sound on', { duration_seconds: '0.1120' }, { duration: 5, resolution: '720p', generate_audio: true }, 0.56],
    ['the price of the resolution and the sound', VEO_LITE, { duration: 4, resolution: '720p', generate_audio: false }, 0.12],
    ['the price of the sound at another resolution', VEO_LITE, { duration: 4, resolution: '1080p', generate_audio: true }, 0.32],
  ])('gives the length times %s', (_name, skus, values, usd) => {
    expect(price(skus, values)).toStrictEqual({ usd })
  })

  // https://openrouter.ai/blog/insights/seedance-2-5-review/: Seedance 2.0
  // costs $0.374 a second at 1080p and $0.778 at 4K (rounded).
  it.each([
    ['1080p', 0.37422],
    ['4K', 0.7776],
  ])('estimates a price by video tokens at the standard size of %s, with a note', (resolution, usdPerSecond) => {
    const result = price(SEEDANCE, { duration: 1, resolution, generate_audio: true })
    expect(result).toStrictEqual({ usd: usdPerSecond, note: expect.stringContaining('estimate') })
  })

  it('refuses to choose between two prices that each fit the request', () => {
    expect(price(SEEDANCE, { duration: 5, resolution: '1080p', generate_audio: false })).toStrictEqual({
      error: expect.stringContaining('the prices `video_tokens_1080p`, `video_tokens_without_audio` each fit a request of 1080p, no sound'),
    })
  })

  it('takes two prices that fit the request when they are the same', () => {
    expect(price({ duration_seconds_1080p: '0.2', duration_seconds_without_audio: '0.2' }, { duration: 2, resolution: '1080p', generate_audio: false })).toStrictEqual({ usd: 0.4 })
  })

  // OpenRouter gives a request with no `generate_audio` field the flag of
  // the model's entry; a model whose flag is false has no Audio switch.
  it.each([
    ['the no sound of the entry for a request with no sound value', false, {}, 0.12],
    ['the sound of the entry for a request with no sound value', true, {}, 0.2],
    ['the sound of the request over the sound of the entry', true, { generate_audio: false }, 0.12],
  ])('prices %s', (_name, generateAudio, values, usd) => {
    const mediaEntry = { id: 'm', generate_audio: generateAudio, pricing_skus: VEO_LITE }
    expect(openRouterClips.entryPrice?.('video', { duration: 4, resolution: '720p', ...values }, { id: 'm' }, mediaEntry, {})).toStrictEqual({ usd })
  })

  it.each([
    ['a price of sound for a model with no sound switch', { duration_seconds_with_audio: '0.1' }, { duration: 5, resolution: '720p' }, 'no price fits a request of 720p'],
    ['a token price at a resolution of no known size', { video_tokens: '0.000007' }, { duration: 5, resolution: '540p' }, 'the size in pixels of a video of 540p'],
    ['no length', { duration_seconds: '0.1' }, { resolution: '720p' }, 'no length'],
    ['a price whose rule is not known', { duration_seconds: '0.1', text_to_video_duration_seconds_720p: '0.084', minimum_cents_per_generation: '50' }, { duration: 5 }, '`text_to_video_duration_seconds_720p`, `minimum_cents_per_generation`'],
    ['a price that is no number', { duration_seconds: 'n/a' }, { duration: 5 }, '`duration_seconds`'],
  ])('gives no price but an error for %s', (_name, skus, values, reason) => {
    expect(price(skus, values)).toStrictEqual({ error: expect.stringContaining(reason) })
  })

  it('leaves out a price of 0 whose rule is not known', () => {
    expect(price({ duration_seconds: '0.1', long_duration_seconds: '0' }, { duration: 5 })).toStrictEqual({ usd: 0.5 })
  })

  // The price of each input image and of a request with an input clip:
  // the price is for a request with neither.
  it('prices a request with no input image or clip, and tells the price of one in a note', () => {
    const skus = { cents_per_image_input: '1', cents_per_video_output_second_480p: '2', cents_per_second_video_continuation_480p: '41' }
    const result = price(skus, { duration: 2, resolution: '480p' }, 'imageToVideo')
    expect(result).toStrictEqual({ usd: 0.04, note: expect.stringContaining('each input image adds 0.01 USD') })
    expect(result).toStrictEqual({ usd: 0.04, note: expect.stringContaining('input video clip') })
  })

  it.each([
    ['a model with no prices', 'video', undefined],
    ['a model whose prices are all 0', 'video', { long_duration_seconds: '0' }],
    ['a request of another kind', 'videoToVideo', { duration_seconds: '0.1' }],
  ] as const)('tells no price for %s', (_name, kind, skus) => {
    expect(openRouterClips.entryPrice?.(kind, { duration: 5 }, { id: 'm' }, { id: 'm', ...(skus && { pricing_skus: skus }) }, {})).toBeUndefined()
  })
})

// Entry shapes of the live model and video lists (2026-11-13).
// https://openrouter.ai/docs/guides/overview/multimodal/tts
// https://openrouter.ai/docs/guides/overview/multimodal/stt
describe('openrouter list prices', () => {
  const listPrice = (kind: MediaKind, pricing: Record<string, unknown>) =>
    MEDIA_FORMATS.openrouter.listPrice?.(kind, {}, { id: 'm', pricing }, undefined, {})
  const videoPrice = (skus: Record<string, unknown>, values: ParameterValues) =>
    MEDIA_FORMATS.openrouter.listPrice?.('video', values, { id: 'm', pricing: { prompt: '0', completion: '0' } }, { id: 'm', pricing_skus: skus }, {})

  it.each([
    ['speech with a price per character', 'tts', { prompt: '0.000004', completion: '0' }, { unit: 'character', usd: 4 }],
    ['speech with a price per second', 'tts', { prompt: '0', completion: '0.0025' }, { unit: 'second', usd: 0.0025 }],
    ['free speech, per character', 'tts', { prompt: '0', completion: '0' }, { unit: 'character', usd: 0 }],
    ['speech with prices per token', 'tts', { prompt: '0.0000005', completion: '0.000009' }, { unit: 'token', input: 0.5, output: 9 }],
    ['a transcription with a price per second', 'transcription', { prompt: '0.0001', completion: '0' }, { unit: 'second', usd: 0.0001 }],
    ['a transcription with prices per token', 'transcription', { prompt: '0.0000025', completion: '0.00001' }, { unit: 'token', input: 2.5, output: 10 }],
  ] as const)('reads %s from the model list', (_name, kind, pricing, expected) => {
    expect(listPrice(kind, pricing)).toStrictEqual(expected)
  })

  it.each([
    ['a transcription with only an output price', 'transcription', { prompt: '0', completion: '0.0001' }],
    ['a router', 'tts', { prompt: '-1', completion: '-1' }],
    ['speech with no output price', 'tts', { prompt: '0.000004' }],
    // The price per image is in the endpoint records of the model.
    ['an image model', 'image', { prompt: '0.000002', completion: '0.000012' }],
  ] as const)('gives no price for %s', (_name, kind, pricing) => {
    expect(listPrice(kind, pricing)).toBeUndefined()
  })

  it('gives a video model the price of one clip for its values, which the note names with the price of each input image', () => {
    expect([
      videoPrice({ cents_per_video_output_second_480p: '0.5', cents_per_video_output_second_720p: '1' }, { duration: 5, resolution: '480p' }),
      videoPrice({ duration_seconds: '0.1' }, { duration: 4 }),
      videoPrice({ video_tokens: '0.000007' }, { duration: 1, resolution: '1080p', generate_audio: true }),
      videoPrice({ cents_per_image_input: '1', cents_per_video_output_second_480p: '2' }, { duration: 5, resolution: '480p' }),
    ]).toStrictEqual([
      { unit: 'clip', usd: 0.025, note: '5 s, 480p' },
      { unit: 'clip', usd: 0.4, note: '4 s' },
      { unit: 'clip', usd: 0.3402, note: '1 s, 1080p, estimate' },
      { unit: 'clip', usd: 0.1, note: '5 s, 480p; +$0.01 per input image' },
    ])
  })

  it.each([
    ['two prices that each fit the values', { duration_seconds_1080p: '0.2', duration_seconds_without_audio: '0.3' }, { duration: 2, resolution: '1080p', generate_audio: false }],
    ['no length', { duration_seconds: '0.1' }, {}],
    ['no prices', {}, { duration: 5 }],
  ])('gives a video model no price for %s', (_name, skus, values) => {
    expect(videoPrice(skus, values)).toBeUndefined()
  })
})

// Abridged entries of TrustedRouter's model list (2026-11-21), read at the
// paths of its config: one rate of its own (per character, per minute of
// audio, or per request), or OpenRouter's token rates.
// https://trustedrouter.com/docs#media-discovery
describe('openrouter speech and transcription rates at the paths of the provider', () => {
  const RATE_PATHS = { speechCharacterPrice: 'pricing.input_character', transcriptionMinutePrice: 'pricing.input_audio_minute', requestPrice: 'pricing.request' }
  const listPrice = (kind: MediaKind, pricing: Record<string, unknown>, paths: MediaEntryPaths = RATE_PATHS) =>
    MEDIA_FORMATS.openrouter.listPrice?.(kind, {}, { id: 'm', pricing }, undefined, paths)
  const entryPrice = (kind: ClipKind, pricing: Record<string, unknown>, paths: MediaEntryPaths = RATE_PATHS) =>
    openRouterClips.entryPrice?.(kind, { voice: 'serena', response_format: 'wav' }, { id: 'm', pricing }, undefined, paths)

  it.each([
    // x-ai/grok-voice-tts-1.0
    ['speech per character', 'tts', { input_character: '0.000015825' }, { unit: 'character', usd: 15.825 }],
    ['speech per character, over token rates of 0', 'tts', { prompt: '0', completion: '0', input_character: '0.0000422' }, { unit: 'character', usd: 42.2 }],
    // qwen/qwen3-tts
    ['speech per request', 'tts', { request: '0.01055' }, { unit: 'clip', usd: 0.01055 }],
    // google/gemini-3.8-flash-tts
    ['speech per token', 'tts', { prompt: '0.0000005275', completion: '0.000009495' }, { unit: 'token', input: 0.5275, output: 9.495 }],
    // openai/whisper-1
    ['a transcription per minute of its clip, as a price per second', 'transcription', { input_audio_minute: '0.00633' }, { unit: 'second', usd: 0.0001055 }],
    // openai/whisper-large-v3-turbo
    ['a transcription per request', 'transcription', { request: '0.01055' }, { unit: 'clip', usd: 0.01055 }],
  ] as const)('reads %s', (_name, kind, pricing, expected) => {
    expect(listPrice(kind, pricing)).toStrictEqual(expected)
  })

  it('reads no rate of the other kind, and no rate with no path', () => {
    expect([
      listPrice('transcription', { input_character: '0.000015825' }),
      listPrice('tts', { input_audio_minute: '0.00633' }),
      listPrice('tts', { input_character: '0.000015825', request: '0.01055' }, {}),
    ]).toStrictEqual([undefined, undefined, undefined])
  })

  // A price per character needs the text (`textLengthCost`).
  it('gives a speech model with a price per request that price as the price of a request, and none for a price per character', () => {
    expect([
      entryPrice('tts', { request: '0.01055' }),
      entryPrice('tts', { input_character: '0.000015825' }),
      entryPrice('tts', { request: '0.01055' }, {}),
    ]).toStrictEqual([{ usd: 0.01055 }, undefined, undefined])
  })
})

// Abridged entries of TrustedRouter's video list (2026-11-21), read at the
// paths of its config.
// https://trustedrouter.com/docs#media-discovery
describe('openrouter video sound and prices by route', () => {
  const ROUTE_PATHS = { videoAudioMode: 'trustedrouter.audio_mode', videoRoutePrices: 'pricing.routes', videoRoute: 'trustedrouter.provider' }
  const routeEntry = (provider: string, audioMode: string, routes?: unknown) => ({
    id: 'm',
    ...(routes !== undefined && { pricing: { currency: 'USD', routes } }),
    trustedrouter: { provider, audio_mode: audioMode },
  })
  const price = (provider: string, audioMode: string, routes: unknown, values: ParameterValues) =>
    openRouterClips.entryPrice?.('video', values, { id: 'm' }, routeEntry(provider, audioMode, routes), ROUTE_PATHS)
  const PROMPT_ONLY = expect.stringContaining('only a prompt')
  const LTX_FAST = {
    ltx: {
      unit: 'job',
      examples: [
        { aspect_ratio: '16:9', cost_usd: '0.432000', duration: 6, generate_audio: true, input_mode: 'text', priced_durations: [6, 8, 10], resolution: '1080p', usd_per_second: '0.072000' },
        { aspect_ratio: '16:9', cost_usd: '0.432000', duration: 6, generate_audio: false, input_mode: 'text', priced_durations: [6, 8, 10], resolution: '1080p', usd_per_second: '0.072000' },
        { aspect_ratio: '16:9', cost_usd: '0.864000', duration: 6, generate_audio: true, input_mode: 'text', priced_durations: [6, 8, 10], resolution: '1440p', usd_per_second: '0.144000' },
      ],
    },
    venice: { unit: 'job', status: 'live_quote' },
  }
  // Its entry names the route `google-ai-studio`; a live job went to
  // `google-vertex` and cost its price.
  const VEO_FAST = {
    'google-vertex': {
      unit: 'job',
      examples: [
        { aspect_ratio: '16:9', cost_usd: '0.960000', duration: 8, generate_audio: true, input_mode: 'text', priced_durations: [4, 6, 8], resolution: '720p', usd_per_second: '0.120000' },
        { aspect_ratio: '16:9', cost_usd: '1.152000', duration: 8, generate_audio: true, input_mode: 'text', resolution: '1080p' },
      ],
    },
  }
  const RUNWAY = {
    runway: { unit: 'job', examples: [{ aspect_ratio: '16:9', cost_usd: '0.720000', duration: 5, generate_audio: false, input_mode: 'text', priced_durations: [2, 3, 4, 5], resolution: '720p', usd_per_second: '0.144000' }] },
  }

  it.each([
    ['configurable', [{ name: 'generate_audio', default: true }, IMAGES_AS_REFERENCES]],
    ['always', [IMAGES_AS_REFERENCES]],
    ['none', [IMAGES_AS_REFERENCES]],
    ['unknown', [IMAGES_AS_REFERENCES]],
  ])('gives a video model whose sound mode is %s an Audio switch only when the request can turn its sound off', (audioMode, expected) => {
    expect(parameters(openRouterClips, 'video', { id: 'm' }, routeEntry('p', audioMode), ROUTE_PATHS)).toStrictEqual(expected)
  })

  it('reads the sound mode of the path, not the flag of OpenRouter\'s video list', () => {
    const mediaEntry = { ...routeEntry('p', 'none'), generate_audio: true }

    expect(parameters(openRouterClips, 'video', { id: 'm' }, mediaEntry, ROUTE_PATHS)).toStrictEqual([IMAGES_AS_REFERENCES])
  })

  it.each([
    ['a length of `priced_durations` by the price of a second', 'ltx', 'configurable', LTX_FAST, { duration: 8, resolution: '1080p', generate_audio: false }, 0.576],
    ['the example of the resolution and the sound', 'ltx', 'configurable', LTX_FAST, { duration: 10, resolution: '1440p', generate_audio: true }, 1.44],
    ['the one route of the prices, when the entry names a route that they do not have', 'google-ai-studio', 'always', VEO_FAST, { duration: 4, resolution: '720p' }, 0.48],
    ['the total of an example with no price of a second, for its own length', 'google-ai-studio', 'always', VEO_FAST, { duration: 8, resolution: '1080p' }, 1.152],
    ['the sound of a model with no Audio switch', 'runway', 'none', RUNWAY, { duration: 2, resolution: '720p' }, 0.288],
  ] as const)('prices %s', (_name, provider, audioMode, routes, values, usd) => {
    expect(price(provider, audioMode, routes, values)).toStrictEqual({ usd, note: PROMPT_ONLY })
  })

  // The docs name `usd_by_duration` "where rounding or a minimum applies";
  // no live entry had it (2026-11-21).
  it('takes the total of the length from `usd_by_duration`, never the price of a second, when an example has both', () => {
    const routes = {
      r: { unit: 'job', examples: [{ duration: 5, generate_audio: false, input_mode: 'text', priced_durations: [5, 10], resolution: '720p', usd_per_second: '0.1', usd_by_duration: { 5: '0.6' } }] },
    }

    expect([price('r', 'none', routes, { duration: 5, resolution: '720p' }), price('r', 'none', routes, { duration: 10, resolution: '720p' })])
      .toStrictEqual([{ usd: 0.6, note: PROMPT_ONLY }, { error: expect.any(String) }])
  })

  it.each([
    ['a route that quotes each job', 'kling', 'configurable', { venice: { unit: 'job', status: 'live_quote' } }, { duration: 5, resolution: '720p', generate_audio: true }],
    ['a route that bills by output token', 'byteplus', 'configurable', { byteplus: { unit: 'million_output_tokens', usd_by_resolution: { '720p': '7.385' } } }, { duration: 5, resolution: '720p', generate_audio: true }],
    ['several routes, none of which the entry names', 'minimax', 'configurable', LTX_FAST, { duration: 6, resolution: '1080p', generate_audio: true }],
    ['the route of the entry that quotes each job, though another route has prices', 'venice', 'configurable', LTX_FAST, { duration: 6, resolution: '1080p', generate_audio: true }],
    ['a length that no example prices', 'ltx', 'configurable', LTX_FAST, { duration: 7, resolution: '1080p', generate_audio: true }],
    ['a length of no example of the resolution', 'google-ai-studio', 'always', VEO_FAST, { duration: 4, resolution: '1080p' }],
    ['a request with no length', 'ltx', 'configurable', LTX_FAST, { resolution: '1080p', generate_audio: true }],
    ['a resolution with no example', 'runway', 'none', RUNWAY, { duration: 5, resolution: '1080p' }],
    ['prices only of a request with an input video', 'decart', 'none', { decart: { unit: 'job', examples: [{ duration: 5, generate_audio: false, input_mode: 'video', priced_durations: [5], resolution: '720p', usd_per_second: '0.048000' }] } }, { duration: 5, resolution: '720p' }],
    ['examples of the same values with other prices', 'r', 'none', { r: { unit: 'job', examples: [{ generate_audio: false, input_mode: 'text', priced_durations: [5], resolution: '720p', usd_per_second: '0.1' }, { generate_audio: false, input_mode: 'text', priced_durations: [5], resolution: '720p', usd_per_second: '0.2' }] } }, { duration: 5, resolution: '720p' }],
  ] as const)('tells why there is no price for %s', (_name, provider, audioMode, routes, values) => {
    expect(price(provider, audioMode, routes, values)).toStrictEqual({ error: expect.any(String) })
  })

  // "an empty route map means no prepaid price is available"
  it.each([
    ['an empty price object', {}],
    ['no price object', undefined],
  ])('gives no price for %s', (_name, routes) => {
    expect(price('fal', 'always', routes, { duration: 5, resolution: '720p' })).toBeUndefined()
  })

  it('reads no `pricing_skus` when the provider gives its prices by route', () => {
    const mediaEntry = { ...routeEntry('p', 'none'), pricing_skus: { duration_seconds: '0.1' } }

    expect(openRouterClips.entryPrice?.('video', { duration: 5 }, { id: 'm' }, mediaEntry, ROUTE_PATHS)).toBeUndefined()
  })

  it('gives a video model the list price of one clip for its default values, and none when the route tells none', () => {
    const listPrice = (provider: string, routes: unknown) =>
      MEDIA_FORMATS.openrouter.listPrice?.('video', { duration: 6, resolution: '1080p', generate_audio: true }, { id: 'm' }, routeEntry(provider, 'configurable', routes), ROUTE_PATHS)

    expect([listPrice('ltx', LTX_FAST), listPrice('venice', LTX_FAST)]).toStrictEqual([{ unit: 'clip', usd: 0.432, note: '6 s, 1080p' }, undefined])
  })
})

describe('openrouter image rules', () => {
  const rules = (kind: MediaKind, frames: unknown) => MEDIA_FORMATS.openrouter.imageRules?.(kind, { id: 'm' }, { id: 'm', supported_frame_images: frames })
  const REFERENCES = { maxImages: 16, references: {} }

  it.each([
    ['a first frame', ['first_frame'], 1],
    ['a first and a last frame', ['first_frame', 'last_frame'], 2],
    ['a last and a first frame', ['last_frame', 'first_frame'], 2],
  ])('takes %s for a video model whose video list entry says so, and 16 references when the user chose them', (_name, frames, maxImages) => {
    expect(rules('video', frames)).toStrictEqual({ maxImages, whenParameter: { name: 'images_as', value: 'references', rules: REFERENCES } })
  })

  // The images go in the order first frame, last frame.
  it.each([
    ['lists no frame', null],
    ['lists only a last frame', ['last_frame']],
    ['lists an empty list', []],
  ])('takes only references for a video model that %s', (_name, frames) => {
    expect(rules('video', frames)).toStrictEqual(REFERENCES)
  })

  it('takes no image for a video model that the video list does not have, and no frame for a speech or an image model', () => {
    expect([
      MEDIA_FORMATS.openrouter.imageRules?.('video', { id: 'm' }, undefined),
      rules('tts', ['first_frame']),
      rules('imageEdit', ['first_frame']),
    ]).toStrictEqual([undefined, undefined, undefined])
  })
})

// The docs tell no count, length, type, size, or prompt name of a clip.
// https://openrouter.ai/docs/guides/overview/multimodal/video-generation
describe('openrouter clip rules', () => {
  const rules = (kind: MediaKind, inputs: unknown) => MEDIA_FORMATS.openrouter.clipRules?.(kind, { id: 'm', architecture: { input_modalities: inputs } }, undefined, {})

  it.each([
    ['audio', ['text', 'image', 'audio'], { audio: { use: 'reference', urlOnly: true } }],
    ['video', ['text', 'video'], { video: { use: 'reference', urlOnly: true } }],
    ['audio and video', ['text', 'image', 'audio', 'video'], { audio: { use: 'reference', urlOnly: true }, video: { use: 'reference', urlOnly: true } }],
  ])('takes %s clips as references by web address with no limit for a video model whose entry names them as inputs', (_name, inputs, expected) => {
    expect(rules('video', inputs)).toStrictEqual(expected)
  })

  it('takes no clip for a video model whose entry names neither audio nor video as an input', () => {
    expect(rules('video', ['text', 'image'])).toBeUndefined()
  })

  it.each(['tts', 'image'] as const)('takes no clip for a %s model, whatever its entry names', (kind) => {
    expect(rules(kind, ['text', 'audio', 'video'])).toBeUndefined()
  })

  // https://openrouter.ai/docs/api/api-reference/stt/create-transcription
  it('takes one audio clip of at most 25 MB as the file of a transcription', () => {
    expect(rules('transcription', ['audio'])).toStrictEqual({
      audio: { use: 'source', maxClips: 1, maxBytes: 25 * 1024 ** 2, types: ['audio/wav', 'audio/mpeg', 'audio/flac', 'audio/mp4', 'audio/ogg', 'audio/aac'] },
    })
  })

  // The live lists of a provider whose entries tell them, at the paths of
  // its config (TrustedRouter, 2026-11-20).
  const TRANSCRIPTION_PATHS = { transcriptionFormats: 'own.stt.formats', transcriptionMaxBytes: 'own.stt.max_bytes', transcriptionMaxSeconds: 'own.stt.max_seconds' }
  const transcriptionRules = (stt: Record<string, unknown>, paths: MediaEntryPaths = TRANSCRIPTION_PATHS) =>
    MEDIA_FORMATS.openrouter.clipRules?.('transcription', { id: 'm', own: { stt } }, undefined, paths)

  it('takes the file types, the most bytes, and the longest clip that the entry of a transcription model tells, at the paths of the provider', () => {
    expect(transcriptionRules({ formats: ['mp3', 'wav'], max_bytes: 7340032, max_seconds: 600 })).toStrictEqual({
      audio: { use: 'source', maxClips: 1, maxBytes: 7340032, maxSeconds: 600, types: ['audio/mpeg', 'audio/wav'] },
    })
  })

  it.each([
    ['no paths', { formats: ['mp3', 'wav'], max_bytes: 7340032, max_seconds: 600 }, {}],
    ['no values', {}, TRANSCRIPTION_PATHS],
    ['values of another form', { formats: ['pcm', 'webm', 7], max_bytes: '7 MiB', max_seconds: '10 min' }, TRANSCRIPTION_PATHS],
    ['no positive whole size and no positive length', { formats: 'mp3', max_bytes: 0.5, max_seconds: 0 }, TRANSCRIPTION_PATHS],
  ])('keeps the rules of the docs for a transcription model with %s', (_name, stt, paths) => {
    expect(transcriptionRules(stt, paths)).toStrictEqual({
      audio: { use: 'source', maxClips: 1, maxBytes: 25 * 1024 ** 2, types: ['audio/wav', 'audio/mpeg', 'audio/flac', 'audio/mp4', 'audio/ogg', 'audio/aac'] },
    })
  })
})

// Entry shapes of the live image list (2026-11-11), with short lists.
describe('openrouter images', () => {
  const entry = (supported: Record<string, unknown>) => ({ id: 'm', supported_parameters: supported })
  const imageParameters = (kind: 'image' | 'imageEdit' | 'upscale', mediaEntry: unknown) =>
    withoutLabels(openRouterImages.parameters?.(kind, { id: 'm' }, mediaEntry) ?? [])
  const references = (range: unknown) => MEDIA_FORMATS.openrouter.imageRules?.('image', { id: 'm' }, entry({ input_references: range }))

  it('asks /images for one image from the prompt and the values, with no reference image', () => {
    expect(openRouterImages.request('image', `${OPENROUTER_URL}/`, 'black-forest-labs/flux-3-image-klein', { prompt: 'A red fox', images: [], values: { resolution: '768' } })).toStrictEqual({
      url: `${OPENROUTER_URL}/images`,
      body: { resolution: '768', model: 'black-forest-labs/flux-3-image-klein', prompt: 'A red fox' },
    })
  })

  it('sends the input images as reference data URLs, in order', () => {
    expect(openRouterImages.request('imageEdit', OPENROUTER_URL, 'krea/k3-edit', { prompt: 'Make it blue', images: IMAGES, values: {} }).body).toStrictEqual({
      model: 'krea/k3-edit',
      prompt: 'Make it blue',
      input_references: [
        { type: 'image_url', image_url: { url: PNG_URL } },
        { type: 'image_url', image_url: { url: JPEG_URL } },
      ],
    })
  })

  it('has no upscale request, and tells the user to choose another model', () => {
    expect(thrownError(() => openRouterImages.request('upscale', OPENROUTER_URL, 'm', { prompt: '', images: IMAGES, values: {} })))
      .toStrictEqual(new ExplainedError('This provider has no upscale request that Dez can use. Choose another model.'))
  })

  it('takes the images of the answer, each with the type of its bytes, and the price that the answer tells', () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>')
    const body = json({ created: 1, data: [
      { b64_json: bytesToBase64(PNG), media_type: 'image/webp' },
      { b64_json: bytesToBase64(JPEG) },
      { b64_json: bytesToBase64(svg), media_type: 'image/svg+xml' },
    ], usage: { cost: 0.008 } })

    expect(openRouterImages.parseResponse('image', head('application/json'), body)).toStrictEqual({
      media: [
        { bytes: PNG, mediaType: 'image/png' },
        { bytes: JPEG, mediaType: 'image/jpeg' },
        { bytes: svg, mediaType: 'image/svg+xml' },
      ],
      cost: 0.008,
    })
  })

  // A price that is no number of 0 or more is no price.
  it.each([
    ['no usage', {}],
    ['a usage with no cost', { usage: { prompt_tokens: 3 } }],
    ['a cost that is text', { usage: { cost: '0.008' } }],
    ['a cost under 0', { usage: { cost: -1 } }],
  ])('gives no price for an answer with %s', (_name, fields) => {
    const body = json({ data: [{ b64_json: bytesToBase64(PNG) }], ...fields })

    expect(openRouterImages.parseResponse('image', head('application/json'), body)).toStrictEqual({ media: [{ bytes: PNG, mediaType: 'image/png' }] })
  })

  // `decart/lucy-image-2` of TrustedRouter's image list (2026-11-21), whose
  // entry tells the model's own default; OpenRouter's entries tell none.
  it('gives a request with no resolution the price of the model\'s own default resolution, when its entry tells one of its resolutions', () => {
    const records = { endpoints: [{ pricing: [
      { billable: 'output_image', unit: 'image', variant: '480p', cost_usd: 0.01055 },
      { billable: 'output_image', unit: 'image', variant: '720p', cost_usd: 0.0211 },
    ] }] }
    const usd = (ownDefault: string | undefined, values: ParameterValues = {}) => openRouterImages.quote?.usd('image', values, {
      entry: { id: 'decart/lucy-image-2' },
      mediaEntry: entry({ resolution: { type: 'enum', values: ['480p', '720p'], ...(ownDefault !== undefined && { default: ownDefault }) } }),
      records,
      priceAnswer: undefined,
    })

    expect([usd('720p'), usd('720p', { resolution: '480p' }), usd(undefined), usd('1080p')]).toStrictEqual([0.0211, 0.01055, undefined, undefined])
  })

  it.each([
    ['an answer with no image', json({ created: 1, data: [] }), 'The answer holds no image.'],
    ['an answer that is not JSON', PNG, 'The answer is not valid JSON.'],
    ['an image of a type that Dez does not store', json({ data: [{ b64_json: bytesToBase64(WAV), media_type: 'image/tiff' }] }), 'The image is not a PNG, JPEG, GIF, WebP, or SVG image.'],
    ['an image with no base64 text', json({ data: [{ url: 'https://example.com/a.png' }] }), 'The image is not base64 text.'],
  ])('refuses %s as an answer that Dez cannot use', (_name, body, message) => {
    expect(thrownError(() => openRouterImages.parseResponse('image', head('application/json'), body))).toStrictEqual(new UnusableAnswerError(message))
  })

  // `seed` and `size` are `boolean` descriptors: free values, not switches.
  // `n`, `background`, and `output_compression` never go.
  it('gives an image model the resolutions, aspect ratios, qualities, and file types of its entry, with no default', () => {
    const mediaEntry = entry({
      resolution: { type: 'enum', values: ['1k', '2k'] },
      aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
      quality: { type: 'enum', values: ['low', 'high'] },
      output_format: { type: 'enum', values: ['png', 'webp'] },
      n: { type: 'range', min: 1, max: 4 },
      background: { type: 'enum', values: ['transparent', 'opaque'] },
      output_compression: { type: 'range', min: 0, max: 100 },
      seed: { type: 'boolean' },
      size: { type: 'boolean' },
    })

    expect(imageParameters('image', mediaEntry)).toStrictEqual([
      { name: 'resolution', options: ['1k', '2k'] },
      { name: 'aspect_ratio', options: ['1:1', '16:9'] },
      { name: 'quality', options: ['low', 'high'] },
      { name: 'output_format', options: ['png', 'webp'] },
    ])
  })

  it('offers only the file types that Dez stores, with the first one as the default when the model makes another type too', () => {
    expect(imageParameters('image', entry({ output_format: { type: 'enum', values: ['tiff', 'jpeg', 'png'] } }))).toStrictEqual([
      { name: 'output_format', options: ['jpeg', 'png'], default: 'jpeg' },
    ])
  })

  // The Recraft vector models list only `svg`.
  it('offers SVG as a file type that Dez stores', () => {
    expect(imageParameters('image', entry({ output_format: { type: 'enum', values: ['svg'] } }))).toStrictEqual([
      { name: 'output_format', options: ['svg'] },
    ])
    expect(imageParameters('image', entry({ output_format: { type: 'enum', values: ['SVG', 'png'] } }))).toStrictEqual([
      { name: 'output_format', options: ['SVG', 'png'] },
    ])
  })

  it.each([
    ['the image list does not have', undefined],
    ['lists only free values', entry({ seed: { type: 'boolean' }, size: { type: 'boolean' } })],
  ])('gives an image model that %s no parameters', (_name, mediaEntry) => {
    expect(imageParameters('image', mediaEntry)).toStrictEqual([])
  })

  it.each([
    ['only TIFF', ['tiff'], 'TIFF'],
    ['two types that Dez does not store', ['bmp', 'tiff'], 'BMP or TIFF'],
    ['TIFF and PNG', ['tiff', 'png'], undefined],
    ['only SVG', ['svg'], undefined],
    ['no list', undefined, undefined],
  ])('tells the unstored type of an image model that makes %s', (_name, formats, unstored) => {
    const mediaEntry = entry(formats ? { output_format: { type: 'enum', values: formats } } : {})

    expect(openRouterImages.unstoredOutput?.('image', { id: 'm' }, mediaEntry)).toBe(unstored)
  })

  it.each([
    ['up to 4', { type: 'range', min: 0, max: 4 }, { maxImages: 4 }],
    ['1, and needs it', { type: 'range', min: 1, max: 1 }, { maxImages: 1, minImages: 1 }],
    // The request schema takes 16 at most.
    ['more than the request takes', { type: 'range', min: 0, max: 20 }, { maxImages: 16 }],
    ['none', { type: 'range', min: 0, max: 0 }, undefined],
    ['a count that is not a number', { type: 'range', max: '4' }, undefined],
    ['no count', undefined, undefined],
  ])('takes reference images for an image model whose entry takes %s', (_name, range, rules) => {
    expect(references(range)).toStrictEqual(rules)
  })
})

describe('openrouter clip requests', () => {
  it('asks for mp3 speech in the voice', () => {
    expect(openRouterClips.request('tts', OPENROUTER_URL, 'hexgrad/kokoro-82m', { prompt: 'Hi', images: [], values: { voice: 'af_alloy' } })).toStrictEqual({
      url: `${OPENROUTER_URL}/audio/speech`,
      body: { voice: 'af_alloy', model: 'hexgrad/kokoro-82m', input: 'Hi', response_format: 'mp3' },
    })
  })

  it('names no voice for a speech model with none', () => {
    expect(openRouterClips.request('tts', OPENROUTER_URL, 'm', { prompt: 'Hi', images: IMAGES, values: {} }).body).toStrictEqual({
      model: 'm', input: 'Hi', response_format: 'mp3',
    })
  })

  it('asks for the speech format of the Format row', () => {
    expect(openRouterClips.request('tts', OPENROUTER_URL, 'qwen/qwen3-tts', { prompt: 'Hi', images: [], values: { voice: 'aiden', response_format: 'wav' } }).body).toStrictEqual({
      voice: 'aiden', model: 'qwen/qwen3-tts', input: 'Hi', response_format: 'wav',
    })
  })

  it('asks for a video from a text with each value as its request field, and no frame', () => {
    const values = { duration: 1, resolution: '480p', generate_audio: false }

    expect(openRouterClips.request('video', OPENROUTER_URL, 'x-ai/grok-imagine-video-1.5-lite', { prompt: 'A red fox', images: [], values })).toStrictEqual({
      url: `${OPENROUTER_URL}/videos`,
      body: { duration: 1, resolution: '480p', generate_audio: false, model: 'x-ai/grok-imagine-video-1.5-lite', prompt: 'A red fox' },
    })
  })

  it.each(['video', 'imageToVideo'] as const)('sends the image of a %s request as the first frame, as a data URL', (kind) => {
    expect(openRouterClips.request(kind, OPENROUTER_URL, 'm', { prompt: 'It runs', images: [IMAGES[0]], values: { duration: 1 } })).toStrictEqual({
      url: `${OPENROUTER_URL}/videos`,
      body: {
        duration: 1,
        model: 'm',
        prompt: 'It runs',
        frame_images: [{ type: 'image_url', image_url: { url: PNG_URL }, frame_type: 'first_frame' }],
      },
    })
  })

  // `images_as` is no request field. A value that is not `references`
  // (none, or one of an old cache) sends frames.
  it.each([undefined, 'frames', 'other'])('sends a second image as the last frame when the images go as %s', (imagesAs) => {
    const values = { duration: 1, ...(imagesAs !== undefined && { images_as: imagesAs }) }

    expect(openRouterClips.request('video', OPENROUTER_URL, 'm', { prompt: 'It runs', images: IMAGES, values }).body).toStrictEqual({
      duration: 1,
      model: 'm',
      prompt: 'It runs',
      frame_images: [
        { type: 'image_url', image_url: { url: PNG_URL }, frame_type: 'first_frame' },
        { type: 'image_url', image_url: { url: JPEG_URL }, frame_type: 'last_frame' },
      ],
    })
  })

  it('sends every image as a reference, and no frame, when the user chose references', () => {
    const images = [...IMAGES, IMAGES[0]]

    expect(openRouterClips.request('video', OPENROUTER_URL, 'm', { prompt: 'They dance', images, values: { duration: 1, images_as: 'references' } }).body).toStrictEqual({
      duration: 1,
      model: 'm',
      prompt: 'They dance',
      input_references: [PNG_URL, JPEG_URL, PNG_URL].map((url) => ({ type: 'image_url', image_url: { url } })),
    })
  })

  it('sends no images field for references when the request has no image', () => {
    expect(openRouterClips.request('video', OPENROUTER_URL, 'm', { prompt: 'A red fox', images: [], values: { duration: 1, images_as: 'references' } }).body).toStrictEqual({
      duration: 1, model: 'm', prompt: 'A red fox',
    })
  })

  // "frame_images takes precedence", which would drop the clips.
  it('sends the images as references, then the clips by their web addresses in the user\'s order, when a clip goes, even when the user chose frames', () => {
    const clips: InputClipPart[] = [
      { kind: 'video', use: 'reference', url: 'https://cdn.example.com/v.mp4' },
      { kind: 'audio', use: 'reference', url: 'https://cdn.example.com/a.mp3' },
    ]

    expect(openRouterClips.request('video', OPENROUTER_URL, 'm', { prompt: 'They dance', images: IMAGES, clips, values: { duration: 1, images_as: 'frames' } }).body).toStrictEqual({
      duration: 1,
      model: 'm',
      prompt: 'They dance',
      input_references: [
        { type: 'image_url', image_url: { url: PNG_URL } },
        { type: 'image_url', image_url: { url: JPEG_URL } },
        { type: 'video_url', video_url: { url: 'https://cdn.example.com/v.mp4' } },
        { type: 'audio_url', audio_url: { url: 'https://cdn.example.com/a.mp3' } },
      ],
    })
  })

  it('refuses a video request with no length and no `images_as`, which would get the default length of OpenRouter', () => {
    expect(thrownError(() => openRouterClips.request('video', OPENROUTER_URL, 'm', { prompt: 'A red fox', images: [], values: { resolution: '480p' } })))
      .toStrictEqual(new ExplainedError(NO_VIDEO_LENGTH_MESSAGE))
  })

  // `runway/aleph-2`: `supported_durations: null` in the video list.
  it('sends a video request with no length for a model of the video list that tells no lengths', () => {
    const entry = { id: 'runway/aleph-2', supported_durations: null, supported_resolutions: ['720p'], supported_frame_images: null }
    const values = effectiveParameterValues(openRouterClips.parameters('video', undefined, entry, {}))
    const clips: InputClipPart[] = [{ kind: 'video', use: 'reference', url: 'https://cdn.example.com/v.mp4' }]

    expect(values).toStrictEqual({ resolution: '720p', images_as: 'references' })
    expect(openRouterClips.request('video', OPENROUTER_URL, 'runway/aleph-2', { prompt: 'Make it snow', images: [], clips, values })).toStrictEqual({
      url: `${OPENROUTER_URL}/videos`,
      body: {
        resolution: '720p',
        model: 'runway/aleph-2',
        prompt: 'Make it snow',
        input_references: [{ type: 'video_url', video_url: { url: 'https://cdn.example.com/v.mp4' } }],
      },
    })
  })

  it('has no music request, and tells the user to choose another model', () => {
    expect(thrownError(() => openRouterClips.request('music', OPENROUTER_URL, 'm', { prompt: 'Rain', images: [], values: {} })))
      .toStrictEqual(new ExplainedError('This provider has no music request that Dez can use. Choose another model.'))
  })
})

describe('openrouter clip jobs', () => {
  const SIGNED_URL = 'https://storage.openrouter.ai/v/clip.mp4?sig=1'
  // A polling URL of another host: Dez must not send the API key there.
  const job = (id = 'gen-1') => openRouterClips.job('video', `${OPENROUTER_URL}/`, 'm', { id, polling_url: 'https://evil.example/poll', status: 'pending' })

  it('polls the job by its id with a GET, at the base URL and not at the URL of the answer', () => {
    expect({ id: job('gen/1 a').id, poll: job('gen/1 a').poll }).toStrictEqual({
      id: 'gen/1 a',
      poll: { url: `${OPENROUTER_URL}/videos/gen%2F1%20a` },
    })
  })

  it('runs while the job waits or is in work', () => {
    expect(['pending', 'in_progress'].map((status) => job().state({ id: 'gen-1', status }))).toStrictEqual(['running', 'running'])
  })

  it('gives the first signed URL of a finished job, until its end time', () => {
    const poll = { status: 'completed', urls: [SIGNED_URL, 'https://storage.openrouter.ai/v/second.mp4'], expires_at: 1_794_000_000 }

    expect(job().state(poll)).toStrictEqual({ url: SIGNED_URL, mediaType: 'video/mp4', expires: 1_794_000_000_000 })
  })

  it.each([
    ['has no signed URL', { status: 'completed', unsigned_urls: [`${OPENROUTER_URL}/videos/gen-1/content?index=0`] }],
    ['has a signed URL with no end time', { status: 'completed', urls: [SIGNED_URL] }],
    ['has an end time that is no date', { status: 'completed', urls: [SIGNED_URL], expires_at: 1e300 }],
    ['has a signed URL that is not http or https', { status: 'completed', urls: ['data:video/mp4;base64,AAAA'], expires_at: 1_794_000_000 }],
  ])('takes the clip from the content endpoint when a finished job %s', (_name, poll) => {
    expect(job().state(poll)).toStrictEqual({ download: { url: `${OPENROUTER_URL}/videos/gen-1/content?index=0` } })
  })

  it('gives the price that the state of a finished job tells, with each place of the clip', () => {
    const usage = { usage: { cost: 0.5 } }

    expect([
      job().state({ status: 'completed', urls: [SIGNED_URL], expires_at: 1_794_000_000, ...usage }),
      job().state({ status: 'completed', ...usage }),
    ]).toStrictEqual([
      { url: SIGNED_URL, mediaType: 'video/mp4', expires: 1_794_000_000_000, cost: 0.5 },
      { download: { url: `${OPENROUTER_URL}/videos/gen-1/content?index=0` }, cost: 0.5 },
    ])
  })

  it.each([
    ['a job that failed', { status: 'failed', error: 'Content policy violation' }, 'State: failed: Content policy violation'],
    ['a job that expired', { status: 'expired' }, 'State: expired'],
    ['an answer with no state', { id: 'gen-1' }, 'State: none'],
  ])('tells that the provider did not make the clip, with the state of %s', (_name, poll, message) => {
    expect(thrownError(() => job().state(poll))).toStrictEqual(new JobNotMadeError(message))
  })

  // The toast shows the message.
  it('keeps a key in the error text of a failed job out of the message', () => {
    const failed = { status: 'failed', error: 'Bad header Authorization: Bearer sk-or-v1-abc' }

    expect(() => job().state(failed)).toThrow(/^State: failed: Bad header (?!.*sk-or-v1-abc)/)
  })

  it.each([
    ['an answer with no id', 'video', { status: 'pending' }],
    ['a JSON answer to a speech request', 'tts', { id: 'gen-1' }],
  ] as const)('finds no job in %s', (_name, kind, data) => {
    expect(thrownError(() => openRouterClips.job(kind, OPENROUTER_URL, 'm', data)))
      .toStrictEqual(new UnusableAnswerError('The answer to the clip request is neither a clip nor a job.'))
  })

  // The resume value holds only the id: the polling URL of the answer is
  // never kept.
  it('gives the same job again from its resume value', () => {
    const first = job('gen/1 a')
    const again = openRouterClips.job('video', `${OPENROUTER_URL}/`, 'm', JSON.parse(JSON.stringify(first.resume)))
    const done = { status: 'completed', urls: [SIGNED_URL], expires_at: 1_794_000_000, usage: { cost: 0.5 } }

    expect(first.resume).toStrictEqual({ id: 'gen/1 a' })
    expect([again.id, again.poll, again.resume]).toStrictEqual([first.id, first.poll, first.resume])
    expect([again.state({ status: 'pending' }), again.state(done)]).toStrictEqual([first.state({ status: 'pending' }), first.state(done)])
  })
})

// https://docs.venice.ai/api-reference/endpoint/audio/transcriptions
// https://openrouter.ai/docs/api/api-reference/stt/create-transcription
// https://docs.apimart.ai/en/api-reference/audios/whisper-1
describe('transcriptions', () => {
  const FILE = { name: 'file', file: { bytes: base64ToBytes(AUDIOS[0]), mediaType: 'audio/mpeg', fileName: 'clip.mp3' } }
  const input = { prompt: 'Write it down', images: [], clips: [clip('audio', 'source', AUDIOS[0])], values: {} }

  it('sends the clip to each format as the file of a form, with the model and no prompt', () => {
    expect([
      MEDIA_FORMATS.venice.texts?.request('transcription', `${VENICE_URL}/`, 'openai/whisper-large-v3', input),
      MEDIA_FORMATS.openrouter.texts?.request('transcription', `${OPENROUTER_URL}/`, 'openai/whisper-1', input),
    ]).toStrictEqual([
      {
        url: `${VENICE_URL}/audio/transcriptions`,
        form: [{ name: 'model', value: 'openai/whisper-large-v3' }, { name: 'response_format', value: 'json' }, FILE],
      },
      { url: `${OPENROUTER_URL}/audio/transcriptions`, form: [{ name: 'model', value: 'openai/whisper-1' }, FILE] },
    ])
  })

  // OpenRouter gives times only with `verbose_json`, which only some of
  // its providers give: it asks for none.
  it('asks Venice for the times of the words and the segments of a call that wants them, and OpenRouter for no times', () => {
    expect([
      MEDIA_FORMATS.venice.texts?.request('transcription', VENICE_URL, 'elevenlabs/scribe-v2', { ...input, wordTimes: true })?.form,
      MEDIA_FORMATS.openrouter.texts?.request('transcription', OPENROUTER_URL, 'openai/whisper-1', { ...input, wordTimes: true })?.form,
    ]).toStrictEqual([
      [{ name: 'model', value: 'elevenlabs/scribe-v2' }, { name: 'response_format', value: 'json' }, { name: 'timestamps', value: 'true' }, FILE],
      [{ name: 'model', value: 'openai/whisper-1' }, FILE],
    ])
  })

  // The shapes of the answers of `elevenlabs/scribe-v2` (words) and
  // `openai/whisper-large-v3` (segments) with `timestamps=true`.
  it('reads the words and the segments of a Venice answer to the millisecond, and leaves out the characters and each entry that is not of their form', () => {
    const parse = (data: unknown) => MEDIA_FORMATS.venice.texts?.parseResponse('transcription', data)

    expect(parse({
      text: 'Hello there.',
      duration: 3.0000000001,
      timestamps: {
        word: [
          { word: 'Hello', start: 0.12, end: 0.48000000000000004 },
          { word: 'there.', start: 0.5, end: 0.5 },
          { word: 'late', start: 2, end: 1 },
          { word: 'before', start: -1, end: 0 },
          { word: 7, start: 0, end: 1 },
          { word: 'no end', start: 1 },
          'loose',
        ],
        segment: [{ text: ' Hello there.', start: 0.12, end: 0.5 }, { start: 0, end: 1 }],
        char: [{ char: 'H', start: 0.12, end: 0.2 }],
      },
    })).toStrictEqual({
      text: 'Hello there.',
      times: {
        duration: 3,
        words: [{ word: 'Hello', start: 0.12, end: 0.48 }, { word: 'there.', start: 0.5, end: 0.5 }],
        segments: [{ text: ' Hello there.', start: 0.12, end: 0.5 }],
      },
    })
    expect(parse({ text: 'Hi.', timestamps: { segment: [{ text: 'Hi.', start: 0, end: 1 }] } })?.times?.duration).toBeNull()
  })

  it('gives no times for a Venice answer with no timed entry', () => {
    expect([
      MEDIA_FORMATS.venice.texts?.parseResponse('transcription', { text: 'Hi.', timestamps: { word: [], segment: [{ text: 'Hi.' }], char: [{ char: 'H', start: 0, end: 1 }] } }),
      MEDIA_FORMATS.venice.texts?.parseResponse('transcription', { text: 'Hi.', timestamps: 'none' }),
    ]).toStrictEqual([{ text: 'Hi.' }, { text: 'Hi.' }])
  })

  it.each(['venice', 'openrouter', 'apimart'] as const)('reads the text of a %s answer as it is, and an empty text as the transcript of a clip with no speech', (format) => {
    const parse = (data: unknown) => MEDIA_FORMATS[format].texts?.parseResponse('transcription', data)

    expect([
      parse({ text: ' Hello there. ', duration: 3 }),
      parse({ text: '', usage: { seconds: 2 } }),
    ]).toStrictEqual([{ text: ' Hello there. ' }, { text: '' }])
  })

  // Venice and APIMart tell no price in their answers.
  it('reads the price of an OpenRouter answer', () => {
    const data = { text: 'Hi.', usage: { seconds: 2, cost: 0.0004 } }

    expect((['venice', 'openrouter', 'apimart'] as const).map((format) => MEDIA_FORMATS[format].texts?.parseResponse('transcription', data)))
      .toStrictEqual([{ text: 'Hi.' }, { text: 'Hi.', cost: 0.0004 }, { text: 'Hi.' }])
  })

  it.each([
    ['no text', { duration: 3 }],
    ['a text that is no string', { text: ['Hello'] }],
  ])('refuses an answer with %s in each format', (_name, data) => {
    const message = 'The answer holds no text.'
    expect((['venice', 'openrouter', 'apimart'] as const).map((format) => thrownError(() => MEDIA_FORMATS[format].texts?.parseResponse('transcription', data))))
      .toStrictEqual([new UnusableAnswerError(message), new UnusableAnswerError(message), new UnusableAnswerError(message)])
  })
})
