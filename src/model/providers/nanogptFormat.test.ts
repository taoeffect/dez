import { describe, expect, it } from 'vitest'
import { ExplainedError } from '../../utils/errorText'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import type { ClipFormat, ClipInput, ClipJob } from './mediaFormats'
import { OPEN_BOUND, type ModelParameter } from './modelParameters'
import nanogptVideoList from './nanogptCatalog.video.fixture.json'
import { nanogptFormat } from './nanogptFormat'
import { thrownError } from './testing'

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

  // The video would leave out the input that the user meant.
  it('does not go with an input image or clip, and a speech request does not go', () => {
    const refusal = new ExplainedError('Dez cannot send input images or clips to the video models of this provider yet. Send the request with no image or clip, or choose another model.')

    expect(thrownError(() => request({ images: [{ type: 'image', mediaType: 'image/png', data: 'AAAA' }] }, 'imageToVideo'))).toStrictEqual(refusal)
    expect(thrownError(() => request({ clips: [{ kind: 'audio', use: 'voice', mediaType: 'audio/wav', bytes: new Uint8Array(4) }] }))).toStrictEqual(refusal)
    expect(thrownError(() => request({}, 'tts'))).toStrictEqual(new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.'))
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
  // done job tells none.
  it('copies the video of a done job from its whole URL, at the submit cost', () => {
    expect(videoJob().state(COMPLETED)).toStrictEqual({ fileUrls: [CONTENT_URL], cost: 0.015 })
  })

  it('takes the final cost of a done job over the submit cost', () => {
    expect(videoJob().state({ data: { ...COMPLETED.data, cost: 0.012 } })).toStrictEqual({ fileUrls: [CONTENT_URL], cost: 0.012 })
    expect(videoJob({ runId: 'vid_test1' }).state(COMPLETED)).toStrictEqual({ fileUrls: [CONTENT_URL] })
  })

  // A job paid from a Nano balance tells its cost in XNO.
  it('counts no cost of a job paid in another currency than USD', () => {
    const job = videoJob({ ...SUBMIT, paymentSource: 'XNO' })

    expect(job.state({ data: { ...COMPLETED.data, cost: 0.35 } })).toStrictEqual({ fileUrls: [CONTENT_URL] })
    expect(videoJob(job.resume).state(COMPLETED)).toStrictEqual({ fileUrls: [CONTENT_URL] })
  })

  it('copies each video of a done job that made more than one, and a URL of the model\'s provider as it is', () => {
    const second = CONTENT_PATH.replace('video-0', 'video-1')
    const providerUrl = 'https://cdn.example.com/videos/out.mp4'

    expect(videoJob().state({ data: { status: 'completed', output: { videoUrls: [CONTENT_PATH, second, CONTENT_PATH] } } }))
      .toStrictEqual({ fileUrls: [CONTENT_URL, `https://api.nano-gpt.com${second}`], cost: 0.015 })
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
