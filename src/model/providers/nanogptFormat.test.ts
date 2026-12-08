import { describe, expect, it } from 'vitest'
import { ExplainedError } from '../../utils/errorText'
import type { ClipFormat } from './mediaFormats'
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

describe('the requests of a NanoGPT clip', () => {
  it('tell the user to choose another model', () => {
    const request = thrownError(() => clips.request('video', 'https://nano-gpt.com/api/v1', 'copycat/talking', { prompt: 'Hi', images: [], values: {} }))
    const job = thrownError(() => clips.job('video', 'https://nano-gpt.com/api/v1', 'copycat/talking', {}))

    expect(request).toBeInstanceOf(ExplainedError)
    expect((request as Error).message).toMatch(/Choose another model\./)
    expect(job).toStrictEqual(request)
  })
})
