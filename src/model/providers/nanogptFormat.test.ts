import { describe, expect, it } from 'vitest'
import { bytesToBase64 } from '../../utils/base64'
import { ExplainedError } from '../../utils/errorText'
import type { ImageMediaType } from '../chat/images'
import { inputImageRulesFor, type InputImageRules } from './clipImages'
import type { ClipKindRules, InputClipRules, InputField } from './clipInputs'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import type { ClipFormat, ClipInput, ClipJob, ImageAnswerFormat, MediaInput, TextFormat, TextJob } from './mediaFormats'
import { effectiveParameterValues, OPEN_BOUND, type ModelParameter, type OptionsParameter } from './modelParameters'
import nanogptAudioList from './nanogptCatalog.audio.fixture.json'
import nanogptVideoList from './nanogptCatalog.video.fixture.json'
import { NANOGPT_MAX_INPUT_BYTES, nanogptFormat } from './nanogptFormat'
import { NANOGPT_AUDIO_KINDS, NANOGPT_TIMED_TRANSCRIPTION, NANOGPT_VIDEO_INPUTS } from './nanogptModels'
import { nanogptAudioEntry, nanogptImageEntry, nanogptVideoEntry, thrownError } from './testing'
import type { MediaKind } from './types'

const clips = nanogptFormat.clips as ClipFormat
const texts = nanogptFormat.texts as TextFormat
const images = nanogptFormat.images as ImageAnswerFormat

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
    expect(parameters(nanogptVideoEntry('copycat/talking'))).toStrictEqual([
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
    const [duration] = clips.parameters('video', undefined, nanogptVideoEntry('copycat/talking'), {})
    expect(duration?.help).toMatch(/^Requested length in whole seconds\./)
  })

  it('takes the defaults of the model for rows with no default of their own, and the values of a condition', () => {
    const rows = parameters(nanogptVideoEntry('pruna-ai/p-video-2-pro/text-to-video'))
    const kept = ['auto', 'text-to-video', 'image-to-video', 'reference-to-video']

    expect(rows.map(({ name }) => name)).toStrictEqual(['generation_mode', 'mode', 'duration', 'resolution', 'aspect_ratio', 'prompt_upsampler', 'keep_audio', 'seed'])
    expect(rows[1]).toStrictEqual({ name: 'mode', label: 'Generation Mode', options: ['speed', 'quality', 'cost'], default: 'speed', shownWhen: { name: 'generation_mode', values: kept } })
    expect(rows[3]?.shownWhen).toStrictEqual({ name: 'generation_mode', values: [...kept, 'talking-avatar'] })
    expect(rows[6]).toStrictEqual({ name: 'keep_audio', label: 'Use Reference Audio as Soundtrack', default: false, shownWhen: { name: 'generation_mode', values: kept } })
  })

  it('keeps the number texts of a select, and makes a seed of the number type a range of any number', () => {
    const rows = parameters(nanogptVideoEntry('tbc/mischief-1'))

    expect(rows[0]).toStrictEqual({ name: 'duration', label: 'Duration', options: ['3', '5'], optionLabels: ['3 seconds', '5 seconds'], default: '5' })
    expect(rows.at(-1)).toStrictEqual({ name: 'seed', label: 'Seed', min: -1, max: 2147483647, step: 1, anyNumber: true, default: -1 })
  })

  it('makes a text of a JSON value one line, and a list of no user value no parameter', () => {
    expect(parameters(nanogptVideoEntry('lightricks/ltx-2.5/upscale')).at(-1)).toStrictEqual({ name: 'placement', label: 'Placement', options: [], custom: true, text: {} })
    expect(parameters(entryWith({
      tier_labels: { type: 'array', label: 'Tier labels' },
      reference_roles: { type: 'array' },
    }))).toStrictEqual([{ name: 'tier_labels', label: 'Tier labels', options: [], custom: true, text: {} }])
  })

  it('gives a model with no rows no parameters', () => {
    expect(parameters(nanogptVideoEntry('latentsync'))).toStrictEqual([])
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
})

// Rows of the audio list (2026-12-07), cut to a few values of each list.
const XL_MUSIC = {
  id: 'ACE-Step-v1.5-XL-Turbo',
  supported_parameters: {
    max_chars: 3000,
    min_prompt_characters: 2,
    min_duration: 30,
    max_duration: 300,
    duration_step: 0.1,
    default_duration: 60,
    duration_requires_no_audio_input: true,
    music_mode: ['text', 'cover', 'repaint', 'extend'],
    audio_url: { type: 'string', format: 'HTTP(S) URL or UUID', required_for: ['cover', 'repaint', 'extend'] },
    steps: { min: 1, max: 20, default: 8 },
    strength: { min: 0, max: 1, step: 0.01, requires: 'audio_url' },
    repainting_start: { min: -300, max: 300, requires: 'audio_url' },
    repainting_end: { min: 0, max: 300, requires: 'audio_url', greater_than: 'repainting_start' },
    lyrics: { min_length: 10, max_length: 3000, required: false },
    bpm: { min: 30, max: 300 },
    key_scale: 'Note[#|b] major|minor',
    time_signature: [2, 3, 4, 6],
    vocal_language: ['unknown', 'en', 'ja'],
    output_format: ['mp3', 'wav', 'flac', 'ogg'],
    seed: { min: 0, max: 2147483647, random: 'omit or -1' },
  },
}
const YUE_MUSIC = {
  id: 'yue2-3b/text-to-music',
  supported_parameters: {
    required: ['lyrics', 'style'],
    lyrics: { type: 'string', required: true },
    style: { type: 'string', required: true },
    seed: { type: 'integer', minimum: -1, maximum: 2147483647, default: -1 },
  },
}
const musicEntry = (id: string, rows: Record<string, unknown> = {}) => ({ id, supported_parameters: rows })
const MUREKA_SONG = musicEntry('mureka-ai/mureka-v7.6/generate-song', { max_generations: 3, generation_count_parameter: 'number_of_songs' })
const MUREKA_BGM = musicEntry('mureka-ai/mureka-v7.6/generate-bgm', { max_generations: 3, generation_count_parameter: 'number_of_songs' })
const MUREKA_EXTEND = musicEntry('mureka-ai/mureka-v7.6/extend-song')
const MIRELO = musicEntry('mirelo-ai/sfx1.6/text-to-audio', { min_duration: 1, max_duration: 60, sample_count_parameter: 'num_samples', min_samples: 1, max_samples: 4 })
const ACE_STEP = musicEntry('ACE-Step', { min_duration: 5, max_duration: 240 })
const SFX_V2 = musicEntry('elevenlabs/sound-effects/v2', { min_duration: 0.5, max_duration: 22 })
// The rows of Elevenlabs Sound Effects V3 (2026-12-08), with no help and
// no flat rows but its length.
const SFX_V3 = musicEntry('elevenlabs/sound-effects/v3', {
  duration: { label: 'Duration (seconds)', type: 'number', default: 5, min: 0.5, max: 30, step: 0.1 },
  automatic_duration: { label: 'Automatic duration', type: 'boolean', default: false },
  loop: { label: 'Seamless loop', type: 'boolean', default: false },
  prompt_influence: { label: 'Prompt influence', type: 'number', default: 0.3, min: 0, max: 1, step: 0.05 },
  output_format: {
    label: 'Output format',
    type: 'string',
    default: 'mp3_44100_128',
    options: [{ value: 'mp3_44100_128', label: 'MP3 · 44.1 kHz · 128 kbps' }, { value: 'opus_48000_128', label: 'Opus · 48 kHz · 128 kbps' }],
  },
  min_duration: 0.5,
  max_duration: 30,
  duration_step: 0.1,
})

describe('the parameters of a NanoGPT music model', () => {
  const musicParameters = (mediaEntry: unknown) => clips.parameters('music', undefined, mediaEntry, {})

  // The modes that need a song at a web address (`music_mode`,
  // `audio_url`, and their rows) are left out.
  it('reads the flat rows of the request fields: the length, the format, the lists, the key, and the ranges', () => {
    expect(musicParameters(XL_MUSIC)).toStrictEqual([
      { name: 'duration', label: 'Length (seconds)', min: 30, max: 300, step: 0.1, default: 60 },
      { name: 'output_format', label: 'Format', options: ['mp3', 'wav', 'flac', 'ogg'] },
      { name: 'vocal_language', label: 'Vocal language', options: ['unknown', 'en', 'ja'] },
      { name: 'time_signature', label: 'Time signature', options: [2, 3, 4, 6] },
      { name: 'key_scale', label: 'Key', options: [], custom: true, text: { placeholder: 'F# minor' } },
      { name: 'steps', label: 'Steps', min: 1, max: 20, step: 1, default: 8 },
      { name: 'bpm', label: 'BPM', min: 30, max: 300, step: 1 },
      { name: 'seed', label: 'Seed', min: 0, max: 2147483647, step: 1 },
    ])
  })

  // The price is by the count of clips, and by a length that no default
  // tells when the request has none.
  it('gives the count of clips of the field that the entry names, from one, and a length with no default of its own', () => {
    expect(musicParameters(MUREKA_SONG)).toStrictEqual([{ name: 'number_of_songs', label: 'Clips', min: 1, max: 3, step: 1, default: 1 }])
    expect(musicParameters(MIRELO)).toStrictEqual([
      { name: 'duration', label: 'Length (seconds)', min: 1, max: 60, step: 1 },
      { name: 'num_samples', label: 'Clips', min: 1, max: 4, step: 1, default: 1 },
    ])
    expect(musicParameters(ACE_STEP)).toStrictEqual([{ name: 'duration', label: 'Length (seconds)', min: 5, max: 240, step: 1 }])
    expect(musicParameters(MUREKA_EXTEND)).toStrictEqual([])
  })

  it('reads the bounds of a row named `minimum` and `maximum`, and drops the formats that Dez has no file type for', () => {
    expect(musicParameters(YUE_MUSIC)).toStrictEqual([{ name: 'seed', label: 'Seed', min: -1, max: 2147483647, step: 1, default: -1 }])
    expect(musicParameters(musicEntry('test-music', { output_format: ['pcm'] }))).toStrictEqual([])
  })

  // A live check asked V2 for 1 s.
  it('takes any length of a model whose least length is no whole number', () => {
    expect(musicParameters(SFX_V2)).toStrictEqual([{ name: 'duration', label: 'Length (seconds)', min: 0.5, max: 22, step: 0.5, anyNumber: true }])
  })

  it('reads the rows that tell their type and their label over the flat rows, and sends the length only when the model does not pick it', () => {
    const parameters = musicParameters(SFX_V3)
    const shown = { loop: false, prompt_influence: 0.3, output_format: 'mp3_44100_128' }

    expect(parameters).toStrictEqual([
      { name: 'duration', label: 'Duration (seconds)', min: 0.5, max: 30, step: 0.1, anyNumber: true, default: 5, shownWhen: { name: 'automatic_duration', values: [false] } },
      { name: 'automatic_duration', label: 'Automatic duration', default: false },
      { name: 'loop', label: 'Seamless loop', default: false },
      { name: 'prompt_influence', label: 'Prompt influence', min: 0, max: 1, step: 0.05, anyNumber: true, default: 0.3 },
      { name: 'output_format', label: 'Output format', options: ['mp3_44100_128', 'opus_48000_128'], optionLabels: ['MP3 · 44.1 kHz · 128 kbps', 'Opus · 48 kHz · 128 kbps'], default: 'mp3_44100_128' },
    ])
    expect(effectiveParameterValues(parameters, { duration: 2 })).toStrictEqual({ duration: 2, automatic_duration: false, ...shown })
    expect(effectiveParameterValues(parameters, { duration: 2, automatic_duration: true })).toStrictEqual({ automatic_duration: true, ...shown })
  })

  it('keeps the formats of a typed row whose codec has a file type, with their labels, and drops a row with none', () => {
    const formats = (options: unknown[], more: Record<string, unknown> = {}) => musicParameters(musicEntry('test-music', { output_format: { label: 'Format', type: 'string', options, ...more } }))

    expect(formats([{ value: 'pcm_16000', label: 'PCM' }, { value: 'mp3_44100_128', label: 'MP3' }], { default: 'pcm_16000' }))
      .toStrictEqual([{ name: 'output_format', label: 'Format', options: ['mp3_44100_128'], optionLabels: ['MP3'] }])
    expect(formats([{ value: 'pcm_16000' }])).toStrictEqual([])
  })
})

describe('the request kind of a model of the NanoGPT audio list', () => {
  const kindOf = (id: string, category: string) => nanogptFormat.listModels?.(1, { data: [{ id, category }] })[0]?.request ?? null

  it('gives a sound effect model the kind of music, a model that writes lyrics its kind, and Seed Audio speech', () => {
    expect([
      kindOf('elevenlabs/sound-effects/v3', 'audio_generation'),
      kindOf('mureka-ai/extend-lyrics', 'audio_lyrics'),
      kindOf('bytedance/seed-audio-1.0', 'audio_generation'),
    ]).toStrictEqual(['music', 'lyrics', 'tts'])
  })

  // Each model that changes a clip needs it at a public web address.
  it('gives no kind to a talk of two voices, to a model of the video list, and to a model that changes a clip', () => {
    expect([
      kindOf('mureka/api/generate/podcast', 'audio_generation'),
      kindOf('mirelo-ai/sfx2.0', 'audio_generation'),
      kindOf('elevenlabs/audio-isolation', 'audio_processing'),
    ]).toStrictEqual([null, null, null])
  })
})

describe('the prompt rules of a NanoGPT music model', () => {
  const textRules = (mediaEntry: unknown) => clips.textRules?.('music', undefined, mediaEntry, {})

  it('needs a prompt of the least length of the entry, and does not count its most characters', () => {
    expect(textRules(XL_MUSIC)).toStrictEqual({ minPromptLength: 2, lyrics: { required: false } })
    expect(textRules(musicEntry('test-music', { min_prompt_characters: 1.5 }))).toStrictEqual({ minPromptLength: 1 })
  })

  it('takes the lyrics rule of the model\'s row in the table, else of its entry, and none for a model with no lyrics', () => {
    expect(textRules(MUREKA_SONG)).toStrictEqual({ minPromptLength: 1, lyrics: { required: true } })
    expect(textRules(ACE_STEP)).toStrictEqual({ minPromptLength: 1, lyrics: { required: false } })
    expect(textRules(YUE_MUSIC)).toStrictEqual({ minPromptLength: 1, lyrics: { required: true } })
    expect(textRules(MUREKA_BGM)).toStrictEqual({ minPromptLength: 1 })
    expect(textRules(MIRELO)).toStrictEqual({ minPromptLength: 1 })
  })
})

describe('the prompt rules of a NanoGPT video model', () => {
  const textRules = (mediaEntry: unknown) => clips.textRules?.('video', undefined, mediaEntry, {})

  it('needs a prompt when its row is required, and counts the most characters only in UTF-16 code units', () => {
    expect(textRules(nanogptVideoEntry('copycat/talking'))).toStrictEqual({ minPromptLength: 1, maxPromptLength: 4000 })
    expect(textRules(nanogptVideoEntry('kling-v30-std-motion-control'))).toStrictEqual({ maxPromptLength: 2500 })
    expect(textRules(entryWith({}, { max_prompt_characters: 300, prompt_length: { unit: 'unicode_code_points' } }))).toBeUndefined()
    expect(textRules(nanogptVideoEntry('latentsync'))).toBeUndefined()
  })
})

// Rows of the audio list (2026-12-07), cut to a few values of each list.
const QWEN_SPEECH = {
  id: 'qwen-audio-3.1-tts-plus',
  supported_parameters: {
    max_chars: 20000,
    voices: ['longanlingxin_v3.1', 'xunanchuan_v3.1'],
    response_format: { values: ['mp3', 'wav', 'pcm'], default: 'mp3' },
    sample_rate: { values: [8000, 16000, 22050], default: 22050 },
    speed: { min: 0.5, max: 2, default: 1 },
    pitch: { min: 0.5, max: 2, default: 1 },
    volume: { min: 0, max: 100, default: 50 },
    seed: { min: 0, max: 65535, default: 0 },
    bit_rate: { min: 6, max: 510, default: 32, formats: ['mp3'] },
    language: { values: ['Auto', 'Chinese', 'English'], default: 'Auto' },
    instructions: { type: 'string', alias: 'instruction', max_length: 1000 },
    enable_ssml: { type: 'boolean', default: false },
    word_timestamp_enabled: { type: 'boolean', default: false, response: 'json_with_base64_audio_and_sentence_timestamps' },
    stream: { delivery: 'buffered_audio_after_task_finished' },
    payment_modes: ['account_balance'],
  },
}
const HEYGEN_SPEECH = {
  id: 'heygen/heygen-voice/turbo',
  supported_parameters: {
    voices: ['Jonah', 'Nadine'],
    default_voice: 'Jonah',
    max_chars: 5000,
    response_format: { values: ['wav'], default: 'wav' },
    sample_rates: [44100],
    language: { values: ['ar', 'en'], autodetect_when_omitted: true },
    reference_audio_url: { type: 'string', format: 'uri', required: false, max_used_duration_seconds: 180, overrides_voice: true },
    expressiveness_boost: { min: 0, max: 1, default: 1 },
  },
}
const KOKORO_SPEECH = { id: 'Kokoro-82m', supported_parameters: { max_chars: 10000, voices: ['af_bella', 'am_adam'] } }
const MUREKA_SPEECH = { id: 'mureka/api/generate/speech', supported_parameters: {} }

describe('the parameters of a NanoGPT speech model', () => {
  const speechParameters = (mediaEntry: unknown) => clips.parameters('tts', undefined, mediaEntry, {})
  const speechWith = (rows: Record<string, unknown>) => speechParameters({ id: 'test-speech', supported_parameters: rows })

  it('reads the rows of the request fields, and leaves out the facts, the stream, and the word times', () => {
    expect(speechParameters(QWEN_SPEECH)).toStrictEqual([
      { name: 'voice', label: 'Voice', options: ['longanlingxin_v3.1', 'xunanchuan_v3.1'] },
      { name: 'response_format', label: 'Format', options: ['mp3', 'wav'], default: 'mp3' },
      { name: 'bit_rate', label: 'Bit rate (kbps)', min: 6, max: 510, step: 1, default: 32, shownWhen: { name: 'response_format', values: ['mp3'] } },
      { name: 'sample_rate', label: 'Sample rate (Hz)', options: [8000, 16000, 22050], default: 22050 },
      { name: 'language', label: 'Language', options: ['Auto', 'Chinese', 'English'], default: 'Auto' },
      { name: 'speed', label: 'Speed', min: 0.5, max: 2, step: 0.05, anyNumber: true, default: 1 },
      { name: 'pitch', label: 'Pitch', min: 0.5, max: 2, step: 0.05, anyNumber: true, default: 1 },
      { name: 'volume', label: 'Volume', min: 0, max: 100, step: 1, anyNumber: true, default: 50 },
      { name: 'seed', label: 'Seed', min: 0, max: 65535, step: 1, default: 0 },
      { name: 'instructions', label: 'Instructions', options: [], custom: true, text: { maxLength: 1000 } },
      { name: 'enable_ssml', label: 'SSML', default: false },
    ])
  })

  it('takes the default voice of a model, and no default of a language that NanoGPT picks', () => {
    expect(speechParameters(HEYGEN_SPEECH)).toStrictEqual([
      { name: 'voice', label: 'Voice', options: ['Jonah', 'Nadine'], default: 'Jonah' },
      { name: 'response_format', label: 'Format', options: ['wav'], default: 'wav' },
      { name: 'language', label: 'Language', options: ['ar', 'en'] },
      { name: 'expressiveness_boost', label: 'Expressiveness boost', min: 0, max: 1, step: 0.05, anyNumber: true, default: 1 },
    ])
    expect(speechParameters(KOKORO_SPEECH)).toStrictEqual([{ name: 'voice', label: 'Voice', options: ['af_bella', 'am_adam'] }])
  })

  // Mureka's entry tells no parameter; with no voice its request fails.
  it('gives a model with no listed voices the needed voices of its row in the table, as a copy', () => {
    const murekaVoice = [{ name: 'voice', label: 'Voice', options: ['Ethan', 'Victoria', 'Jake', 'Luna', 'Emma'], required: true }]
    const [voice] = speechParameters(MUREKA_SPEECH) as OptionsParameter[]

    voice?.options.push('Other')
    expect(speechParameters(MUREKA_SPEECH)).toStrictEqual(murekaVoice)
    expect(speechWith({})).toStrictEqual([])
  })

  it('drops the formats that Dez has no file type for, and the bit rate of a format that the model does not give', () => {
    expect(speechWith({ response_format: { values: ['pcm'], default: 'pcm' }, bit_rate: { min: 6, max: 510, formats: ['pcm'] } })).toStrictEqual([])
    expect(speechWith({ response_format: { values: ['wav', 'opus'] }, bit_rate: { min: 6, max: 510, formats: ['mp3'] } }))
      .toStrictEqual([{ name: 'response_format', label: 'Format', options: ['wav', 'opus'] }])
    expect(speechWith({ bit_rate: { min: 6, max: 510, formats: ['mp3'] } })).toStrictEqual([])
  })

  it('drops a range with no span, a default that the range does not take, the empty value of a list, and rows of another type', () => {
    expect(speechWith({
      speed: { min: 1, max: 1, default: 1 },
      pitch: { min: 0.5, max: 2, default: 3 },
      seed: { min: 0, max: 100, default: 0.5 },
      language: { values: ['', 'en'], default: '' },
      instructions: { type: 'json' },
      enable_ssml: { type: 'string' },
    })).toStrictEqual([
      { name: 'language', label: 'Language', options: ['en'] },
      { name: 'pitch', label: 'Pitch', min: 0.5, max: 2, step: 0.05, anyNumber: true },
      { name: 'seed', label: 'Seed', min: 0, max: 100, step: 1 },
    ])
    expect(speechWith({ instructions: { type: 'string' } })).toStrictEqual([{ name: 'instructions', label: 'Instructions', options: [], custom: true, text: {} }])
  })
})

describe('the prompt rules of a NanoGPT speech model', () => {
  // NanoGPT counts the most characters (`max_chars`) in code points, and
  // refuses a text over them at no cost.
  it('needs a text, and does not count its most characters', () => {
    expect(clips.textRules?.('tts', undefined, KOKORO_SPEECH, {})).toStrictEqual({ minPromptLength: 1 })
    expect(clips.textRules?.('tts', undefined, MUREKA_SPEECH, {})).toStrictEqual({ minPromptLength: 1 })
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
const request = (input: Partial<ClipInput>, kind: 'video' | 'imageToVideo' = 'video') =>
  clips.request(kind, BASE_URL, MODEL, { prompt: 'A red ball', images: [], values: {}, ...input })

describe('the request of a NanoGPT video', () => {
  it('sends the values of the model, the model, and the prompt to the video route beside the base URL', () => {
    expect(clips.request('video', `${BASE_URL}/`, MODEL, { prompt: 'A red ball', images: [], values: { duration: '1', draft: true, seed: 5 } })).toStrictEqual({
      url: 'https://api.nano-gpt.com/api/generate-video',
      body: { duration: '1', draft: true, seed: 5, model: MODEL, prompt: 'A red ball' },
    })
    expect(request({ prompt: ' ' }).body).toStrictEqual({ model: MODEL })
  })

  it('does not make a voice change', () => {
    expect(thrownError(() => clips.request('voiceChange', BASE_URL, MODEL, { prompt: '', images: [], values: {} })))
      .toStrictEqual(new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.'))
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
    expect(rules(kind, nanogptVideoEntry(id))).toStrictEqual([images, clips])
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
    expect(rules('tts', nanogptVideoEntry('heygen/avatar-v'))).toStrictEqual([undefined, undefined])
  })

  // Mureka's Extend Song needs its song; no check sent one by a link.
  it('gives a music model only the song that it extends, as a data URL, as a copy', () => {
    const extend = { audio: { use: 'source', minClips: 1, maxClips: 1, fields: [{ name: 'audio' }], maxBytes: MAX } }
    const made = nanogptFormat.clipRules?.('music', undefined, MUREKA_EXTEND, {}) as InputClipRules

    made.audio?.fields?.push({ name: 'other' })

    expect(rules('music', MUREKA_EXTEND)).toStrictEqual([undefined, extend])
    expect([rules('music', MUREKA_SONG), rules('music', XL_MUSIC)]).toStrictEqual([[undefined, undefined], [undefined, undefined]])
  })

  describe('the rows of `NANOGPT_VIDEO_INPUTS`', () => {
    const kindOf = (mediaEntry: unknown) => nanogptFormat.listModels?.(0, { data: [mediaEntry] })[0]?.request
    // The entry of a model, under an id that has no row in the table.
    const withNoRow = (id: string) => ({ ...(nanogptVideoEntry(id) as Record<string, unknown>), id: 'test-model' })

    it('names only models of the video list', () => {
      const ids = new Set(nanogptVideoList.data.map(({ id }) => id))
      expect(Object.keys(NANOGPT_VIDEO_INPUTS).filter((id) => !ids.has(id))).toStrictEqual([])
    })

    it('puts the kind and the clip facts of a row over those of the entry', () => {
      const avatar = nanogptVideoEntry('heygen/avatar-6')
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
      expect(rules('imageToVideo', nanogptVideoEntry('kling-v2-avatar-pro'))).toStrictEqual([frames([{ name: 'imageDataUrl', frame: 'first' }]), { audio: { ...byData('background', 1, [AUDIO]), minClips: 1 } }])
      expect(rules('imageToVideo', withNoRow('kling-v2-avatar-pro'))).toStrictEqual([frames([{ name: 'imageDataUrl', frame: 'first' }]), undefined])
    })

    it('sends the video of a dubbing model only by its link', () => {
      expect(rules('videoToVideo', nanogptVideoEntry('veed/dubbing'))).toStrictEqual([undefined, { video: { use: 'source', maxClips: 1, fields: [VIDEO], maxSeconds: 600, urlOnly: true } }])
    })

    it('needs a portrait image of an avatar model only in the mode that takes one', () => {
      const [images] = rules('video', nanogptVideoEntry('heygen/avatar-iv'))
      const preset = frames([FIRST])

      expect(images).toStrictEqual(frames([FIRST], { minImages: 1, whenParameter: { name: 'mode', value: 'preset', rules: preset } }))
      expect(inputImageRulesFor(images as InputImageRules, { mode: 'preset' })).toStrictEqual(preset)
    })

    it('puts the prompt rules of a row over those of the entry', () => {
      const textRules = (mediaEntry: unknown) => clips.textRules?.('imageToVideo', undefined, mediaEntry, {})

      expect([textRules(nanogptVideoEntry('bytedance-waver-1.0')), textRules(withNoRow('bytedance-waver-1.0'))]).toStrictEqual([{ minPromptLength: 1 }, undefined])
    })

    it('gives rules that share no object with the table', () => {
      const [images, clipRules] = rules('video', nanogptVideoEntry('heygen/avatar-iv')) as [InputImageRules, InputClipRules]
      images.whenParameter?.rules.fields?.push(LAST)
      clipRules.audio?.types?.push('audio/flac')

      expect(rules('video', nanogptVideoEntry('heygen/avatar-iv'))).not.toStrictEqual([images, clipRules])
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

describe('the request of NanoGPT speech', () => {
  it('sends the values of the model, the model, and the text to the speech route of the base URL', () => {
    expect(clips.request('tts', `${BASE_URL}/`, 'Kokoro-82m', { prompt: 'Hello there', images: [], values: { voice: 'af_bella', speed: 1.2 } })).toStrictEqual({
      url: 'https://api.nano-gpt.com/api/v1/audio/speech',
      body: { voice: 'af_bella', speed: 1.2, model: 'Kokoro-82m', input: 'Hello there' },
    })
  })
})

describe('the request of a NanoGPT music model', () => {
  const musicRequest = (modelId: string, input: Partial<ClipInput>) => clips.request('music', `${BASE_URL}/`, modelId, { prompt: 'upbeat synth pop', images: [], values: {}, ...input })
  const SPEECH_ROUTE = 'https://api.nano-gpt.com/api/v1/audio/speech'

  // The route needs a text in `input`; Mureka reads its prompt only in
  // `prompt`, ACE-Step in `tags`, and YuE's entry needs `style`.
  it('sends the prompt in `input` and in the field of the model, with the values and the lyrics, to the speech route', () => {
    expect(musicRequest('mureka-ai/mureka-v7.6/generate-song', { values: { number_of_songs: 2 }, lyrics: '[Verse]\nHello' })).toStrictEqual({
      url: SPEECH_ROUTE,
      body: { number_of_songs: 2, model: 'mureka-ai/mureka-v7.6/generate-song', input: 'upbeat synth pop', prompt: 'upbeat synth pop', lyrics: '[Verse]\nHello' },
    })
    expect(musicRequest('ACE-Step', { values: { duration: 30 } }).body).toStrictEqual({ duration: 30, model: 'ACE-Step', input: 'upbeat synth pop', tags: 'upbeat synth pop' })
    expect(musicRequest('yue2-3b/text-to-music', { lyrics: 'La la' }).body)
      .toStrictEqual({ model: 'yue2-3b/text-to-music', input: 'upbeat synth pop', style: 'upbeat synth pop', lyrics: 'La la' })
    expect(musicRequest('elevenlabs/music', { values: { duration: 5 } }).body).toStrictEqual({ duration: 5, model: 'elevenlabs/music', input: 'upbeat synth pop' })
  })

  it('sends the song of an extend as a data URL in its field', () => {
    const song = { kind: 'audio' as const, use: 'source' as const, mediaType: 'audio/mpeg', bytes: Uint8Array.from([1, 2, 3]) }

    expect(musicRequest('mureka-ai/mureka-v7.6/extend-song', { lyrics: 'La la', clips: [song], inputFields: { audio: [{ name: 'audio' }] } }).body).toStrictEqual({
      model: 'mureka-ai/mureka-v7.6/extend-song',
      input: 'upbeat synth pop',
      prompt: 'upbeat synth pop',
      lyrics: 'La la',
      audio: 'data:audio/mpeg;base64,AQID',
    })
  })
})

const SPEECH_MODEL = 'mureka/api/generate/speech'
// The answers of a live Mureka job (2026-12-08), with a made-up audio URL.
const SPEECH_SUBMIT = {
  status: 'pending',
  runId: '01a25479-4a10-7200-ba55-8323cd706ed9',
  model: SPEECH_MODEL,
  charged: true,
  cost: 0.08169999999999998,
  paymentSource: 'USD',
  isApiRequest: true,
}
const SPEECH_URL = 'https://v3b.fal.media/files/b/x/fake.mp3'
const SPEECH_DONE = {
  status: 'completed',
  audioUrl: SPEECH_URL,
  duration: 1.296,
  contentType: 'audio/mpeg',
  model: SPEECH_MODEL,
  requestedDuration: 60,
  billingReconciliationRefunded: true,
  billingReconciliationAmount: 0.07993527999999998,
  terminal: true,
  audioUrls: null,
}
const SPEECH_POLL = 'https://api.nano-gpt.com/api/tts/status?runId=01a25479-4a10-7200-ba55-8323cd706ed9&model=mureka%2Fapi%2Fgenerate%2Fspeech'

describe('the job of NanoGPT speech', () => {
  const speechJob = (data: unknown = SPEECH_SUBMIT): ClipJob => clips.job('tts', BASE_URL, SPEECH_MODEL, data)

  // The docs ask for the cost and its currency, so that NanoGPT can give
  // the money back when the text is refused after the charge.
  it('asks for the state of the job at the speech status route with the ticket of the submit, and keeps the ticket for a resume', () => {
    const job = speechJob()

    expect([job.id, job.poll, job.resume]).toStrictEqual([
      SPEECH_SUBMIT.runId,
      { url: `${SPEECH_POLL}&cost=0.08169999999999998&paymentSource=USD&isApiRequest=true` },
      { runId: SPEECH_SUBMIT.runId, cost: 0.08169999999999998, paymentSource: 'USD' },
    ])
    const resumed = speechJob(job.resume)
    expect([resumed.id, resumed.poll, resumed.resume, resumed.state(SPEECH_DONE)]).toStrictEqual([job.id, job.poll, job.resume, job.state(SPEECH_DONE)])
    expect(speechJob({ runId: SPEECH_SUBMIT.runId }).poll.url).toBe(`${SPEECH_POLL}&isApiRequest=true`)
  })

  it.each(['pending', 'processing', 'Queued'])('runs in the state %s', (status) => {
    expect(speechJob().state({ status })).toBe('running')
  })

  // Mureka charges the price of 60 s at the submit, and gives back the rest.
  it('copies the audio of a done job, at the submit cost less what NanoGPT gave back', () => {
    expect(speechJob().state(SPEECH_DONE)).toStrictEqual({ fileUrls: [SPEECH_URL], cost: 0.00176472 })
    expect(speechJob().state({ ...SPEECH_DONE, billingReconciliationRefunded: false })).toStrictEqual({ fileUrls: [SPEECH_URL], cost: 0.0817 })
    expect(speechJob().state({ status: 'completed', audioUrl: SPEECH_URL })).toStrictEqual({ fileUrls: [SPEECH_URL], cost: 0.0817 })
    expect(speechJob().state({ ...SPEECH_DONE, billingReconciliationAmount: 0.1 })).toStrictEqual({ fileUrls: [SPEECH_URL], cost: 0 })
    expect(speechJob({ runId: SPEECH_SUBMIT.runId }).state(SPEECH_DONE)).toStrictEqual({ fileUrls: [SPEECH_URL] })
  })

  it('counts no cost of a job paid in another currency than USD', () => {
    const job = speechJob({ ...SPEECH_SUBMIT, paymentSource: 'XNO' })

    expect(job.poll.url).toBe(`${SPEECH_POLL}&cost=0.08169999999999998&paymentSource=XNO&isApiRequest=true`)
    expect(job.state(SPEECH_DONE)).toStrictEqual({ fileUrls: [SPEECH_URL] })
  })

  // Omnivoice lists its clip in `audioUrls` too.
  it('copies each clip of the list of a done job once, and fails a done job with no usable audio URL', () => {
    const second = 'https://example.cloudfront.net/speech/fake.mp3'

    expect(speechJob().state({ status: 'completed', audioUrl: SPEECH_URL, audioUrls: [SPEECH_URL, second, SPEECH_URL] })).toStrictEqual({ fileUrls: [SPEECH_URL, second], cost: 0.0817 })
    for (const answer of [{ status: 'completed' }, { status: 'completed', audioUrls: [] }, { status: 'completed', audioUrl: 'ftp://example.com/a.mp3' }]) {
      expect(thrownError(() => speechJob().state(answer))).toStrictEqual(new UnusableAnswerError('The job is done, and its answer holds no audio URL.'))
    }
  })

  // A failed job costs nothing only when its answer tells the refund.
  it('fails a job that ended in an error, with its reason, and no cost only when NanoGPT gave the money back', () => {
    const failed = thrownError(() => speechJob().state({ status: 'error', code: 'CONTENT_POLICY_VIOLATION', error: 'Content rejected by provider. Please modify your prompt and try again.' }))
    const refunded = thrownError(() => speechJob().state({ status: 'error', error: 'Audio generation failed', refundAttempted: true, refundProcessed: true, rateLimited: false, terminal: true }))

    expect(failed).toStrictEqual(new JobNotMadeError('State: error: Content rejected by provider. Please modify your prompt and try again.'))
    expect((failed as JobNotMadeError).cost).toBeUndefined()
    expect(refunded).toStrictEqual(new JobNotMadeError('State: error: Audio generation failed', { cost: 0 }))
    expect((refunded as JobNotMadeError).cost).toBe(0)
    expect(thrownError(() => speechJob().state({ status: 'failed' }))).toStrictEqual(new JobNotMadeError('State: failed'))
  })

  it('fails a job in a state that it does not know, and an answer that names no job', () => {
    expect(thrownError(() => speechJob().state({ status: 'paused' }))).toStrictEqual(new UnusableAnswerError('The job is in a state that Dez does not know (State: paused).'))
    expect(thrownError(() => speechJob({ status: 'pending', cost: 0.0817 }))).toStrictEqual(new UnusableAnswerError('The answer to the clip request is neither a clip nor a job.'))
  })
})

const MUSIC_MODEL = 'ACE-Step-v1.5-XL-Turbo'
// The answers of a live job (2026-12-08), with a made-up id and audio URL:
// the submit holds the most price of the default values, and the done
// answer tells the cost of the compute.
const MUSIC_SUBMIT = {
  status: 'pending',
  runId: '28cbdca4-0000-4000-8000-000000000000',
  model: MUSIC_MODEL,
  billing: 'prepaid_ceiling',
  reconciledOnCompletion: true,
  charged: true,
  cost: 0.00528,
  paymentSource: 'USD',
  isApiRequest: true,
}
const MUSIC_URL = 'https://v3b.fal.media/files/b/x/fake.wav'
const MUSIC_DONE = {
  status: 'completed',
  audioUrl: MUSIC_URL,
  contentType: 'audio/wav',
  model: MUSIC_MODEL,
  cost: 0.0024749999999999998,
  paymentSource: 'USD',
  billingReconciled: true,
  terminal: true,
}

describe('the job of a NanoGPT music model', () => {
  const musicJob = (data: unknown = MUSIC_SUBMIT): ClipJob => clips.job('music', BASE_URL, MUSIC_MODEL, data)

  it('asks for the state of the job at the speech status route', () => {
    expect(musicJob().poll.url).toBe(`https://api.nano-gpt.com/api/tts/status?runId=${MUSIC_SUBMIT.runId}&model=ACE-Step-v1.5-XL-Turbo&cost=0.00528&paymentSource=USD&isApiRequest=true`)
  })

  it('copies the audio of a done job, at the cost that the done answer tells, else at the submit cost', () => {
    expect(musicJob().state(MUSIC_DONE)).toStrictEqual({ fileUrls: [MUSIC_URL], cost: 0.002475 })
    expect(musicJob().state({ status: 'completed', audioUrl: MUSIC_URL })).toStrictEqual({ fileUrls: [MUSIC_URL], cost: 0.00528 })
    expect(musicJob({ ...MUSIC_SUBMIT, paymentSource: 'XNO' }).state(MUSIC_DONE)).toStrictEqual({ fileUrls: [MUSIC_URL] })
  })
})

const SONG_READER = 'mureka-ai/mureka-v7.6/recognize-song'

describe('the parameters and the input clip of a NanoGPT transcription model', () => {
  const textParameters = (mediaEntry: unknown) => texts.parameters?.('transcription', undefined, mediaEntry, {})
  const textClipRules = (mediaEntry: unknown) => nanogptFormat.clipRules?.('transcription', undefined, mediaEntry, {})
  const languages = (id: string) => (nanogptAudioEntry(id) as { supported_parameters: { supported_languages: string[] } }).supported_parameters.supported_languages
  const audioRules = (maxBytes: number, types: string[], more: Partial<ClipKindRules> = {}): InputClipRules => ({ audio: { use: 'source', maxClips: 1, maxBytes, types, ...more } })

  it('gives the languages of the entry, with `auto` as the default when it lists it, and needs one when the entry tells it', () => {
    expect(textParameters(nanogptAudioEntry('qwen/qwen3-asr-0.6b'))).toStrictEqual([{ name: 'language', label: 'Language', options: languages('qwen/qwen3-asr-0.6b'), default: 'auto' }])
    expect(textParameters(nanogptAudioEntry('kotoba-technologies/kotoba-stt/v1/speech-to-text')))
      .toStrictEqual([{ name: 'language', label: 'Language', options: ['ja', 'en', 'ko', 'zh', 'zh-tw', 'zh-hk', 'es'], required: true }])
    expect(textParameters(nanogptAudioEntry('Elevenlabs-STT'))).toStrictEqual([{ name: 'language', label: 'Language', options: languages('Elevenlabs-STT') }])
  })

  // NanoGPT then finds the language.
  it('gives no parameter to an entry with no language, or with only `auto`', () => {
    for (const id of ['Whisper-Large-V3', SONG_READER]) expect(textParameters(nanogptAudioEntry(id))).toStrictEqual([])
    expect(textParameters({ id: 'test-stt', supported_parameters: { supported_languages: ['auto'] } })).toStrictEqual([])
  })

  // Each entry tells a larger file and a body of 4 MB; the form of the
  // route takes at most 3 MB.
  it('takes one audio clip of the types and the length of the entry, in the smallest size limit', () => {
    expect(textClipRules(nanogptAudioEntry('Whisper-Large-V3'))).toStrictEqual(audioRules(3_000_000, ['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4', 'audio/aac']))
    // The entry also lists MP4 and WEBM, which are video types for Dez.
    expect(textClipRules(nanogptAudioEntry('kotoba-technologies/kotoba-stt/v1/speech-to-text')))
      .toStrictEqual(audioRules(3_000_000, ['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/flac', 'audio/aac'], { maxSeconds: 120 }))
    expect(textClipRules({ id: 'test-stt', supported_parameters: { max_file_size_mb: 2, max_duration_seconds: 'long' } }))
      .toStrictEqual(audioRules(2_000_000, ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'audio/aac']))
  })

  it('takes the song of a model that writes down lyrics as an MP3 or M4A file of at most the data limit', () => {
    expect(textClipRules(nanogptAudioEntry(SONG_READER))).toStrictEqual(audioRules(NANOGPT_MAX_INPUT_BYTES, ['audio/mpeg', 'audio/mp4']))
  })

  describe('the rows of `NANOGPT_TIMED_TRANSCRIPTION`', () => {
    // The transcription models of the fixture: the voice clones of the
    // category are no models of Dez.
    const rows = (nanogptAudioList.data as Array<{ id: string, category: string, supported_parameters: { timestamp_granularities?: string[] } }>)
      .filter(({ id, category }) => category === 'audio_stt' && NANOGPT_AUDIO_KINDS[id] !== null)

    // Words win: a request takes one kind of times only.
    it.each(rows.map((row) => [row.id, row.supported_parameters.timestamp_granularities ?? []] as const))('tells the times that the entry of %s lists', (id, listed) => {
      expect(NANOGPT_TIMED_TRANSCRIPTION[id]).toBe(listed.includes('word') ? 'word' : listed.includes('segment') ? 'segment' : undefined)
    })

    it('names only transcription models of the fixture', () => {
      expect(Object.keys(NANOGPT_TIMED_TRANSCRIPTION).filter((id) => !rows.some((row) => row.id === id))).toStrictEqual([])
    })
  })
})

describe('the request of a NanoGPT transcription', () => {
  const CLIP = { kind: 'audio' as const, use: 'source' as const, mediaType: 'audio/mpeg', bytes: Uint8Array.from([1, 2, 3]) }
  const FILE = { name: 'audio', file: { bytes: CLIP.bytes, mediaType: 'audio/mpeg', fileName: 'clip.mp3' } }
  const ROUTE = 'https://api.nano-gpt.com/api/transcribe'
  const textRequest = (modelId: string, input: Partial<MediaInput> = {}) =>
    texts.request('transcription', `${BASE_URL}/`, modelId, { prompt: '', images: [], values: {}, clips: [CLIP], ...input })

  it('sends the model, the language when the request has one, and the clip with a neutral file name, in a form', () => {
    expect(textRequest('qwen/qwen3-asr-0.6b', { values: { language: 'en' } })).toStrictEqual({ url: ROUTE, form: [{ name: 'model', value: 'qwen/qwen3-asr-0.6b' }, { name: 'language', value: 'en' }, FILE] })
    expect(textRequest('Whisper-Large-V3')).toStrictEqual({ url: ROUTE, form: [{ name: 'model', value: 'Whisper-Large-V3' }, FILE] })
  })

  // Elevenlabs-STT gives its words with no request for them.
  it('asks for the one kind of times of the model only when the request asks for times', () => {
    const timeFields = (modelId: string) => textRequest(modelId, { wordTimes: true }).form?.filter(({ name }) => name !== 'model' && name !== 'audio')

    expect(timeFields('Whisper-Large-V3')).toStrictEqual([{ name: 'response_format', value: 'verbose_json' }, { name: 'timestamp_granularities[]', value: 'word' }])
    expect(timeFields('Wizper')).toStrictEqual([{ name: 'response_format', value: 'verbose_json' }, { name: 'timestamp_granularities[]', value: 'segment' }])
    expect(timeFields('Elevenlabs-STT')).toStrictEqual([])
  })

  it('sends the song of a model that writes down lyrics as a data URL in a JSON body to the speech route', () => {
    expect(textRequest(SONG_READER, { wordTimes: true })).toStrictEqual({ url: 'https://api.nano-gpt.com/api/tts', body: { model: SONG_READER, audio: 'data:audio/mpeg;base64,AQID' } })
  })
})

describe('the request of a NanoGPT model that writes lyrics', () => {
  const lyricsRequest = (modelId: string) => texts.request('lyrics', `${BASE_URL}/`, modelId, { prompt: 'A cat in the sun', images: [], values: {} })

  // Each model refuses a request with no text in its field, with no cost.
  it('sends the text of the message in the field of the model to the speech route', () => {
    expect(lyricsRequest('mureka-ai/generate-lyrics')).toStrictEqual({ url: 'https://api.nano-gpt.com/api/tts', body: { model: 'mureka-ai/generate-lyrics', prompt: 'A cat in the sun' } })
    expect(lyricsRequest('mureka/api/generate/lyrics').body).toStrictEqual({ model: 'mureka/api/generate/lyrics', prompt: 'A cat in the sun' })
    expect(lyricsRequest('mureka-ai/extend-lyrics').body).toStrictEqual({ model: 'mureka-ai/extend-lyrics', lyrics: 'A cat in the sun' })
  })
})

describe('the answer of a NanoGPT transcription', () => {
  // A live answer of Whisper-Large-V3 with word times (2026-12-08), with
  // two words.
  const WHISPER_ANSWER = {
    transcription: ' Twinkle twinkle',
    metadata: {
      format: 'verbose_json',
      language: 'en',
      duration: 9.767625,
      words: [
        { word: ' Twinkle', text: ' Twinkle', start: 0, end: 0.3799999952316284, type: 'word' },
        { word: ' twinkle', text: ' twinkle', start: 0.3799999952316284, end: 0.9399999976158142, type: 'word' },
      ],
      segments: [{ id: 0, seek: 0, start: 0, end: 9.76, text: ' Twinkle twinkle', temperature: 0 }],
      cost: 0.001,
      currency: 'USD',
      model: 'Whisper-Large-V3',
    },
  }

  // dez-captions trims the words.
  it('gives the text with no space in front, the words as the model wrote them, the segments, the length, and the cost', () => {
    expect(texts.parseResponse('transcription', WHISPER_ANSWER)).toStrictEqual({
      text: 'Twinkle twinkle',
      times: {
        duration: 9.768,
        words: [{ word: ' Twinkle', start: 0, end: 0.38 }, { word: ' twinkle', start: 0.38, end: 0.94 }],
        segments: [{ text: ' Twinkle twinkle', start: 0, end: 9.76 }],
      },
      cost: 0.001,
    })
  })

  it('reads the lists at the top, as the docs show them, and gives no times when the answer has none', () => {
    expect(texts.parseResponse('transcription', { transcription: 'Hi', words: [{ word: 'Hi', start: 0, end: 0.5 }] }))
      .toStrictEqual({ text: 'Hi', times: { duration: null, words: [{ word: 'Hi', start: 0, end: 0.5 }], segments: [] } })
    expect(texts.parseResponse('transcription', { transcription: 'Hi', metadata: { cost: 0.001 } })).toStrictEqual({ text: 'Hi', cost: 0.001 })
  })

  it('gives no cost in another currency than USD, and fails an answer with no text', () => {
    expect(texts.parseResponse('transcription', { transcription: 'Hi', metadata: { cost: 0.001, currency: 'XNO' } })).toStrictEqual({ text: 'Hi' })
    expect(thrownError(() => texts.parseResponse('transcription', { metadata: WHISPER_ANSWER.metadata }))).toStrictEqual(new UnusableAnswerError('The answer holds no text.'))
  })
})

const textJob = (modelId: string, data: unknown): TextJob | undefined => texts.job?.('transcription', BASE_URL, modelId, data)

const STT_MODEL = 'Elevenlabs-STT'
// The answers of a live job (2026-12-08), with two words.
const STT_SUBMIT = {
  runId: '01a254a9-35f5-7d50-9d9d-9c53ce4beb1e',
  status: 'pending',
  model: STT_MODEL,
  cost: 0.008326530612244898,
  paymentSource: 'USD',
  isApiRequest: true,
  fileName: 'clip.mp3',
  fileSize: 78619,
}
const STT_DONE = {
  status: 'completed',
  transcription: 'Twinkle, twinkle',
  metadata: {
    words: [
      { text: 'Twinkle,', start: 0.1, end: 0.6, type: 'word', speaker_id: null },
      { text: ' ', start: 0.6, end: 0.7, type: 'spacing', speaker_id: null },
      { text: 'twinkle', start: 0.7, end: 1.2, type: 'word', speaker_id: null },
    ],
    cost: 0.008326530612244898,
    currency: 'USD',
    model: STT_MODEL,
  },
}
const STT_COST = 0.00832653061224

describe('the job of a NanoGPT transcription', () => {
  const sttJob = (data: unknown = STT_SUBMIT) => textJob(STT_MODEL, data) as TextJob

  it('asks for the state of the job with a POST of the ticket of the submit, and keeps the ticket for a resume', () => {
    const job = sttJob()
    const ticket = { runId: STT_SUBMIT.runId, cost: STT_SUBMIT.cost, paymentSource: 'USD' }

    expect([job.id, job.poll, job.resume]).toStrictEqual([
      STT_SUBMIT.runId,
      { url: 'https://api.nano-gpt.com/api/transcribe/status', body: { ...ticket, isApiRequest: true } },
      ticket,
    ])
    const resumed = sttJob(job.resume)
    expect([resumed.id, resumed.poll, resumed.resume, resumed.state(STT_DONE)]).toStrictEqual([job.id, job.poll, job.resume, job.state(STT_DONE)])
  })

  it.each(['pending', 'processing', 'Queued'])('runs in the state %s', (status) => {
    expect(sttJob().state({ status })).toBe('running')
  })

  // Elevenlabs-STT also lists the spaces between the words.
  it('gives the text and the words of a done job, at the cost that it tells, else at the submit cost', () => {
    expect(sttJob().state(STT_DONE)).toStrictEqual({
      text: 'Twinkle, twinkle',
      times: { duration: null, words: [{ word: 'Twinkle,', start: 0.1, end: 0.6 }, { word: 'twinkle', start: 0.7, end: 1.2 }], segments: [] },
      cost: STT_COST,
    })
    expect(sttJob().state({ status: 'completed', transcription: 'Hi', metadata: { cost: 0.005, currency: 'USD' } })).toStrictEqual({ text: 'Hi', cost: 0.005 })
    expect(sttJob().state({ status: 'completed', transcription: 'Hi' })).toStrictEqual({ text: 'Hi', cost: STT_COST })
  })

  it('counts no cost of a job paid in another currency than USD', () => {
    const job = sttJob({ ...STT_SUBMIT, paymentSource: 'XNO' })

    expect(job.poll.body).toStrictEqual({ runId: STT_SUBMIT.runId, cost: STT_SUBMIT.cost, paymentSource: 'XNO', isApiRequest: true })
    expect(job.state({ status: 'completed', transcription: 'Hi', metadata: { cost: 0.005, currency: 'USD' } })).toStrictEqual({ text: 'Hi' })
  })

  it('fails a job that ended in an error, with no cost only when NanoGPT gave the money back', () => {
    expect(thrownError(() => sttJob().state({ status: 'error', error: 'Transcription failed' }))).toStrictEqual(new JobNotMadeError('State: error: Transcription failed'))
    const refunded = thrownError(() => sttJob().state({ status: 'failed', refundProcessed: true }))
    expect([refunded, (refunded as JobNotMadeError).cost]).toStrictEqual([new JobNotMadeError('State: failed', { cost: 0 }), 0])
  })

  it('fails a job in a state that it does not know, and a done job with no text', () => {
    expect(thrownError(() => sttJob().state({ status: 'paused' }))).toStrictEqual(new UnusableAnswerError('The job is in a state that Dez does not know (State: paused).'))
    expect(thrownError(() => sttJob().state({ status: 'completed' }))).toStrictEqual(new UnusableAnswerError('The answer holds no text.'))
  })

  // Whisper-Large-V3 answers with the text at once.
  it('names no job for an answer with no run id', () => {
    expect([textJob('Whisper-Large-V3', { transcription: 'Hi', metadata: {} }), textJob(STT_MODEL, { status: 'pending', cost: 0.0083 })]).toStrictEqual([undefined, undefined])
  })
})

// The answers of a live job (2026-12-07), with fewer lines and words.
const LYRICS_SUBMIT = { status: 'pending', runId: 'fae3bd1b90e04f1e9b7d427ee1efd96c', model: SONG_READER, charged: true, cost: 0.03, paymentSource: 'USD', isApiRequest: true }
const LYRICS = {
  duration: 9795,
  lyrics_sections: [
    {
      end: 4786,
      lines: [
        { start: 86, end: 2280, text: 'Twinkle, twinkle little star', words: [{ start: 86, end: 645, text: 'Twinkle,' }, { start: 665, end: 1246, text: 'twinkle' }] },
        { start: 2506, end: 4786, text: 'How I wonder what you are' },
      ],
    },
    { end: 9366, lines: [{ start: 7000, end: 9366, text: 'Like a diamond in the sky' }] },
  ],
}
const lyricsDone = (lyrics: unknown) => ({ status: 'completed', outputs: [JSON.stringify(lyrics)], output: JSON.stringify(lyrics), contentType: 'application/json', model: SONG_READER })

describe('the job of a NanoGPT model that writes down lyrics', () => {
  const lyricsJob = (data: unknown = LYRICS_SUBMIT) => textJob(SONG_READER, data) as TextJob

  it('asks for the state of the job at the speech status route', () => {
    expect([lyricsJob().poll, lyricsJob().resume]).toStrictEqual([
      { url: `https://api.nano-gpt.com/api/tts/status?runId=${LYRICS_SUBMIT.runId}&model=mureka-ai%2Fmureka-v7.6%2Frecognize-song&cost=0.03&paymentSource=USD&isApiRequest=true` },
      { runId: LYRICS_SUBMIT.runId, cost: 0.03, paymentSource: 'USD' },
    ])
  })

  it('gives the lines of the lyrics with a blank line between two sections, their times in seconds, and the submit cost', () => {
    expect(lyricsJob().state(lyricsDone(LYRICS))).toStrictEqual({
      text: 'Twinkle, twinkle little star\nHow I wonder what you are\n\nLike a diamond in the sky',
      times: {
        duration: 9.795,
        words: [{ word: 'Twinkle,', start: 0.086, end: 0.645 }, { word: 'twinkle', start: 0.665, end: 1.246 }],
        segments: [
          { text: 'Twinkle, twinkle little star', start: 0.086, end: 2.28 },
          { text: 'How I wonder what you are', start: 2.506, end: 4.786 },
          { text: 'Like a diamond in the sky', start: 7, end: 9.366 },
        ],
      },
      cost: 0.03,
    })
  })

  // A live job of a cut clip gave only its length.
  it('gives an empty text with no times for an output with no lyrics', () => {
    expect(lyricsJob().state(lyricsDone({ duration: 9795 }))).toStrictEqual({ text: '', cost: 0.03 })
  })

  it('fails a done job whose output holds no lyrics, and a job that failed', () => {
    for (const answer of [{ status: 'completed' }, { status: 'completed', output: 'not JSON' }, lyricsDone([])]) {
      expect(thrownError(() => lyricsJob().state(answer))).toStrictEqual(new UnusableAnswerError('The job is done, and its answer holds no lyrics.'))
    }
    const failed = { status: 'error', error: 'Audio generation failed', refundAttempted: true, refundProcessed: true, rateLimited: false, terminal: true }
    expect(thrownError(() => lyricsJob().state(failed))).toStrictEqual(new JobNotMadeError('State: error: Audio generation failed', { cost: 0 }))
  })
})

const WRITER = 'mureka/api/generate/lyrics'
// The answers of a live job (2026-12-07), with a made-up run id and fewer
// lines. The done answer tells no cost.
const WRITER_SUBMIT = { status: 'pending', runId: 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6', model: WRITER, charged: true, cost: 0.01485, paymentSource: 'USD', isApiRequest: true }
const written = (output: unknown) => ({ status: 'completed', output: JSON.stringify(output), contentType: 'application/json', model: WRITER, cost: null, terminal: true })

describe('the job of a NanoGPT model that writes lyrics', () => {
  const writerJob = (data: unknown = WRITER_SUBMIT) => texts.job?.('lyrics', BASE_URL, WRITER, data) as TextJob

  it('asks for the state of the job at the speech status route', () => {
    expect(writerJob().poll).toStrictEqual({ url: `https://api.nano-gpt.com/api/tts/status?runId=${WRITER_SUBMIT.runId}&model=mureka%2Fapi%2Fgenerate%2Flyrics&cost=0.01485&paymentSource=USD&isApiRequest=true` })
  })

  // Mureka Extend Lyrics gives only the lyrics that it adds.
  it('gives the title, a blank line, and the lyrics, at the submit cost', () => {
    expect(writerJob().state(written({ title: 'Sunny Purr', lyrics: '[Verse]\nTail is twitching in the grass' })))
      .toStrictEqual({ text: 'Sunny Purr\n\n[Verse]\nTail is twitching in the grass', cost: 0.01485 })
    expect(writerJob().state(written({ lyrics: 'In the soft warm rays, her dreams take flight' }))).toStrictEqual({ text: 'In the soft warm rays, her dreams take flight', cost: 0.01485 })
    expect(texts.parseResponse('lyrics', written({ lyrics: 'La la' }))).toStrictEqual({ text: 'La la' })
  })

  // Mureka Generate Lyrics also lists its output in `outputs`.
  it('reads the first output of the list when the answer has no `output`', () => {
    expect(writerJob().state({ status: 'completed', outputs: [JSON.stringify({ lyrics: 'La la' })] })).toStrictEqual({ text: 'La la', cost: 0.01485 })
  })

  it('fails a done job whose output holds no lyrics', () => {
    for (const answer of [{ status: 'completed' }, written({ title: 'Sunny Purr' }), written({ lyrics: ' ' }), { status: 'completed', output: 'not JSON' }]) {
      expect(thrownError(() => writerJob().state(answer))).toStrictEqual(new UnusableAnswerError('The job is done, and its answer holds no lyrics.'))
    }
  })
})

describe('the parameters of a NanoGPT image model', () => {
  const imageParameters = (mediaEntry: unknown, kind: 'image' | 'upscale' = 'image') => images.parameters?.(kind, undefined, mediaEntry)
  const withLists = (lists: Record<string, unknown>) => ({ id: 'test-image', supported_parameters: lists })

  it('gives the option lists of the entry, each with the default that the entry tells', () => {
    expect(imageParameters(nanogptImageEntry('gpt-image-2.6-flare'))).toStrictEqual([
      { name: 'size', label: 'Size', options: ['1k', '2k', '4k'], default: '1k' },
      {
        name: 'aspect_ratio',
        label: 'Aspect ratio',
        options: ['1:1', '1:2', '2:1', '1:3', '3:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '9:21', '21:9'],
      },
      { name: 'quality', label: 'Quality', options: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { name: 'background', label: 'Background', options: ['auto', 'opaque', 'transparent'] },
      { name: 'complexity', label: 'Complexity', options: ['low', 'medium', 'high'], default: 'high' },
      { name: 'output_format', label: 'Format', options: ['png', 'jpeg', 'webp', 'gif'] },
    ])
    expect(imageParameters(nanogptImageEntry('kitani/morgana-v1.2'))).toStrictEqual([
      { name: 'quality', label: 'Quality', options: ['low', 'medium', 'high'], default: 'medium' },
      { name: 'output_format', label: 'Format', options: ['png'] },
    ])
    expect(imageParameters(nanogptImageEntry('ideogram/v4/fast'))?.at(-1)).toStrictEqual({ name: 'rendering_speed', label: 'Rendering speed', options: ['TURBO', 'BALANCED', 'QUALITY'] })
  })

  // So that each request has a size that the price table names.
  it('gives a size only for a choice of sizes, with `auto` as the default when it is listed, else the first size', () => {
    expect(imageParameters(nanogptImageEntry('rev-animated'))).toStrictEqual([{
      name: 'size',
      label: 'Size',
      options: ['512x512', '768x768', '512x768', '768x512', '1024x1024', '768x1024', '1024x768', '576x1024', '1024x576'],
      default: '512x512',
    }])
    expect(imageParameters(withLists({ resolutions: ['1024x1024', 'auto'] }))).toStrictEqual([{ name: 'size', label: 'Size', options: ['1024x1024', 'auto'], default: 'auto' }])
    expect([imageParameters(nanogptImageEntry('bria/rmbg-3'), 'upscale'), imageParameters(nanogptImageEntry('Upscaler'), 'upscale')]).toStrictEqual([[], []])
  })

  // Topaz upscales by a factor (`scale`) when the request has no size.
  it('gives no default size and no mode of the upscaler to a model whose sizes have a mode', () => {
    const topaz = imageParameters(nanogptImageEntry('topaz-image-upscale'), 'upscale')

    expect(topaz?.map(({ name }) => name)).toStrictEqual(['size', 'topaz_model', 'output_format'])
    expect([topaz?.[0], topaz?.[2]]).toStrictEqual([{ name: 'size', label: 'Size', options: ['2k', '4k', '8k'] }, { name: 'output_format', label: 'Format', options: ['jpeg', 'png'] }])
  })

  it('gives only the formats that Dez stores, with the first one as the default when the model makes others too', () => {
    expect(imageParameters(withLists({ output_format: ['tiff', 'PNG', 'jpeg'] }))).toStrictEqual([{ name: 'output_format', label: 'Format', options: ['PNG', 'jpeg'], default: 'PNG' }])
  })

  it('names the formats of a model that makes only files that Dez does not store', () => {
    const unstored = (lists: Record<string, unknown>) => images.unstoredOutput?.('image', undefined, withLists(lists))

    expect([unstored({ output_format: ['tiff', 'bmp'] }), unstored({ output_format: ['tiff', 'png'] }), unstored({})]).toStrictEqual(['TIFF or BMP', undefined, undefined])
  })
})

// The most bytes of one image whose data URL fits in the body: the room
// of the files, less the longest head (`data:image/svg+xml;base64,`, 26
// characters), in whole groups of 4 base64 characters.
const MOST_IMAGE_BYTES = 3 * Math.floor((32 * 1024 * 1024 - 256 * 1024 - 26) / 4)

describe('the input images of a NanoGPT image model', () => {
  const rules = (kind: MediaKind, id: string) => nanogptFormat.imageRules?.(kind, undefined, nanogptImageEntry(id))

  it('takes the count of the entry, and the smallest limits of NanoGPT\'s route and of the model\'s provider', () => {
    expect([
      rules('image', 'microsoft/mai-image-2.7'),
      rules('upscale', 'recraft-ai/recraft-vectorize/image-to-vector'),
      rules('upscale', 'topaz-image-upscale'),
    ]).toStrictEqual([
      { maxImages: 5, maxBytes: 6_000_000, size: { minShortSide: 8, maxLongSide: 16384, maxPixels: 4_194_304 } },
      { maxImages: 1, maxBytes: MOST_IMAGE_BYTES, size: { minShortSide: 8, maxLongSide: 4096 } },
      { maxImages: 1, maxBytes: MOST_IMAGE_BYTES, size: { minShortSide: 64, maxLongSide: 16384, maxPixels: 40_000_000 } },
    ])
  })

  it('gives one image of at most the data limit of the docs to an entry with no limits, and none to a model that takes only a text', () => {
    const withImages = { architecture: { input_modalities: ['text', 'image'] }, supported_parameters: { max_input_images: 3 } }

    expect([rules('image', 'SDXL-ArliMix-v1'), rules('upscale', 'Upscaler'), rules('image', 'rev-animated')]).toStrictEqual([
      { maxImages: 1, maxBytes: NANOGPT_MAX_INPUT_BYTES },
      { maxImages: 1, maxBytes: NANOGPT_MAX_INPUT_BYTES },
      undefined,
    ])
    expect(nanogptFormat.imageRules?.('image', undefined, withImages)).toStrictEqual({ maxImages: 3, maxBytes: NANOGPT_MAX_INPUT_BYTES })
  })
})

describe('the request of a NanoGPT image', () => {
  const image = (data: string, mediaType: ImageMediaType = 'image/png') => ({ type: 'image' as const, mediaType, data })

  it('sends the values, the model, and the prompt to the image route of the OpenAI form, on the host of the base URL', () => {
    expect(images.request('image', `${BASE_URL}/`, 'rev-animated', { prompt: 'A red ball', images: [], values: { size: '512x512' } })).toStrictEqual({
      url: 'https://api.nano-gpt.com/v1/images/generations',
      body: { size: '512x512', model: 'rev-animated', prompt: 'A red ball' },
    })
  })

  it('sends one input image in `imageDataUrl`, more in `imageDataUrls`, and no prompt to a model that changes an image', () => {
    expect([
      images.request('upscale', BASE_URL, 'bria/rmbg-3', { prompt: 'Make it larger', images: [image('AAAA')], values: {} }).body,
      images.request('image', BASE_URL, 'microsoft/mai-image-2.7', { prompt: 'Mix them', images: [image('AAAA'), image('BBBB', 'image/jpeg')], values: {} }).body,
    ]).toStrictEqual([
      { model: 'bria/rmbg-3', imageDataUrl: 'data:image/png;base64,AAAA' },
      { model: 'microsoft/mai-image-2.7', prompt: 'Mix them', imageDataUrls: ['data:image/png;base64,AAAA', 'data:image/jpeg;base64,BBBB'] },
    ])
  })

  it('takes an image of the most bytes of the rules, and refuses data URLs that do not fit in the body', () => {
    const send = (...data: string[]) => images.request('upscale', BASE_URL, 'bria/rmbg-3', { prompt: '', images: data.map((one) => image(one, 'image/svg+xml')), values: {} })

    expect(send('A'.repeat(MOST_IMAGE_BYTES / 3 * 4)).body?.imageDataUrl).toHaveLength(MOST_IMAGE_BYTES / 3 * 4 + 26)
    expect(thrownError(() => send('A'.repeat(17_000_000), 'A'.repeat(17_000_000)))).toStrictEqual(new ExplainedError(
      'The images of this request are 32.4 MB as data, and the provider takes at most 31.8 MB of them in one request. Send fewer or smaller images.',
    ))
  })
})

describe('the answer of a NanoGPT image request', () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1])
  const made = { data: [{ b64_json: bytesToBase64(PNG) }] }
  const answer = (value: unknown) => images.parseResponse('image', { status: 200, headers: { 'content-type': 'application/json' } }, new TextEncoder().encode(JSON.stringify(value)))

  // The fields of a live answer (2026-12-08), with a shorter image.
  it('gives each image, and the cost that NanoGPT charged in USD', () => {
    expect(answer({ created: 1796774400, ...made, cost: 0.0017, paymentSource: 'USD', remainingBalance: 4.2, requestId: 'req-1' }))
      .toStrictEqual({ media: [{ bytes: PNG, mediaType: 'image/png' }], cost: 0.0017 })
  })

  it('counts no cost paid in another currency than USD, or not told', () => {
    expect([answer({ ...made, cost: 0.5, paymentSource: 'XNO' }), answer(made)]).toStrictEqual([
      { media: [{ bytes: PNG, mediaType: 'image/png' }] },
      { media: [{ bytes: PNG, mediaType: 'image/png' }] },
    ])
  })

  it('fails an answer with no image, and an image that is only a link', () => {
    expect([
      thrownError(() => answer({ data: [], cost: 0 })),
      thrownError(() => answer({ data: [{ url: 'https://images.example.com/a.png' }] })),
    ]).toStrictEqual([new UnusableAnswerError('The answer holds no image.'), new UnusableAnswerError('The image is not base64 text.')])
  })
})
