import { describe, expect, it } from 'vitest'
import { ExplainedError } from '../../utils/errorText'
import { modelDocsOfPage } from './apimartDocs'
import gptImage2Page from './apimartDocs.gpt-image-2.fixture.md?raw'
import magi2Page from './apimartDocs.magi-2.fixture.md?raw'
import minimaxH3Page from './apimartDocs.minimax-h3.fixture.md?raw'
import { apimartFormat } from './apimartFormat'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import type { ClipFormat, ClipQuoteFormat, ImageJobFormat, InputClipPart, InputUploadFormat, MediaInput, TextFormat } from './mediaFormats'
import type { ModelDocs } from './modelDocs'
import type { ModelParameter, ParameterValues } from './modelParameters'
import { thrownError } from './testing'

const clips = apimartFormat.clips as ClipFormat
const quote = clips.quote as ClipQuoteFormat
const texts = apimartFormat.texts as TextFormat
const images = apimartFormat.images as ImageJobFormat
const imageQuote = images.quote as Required<NonNullable<ImageJobFormat['quote']>>

const BASE_URL = 'https://api.apimart.ai/v1'
const VIDEO_URL = 'https://upload.apimart.ai/f/video/task_01_0.mp4'

// The parameters with no labels: a label is UI text.
function parameters(entry: unknown): Omit<ModelParameter, 'label'>[] {
  return clips.parameters('video', entry, undefined, {}).map(({ label: _label, ...parameter }) => parameter)
}

// The rows with no label and no help: the tests check the values.
function withoutTexts(rows: readonly ModelParameter[]): Omit<ModelParameter, 'label' | 'help'>[] {
  return rows.map(({ label: _label, help: _help, ...row }) => row)
}

// A video entry of the model list, with the fields of a schema (live list,
// 2026-11-24, with the descriptions and the image fields cut).
const videoEntry = (id: string, properties?: Record<string, unknown>) =>
  ({ id, object: 'model', category: 'video', ...(properties && { parameters: { input_schema: { type: 'object', properties: { model: { type: 'string' }, prompt: { type: 'string' }, image_urls: { type: 'array', items: { type: 'string' } }, ...properties } } } }) })

describe('apimart video parameters', () => {
  const MINIMAX_H3_DOCS = modelDocsOfPage(minimaxH3Page, 'MiniMax-H3') as ModelDocs

  // The entry of MiniMax-H3 holds the general schema with no lists: the
  // values come from its docs. Dez knows how it takes images, so it gets
  // the `images_as` row after the rows of its docs.
  it('gives a video model that takes images the rows of its docs, then the images_as row', () => {
    expect(withoutTexts(clips.parameters('video', videoEntry('MiniMax-H3', { duration: { type: 'integer', minimum: 1 } }), undefined, {}, MINIMAX_H3_DOCS))).toStrictEqual([
      { name: 'nsfw_check', default: false },
      { name: 'duration', options: Array.from({ length: 12 }, (_, index) => 4 + index), default: 4, custom: true },
      { name: 'resolution', options: ['768P', '2K'], default: '768P', custom: true },
      { name: 'aspect_ratio', options: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], custom: true },
      { name: 'watermark', default: false },
      { name: 'images_as', options: ['frames', 'references'], default: 'frames' },
    ])
  })

  it('gives a video model that takes images the images_as row also with no docs and no schema', () => {
    expect(parameters(videoEntry('MiniMax-H3'))).toStrictEqual([{ name: 'images_as', options: ['frames', 'references'], default: 'frames' }])
  })

  it('gives each request its own copy of the rows of the docs and of the images_as row', () => {
    const first = clips.parameters('video', videoEntry('MiniMax-H3'), undefined, {}, MINIMAX_H3_DOCS)
    for (const row of first) if ('options' in row) row.options.push('8K')

    const fresh = clips.parameters('video', videoEntry('MiniMax-H3'), undefined, {}, MINIMAX_H3_DOCS)
    expect(fresh.filter((row) => row.name === 'resolution' || row.name === 'images_as').map((row) => 'options' in row && row.options))
      .toStrictEqual([['768P', '2K'], ['frames', 'references']])
  })

  // The general schema of 60 of the 62 video models (kling-v3): no lists
  // and no upper limits. A text field takes what the docs tell. A field
  // that Dez never sends (`webhook`) and a whole number other than a
  // length or a seed (`count`) get no row.
  it('gives a model with the general schema a text row for each text field that Dez sends and for its length and seed, and a switch for each boolean', () => {
    expect(parameters(videoEntry('kling-v3', {
      aspect_ratio: { type: 'string' },
      duration: { type: 'integer', minimum: 1 },
      generate_audio: { type: 'boolean' },
      quality: { type: 'string' },
      resolution: { type: 'string' },
      seed: { type: 'integer' },
      webhook: { type: 'string' },
      count: { type: 'integer', minimum: 1 },
      messages: { type: 'array' },
    }))).toStrictEqual([
      { name: 'aspect_ratio', options: [], custom: true },
      { name: 'duration', options: [], custom: true },
      { name: 'generate_audio' },
      { name: 'quality', options: [], custom: true },
      { name: 'resolution', options: [], custom: true },
      { name: 'seed', options: [], custom: true },
    ])
  })

  it('gives a list its options, and a length and a resolution their lowest value as the default, not the schema default', () => {
    // Omni-Flash-Ext and muse-video-ext (live list, 2026-11-24).
    expect(parameters(videoEntry('Omni-Flash-Ext', {
      duration: { type: 'integer', enum: [8, 4, 10, 6], default: 8, minimum: 4, maximum: 10 },
      resolution: { type: 'string', enum: ['720p', '4k', '360p', '1080p'], default: '720p' },
      size: { type: 'string', enum: ['1:1', '16:9', 'auto'], default: '16:9' },
    }))).toStrictEqual([
      { name: 'duration', options: [4, 6, 8, 10], default: 4 },
      { name: 'resolution', options: ['360p', '720p', '1080p', '4k'], default: '360p' },
      { name: 'size', options: ['1:1', '16:9', 'auto'], default: '16:9' },
    ])
    expect(parameters(videoEntry('muse-video-ext', {
      duration: { type: 'integer', default: 10, minimum: 2, maximum: 10 },
      strength: { type: 'number', default: 0.5, minimum: 0, maximum: 1 },
      steps: { type: 'integer', default: 90, minimum: 1, maximum: 50 },
    }))).toStrictEqual([
      { name: 'duration', min: 2, max: 10, default: 2 },
      { name: 'strength', min: 0, max: 1, anyNumber: true, default: 0.5 },
      { name: 'steps', min: 1, max: 50 },
    ])
  })

  // No live schema has these forms (2026-11-25): the request sends the
  // text of a text row of such a field as a number.
  it('gives a whole-number field with a list of texts its options, and one with a text and no list no row', () => {
    expect(parameters(videoEntry('kling-v3', {
      duration: { type: 'string', enum: ['10s', '5s'] },
      seed: { type: 'string' },
    }))).toStrictEqual([{ name: 'duration', options: ['5s', '10s'], default: '5s' }])
  })

  it('gives no rows to an entry with no schema, and to a request kind other than video', () => {
    expect([parameters(videoEntry('new-model')), clips.parameters('tts', videoEntry('MiniMax-H3'), undefined, {})]).toStrictEqual([[], []])
  })
})

describe('apimart doc rows', () => {
  const MAGI_2_DOCS = modelDocsOfPage(magi2Page, 'magi-2') as ModelDocs
  // The general schema of the live list (kling-v3, magi-2): no lists, and
  // fields that a model does not take (`quality`).
  const GENERAL_SCHEMA = {
    aspect_ratio: { type: 'string' },
    duration: { type: 'integer', minimum: 1 },
    generate_audio: { type: 'boolean' },
    quality: { type: 'string' },
    resolution: { type: 'string' },
    seed: { type: 'integer' },
  }
  const docRows = (entry: unknown, docs: ModelDocs) => clips.parameters('video', entry, undefined, {}, docs)

  // The issue of the task: magi-2 showed an empty list for each field.
  it('gives a model with the general schema a row for each field of its docs, an open list for the values of the docs, and the lowest length and resolution as the defaults', () => {
    expect(withoutTexts(docRows(videoEntry('magi-2', GENERAL_SCHEMA), MAGI_2_DOCS))).toStrictEqual([
      { name: 'nsfw_check', default: false },
      { name: 'duration', options: Array.from({ length: 27 }, (_, index) => 4 + index), default: 4, custom: true },
      { name: 'resolution', options: ['1080p'], default: '1080p', custom: true },
      { name: 'aspect_ratio', options: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'auto'], custom: true },
      { name: 'generate_audio', default: true },
      { name: 'seed', options: [], custom: true },
      { name: 'images_as', options: ['frames', 'references'], default: 'frames' },
    ])
  })

  it('gives each row of a doc field the text of the docs as its help', () => {
    const helps = new Map(MAGI_2_DOCS.fields.map((field) => [field.name, field.help]))
    const rows = docRows(videoEntry('magi-2', GENERAL_SCHEMA), MAGI_2_DOCS).filter((row) => row.name !== 'images_as')

    expect(rows.every((row) => row.help !== undefined && row.help === helps.get(row.name))).toBe(true)
  })

  // Dez holds no prompt limit of its own for a video model, also for a
  // model whose images it knows (MiniMax-H3).
  it('gives a video model the prompt limit of its docs, and none with no docs', () => {
    expect([
      clips.textRules?.('video', videoEntry('magi-2', GENERAL_SCHEMA), undefined, {}, MAGI_2_DOCS),
      clips.textRules?.('video', videoEntry('MiniMax-H3'), undefined, {}),
    ]).toStrictEqual([{ maxPromptLength: 15000 }, undefined])
  })

  it('gives a field that the schema closes (a list, or a range with both limits) the row of the schema, with the help of the docs', () => {
    const rows = docRows(videoEntry('magi-2', {
      ...GENERAL_SCHEMA,
      resolution: { type: 'string', enum: ['1080p', '720p'] },
      duration: { type: 'integer', minimum: 4, maximum: 12 },
    }), MAGI_2_DOCS)

    expect(rows.filter((row) => row.name === 'resolution' || row.name === 'duration')).toStrictEqual([
      { name: 'duration', label: 'Length (seconds)', min: 4, max: 12, default: 4, help: MAGI_2_DOCS.fields.find((field) => field.name === 'duration')?.help },
      { name: 'resolution', label: 'Resolution', options: ['720p', '1080p'], default: '720p', help: MAGI_2_DOCS.fields.find((field) => field.name === 'resolution')?.help },
    ])
  })

  it('gives the rows of the schema to docs with no field', () => {
    const entry = videoEntry('magi-2', GENERAL_SCHEMA)

    expect(docRows(entry, { fields: [], maxPromptLength: 100 })).toStrictEqual(clips.parameters('video', entry, undefined, {}))
  })

  // Fields of the live docs (2026-11-27): the image count of
  // gpt-image-2.5-ext, the seed of magi-2, the guidance of flux-2-flex.
  it('gives a small range of whole numbers a list, a large range of a whole-number field a text row, and a number field with no list no row', () => {
    expect(withoutTexts(docRows(videoEntry('m', {}), {
      fields: [
        { name: 'n', type: 'integer', range: { min: 1, max: 4 }, values: [1, 4], default: 1 },
        { name: 'seed', type: 'integer', range: { min: 0, max: 2147483647 } },
        { name: 'guidance', type: 'number', range: { min: 1.5, max: 10 }, values: [1.5, 10], default: 5 },
        { name: 'steps', type: 'integer', range: { min: 1, max: 50 } },
        { name: 'audio_url', type: 'string' },
        { name: 'webhook', type: 'string' },
      ],
    }))).toStrictEqual([
      { name: 'n', options: [1, 2, 3, 4], custom: true },
      { name: 'seed', options: [], custom: true },
    ])
  })

  it('sends the text of an open list of numbers as a number, and tells the user to fix a text that is no number', () => {
    const rows = docRows(videoEntry('m', {}), { fields: [{ name: 'n', type: 'integer', range: { min: 1, max: 4 } }, { name: 'mode', type: 'string', values: ['std', 'pro'] }] })
    const body = (values: ParameterValues) => clips.request('video', BASE_URL, 'm', { prompt: 'A fox', images: [], values, parameters: rows }).body

    expect(body({ n: ' 6 ', mode: 'max' })).toStrictEqual({ n: 6, mode: 'max', model: 'm', prompt: 'A fox' })
    expect(thrownError(() => body({ n: 'six' }))).toStrictEqual(new ExplainedError('The parameter "n" of this model takes a number, not "six". Change its value.'))
  })
})

describe('apimart video requests', () => {
  const request = (values: ParameterValues) => clips.request('video', `${BASE_URL}/`, 'kling-v3', { prompt: 'A fox in snow', images: [], values })

  // https://docs.apimart.ai/en/api-reference/videos/minimax-h3/generation
  it('posts the prompt and the values to /videos/generations, with the text of a whole-number field as a number', () => {
    expect(request({ duration: ' 5 ', seed: '-7', aspect_ratio: '9:16', generate_audio: true })).toStrictEqual({
      url: `${BASE_URL}/videos/generations`,
      body: { duration: 5, seed: -7, aspect_ratio: '9:16', generate_audio: true, model: 'kling-v3', prompt: 'A fox in snow' },
    })
  })

  it('tells the user to fix a whole-number field that holds another text, before the request goes', () => {
    expect(thrownError(() => request({ duration: '5.5' }))).toStrictEqual(new ExplainedError('The parameter "duration" of this model takes a whole number, not "5.5". Change its value.'))
  })

  it('sends a text that the row of a whole-number field lists as it is, and the text of a text row as a number', () => {
    const body = (duration: Record<string, unknown>, values: ParameterValues) => {
      const rows = clips.parameters('video', videoEntry('kling-v3', { duration, seed: { type: 'integer' } }), undefined, {})
      return clips.request('video', BASE_URL, 'kling-v3', { prompt: 'A fox', images: [], values, parameters: rows }).body
    }

    expect([
      body({ type: 'string', enum: ['5s', '10s'] }, { duration: '5s', seed: '42' }),
      body({ type: 'string', enum: ['5', '10'] }, { duration: '10' }),
    ]).toStrictEqual([
      { duration: '5s', seed: 42, model: 'kling-v3', prompt: 'A fox' },
      { duration: '10', model: 'kling-v3', prompt: 'A fox' },
    ])
  })

  it('refuses a request kind other than video', () => {
    expect(thrownError(() => clips.request('tts', BASE_URL, 'suno', { prompt: 'Hi', images: [], values: {} }))).toStrictEqual(new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.'))
  })
})

describe('apimart video images', () => {
  const URLS = ['https://cdn.apimart.ai/u/a.png', 'https://cdn.apimart.ai/u/b.png', 'https://cdn.apimart.ai/u/c.png']
  const request = (modelId: string, values: ParameterValues, imageUrls: string[], imagesAsReferences?: true) =>
    clips.request('video', BASE_URL, modelId, { prompt: 'A fox', images: [], values, imageUrls, ...(imagesAsReferences && { imagesAsReferences }) }).body

  // The docs of both models (checked 2026-11-27): the sides and the ratio
  // of an image. MiniMax-H3 takes 9 references, but only 5 are free.
  it('gives a video model whose images Dez knows two frames, or its references when the user chooses them', () => {
    expect(apimartFormat.imageRules?.('video', videoEntry('MiniMax-H3'), undefined)).toStrictEqual({
      maxImages: 2,
      size: { minShortSide: 256, maxLongSide: 5760, minAspectRatio: 0.4, maxAspectRatio: 2.5 },
      whenParameter: {
        name: 'images_as',
        value: 'references',
        rules: { maxImages: 5, size: { minShortSide: 256, maxLongSide: 5760, minAspectRatio: 0.4, maxAspectRatio: 2.5 }, references: {} },
      },
    })
    expect(apimartFormat.imageRules?.('video', videoEntry('seedance-2-5-flash'), undefined)?.whenParameter?.rules).toStrictEqual({
      maxImages: 10,
      size: { minShortSide: 300, maxLongSide: 6000, minAspectRatio: 0.4, maxAspectRatio: 2.5 },
      references: { promptName: '@图片{n}' },
    })
  })

  it('gives no image rules to a model with only the general schema, or to another kind', () => {
    expect([
      apimartFormat.imageRules?.('video', videoEntry('kling-v3', { duration: { type: 'integer' } }), undefined),
      apimartFormat.imageRules?.('music', videoEntry('MiniMax-H3'), undefined),
    ]).toStrictEqual([undefined, undefined])
  })

  it('gives each call its own copy of the rules', () => {
    const rules = apimartFormat.imageRules?.('video', videoEntry('MiniMax-H3'), undefined)
    if (rules?.size) rules.size.minShortSide = 1
    if (rules?.whenParameter?.rules.size) rules.whenParameter.rules.size.minShortSide = 1

    const fresh = apimartFormat.imageRules?.('video', videoEntry('MiniMax-H3'), undefined)
    expect([fresh?.size?.minShortSide, fresh?.whenParameter?.rules.size?.minShortSide]).toStrictEqual([256, 256])
  })

  // A request with frames needs `size: adaptive` (the seedance docs): it
  // takes the place of the aspect ratio of the panel.
  it('sends uploaded frames with their roles, and the fields that frames need, with no images_as field', () => {
    expect(request('seedance-2-5-flash', { size: '16:9', images_as: 'frames', duration: 4 }, URLS.slice(0, 2))).toStrictEqual({
      size: 'adaptive',
      duration: 4,
      image_with_roles: [{ url: URLS[0], role: 'first_frame' }, { url: URLS[1], role: 'last_frame' }],
      model: 'seedance-2-5-flash',
      prompt: 'A fox',
    })
    expect(request('MiniMax-H3', { aspect_ratio: '16:9' }, URLS.slice(0, 1))).toStrictEqual({
      aspect_ratio: '16:9',
      image_with_roles: [{ url: URLS[0], role: 'first_frame' }],
      model: 'MiniMax-H3',
      prompt: 'A fox',
    })
  })

  // magi-2 takes images with no mode field as frames (the docs).
  it('sends uploaded references as image_urls, with the values of the panel and the fields that references need', () => {
    expect(request('seedance-2-5-flash', { size: '16:9', images_as: 'references' }, URLS, true)).toStrictEqual({
      size: '16:9',
      image_urls: URLS,
      model: 'seedance-2-5-flash',
      prompt: 'A fox',
    })
    expect([
      request('magi-2', { aspect_ratio: '16:9', images_as: 'references' }, URLS, true),
      request('magi-2', { images_as: 'frames' }, URLS.slice(0, 2)),
    ]).toStrictEqual([
      { aspect_ratio: '16:9', omni_reference_task_type: 'reference', image_urls: URLS, model: 'magi-2', prompt: 'A fox' },
      { image_with_roles: [{ url: URLS[0], role: 'first_frame' }, { url: URLS[1], role: 'last_frame' }], model: 'magi-2', prompt: 'A fox' },
    ])
  })

  it('sends no image field and no images_as field in a request with no image', () => {
    expect(request('seedance-2-5-flash', { size: '16:9', images_as: 'frames' }, [])).toStrictEqual({ size: '16:9', model: 'seedance-2-5-flash', prompt: 'A fox' })
  })
})

// https://docs.apimart.ai/en/api-reference/videos/magi-2/generation
// (checked 2026-12-07)
describe('apimart video clips', () => {
  const AUDIO_URLS = ['https://cdn.apimart.ai/u/a1.wav', 'https://cdn.apimart.ai/u/a2.mp3']
  const IMAGE_URL = 'https://cdn.apimart.ai/u/a.png'
  const audio = (url: string): InputClipPart => ({ kind: 'audio', use: 'reference', url })
  const clipRules = (modelId: string) => apimartFormat.clipRules?.('video', videoEntry(modelId), undefined, {})
  const body = (values: ParameterValues, imageUrls: string[], clipParts: InputClipPart[]) =>
    clips.request('video', BASE_URL, 'magi-2', { prompt: 'A fox sings like @a1', images: [], values, imageUrls, clips: clipParts }).body

  it('takes up to 5 reference audio clips of 2 to 30 seconds for magi-2, and no clip for a video model with no clip rules', () => {
    expect([clipRules('magi-2'), clipRules('MiniMax-H3')]).toStrictEqual([
      { audio: { use: 'reference', maxClips: 5, minSeconds: 2, maxSeconds: 30, maxBytes: 15_000_000, types: ['audio/wav', 'audio/mpeg'] } },
      undefined,
    ])
  })

  it('gives each call its own copy of the clip rules', () => {
    const rules = clipRules('magi-2')
    rules?.audio?.types?.push('audio/ogg')
    if (rules?.audio) rules.audio.maxClips = 1

    expect(clipRules('magi-2')?.audio).toMatchObject({ maxClips: 5, types: ['audio/wav', 'audio/mpeg'] })
  })

  it('sends the web addresses of the uploaded audio clips as audio_urls, in order', () => {
    expect(body({ duration: 4 }, [], AUDIO_URLS.map(audio))).toStrictEqual({ duration: 4, audio_urls: AUDIO_URLS, model: 'magi-2', prompt: 'A fox sings like @a1' })
  })

  // "`video_urls`, `audio_urls`, or images with `role: "reference_image"`
  // automatically select reference mode", and "In reference mode, all
  // images are references".
  it('sends the images of a request with a clip as references, also when the user chose frames', () => {
    expect(body({ images_as: 'frames' }, [IMAGE_URL], [audio(AUDIO_URLS[0])])).toStrictEqual({
      omni_reference_task_type: 'reference',
      image_urls: [IMAGE_URL],
      audio_urls: [AUDIO_URLS[0]],
      model: 'magi-2',
      prompt: 'A fox sings like @a1',
    })
  })
})

describe('apimart input uploads', () => {
  const upload = apimartFormat.inputUpload as InputUploadFormat
  const URL_ = 'https://cdn.apimart.ai/uploads/x.png'

  // The 3-day tier is the one with free uploads; with no field, the
  // account's default tier goes, which can be a paid one. The file name
  // names no file of the user.
  it('posts the image as the file of a form to /uploads/images, for 3 days, with a neutral name', () => {
    const bytes = new Uint8Array([1, 2, 3])
    expect([upload.request(`${BASE_URL}/`, { kind: 'image', bytes, mediaType: 'image/jpeg' }, 2)]).toStrictEqual([{
      url: `${BASE_URL}/uploads/images?retention_days=3`,
      form: [{ name: 'file', file: { bytes, mediaType: 'image/jpeg', fileName: 'image-2.jpg' } }],
    }])
  })

  // APIMart tells the type of a file from its bytes, so a type with no
  // known extension still goes, as `.bin`.
  it.each([
    ['a WAV clip', 'audio', 'audio/wav', 1, 'uploads/audios', 'audio-1.wav'],
    ['an MP3 clip', 'audio', 'audio/mpeg', 3, 'uploads/audios', 'audio-3.mp3'],
    ['an MP4 clip', 'video', 'video/mp4', 1, 'uploads/videos', 'video-1.mp4'],
    ['an audio clip of a type that has no known extension', 'audio', 'audio/x-unknown', 2, 'uploads/audios', 'audio-2.bin'],
  ] as const)('posts %s to the endpoint of its kind, for 3 days, with a neutral name', (_name, kind, mediaType, number, path, fileName) => {
    const bytes = new Uint8Array([1, 2, 3])
    expect([upload.request(`${BASE_URL}/`, { kind, bytes, mediaType }, number)]).toStrictEqual([{
      url: `${BASE_URL}/${path}?retention_days=3`,
      form: [{ name: 'file', file: { bytes, mediaType, fileName } }],
    }])
  })

  // The docs: `overage` comes only for a charged upload. The price needs
  // no web address in the answer.
  it.each([
    ['a free upload', {}, { cost: 0 }],
    ['an upload that was not charged', { overage: { charged: false, cost_usd: 0.01 } }, { cost: 0 }],
    ['a charged upload', { overage: { charged: true, cost_usd: 0.0004 } }, { cost: 0.0004 }],
    ['a charged upload with no price', { overage: { charged: true } }, {}],
  ])('reads the price of %s', (_name, fields, cost) => {
    expect(upload.cost({ retention_days: 3, ...fields })).toStrictEqual(cost)
  })

  it('reads the web address of the image', () => {
    expect(upload.url({ url: URL_, retention_days: 3 })).toBe(URL_)
  })

  it.each([{}, { url: '' }, { url: 'file:///etc/passwd' }, null])('tells that the answer %j, which has no web address, is unusable', (answer) => {
    expect(thrownError(() => upload.url(answer))).toStrictEqual(new UnusableAnswerError('The answer to the upload holds no web address.'))
  })

  it.each([
    ['free uploads used, paid uploads off', 429, { error: { type: 'rate_limit_exceeded' }, overage: { enabled: false } }, 'freeUploadsUsed'],
    ['free uploads used, with no overage', 429, { error: { type: 'rate_limit_exceeded' } }, 'freeUploadsUsed'],
    ['an unconfirmed price', 429, { error: { type: 'x' }, overage: { needs_reconfirm: true } }, 'freeUploadsUsed'],
    ['the spending limit of the key', 402, { error: { type: 'x' }, overage: { reason: 'insufficient_key_quota' } }, 'keySpendingLimit'],
    ['too many requests', 429, { error: { type: 'rate_limit_error' } }, undefined],
    ['no balance', 402, { error: { type: 'insufficient_user_quota' } }, undefined],
    ['too little balance', 402, { error: { type: 'x' }, overage: { reason: 'insufficient_balance' } }, undefined],
    ['a file that is too large', 413, { error: { type: 'invalid_request_error' } }, undefined],
  ])('tells the cause of a refusal for %s', (_name, status, body, refusal) => {
    expect(upload.refusal?.(status, body)).toBe(refusal)
  })
})

describe('apimart video tasks', () => {
  // The answer to the request (live, 2026-11-24).
  const job = () => clips.job('video', `${BASE_URL}/`, 'MiniMax-H3', { code: 200, data: [{ status: 'submitted', task_id: 'task_01KX' }] })
  const poll = (data: Record<string, unknown>) => ({ code: 200, data: { id: 'task_01KX', progress: 100, created: 1763088289, ...data } })

  it.each([
    ['no task', { code: 200, data: [] }],
    ['an empty task id', { code: 200, data: [{ status: 'submitted', task_id: '' }] }],
    ['an error', { error: { code: 400, message: 'Invalid model' } }],
  ])('tells that an answer with %s is no job', (_name, answer) => {
    expect(thrownError(() => clips.job('video', BASE_URL, 'MiniMax-H3', answer))).toStrictEqual(new UnusableAnswerError('The answer to the clip request is neither a clip nor a job.'))
  })

  it.each(['submitted', 'pending', 'processing'])('waits while the task is %s', (status) => {
    expect(job().state(poll({ status, progress: 30 }))).toBe('running')
  })
  // MiniMax-H3 docs: a text; Seedance 2.5 Flash docs and the image tasks:
  // a list. The link ends after about 24 hours (`expires_at`), so Dez
  // copies the file.
  it.each([
    ['a text', VIDEO_URL],
    ['a list', [VIDEO_URL, 'https://upload.apimart.ai/f/video/other.mp4']],
  ])('copies the file of the video whose URL is %s, at the cost of the task', (_name, url) => {
    expect(job().state(poll({ status: 'completed', cost: 0.22848, result: { videos: [{ url, expires_at: 1763174708 }] } }))).toStrictEqual({ fileUrls: [VIDEO_URL], fetchExpires: 1763174708000, cost: 0.22848 })
  })

  // Seedance settles its price by tokens a few seconds after the end.
  it('has no cost for a done task whose cost is 0 or missing, so that the quote counts', () => {
    expect([
      job().state(poll({ status: 'completed', cost: 0, result: { videos: [{ url: VIDEO_URL }] } })),
      job().state(poll({ status: 'completed', result: { videos: [{ url: VIDEO_URL }] } })),
    ]).toStrictEqual([{ fileUrls: [VIDEO_URL] }, { fileUrls: [VIDEO_URL] }])
  })

  it.each([
    ['no video', { videos: [] }],
    ['a URL that is not a web address', { videos: [{ url: 'file:///etc/passwd' }] }],
    ['a URL with a space', { videos: [{ url: 'https://upload.apimart.ai/a b.mp4' }] }],
  ])('tells that a done task with %s holds no video URL', (_name, result) => {
    expect(thrownError(() => job().state(poll({ status: 'completed', result })))).toStrictEqual(new UnusableAnswerError('The task is done, and its answer holds no video URL.'))
  })

  // APIMart gives back the money of a task that failed: its cost is 0.
  it.each([
    ['failed', { status: 'failed', cost: 0, error: { code: 400, message: 'Prompt breaks the content rules' } }, 'State: failed: Prompt breaks the content rules', 0],
    ['cancelled', { status: 'cancelled' }, 'State: cancelled', undefined],
    ['in a new state', { status: 'archived', cost: 0.3 }, 'State: archived', 0.3],
    ['with no state', {}, 'State: none', undefined],
  ])('tells that the provider did not make the clip of a task %s, with the cost that it told', (_name, data, message, cost) => {
    expect(thrownError(() => job().state(poll(data)))).toStrictEqual(new JobNotMadeError(message, { cost }))
  })
})

// The account's own price (live, 2026-11-24: MiniMax-H3 768P 4 s, $0.22848).
// https://docs.apimart.ai/en/api-reference/account/request-logs
describe('apimart video quotes', () => {
  it('asks /pricing/model for the price of the length and the resolution of the request', () => {
    expect([
      quote.request('video', `${BASE_URL}/`, 'MiniMax-H3', { duration: 4, resolution: '768P', watermark: true }, undefined),
      quote.request('video', BASE_URL, 'kling-v3', { duration: ' 5 ' }, undefined),
    ]).toStrictEqual([
      { url: `${BASE_URL}/pricing/model?model=MiniMax-H3&duration=4&resolution=768P` },
      { url: `${BASE_URL}/pricing/model?model=kling-v3&duration=5` },
    ])
  })

  // With no length, the answer tells only the price of one second; a
  // length under 1 (`-1`: the model picks it) gets a refusal (live,
  // 2026-11-27: HTTP 400).
  it('asks for no price of a request with no whole length of 1 or more, and names the length that the price needs', () => {
    expect([
      quote.request('video', BASE_URL, 'kling-v3', {}, undefined),
      quote.request('video', BASE_URL, 'kling-v3', { duration: '5.5' }, undefined),
      quote.request('video', BASE_URL, 'kling-v3', { duration: 5.5 }, undefined),
      quote.request('video', BASE_URL, 'seedance-2-5-flash', { duration: -1 }, undefined),
      quote.request('video', BASE_URL, 'seedance-2-5-flash', { duration: '0' }, undefined),
    ]).toStrictEqual(Array(5).fill({ needs: ['duration'] }))
  })

  it('asks for no price of a kind other than video or music', () => {
    expect(quote.request('tts', BASE_URL, 'suno', { duration: 5 }, undefined)).toBeNull()
  })

  it('reads the price in USD, and throws for an answer with none', () => {
    expect(quote.usd({ billing_type: 'per_second', total_usd: 0.22848, quantity: 4, spec: '768P', estimated: false }, { duration: 4 })).toBe(0.22848)
    expect(thrownError(() => quote.usd({ billing_type: 'per_second', unit_price_usd: 0.05712 }, { duration: 4 }))).toStrictEqual(new UnusableAnswerError('The answer holds no price.'))
  })
})

// An image entry of the model list (live list, 2026-11-25, with the
// descriptions cut).
const imageEntry = (id: string, properties?: Record<string, unknown>) =>
  ({ id, object: 'model', category: 'image', ...(properties && { parameters: { input_schema: { type: 'object', properties: { model: { type: 'string' }, prompt: { type: 'string' }, ...properties } } } }) })

describe('apimart image parameters', () => {
  const GPT_IMAGE_2_DOCS = modelDocsOfPage(gptImage2Page, 'gpt-image-2') as ModelDocs
  const rows = (entry: unknown, kind: 'image' | 'imageEdit' = 'image', docs?: ModelDocs) =>
    withoutTexts(images.parameters?.(kind, entry, undefined, docs) ?? [])

  // The entry of gpt-image-2 holds the general schema with no lists: the
  // values come from its docs, and the range of `n` from its schema. The
  // docs also tell `official_fallback`, another channel at another price,
  // which the quote does not count.
  it('gives an image model the rows of its docs, and no row to a field whose price the quote does not count', () => {
    expect(rows(imageEntry('gpt-image-2', { size: { type: 'string' }, n: { type: 'integer', minimum: 1, maximum: 4 } }), 'image', GPT_IMAGE_2_DOCS)).toStrictEqual([
      { name: 'nsfw_check', default: false },
      { name: 'n', min: 1, max: 4 },
      { name: 'size', options: ['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '2:1', '1:2', '3:1', '1:3', '21:9', '9:21', '1881x836', '887x1774'], custom: true },
      { name: 'resolution', options: ['1k', '2k', '4k'], default: '1k', custom: true },
    ])
  })

  // With no size, Seedream 5.5 makes a 2K image, but the quote tells the
  // price of the resolution: so `size` has the default 1:1 (a price rule,
  // apimartModels.ts). Its docs list the tiers of `size` in the field, and
  // its ratios in another part (live, 2026-11-27).
  it('gives the row of a price rule its default, first in an open list that does not list it', () => {
    const docs = (values: string[]): ModelDocs => ({ fields: [{ name: 'size', type: 'string', values }] })

    expect([
      rows(imageEntry('seedream-5-5'), 'image', docs(['2K', 'auto', '1K', '1.5K'])),
      rows(imageEntry('seedream-5-5'), 'image', docs(['auto', '1:1', '16:9'])),
      rows(imageEntry('gpt-image-2'), 'image', docs(['2K', 'auto'])),
    ]).toStrictEqual([
      [{ name: 'size', options: ['1:1', '2K', 'auto', '1K', '1.5K'], default: '1:1', custom: true }],
      [{ name: 'size', options: ['auto', '1:1', '16:9'], default: '1:1', custom: true }],
      [{ name: 'size', options: ['2K', 'auto'], custom: true }],
    ])
  })

  it('gives no default of a price rule to a list of the schema that does not list it', () => {
    expect(rows(imageEntry('seedream-5-5', { size: { type: 'string', enum: ['16:9', '9:16'] } }))).toStrictEqual([{ name: 'size', options: ['16:9', '9:16'] }])
  })

  // MiniMax-H3 Image (live, 2026-11-25): its lists hold each value in two
  // cases, and null. The mask of an edit, the image fields, and a mode that
  // needs an object get no row.
  it('gives a model with no doc facts the rows of its schema, with one option for each value in two cases', () => {
    expect(rows(imageEntry('minimax-h3-image', {
      resolution: { type: ['string', 'null'], enum: ['1K', '2K', '4K', '1k', '2k', '4k', null], default: '4K' },
      output_format: { type: ['string', 'null'], enum: ['jpeg', 'jpg', 'png', 'webp', 'JPEG', 'JPG', 'PNG', 'WEBP', null], default: 'jpeg' },
      n: { type: 'integer', minimum: 1, maximum: 10, default: 1 },
      image_urls: { type: 'array', items: { type: 'string' }, maxItems: 16 },
      mask_url: { type: 'string' },
      sequential_image_generation: { type: 'string', enum: ['auto', 'disabled'] },
      sequential_image_generation_options: { type: 'object' },
    }))).toStrictEqual([
      { name: 'resolution', options: ['1K', '2K', '4K'], default: '1K' },
      { name: 'output_format', options: ['jpeg', 'jpg', 'png', 'webp'], default: 'jpeg' },
      { name: 'n', min: 1, max: 10, default: 1 },
    ])
  })

  it('gives no rows to another kind, and each call its own copy of the rows', () => {
    expect(rows(imageEntry('gpt-image-2'), 'imageEdit', GPT_IMAGE_2_DOCS)).toStrictEqual([])
    const first = images.parameters?.('image', imageEntry('gpt-image-2'), undefined, GPT_IMAGE_2_DOCS) ?? []
    for (const row of first) if ('options' in row) row.options.push('8k')
    expect(rows(imageEntry('gpt-image-2'), 'image', GPT_IMAGE_2_DOCS).find((row) => row.name === 'resolution'))
      .toStrictEqual({ name: 'resolution', options: ['1k', '2k', '4k'], default: '1k', custom: true })
  })
})

describe('apimart image requests', () => {
  const UPLOADED = ['https://cdn.apimart.ai/u/a.png', 'https://cdn.apimart.ai/u/b.png']
  const request = (imageUrls?: string[]) =>
    images.request('image', `${BASE_URL}/`, 'gpt-image-2', { prompt: 'A red dot', images: [], values: { resolution: '1k', nsfw_check: true }, ...(imageUrls && { imageUrls }) })

  // https://docs.apimart.ai/en/api-reference/images/gpt-image-2/generation
  it('posts the prompt and the values to /images/generations, with the uploaded images of an edit as image_urls', () => {
    expect([request(), request([]), request(UPLOADED)]).toStrictEqual([
      { url: `${BASE_URL}/images/generations`, body: { resolution: '1k', nsfw_check: true, model: 'gpt-image-2', prompt: 'A red dot' } },
      { url: `${BASE_URL}/images/generations`, body: { resolution: '1k', nsfw_check: true, model: 'gpt-image-2', prompt: 'A red dot' } },
      { url: `${BASE_URL}/images/generations`, body: { resolution: '1k', nsfw_check: true, image_urls: UPLOADED, model: 'gpt-image-2', prompt: 'A red dot' } },
    ])
  })

  it('refuses a request kind other than image', () => {
    expect(thrownError(() => images.request('upscale', BASE_URL, 'gpt-image-2', { prompt: '', images: [], values: {} })))
      .toStrictEqual(new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.'))
  })

  // Below the 40 million pixels of the upload: Seedream 5.5 takes 36.
  it('fits each input image to 36 million pixels', () => {
    expect(images.inputImageSize).toStrictEqual({ image: { maxPixels: 36_000_000 } })
  })
})

describe('apimart image rules', () => {
  const rules = (entry: unknown) => apimartFormat.imageRules?.('image', entry, undefined)

  it('takes the most input images from the image rules of Dez, else from the schema of the entry', () => {
    expect([
      rules(imageEntry('gpt-image-2', { image_urls: { type: 'array', maxItems: 3 } })),
      rules(imageEntry('seedream-5-5')),
      rules(imageEntry('kling-v4-image', { image_urls: { type: 'array', items: { type: 'string' }, maxItems: 10 } })),
    ]).toStrictEqual([{ maxImages: 15 }, { maxImages: 10 }, { maxImages: 10 }])
  })

  it('gives no image rules to a model whose schema tells no usable count of images', () => {
    expect([
      rules(imageEntry('dall-e-3', { image_urls: { type: 'array', items: { type: 'string' } } })),
      rules(imageEntry('new-image', { image_urls: { type: 'array', maxItems: 0 } })),
      rules(imageEntry('new-image', { image_urls: { type: 'array', maxItems: 2.5 } })),
      rules(imageEntry('new-image')),
    ]).toStrictEqual([undefined, undefined, undefined, undefined])
  })
})

describe('apimart image tasks', () => {
  // The answer to the request (docs of gpt-image-2).
  const job = () => images.job('image', `${BASE_URL}/`, 'gpt-image-2', { code: 200, data: [{ status: 'submitted', task_id: 'task_01IMG' }] })
  const poll = (data: Record<string, unknown>) => ({ code: 200, data: { id: 'task_01IMG', progress: 100, created: 1763088289, ...data } })
  const IMAGE_URLS = ['https://upload.apimart.ai/f/image/1.png', 'https://upload.apimart.ai/f/image/2.png', 'https://upload.apimart.ai/f/image/3.png']

  it.each([
    ['no task', { code: 200, data: [] }],
    ['an empty task id', { code: 200, data: [{ status: 'submitted', task_id: '' }] }],
    ['an error', { error: { code: 400, message: 'Invalid model' } }],
  ])('tells that an answer with %s names no task', (_name, answer) => {
    expect(thrownError(() => images.job('image', BASE_URL, 'gpt-image-2', answer))).toStrictEqual(new UnusableAnswerError('The answer to the image request names no task.'))
  })

  it('waits while the task is submitted, pending, or in work, but not in the state unknown', () => {
    expect(['submitted', 'pending', 'processing'].map((status) => job().state(poll({ status, progress: 30 })))).toStrictEqual(['running', 'running', 'running'])
    expect(thrownError(() => job().state(poll({ status: 'unknown' })))).toStrictEqual(new JobNotMadeError('State: unknown', { made: 'image' }))
  })

  // The docs: a list of URLs for each image. The links end after about 24
  // hours, so Dez copies the files.
  it('copies the file of each image of a done task, at the cost of the task, and leaves out a URL that is not usable', () => {
    expect([
      job().state(poll({ status: 'completed', cost: 0.0085, result: { images: [{ url: [IMAGE_URLS[0]], expires_at: 1763174708 }, { url: IMAGE_URLS.slice(1) }] } })),
      job().state(poll({ status: 'completed', cost: 0.0085, result: { images: [{ url: IMAGE_URLS[0] }, { url: ['file:///etc/passwd'] }, { url: 7 }, {}] } })),
      job().state(poll({ status: 'completed', cost: 0, result: { images: [{ url: [IMAGE_URLS[0]] }] } })),
    ]).toStrictEqual([
      { fileUrls: IMAGE_URLS, cost: 0.0085 },
      { fileUrls: [IMAGE_URLS[0]], cost: 0.0085 },
      { fileUrls: [IMAGE_URLS[0]] },
    ])
  })

  it('tells that a done task with no usable image URL holds no image', () => {
    expect(thrownError(() => job().state(poll({ status: 'completed', result: { images: [{ url: ['https://upload.apimart.ai/a b.png'] }] } }))))
      .toStrictEqual(new UnusableAnswerError('The task is done, and its answer holds no image URL.'))
  })

  // APIMart gives back the money of a task that failed: its cost is 0.
  it('tells that the provider did not make the image of a task that failed, with the cost that it told', () => {
    expect(thrownError(() => job().state(poll({ status: 'failed', cost: 0, error: { code: 400, message: 'Prompt breaks the content rules' } }))))
      .toStrictEqual(new JobNotMadeError('State: failed: Prompt breaks the content rules', { cost: 0, made: 'image' }))
  })
})

// The account's own price (live, 2026-11-25): gpt-image-2 1k $0.0085,
// gemini-3-pro-image-preview with no resolution $0.02 and 4K $0.03, and
// a 400 for 1K and 2K.
describe('apimart image quotes', () => {
  it('asks /pricing/model for the price of the resolution, the size, the quality, and the count of images', () => {
    expect([
      imageQuote.priceRequest('image', `${BASE_URL}/`, 'gpt-image-2', { resolution: '2k', size: '16:9', nsfw_check: true }),
      imageQuote.priceRequest('image', BASE_URL, 'kling-v4-image', { n: 3, quality: 'high', aspect_ratio: '1:1' }),
      imageQuote.priceRequest('image', BASE_URL, 'gpt-image-2', {}),
    ]).toStrictEqual([
      { url: `${BASE_URL}/pricing/model?model=gpt-image-2&resolution=2k&size=16%3A9` },
      { url: `${BASE_URL}/pricing/model?model=kling-v4-image&quality=high&n=3` },
      { url: `${BASE_URL}/pricing/model?model=gpt-image-2` },
    ])
  })

  it('sends no resolution that the price request of the model refuses, so that the default price counts', () => {
    expect([
      imageQuote.priceRequest('image', BASE_URL, 'gemini-3-pro-image-preview', { resolution: '1K' }),
      imageQuote.priceRequest('image', BASE_URL, 'gemini-3-pro-image-preview', { resolution: '4K' }),
    ]).toStrictEqual([
      { url: `${BASE_URL}/pricing/model?model=gemini-3-pro-image-preview` },
      { url: `${BASE_URL}/pricing/model?model=gemini-3-pro-image-preview&resolution=4K` },
    ])
  })

  it('asks for no price of another kind', () => {
    expect(imageQuote.priceRequest('imageEdit', BASE_URL, 'gpt-image-2', {})).toBeNull()
  })

  // MiniMax-H3 Image is billed by tokens: its answer has `total_usd: null`.
  it('reads the price in USD, and gives no price for an answer with none', () => {
    const usd = (priceAnswer: unknown) => imageQuote.usd('image', {}, { entry: undefined, mediaEntry: undefined, records: undefined, priceAnswer })
    expect([
      usd({ billing_type: 'per_call', total_usd: 0.0085, quantity: 1 }),
      usd({ billing_type: 'per_token', total_usd: null }),
      usd(undefined),
    ]).toStrictEqual([0.0085, undefined, undefined])
  })
})

describe('apimart music models', () => {
  const entry = (id: string) => ({ id, object: 'model', category: 'audio', parameters: null })

  // The entries of the music models hold no schema (live list, 2026-11-24).
  it('gives a music model that Dez knows its rows and its text rules, and an unknown music model neither', () => {
    expect(clips.parameters('music', entry('suno'), undefined, {}).map(({ name }) => name)).toContain('negative_tags')
    expect(clips.textRules?.('music', entry('suno'), undefined, {})?.lyrics).toMatchObject({ required: false, maxLength: 5000 })
    expect([clips.parameters('music', entry('new-music'), undefined, {}), clips.textRules?.('music', entry('new-music'), undefined, {})]).toStrictEqual([[], undefined])
  })

  it('refuses a request to a music model whose fields Dez does not know, before the request goes', () => {
    expect(thrownError(() => clips.request('music', BASE_URL, 'new-music', { prompt: 'A song', images: [], values: {} })))
      .toStrictEqual(new ExplainedError('Dez does not know the request fields of this music model. Choose another model.'))
  })
})

// https://docs.apimart.ai/en/api-reference/audios/suno/generation
describe('apimart Suno requests', () => {
  const request = (input: { prompt: string, lyrics?: string, values?: ParameterValues }) =>
    clips.request('music', `${BASE_URL}/`, 'suno', { images: [], values: {}, ...input })
  // A value for each field that inspiration mode leaves out, and for each
  // field that both modes take.
  const CUSTOM_ONLY = { title: 'Morning', negative_tags: 'metal', auto_lyrics: true, persona_id: 'p-1', max_mode: true }
  const BOTH_MODES = { version: 'v6', instrumental: true, vocal_gender: 'Female', style_weight: 0.6, weirdness_constraint: 0.3, audio_weight: 0.5, variety: 'high', audio_format: 'm4a' }

  it('sends a message with no lyrics in inspiration mode, as the description, with only the fields that both modes take', () => {
    expect(request({ prompt: 'A cheerful ukulele jingle', values: { ...CUSTOM_ONLY, ...BOTH_MODES } })).toStrictEqual({
      url: `${BASE_URL}/music/generations`,
      body: { ...BOTH_MODES, custom: false, prompt: 'A cheerful ukulele jingle', model: 'suno' },
    })
  })

  it('sends lyrics in custom mode, with the text before them as the style, whatever the Custom mode row', () => {
    expect([
      request({ prompt: 'synthwave, female vocal', lyrics: '[Verse]\nNeon streets', values: { ...CUSTOM_ONLY, version: 'v6' } }).body,
      request({ prompt: '', lyrics: 'La la la', values: { custom: true } }).body,
    ]).toStrictEqual([
      { ...CUSTOM_ONLY, version: 'v6', custom: true, prompt: '[Verse]\nNeon streets', style: 'synthwave, female vocal', model: 'suno' },
      { custom: true, prompt: 'La la la', model: 'suno' },
    ])
  })

  // The docs: custom mode takes no prompt only for an instrumental.
  it('sends a message with no lyrics in Custom mode as the style of an instrumental, and refuses it without Instrumental', () => {
    expect(request({ prompt: 'lo-fi piano, rain', values: { custom: true, instrumental: true, title: 'Rain' } }).body)
      .toStrictEqual({ instrumental: true, title: 'Rain', custom: true, style: 'lo-fi piano, rain', model: 'suno' })
    expect(thrownError(() => request({ prompt: 'lo-fi piano, rain', values: { custom: true } }))).toStrictEqual(new ExplainedError(
      'In Custom mode, this model makes a song only from lyrics, or an instrumental. Write the style, then a line "Lyrics:", then the lyrics; or turn on Instrumental, or turn off Custom mode, in the model parameters.',
    ))
  })

  // Live, 2026-11-25: Custom mode keeps the length, in both forms, and
  // inspiration mode answers 400 "`duration` requires custom mode".
  it('sends a length in Custom mode, with lyrics and for an instrumental, and refuses it in inspiration mode with a text that tells how to send it', () => {
    expect([
      request({ prompt: 'pop ballad', lyrics: 'La la', values: { duration: 30 } }).body,
      request({ prompt: 'soft piano', values: { custom: true, instrumental: true, duration: 30 } }).body,
    ]).toStrictEqual([
      { duration: 30, custom: true, prompt: 'La la', style: 'pop ballad', model: 'suno' },
      { instrumental: true, duration: 30, custom: true, style: 'soft piano', model: 'suno' },
    ])
    expect(thrownError(() => request({ prompt: 'make a short song about love.', values: { duration: 30, vocal_gender: 'Female', audio_format: 'mp3' } }))).toStrictEqual(new ExplainedError(
      'This model takes a length only in Custom mode. Write the style, then a line "Lyrics:", then the lyrics; or turn on Custom mode and Instrumental in the model parameters. Or the user clears Target length in the model parameters.',
    ))
  })

  // The docs: `custom_model_id` excludes `version` and `persona_id`.
  it('leaves out the version and the persona of a request with a custom model id', () => {
    expect(request({ prompt: 'pop', lyrics: 'Hey', values: { version: 'v6', persona_id: 'p-1', custom_model_id: 'm-1' } }).body)
      .toStrictEqual({ custom_model_id: 'm-1', custom: true, prompt: 'Hey', style: 'pop', model: 'suno' })
  })

  it('takes a style of 1,000 characters and a title of 80, and tells the user to make a longer one shorter', () => {
    expect(request({ prompt: 's'.repeat(1000), lyrics: 'Hey', values: { title: 't'.repeat(80) } }).body).toMatchObject({ title: 't'.repeat(80) })
    expect(thrownError(() => request({ prompt: 's'.repeat(1001), lyrics: 'Hey' }))).toStrictEqual(new ExplainedError(
      'In Custom mode, this model takes a style (the text before the "Lyrics:" line, or the message of an instrumental) of at most 1000 characters. This one has 1001. Make it shorter.',
    ))
    expect(thrownError(() => request({ prompt: 'pop', lyrics: 'Hey', values: { title: 't'.repeat(81) } })))
      .toStrictEqual(new ExplainedError('This model takes a title of at most 80 characters. This one has 81. Change the Title parameter.'))
    // Inspiration mode sends no style and no title.
    expect(request({ prompt: 's'.repeat(1001), values: { title: 't'.repeat(81) } }).body).toStrictEqual({ custom: false, prompt: 's'.repeat(1001), model: 'suno' })
  })
})

// https://docs.apimart.ai/en/api-reference/audios/flow-music/music
describe('apimart Flow Music requests', () => {
  it('sends the prompt as the sound prompt and the lyrics as they are, each only when there is one, with the values', () => {
    const request = (prompt: string, lyrics?: string) =>
      clips.request('music', BASE_URL, 'flowmusic', { prompt, ...(lyrics !== undefined && { lyrics }), images: [], values: { version: 'lyria-3.5', bpm: '120', length: 30 } })
    expect([request('upbeat pop', 'La la'), request('', 'La la'), request('calm piano')]).toStrictEqual([
      { url: `${BASE_URL}/music/generations`, body: { version: 'lyria-3.5', bpm: '120', length: 30, sound_prompt: 'upbeat pop', lyrics: 'La la', model: 'flowmusic' } },
      { url: `${BASE_URL}/music/generations`, body: { version: 'lyria-3.5', bpm: '120', length: 30, lyrics: 'La la', model: 'flowmusic' } },
      { url: `${BASE_URL}/music/generations`, body: { version: 'lyria-3.5', bpm: '120', length: 30, sound_prompt: 'calm piano', model: 'flowmusic' } },
    ])
  })
})

describe('apimart music tasks', () => {
  const job = (kind: 'music' | 'video' = 'music') => clips.job(kind, `${BASE_URL}/`, 'suno', { code: 200, data: [{ status: 'submitted', task_id: 'task_01M8' }] })
  // A done Suno task (live, 2026-11-24, with the URLs and fields cut).
  const SONG_URLS = ['https://getapib.org/audio/1-f49bbfd9.mp3', 'https://getapib.org/audio/2-677929c1.mp3']
  const doneSuno = (music: unknown[]) => ({
    code: 200,
    data: { id: 'task_01M8', status: 'completed', progress: 100, cost: 0.05, credits_cost: 0.5, billing_status: 'settled', result: { music } },
  })
  const song = (audio_url: unknown) => ({ audio_id: 'f49bbfd9', title: 'Good Morning', duration: 38.8, audio_url, image_url: 'https://cdn2.suno.ai/image.jpeg' })

  // The docs of Suno: keep the task id of a task in the state `unknown`.
  it('waits while a music task is pending, in work, or in the state unknown, but not a video task in that state', () => {
    expect(['pending', 'processing', 'unknown'].map((status) => job().state({ code: 200, data: { status, progress: 10, cost: 0.05, billing_status: 'held' } }))).toStrictEqual(['running', 'running', 'running'])
    expect(thrownError(() => job('video').state({ code: 200, data: { status: 'unknown' } }))).toStrictEqual(new JobNotMadeError('State: unknown'))
  })

  it('copies the file of each song of a done task, at the cost of the task, and leaves out a song with no usable URL', () => {
    expect([
      job().state(doneSuno(SONG_URLS.map(song))),
      job().state(doneSuno([song(SONG_URLS[0]), song('file:///etc/passwd'), { title: 'No file' }, song(SONG_URLS[1])])),
    ]).toStrictEqual([{ fileUrls: SONG_URLS, cost: 0.05 }, { fileUrls: SONG_URLS, cost: 0.05 }])
  })

  it('ends the links of the songs at the earliest end, and gives no end when a song tells none', () => {
    expect([
      job().state(doneSuno([{ ...song(SONG_URLS[0]), expires_at: 1763174708 }, { ...song(SONG_URLS[1]), expires_at: 1763170000 }])),
      job().state(doneSuno([{ ...song(SONG_URLS[0]), expires_at: 1763174708 }, song(SONG_URLS[1])])),
    ]).toStrictEqual([{ fileUrls: SONG_URLS, fetchExpires: 1763170000000, cost: 0.05 }, { fileUrls: SONG_URLS, cost: 0.05 }])
  })

  it('tells that a done task with no usable song URL holds no song', () => {
    expect(thrownError(() => job().state(doneSuno([song('file:///etc/passwd')])))).toStrictEqual(new UnusableAnswerError('The task is done, and its answer holds no song URL.'))
  })
})

// The three kinds of task share their first answer and their poll. A
// restart of Dez asks for a task again from its resume value
// (`MediaJob.resume`), which holds only the task id.
describe('apimart tasks of each kind', () => {
  const KINDS = [
    ['video', 'tasks', (data: unknown) => clips.job('video', `${BASE_URL}/`, 'MiniMax-H3', data)],
    ['music', 'music/tasks', (data: unknown) => clips.job('music', `${BASE_URL}/`, 'suno', data)],
    ['image', 'tasks', (data: unknown) => images.job('image', `${BASE_URL}/`, 'gpt-image-2', data)],
  ] as const
  const submitted = (taskId: string) => ({ code: 200, data: [{ status: 'submitted', task_id: taskId }] })
  const done = { code: 200, data: { status: 'completed', cost: 0.05, result: { videos: [{ url: VIDEO_URL }], images: [{ url: [VIDEO_URL] }], music: [{ audio_url: VIDEO_URL }] } } }
  const running = { code: 200, data: { status: 'processing' } }

  // The poll URL is Dez's own, with the id escaped: it gets the API key.
  it.each(KINDS)('asks for the state of the %s task at /%s/<id>, in English', (_kind, tasks, job) => {
    expect([job(submitted('task_01')).id, job(submitted('task_01')).poll, job(submitted('a/../b')).poll]).toStrictEqual([
      'task_01',
      { url: `${BASE_URL}/${tasks}/task_01?language=en` },
      { url: `${BASE_URL}/${tasks}/a%2F..%2Fb?language=en` },
    ])
  })

  it.each(KINDS)('gives the same %s task again from its resume value', (_kind, _tasks, job) => {
    const first = job(submitted('task/01 R'))
    const again = job(JSON.parse(JSON.stringify(first.resume)))

    expect(first.resume).toStrictEqual({ data: [{ task_id: 'task/01 R' }] })
    expect([again.id, again.poll, again.resume]).toStrictEqual([first.id, first.poll, first.resume])
    expect([again.state(running), again.state(done)]).toStrictEqual([first.state(running), first.state(done)])
  })
})

// The account's own price of one task (live, 2026-11-24: suno $0.068, also
// with `version=v6-mini` or `custom`; flowmusic $0.06). It ignores
// `max_mode` and `custom_model_id`.
describe('apimart music quotes', () => {
  it('asks /pricing/model for the price of the version, with the tier custom for a custom model', () => {
    expect([
      quote.request('music', BASE_URL, 'suno', { version: 'v6-mini', duration: 120 }, undefined),
      quote.request('music', BASE_URL, 'suno', { version: 'v6', custom_model_id: 'm-1' }, undefined),
      quote.request('music', BASE_URL, 'flowmusic', { length: 30 }, undefined),
    ]).toStrictEqual([
      { url: `${BASE_URL}/pricing/model?model=suno&version=v6-mini` },
      { url: `${BASE_URL}/pricing/model?model=suno&version=custom` },
      { url: `${BASE_URL}/pricing/model?model=flowmusic` },
    ])
  })

  it('doubles the price of a request with max mode on', () => {
    const answer = { billing_type: 'per_call', total_usd: 0.068, quantity: 1, spec: { key: 'music-v6' } }
    expect([quote.usd(answer, { version: 'v6' }), quote.usd(answer, { version: 'v6', max_mode: true })]).toStrictEqual([0.068, 0.136])
  })
})

// https://docs.apimart.ai/en/api-reference/audios/whisper-1
describe('apimart transcriptions', () => {
  const BYTES = new Uint8Array([1, 2, 3])
  const FILE = { name: 'file', file: { bytes: BYTES, mediaType: 'audio/mp4', fileName: 'clip.m4a' } }
  const input: MediaInput = { prompt: 'Write it down', images: [], clips: [{ kind: 'audio', use: 'source', mediaType: 'audio/mp4', bytes: BYTES }], values: {} }
  const form = (modelId: string, wordTimes?: true) => texts.request('transcription', `${BASE_URL}/`, modelId, { ...input, ...(wordTimes && { wordTimes }) })

  it('takes one audio clip only for a transcription, of the types of the docs, and no clip for a song or a video model with no clip rules', () => {
    expect([
      apimartFormat.clipRules?.('transcription', undefined, undefined, {}),
      apimartFormat.clipRules?.('video', undefined, undefined, {}),
      apimartFormat.clipRules?.('music', undefined, undefined, {}),
    ]).toStrictEqual([
      { audio: { use: 'source', maxClips: 1, maxBytes: 25 * 1024 ** 2, types: ['audio/mpeg', 'audio/mp4', 'audio/wav'] } },
      undefined,
      undefined,
    ])
  })

  it('posts the clip to /audio/transcriptions as the file of a form, with the model and no prompt', () => {
    expect(form('gpt-4o-mini-transcribe')).toStrictEqual({
      url: `${BASE_URL}/audio/transcriptions`,
      form: [{ name: 'model', value: 'gpt-4o-mini-transcribe' }, { name: 'response_format', value: 'json' }, FILE],
    })
  })

  // A live check (2026-11-24): `gpt-4o-mini-transcribe` refuses
  // `verbose_json` with a 400.
  it('asks whisper-1 for the times of the words and the segments of a call that wants them, and the other models for no times', () => {
    expect([form('whisper-1', true).form, form('whisper-1').form, form('gpt-4o-transcribe', true).form]).toStrictEqual([
      [
        { name: 'model', value: 'whisper-1' },
        { name: 'response_format', value: 'verbose_json' },
        { name: 'timestamp_granularities[]', value: 'word' },
        { name: 'timestamp_granularities[]', value: 'segment' },
        FILE,
      ],
      [{ name: 'model', value: 'whisper-1' }, { name: 'response_format', value: 'json' }, FILE],
      [{ name: 'model', value: 'gpt-4o-transcribe' }, { name: 'response_format', value: 'json' }, FILE],
    ])
  })

  // A live `verbose_json` answer of whisper-1 (2026-11-24, with the words
  // and the fields of the segment cut).
  it('reads the words and the segments of a verbose answer to the millisecond, and no times of a json answer', () => {
    const parse = (data: unknown) => texts.parseResponse('transcription', new TextEncoder().encode(JSON.stringify(data)))

    expect(parse({
      task: 'transcribe',
      language: 'english',
      duration: 3.0299999713897705,
      text: 'Hello from Ben. This is a short test.',
      words: [{ word: 'Hello', start: 0, end: 0.3400000035762787 }, { word: 'test', start: 2.2799999713897705, end: 2.640000104904175 }],
      segments: [{ id: 0, seek: 0, start: 0, end: 2.640000104904175, text: ' Hello from Ben. This is a short test.', tokens: [50364], temperature: 0, no_speech_prob: 0.002 }],
      usage: { type: 'duration', seconds: 4 },
    })).toStrictEqual({
      text: 'Hello from Ben. This is a short test.',
      times: {
        duration: 3.03,
        words: [{ word: 'Hello', start: 0, end: 0.34 }, { word: 'test', start: 2.28, end: 2.64 }],
        segments: [{ text: ' Hello from Ben. This is a short test.', start: 0, end: 2.64 }],
      },
    })
    expect(parse({ text: 'Hello from Ben. This is a short test.', usage: { type: 'duration', seconds: 4 } })).toStrictEqual({ text: 'Hello from Ben. This is a short test.' })
  })
})
