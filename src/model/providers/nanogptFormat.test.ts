import { describe, expect, it } from 'vitest'
import { ExplainedError } from '../../utils/errorText'
import { inputImageRulesFor, type InputImageRules } from './clipImages'
import type { ClipKindRules, InputClipRules, InputField } from './clipInputs'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import type { ClipFormat, ClipInput, ClipJob } from './mediaFormats'
import { OPEN_BOUND, type ModelParameter } from './modelParameters'
import nanogptVideoList from './nanogptCatalog.video.fixture.json'
import { NANOGPT_MAX_INPUT_BYTES, nanogptFormat } from './nanogptFormat'
import { NANOGPT_VIDEO_INPUTS } from './nanogptModels'
import { thrownError } from './testing'
import type { MediaKind } from './types'

const clips = nanogptFormat.clips as ClipFormat

function listEntry(id: string): unknown {
  const entry = nanogptVideoList.data.find((candidate) => candidate.id === id)
  if (!entry) throw new Error(`The video fixture has no model ${id}.`)
  return entry
}

// An entry of the video list with these rows and defaults.
function entryWith(parameters: Record<string, unknown>, more: Record<string, unknown> = {}): unknown {
  return { id: 'test-model', supported_parameters: { parameters, ...more } }
}

// The parameters with no help: the help is the provider's text.
function parameters(mediaEntry: unknown): Omit<ModelParameter, 'help'>[] {
  return clips.parameters('video', undefined, mediaEntry, {}).map(({ help: _help, ...parameter }) => parameter)
}

describe('the parameters of a NanoGPT video model', () => {
  it('reads the rows of a model: labels, ranges, switches, conditions, and texts', () => {
    expect(parameters(listEntry('copycat/talking'))).toStrictEqual([
      { name: 'duration', label: 'Duration', min: 8, max: 60, default: 15 },
      {
        name: 'resolution',
        label: 'Resolution',
        options: ['480p', '720p', '1080p'],
        optionLabels: ['480p ($0.05/s)', '720p ($0.10/s)', '1080p ($0.20/s)'],
        default: '720p',
      },
      { name: 'aspect_ratio', label: 'Aspect ratio', options: ['9:16', '16:9'], optionLabels: ['9:16 vertical', '16:9 landscape'], default: '9:16' },
      { name: 'captions', label: 'Captions', default: true },
      {
        name: 'caption_style',
        label: 'Caption style',
        options: ['bold', 'highlight', 'clean', 'boxed'],
        optionLabels: ['Bold (current word boxed)', 'Highlight (current word yellow)', 'Clean (plain white)', 'Boxed (white on dark)'],
        default: 'bold',
        shownWhen: { name: 'captions', values: [true] },
      },
      { name: 'language', label: 'Language (optional)', options: [], custom: true, text: { lines: true, placeholder: 'en, Spanish, pt-BR…' } },
      { name: 'script', label: 'Script (optional)', options: [], custom: true, text: { lines: true } },
    ])
  })

  it('keeps the help of a row', () => {
    const [duration] = clips.parameters('video', undefined, listEntry('copycat/talking'), {})
    expect(duration?.help).toMatch(/^Requested length in whole seconds\./)
  })

  it('takes the defaults of the model for rows with no default of their own, and the values of a condition', () => {
    const rows = parameters(listEntry('pruna-ai/p-video-2-pro/text-to-video'))
    const kept = ['auto', 'text-to-video', 'image-to-video', 'reference-to-video']

    expect(rows.map(({ name }) => name)).toStrictEqual(['generation_mode', 'mode', 'duration', 'resolution', 'aspect_ratio', 'prompt_upsampler', 'keep_audio', 'seed'])
    expect(rows[1]).toStrictEqual({ name: 'mode', label: 'Generation Mode', options: ['speed', 'quality', 'cost'], default: 'speed', shownWhen: { name: 'generation_mode', values: kept } })
    expect(rows[3]?.shownWhen).toStrictEqual({ name: 'generation_mode', values: [...kept, 'talking-avatar'] })
    expect(rows[6]).toStrictEqual({ name: 'keep_audio', label: 'Use Reference Audio as Soundtrack', default: false, shownWhen: { name: 'generation_mode', values: kept } })
  })

  it('keeps the number texts of a select, and makes a seed of the number type a range of any number', () => {
    const rows = parameters(listEntry('tbc/mischief-1'))

    expect(rows[0]).toStrictEqual({ name: 'duration', label: 'Duration', options: ['3', '5'], optionLabels: ['3 seconds', '5 seconds'], default: '5' })
    expect(rows.at(-1)).toStrictEqual({ name: 'seed', label: 'Seed', min: -1, max: 2147483647, step: 1, anyNumber: true, default: -1 })
  })

  it('makes a text of a JSON value one line, and a list of no user value no parameter', () => {
    expect(parameters(listEntry('lightricks/ltx-2.5/upscale')).at(-1)).toStrictEqual({ name: 'placement', label: 'Placement', options: [], custom: true, text: {} })
    expect(parameters(entryWith({
      tier_labels: { type: 'array', label: 'Tier labels' },
      reference_roles: { type: 'array' },
    }))).toStrictEqual([{ name: 'tier_labels', label: 'Tier labels', options: [], custom: true, text: {} }])
  })

  it('gives a model with no rows no parameters', () => {
    expect(parameters(listEntry('latentsync'))).toStrictEqual([])
    expect(parameters({ id: 'no-rows' })).toStrictEqual([])
  })

  it('leaves out the prompt, the quote, and each field that takes an input file, by name or by alias', () => {
    expect(parameters(entryWith({
      prompt: { type: 'text', required: true },
      quote_token: { type: 'string', required: true },
      imageUrl: { type: 'string', required: true },
      presenter_audio: { type: 'string' },
      first_frame: { type: 'string', aliases: ['image_url'] },
      style: { type: 'string', required: true },
    }))).toStrictEqual([{ name: 'style', label: 'Style', required: true, options: [], custom: true, text: {} }])
  })

  it('makes numbers of the options of a number type, and drops the empty option and a repeated one', () => {
    expect(parameters(entryWith({
      steps: { type: 'integer', options: [{ value: '' }, { value: '10', label: 'Fast' }, { value: '20' }, { value: '20' }], default: '20' },
      guidance: { type: 'number', enum: ['1.5', '3'] },
      tone: { type: 'select', options: [{ value: '', label: 'Auto' }] },
    }))).toStrictEqual([
      { name: 'steps', label: 'Steps', options: [10, 20], optionLabels: ['Fast', '20'], default: 20 },
      { name: 'guidance', label: 'Guidance', options: [1.5, 3] },
    ])
  })

  it('opens a bound that a range does not tell, and drops a default out of the range', () => {
    expect(parameters(entryWith({
      seed: { type: 'integer', min: 0 },
      max_price_usd: { type: 'number', default: '' },
      frames: { type: 'integer', min: 1, max: 9, step: 2, default: 4 },
      backwards: { type: 'integer', min: 5, max: 1 },
    }))).toStrictEqual([
      { name: 'seed', label: 'Seed', min: 0, max: OPEN_BOUND },
      { name: 'max_price_usd', label: 'Max price usd', min: -OPEN_BOUND, max: OPEN_BOUND, anyNumber: true },
      { name: 'frames', label: 'Frames', min: 1, max: 9, step: 2 },
    ])
  })

  it('reads the facts of a text: its most characters, its lines, and its example', () => {
    expect(parameters(entryWith({
      negative_prompt: { type: 'text', maxLength: 1000, placeholder: ' blurry, low quality ', default: 'blurry' },
      title: { type: 'string', maxLength: 0, placeholder: '  ' },
    }))).toStrictEqual([
      { name: 'negative_prompt', label: 'Negative prompt', options: [], custom: true, text: { maxLength: 1000, lines: true, placeholder: 'blurry, low quality' }, default: 'blurry' },
      { name: 'title', label: 'Title', options: [], custom: true, text: {} },
    ])
  })

  it('keeps a condition only on one field that gives a parameter, and drops a row whose condition no value meets', () => {
    expect(parameters(entryWith({
      mode: { type: 'select', options: [{ value: 'a' }, { value: 'b' }] },
      audio: { type: 'string' },
      on_mode: { type: 'switch', showWhen: { mode: ['b', 'c'] } },
      on_input: { type: 'switch', showWhen: { audio: 'x' } },
      on_two: { type: 'switch', showWhen: { mode: 'a', other: 'b' } },
      never: { type: 'switch', showWhen: { mode: 'c' } },
    })).map(({ name, shownWhen }) => [name, shownWhen])).toStrictEqual([
      ['mode', undefined],
      ['on_mode', { name: 'mode', values: ['b'] }],
      ['on_input', undefined],
      ['on_two', undefined],
    ])
  })

  it('gives a clip model of the audio list no parameters', () => {
    expect(clips.parameters('music', undefined, listEntry('copycat/talking'), {})).toStrictEqual([])
    expect(clips.textRules?.('music', undefined, listEntry('copycat/talking'), {})).toBeUndefined()
  })
})

describe('the prompt rules of a NanoGPT video model', () => {
  const textRules = (mediaEntry: unknown) => clips.textRules?.('video', undefined, mediaEntry, {})

  it('needs a prompt when its row is required, and counts the most characters only in UTF-16 code units', () => {
    expect(textRules(listEntry('copycat/talking'))).toStrictEqual({ minPromptLength: 1, maxPromptLength: 4000 })
    expect(textRules(listEntry('kling-v30-std-motion-control'))).toStrictEqual({ maxPromptLength: 2500 })
    expect(textRules(entryWith({}, { max_prompt_characters: 300, prompt_length: { unit: 'unicode_code_points' } }))).toBeUndefined()
    expect(textRules(listEntry('latentsync'))).toBeUndefined()
  })
})

const BASE_URL = 'https://api.nano-gpt.com/api/v1'
const MODEL = 'pruna-ai/p-video-2/text-to-video'
// The answers of a live job (2026-12-07), with a made-up id, balance, and
// signature.
const SUBMIT = {
  runId: 'vid_test1',
  id: 'vid_test1',
  status: 'pending',
  model: MODEL,
  requestId: 'vid_test1',
  eventsUrl: '/api/generate-video/events?runId=vid_test1',
  statusTransport: 'webhook_sse',
  cost: 0.015,
  paymentSource: 'USD',
  seed: 7,
  remainingBalance: 9.5,
}
const RUNNING = { requestId: 'vid_test1', data: { status: 'IN_PROGRESS', request_id: 'vid_test1' }, model: MODEL }
const CONTENT_PATH = `/api/generate-video/content?runId=vid_test1&model=${encodeURIComponent(MODEL)}&variant=video-0&expires=1800000000&sig=test-signature`
const CONTENT_URL = `https://api.nano-gpt.com${CONTENT_PATH}`
const COMPLETED = {
  data: {
    status: 'COMPLETED',
    request_id: 'vid_test1',
    output: { video: { url: CONTENT_PATH }, videoUrls: [CONTENT_PATH], expiresAt: '2027-01-15T08:00:00.000Z' },
    video_url: CONTENT_PATH,
    videoUrl: CONTENT_PATH,
  },
  seed: 7,
}
// The failed job of the docs.
const FAILED = {
  requestId: 'vid_test1',
  model: MODEL,
  data: {
    status: 'FAILED',
    requestId: 'vid_test1',
    error: 'Content policy violation',
    isNSFWError: true,
    userFriendlyError: 'Content flagged as inappropriate. Please modify your prompt and try again.',
  },
}

const videoJob = (data: unknown = SUBMIT): ClipJob => clips.job('video', BASE_URL, MODEL, data)
const request = (input: Partial<ClipInput>, kind: 'video' | 'imageToVideo' | 'tts' = 'video') =>
  clips.request(kind, BASE_URL, MODEL, { prompt: 'A red ball', images: [], values: {}, ...input })

describe('the request of a NanoGPT video', () => {
  it('sends the values of the model, the model, and the prompt to the video route beside the base URL', () => {
    expect(clips.request('video', `${BASE_URL}/`, MODEL, { prompt: 'A red ball', images: [], values: { duration: '1', draft: true, seed: 5 } })).toStrictEqual({
      url: 'https://api.nano-gpt.com/api/generate-video',
      body: { duration: '1', draft: true, seed: 5, model: MODEL, prompt: 'A red ball' },
    })
    expect(request({ prompt: ' ' }).body).toStrictEqual({ model: MODEL })
  })

  it('does not make a speech or music clip', () => {
    expect(thrownError(() => request({}, 'tts'))).toStrictEqual(new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.'))
  })

  const image = (data: string) => ({ type: 'image' as const, mediaType: 'image/png' as const, data })
  const wav = { kind: 'audio' as const, use: 'background' as const, mediaType: 'audio/wav', bytes: Uint8Array.from([1, 2, 3]) }
  const linked = (kind: 'audio' | 'video', url: string) => ({ kind, use: kind === 'audio' ? 'background' as const : 'source' as const, url })
  const AVATAR_FIELDS = { images: [{ name: 'imageUrl', dataName: 'imageDataUrl', frame: 'first' as const }], audio: [{ name: 'audio', dataName: 'audioDataUrl' }] }

  it('sends each input file in the field of the model: a data URL in its data field, and a link in the field itself', () => {
    expect([
      request({ images: [image('AAAA')], clips: [wav], inputFields: AVATAR_FIELDS }, 'imageToVideo').body,
      request({ images: [image('AAAA')], clips: [linked('audio', 'https://files.example.com/a.wav')], inputFields: AVATAR_FIELDS }, 'imageToVideo').body,
    ]).toStrictEqual([
      { model: MODEL, prompt: 'A red ball', imageDataUrl: 'data:image/png;base64,AAAA', audioDataUrl: 'data:audio/wav;base64,AQID' },
      { model: MODEL, prompt: 'A red ball', imageDataUrl: 'data:image/png;base64,AAAA', audio: 'https://files.example.com/a.wav' },
    ])
  })

  it('sends the files after the single fields as the list of the last field', () => {
    const inputFields = {
      images: [{ name: 'presenter_image' }, { name: 'reference_images', list: true as const }],
      video: [{ name: 'videoUrl', dataName: 'videoDataUrl' }, { name: 'reference_videos', list: true as const }],
    }
    const clips = [linked('video', 'https://files.example.com/v.mp4'), { kind: 'video' as const, use: 'source' as const, mediaType: 'video/mp4', bytes: Uint8Array.from([4]) }]

    expect(request({ images: [image('AAAA'), image('BBBB'), image('CCCC')], clips, inputFields }).body).toStrictEqual({
      model: MODEL,
      prompt: 'A red ball',
      presenter_image: 'data:image/png;base64,AAAA',
      reference_images: ['data:image/png;base64,BBBB', 'data:image/png;base64,CCCC'],
      videoUrl: 'https://files.example.com/v.mp4',
      reference_videos: ['data:video/mp4;base64,BA=='],
    })
  })

  // A model cache from before the rules had fields.
  it('sends the files of a model whose rules name no field in the generic fields of the docs', () => {
    expect(request({ images: [image('AAAA')], clips: [wav, linked('video', 'https://files.example.com/v.mp4')] }).body).toStrictEqual({
      model: MODEL,
      prompt: 'A red ball',
      imageDataUrl: 'data:image/png;base64,AAAA',
      audioDataUrl: 'data:audio/wav;base64,AQID',
      videoUrl: 'https://files.example.com/v.mp4',
    })
  })

  // The checks of the request let no more files go than the fields take.
  it('throws on more files of a kind than its fields take', () => {
    expect(thrownError(() => request({ images: [image('AAAA'), image('BBBB')], inputFields: AVATAR_FIELDS })))
      .toStrictEqual(new Error('The request has 2 input files of a kind, and the model has fields for 1.'))
  })

  // The data URL head `data:image/png;base64,` is 22 characters.
  it('refuses data URLs that do not fit in the body that the API takes, and takes them up to that size', () => {
    const room = 32 * 1024 * 1024 - 256 * 1024
    const fields = { images: [{ name: 'images', list: true as const }] }

    expect(request({ images: [image('A'.repeat(room - 22))], inputFields: fields }).body?.images).toHaveLength(1)
    expect(thrownError(() => request({ images: [image('A'.repeat(17_000_000)), image('A'.repeat(17_000_000))], inputFields: fields }))).toStrictEqual(new ExplainedError(
      'The images and clips of this request are 32.4 MB as data, and the provider takes at most 31.8 MB of them in one request. Send fewer or smaller images and clips.',
    ))
  })
})

describe('the input images and clips of a NanoGPT video model', () => {
  const MAX = NANOGPT_MAX_INPUT_BYTES
  // A clip kind whose clips go as data URLs, and by their links when they
  // are larger.
  const byData = (use: ClipKindRules['use'], maxClips: number, fields: InputField[]): ClipKindRules => ({ use, maxClips, fields, maxBytes: MAX, takesLinks: true })
  const frames = (fields: InputField[], more: Partial<InputImageRules> = {}): InputImageRules => ({ maxImages: fields.length, maxBytes: MAX, fields, ...more })
  const references = (maxImages: number, fields: InputField[]): InputImageRules => ({ maxImages, maxBytes: MAX, references: {}, fields })
  const FIRST = { name: 'imageUrl', dataName: 'imageDataUrl', frame: 'first' } as const
  const LAST = { name: 'lastImageUrl', dataName: 'lastImageDataUrl', frame: 'last' } as const
  // The generic clip fields of the docs: a link, and a data URL.
  const AUDIO = { name: 'audioUrl', dataName: 'audioDataUrl' }
  const VIDEO = { name: 'videoUrl', dataName: 'videoDataUrl' }
  const SPEECH_TYPES = ['audio/wav', 'audio/mpeg']
  const rules = (kind: MediaKind, mediaEntry: unknown) => [nanogptFormat.imageRules?.(kind, undefined, mediaEntry), nanogptFormat.clipRules?.(kind, undefined, mediaEntry, {})]

  it.each<[string, MediaKind, InputImageRules | undefined, InputClipRules | undefined]>([
    // Its video row is required.
    ['lightricks/ltx-2.5/upscale', 'videoToVideo', undefined, { video: { ...byData('source', 1, [VIDEO]), minClips: 1 } }],
    // Its audio row is required; its row in the table tells the rest.
    ['heygen/avatar-v', 'video', undefined, { audio: { ...byData('background', 1, [{ name: 'audio', dataName: 'audioDataUrl' }]), minClips: 1, maxSeconds: 600, types: SPEECH_TYPES } }],
    ['tbc/mischief-1', 'imageToVideo', frames([FIRST]), undefined],
    ['longstories/story-fast', 'video', undefined, undefined],
    // The model takes images and videos, and no row names a field.
    ['kling-v30-std-motion-control', 'videoToVideo', frames([{ name: 'imageDataUrl', frame: 'first' }]), { video: byData('source', 1, [VIDEO]) }],
    ['grok-imagine-video-extend', 'videoToVideo', undefined, { video: byData('source', 1, [VIDEO]) }],
    ['mirelo-ai/sfx2.0', 'videoToVideo', undefined, { video: byData('source', 1, [VIDEO]) }],
    // The entry tells no audio input; the table tells that it needs one.
    ['latentsync', 'videoToVideo', undefined, { audio: { ...byData('background', 1, [AUDIO]), minClips: 1 }, video: byData('source', 1, [VIDEO]) }],
    ['copycat/talking', 'video', references(7, [{ name: 'presenter_image' }, { name: 'reference_images', list: true }]), {
      audio: { use: 'background', maxClips: 2, fields: [{ name: 'presenter_audio' }, { name: 'background_music' }], urlOnly: true },
    }],
    // Its list of reference images tells no count.
    ['pruna-ai/p-video-2-pro/text-to-video', 'video', frames([{ name: 'start_image', dataName: 'imageDataUrl', frame: 'first' }, { name: 'end_image', dataName: 'lastImageDataUrl', frame: 'last' }], {
      whenParameter: { name: 'generation_mode', value: 'reference-to-video', rules: references(9, [{ name: 'images', list: true }]) },
    }), {
      audio: byData('background', 4, [{ name: 'audio' }, { name: 'audios', list: true }]),
      video: byData('source', 4, [{ name: 'video' }, { name: 'videos', list: true }]),
    }],
    ['kling-4.0', 'video', frames([FIRST, LAST], {
      whenParameter: { name: 'mode', value: 'reference-to-video', rules: references(10, [{ name: 'reference_images', list: true }]) },
    }), {
      audio: byData('reference', 3, [{ name: 'reference_audios', list: true }]),
      video: byData('source', 6, [{ name: 'videoUrl' }, { name: 'reference_videos', list: true }]),
    }],
    ['copycat/clone', 'videoToVideo', references(8, [{ name: 'presenter_image' }, { name: 'guest_image' }, { name: 'reference_images', list: true }]), {
      audio: { use: 'background', maxClips: 3, fields: [{ name: 'presenter_audio' }, { name: 'guest_audio' }, { name: 'background_music' }], urlOnly: true },
      video: { ...byData('source', 1, [VIDEO]), minClips: 1 },
    }],
    // The table keeps its one-person field.
    ['longcat-avatar-1.6', 'imageToVideo', frames([FIRST]), {
      audio: { ...byData('background', 1, [{ name: 'audio', dataName: 'audioDataUrl' }]), minClips: 1 },
    }],
    ['minimax/h3-lite', 'video', frames([FIRST, LAST], {
      whenParameter: { name: 'mode', value: 'reference-to-video', rules: references(9, [{ name: 'reference_images', list: true }]) },
    }), {
      audio: byData('reference', 3, [{ name: 'reference_audios', list: true }]),
      video: byData('reference', 3, [{ name: 'reference_videos', list: true }]),
    }],
  ])('reads the fields of %s from the rows of its entry', (id, kind, images, clips) => {
    expect(rules(kind, listEntry(id))).toStrictEqual([images, clips])
  })

  it('takes the generic fields by name or by alias, and a list row by its own name only', () => {
    const avatar = entryWith({
      audio: { type: 'string', required: true, aliases: ['audioUrl', 'audio_url', 'audioDataUrl'] },
      imageUrl: { type: 'string', aliases: ['image', 'image_url', 'imageDataUrl'] },
      videoUrl: { type: 'string', aliases: ['video', 'video_url', 'videoDataUrl'] },
    })
    const audioList = entryWith({ audios: { type: 'array', aliases: ['audioUrl'], max_items: 3 } })

    expect(rules('video', avatar)).toStrictEqual([frames([FIRST]), {
      audio: { ...byData('background', 1, [{ name: 'audio', dataName: 'audioDataUrl' }]), minClips: 1 },
      video: byData('source', 1, [VIDEO]),
    }])
    expect(rules('video', audioList)).toStrictEqual([undefined, { audio: byData('reference', 3, [{ name: 'audios', list: true }]) }])
  })

  it('gives no input files to a model that makes no video', () => {
    expect(rules('tts', listEntry('heygen/avatar-v'))).toStrictEqual([undefined, undefined])
  })

  describe('the rows of `NANOGPT_VIDEO_INPUTS`', () => {
    const kindOf = (mediaEntry: unknown) => nanogptFormat.listModels?.(0, { data: [mediaEntry] })[0]?.request
    // The entry of a model, under an id that has no row in the table.
    const withNoRow = (id: string) => ({ ...(listEntry(id) as Record<string, unknown>), id: 'test-model' })

    it('names only models of the video list', () => {
      const ids = new Set(nanogptVideoList.data.map(({ id }) => id))
      expect(Object.keys(NANOGPT_VIDEO_INPUTS).filter((id) => !ids.has(id))).toStrictEqual([])
    })

    it('puts the kind and the clip facts of a row over those of the entry', () => {
      const avatar = listEntry('heygen/avatar-6')
      const [, avatarClips] = rules('video', avatar)
      const [, entryClips] = rules('videoToVideo', withNoRow('heygen/avatar-6'))

      expect([kindOf(avatar), kindOf(withNoRow('heygen/avatar-6'))]).toStrictEqual(['video', 'videoToVideo'])
      expect(avatarClips).toStrictEqual({
        audio: { ...byData('background', 1, [{ name: 'audio', dataName: 'audioDataUrl' }]), minClips: 1, maxSeconds: 8, types: SPEECH_TYPES },
        video: { ...byData('reference', 1, [VIDEO]), maxSeconds: 10, types: ['video/mp4'] },
      })
      expect(entryClips).toStrictEqual({
        audio: { ...byData('background', 1, [{ name: 'audio', dataName: 'audioDataUrl' }]), minClips: 1 },
        video: byData('source', 1, [VIDEO]),
      })
    })

    it('gives a model that needs speech an audio field that the entry does not tell', () => {
      expect(rules('imageToVideo', listEntry('kling-v2-avatar-pro'))).toStrictEqual([frames([{ name: 'imageDataUrl', frame: 'first' }]), { audio: { ...byData('background', 1, [AUDIO]), minClips: 1 } }])
      expect(rules('imageToVideo', withNoRow('kling-v2-avatar-pro'))).toStrictEqual([frames([{ name: 'imageDataUrl', frame: 'first' }]), undefined])
    })

    it('sends the video of a dubbing model only by its link', () => {
      expect(rules('videoToVideo', listEntry('veed/dubbing'))).toStrictEqual([undefined, { video: { use: 'source', maxClips: 1, fields: [VIDEO], maxSeconds: 600, urlOnly: true } }])
    })

    it('needs a portrait image of an avatar model only in the mode that takes one', () => {
      const [images] = rules('video', listEntry('heygen/avatar-iv'))
      const preset = frames([FIRST])

      expect(images).toStrictEqual(frames([FIRST], { minImages: 1, whenParameter: { name: 'mode', value: 'preset', rules: preset } }))
      expect(inputImageRulesFor(images as InputImageRules, { mode: 'preset' })).toStrictEqual(preset)
    })

    it('puts the prompt rules of a row over those of the entry', () => {
      const textRules = (mediaEntry: unknown) => clips.textRules?.('imageToVideo', undefined, mediaEntry, {})

      expect([textRules(listEntry('bytedance-waver-1.0')), textRules(withNoRow('bytedance-waver-1.0'))]).toStrictEqual([{ minPromptLength: 1 }, undefined])
    })

    it('gives rules that share no object with the table', () => {
      const [images, clipRules] = rules('video', listEntry('heygen/avatar-iv')) as [InputImageRules, InputClipRules]
      images.whenParameter?.rules.fields?.push(LAST)
      clipRules.audio?.types?.push('audio/flac')

      expect(rules('video', listEntry('heygen/avatar-iv'))).not.toStrictEqual([images, clipRules])
      expect([NANOGPT_VIDEO_INPUTS['heygen/avatar-iv']?.images?.whenParameter?.rules.fields, NANOGPT_VIDEO_INPUTS['heygen/avatar-iv']?.audio?.types]).toStrictEqual([[FIRST], SPEECH_TYPES])
    })
  })
})

describe('the job of a NanoGPT video', () => {
  it('asks for the state of the job that the submit answer names, and keeps only its id and cost for a resume', () => {
    const job = videoJob()

    expect([job.id, job.poll, job.resume]).toStrictEqual(['vid_test1', { url: 'https://api.nano-gpt.com/api/video/status?requestId=vid_test1' }, { runId: 'vid_test1', cost: 0.015, paymentSource: 'USD' }])
    const resumed = videoJob(job.resume)
    expect([resumed.id, resumed.poll, resumed.resume, resumed.state(COMPLETED)]).toStrictEqual([job.id, job.poll, job.resume, job.state(COMPLETED)])
    expect(videoJob({ id: 'vid a&b' }).poll.url).toBe('https://api.nano-gpt.com/api/video/status?requestId=vid%20a%26b')
  })

  it.each(['IN_QUEUE', 'IN_PROGRESS', 'queued', 'processing', 'pending', 'generating', 'delivering', 'unknown', 'Processing'])('runs in the state %s, under `data` or at the top', (status) => {
    expect([videoJob().state({ data: { status } }), videoJob().state({ status })]).toStrictEqual(['running', 'running'])
    expect(videoJob().state(RUNNING)).toBe('running')
  })

  // The content route comes as a path; the submit cost counts when the
  // done job tells none. The route tells the end of its link (`expires`).
  it('copies the video of a done job from its whole URL, at the submit cost', () => {
    expect(videoJob().state(COMPLETED)).toStrictEqual({ fileUrls: [CONTENT_URL], fetchExpires: 1_800_000_000_000, cost: 0.015 })
  })

  it('takes the final cost of a done job over the submit cost', () => {
    expect(videoJob().state({ data: { ...COMPLETED.data, cost: 0.012 } })).toStrictEqual({ fileUrls: [CONTENT_URL], fetchExpires: 1_800_000_000_000, cost: 0.012 })
    expect(videoJob({ runId: 'vid_test1' }).state(COMPLETED)).toStrictEqual({ fileUrls: [CONTENT_URL], fetchExpires: 1_800_000_000_000 })
  })

  // A job paid from a Nano balance tells its cost in XNO.
  it('counts no cost of a job paid in another currency than USD', () => {
    const job = videoJob({ ...SUBMIT, paymentSource: 'XNO' })

    expect(job.state({ data: { ...COMPLETED.data, cost: 0.35 } })).toStrictEqual({ fileUrls: [CONTENT_URL], fetchExpires: 1_800_000_000_000 })
    expect(videoJob(job.resume).state(COMPLETED)).toStrictEqual({ fileUrls: [CONTENT_URL], fetchExpires: 1_800_000_000_000 })
  })

  // The links end at the earliest end; a URL that tells no end gives none.
  it('copies each video of a done job that made more than one, and a URL of the model\'s provider as it is', () => {
    const second = CONTENT_PATH.replace('video-0', 'video-1').replace('expires=1800000000', 'expires=1700000000')
    const providerUrl = 'https://cdn.example.com/videos/out.mp4'

    expect(videoJob().state({ data: { status: 'completed', output: { videoUrls: [CONTENT_PATH, second, CONTENT_PATH] } } }))
      .toStrictEqual({ fileUrls: [CONTENT_URL, `https://api.nano-gpt.com${second}`], fetchExpires: 1_700_000_000_000, cost: 0.015 })
    expect(videoJob().state({ data: { status: 'completed', output: { videoUrls: [CONTENT_PATH, providerUrl] } } })).toStrictEqual({ fileUrls: [CONTENT_URL, providerUrl], cost: 0.015 })
    expect(videoJob().state({ status: 'completed', videoUrl: providerUrl })).toStrictEqual({ fileUrls: [providerUrl], cost: 0.015 })
    expect(videoJob().state({ data: { status: 'COMPLETED', output: { url: providerUrl } } })).toStrictEqual({ fileUrls: [providerUrl], cost: 0.015 })
  })

  it('fails a done job with no usable video URL', () => {
    for (const data of [{ status: 'COMPLETED' }, { status: 'COMPLETED', videoUrl: 'ftp://example.com/v.mp4' }, { status: 'COMPLETED', output: { videoUrls: [42] } }]) {
      expect(thrownError(() => videoJob().state({ data }))).toStrictEqual(new UnusableAnswerError('The job is done, and its answer holds no video URL.'))
    }
  })

  // NanoGPT gives the money of a failed job back.
  it('fails a job that ended with nothing made, with its reason for people and no cost', () => {
    const failure = thrownError(() => videoJob().state(FAILED))

    expect(failure).toStrictEqual(new JobNotMadeError('State: FAILED: Content flagged as inappropriate. Please modify your prompt and try again.', { cost: 0 }))
    expect((failure as JobNotMadeError).cost).toBe(0)
    expect(thrownError(() => videoJob().state({ status: 'cancelled', error: { message: 'Stopped by the user' } }))).toStrictEqual(new JobNotMadeError('State: cancelled: Stopped by the user', { cost: 0 }))
    expect(thrownError(() => videoJob().state({ data: { status: 'timed_out', error: null } }))).toStrictEqual(new JobNotMadeError('State: timed_out', { cost: 0 }))
  })

  it('fails a job in a state that it does not know, and an answer that names no job', () => {
    expect(thrownError(() => videoJob().state({ data: { status: 'paused' } }))).toStrictEqual(new UnusableAnswerError('The job is in a state that Dez does not know (State: paused).'))
    expect(thrownError(() => videoJob().state({}))).toStrictEqual(new UnusableAnswerError('The job is in a state that Dez does not know (State: none).'))
    expect(thrownError(() => videoJob({ status: 'pending', cost: 0.015 }))).toStrictEqual(new UnusableAnswerError('The answer to the clip request is neither a clip nor a job.'))
  })
})
