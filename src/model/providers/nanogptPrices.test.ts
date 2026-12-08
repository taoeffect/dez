import { describe, expect, it } from 'vitest'
import type { ClipFormat, ImageAnswerFormat, TextFormat } from './mediaFormats'
import { effectiveParameterValues, type ParameterValues } from './modelParameters'
import { inputLengthCost, roundedPrice, type InputLengthPrice } from './modelPrices'
import { nanogptFormat } from './nanogptFormat'
import {
  nanogptImageListPrice,
  nanogptImagePrice,
  nanogptLyricsEntryPrice,
  nanogptLyricsListPrice,
  nanogptMusicEntryPrice,
  nanogptMusicListPrice,
  nanogptSpeechEntryPrice,
  nanogptSpeechListPrice,
  nanogptTranscriptionEntryPrice,
  nanogptTranscriptionListPrice,
  nanogptVideoEntryPrice,
  nanogptVideoListPrice,
} from './nanogptPrices'
import { nanogptAudioEntry, nanogptImageEntry, nanogptVideoEntry } from './testing'

const clips = nanogptFormat.clips as ClipFormat
const texts = nanogptFormat.texts as TextFormat
const images = nanogptFormat.images as ImageAnswerFormat

const WHERE = 'The prices of the model are in `pricing` of `mediaEntry` (model_info with `part: mediaEntry`).'
const priceError = (reason: string) => ({ error: `Dez cannot compute the price of a request with these values: ${reason}. ${WHERE}` })

// The entries of models that the fixture does not hold, with the
// `pricing` objects and the rows of the price of the live list
// (2026-12-07).
const KLING_V26_PRO = {
  id: 'kling-v26-pro',
  pricing: { currency: 'USD', per_duration: { 5: 0.35, 10: 0.7 }, unit: 'per_video', audio_multiplier: 2 },
  supported_parameters: { parameters: { duration: { type: 'select', default: '5', options: [{ value: '5' }, { value: '10' }] }, sound: { type: 'switch', default: true } } },
}
const VEO3 = {
  id: 'veo3-video',
  pricing: { currency: 'USD', with_audio: 4.8, without_audio: 3.2, fixed_duration_seconds: 8 },
  supported_parameters: { parameters: { generateAudio: { type: 'boolean', default: true } } },
}
const HEYGEN_VIDEO = {
  id: 'heygen/heygen-video-1',
  pricing: {
    currency: 'USD',
    per_second_by_mode_and_resolution: {
      text_to_video: { '480p': 0.02, '768p': 0.036 },
      image_to_video: { '480p': 0.02, '768p': 0.036 },
      reference_to_video: { '480p': 0.07, '768p': 0.1 },
    },
    reference_image_price: 0.04,
    supported_durations: [5, 6, 7, 8, 9, 10],
    default_resolution: '768p',
  },
  supported_parameters: { parameters: {
    mode: { type: 'select', default: 'auto', options: [{ value: 'auto' }, { value: 'text-to-video' }, { value: 'image-to-video' }, { value: 'reference-to-video' }] },
    duration: { type: 'select', default: '5', options: [{ value: '5' }, { value: '10' }] },
  } },
}
const LUMA_RAY = {
  id: 'luma/agent/ray/v3.2',
  pricing: { currency: 'USD', per_second_by_resolution: { '540p': 0.1, '720p': 0.2, '1080p': 0.4 }, default_duration: 5, default_resolution: '540p' },
  supported_parameters: { parameters: {
    duration: { type: 'select', default: '5s', options: [{ value: '5s' }, { value: '10s' }] },
    resolution: { type: 'select', default: '540p', options: [{ value: '540p' }, { value: '720p' }, { value: '1080p' }] },
  } },
}
const VEED_REFRAME = {
  id: 'veed/reframe',
  pricing: { currency: 'USD', unit: 'input_video_minute', pricePerMinute: 0.5, minimum: 0.5, maxSeconds: 600, note: 'Billed per started input-video minute.' },
}
const HAILUO = { id: 'minimax-hailuo-23-pro', pricing: { currency: 'USD', per_second: 0.098, supported_durations: [5] } }

// The list price of a model for the default values of its rows, as the
// model check gives it.
function listPrice(mediaEntry: unknown) {
  const values = effectiveParameterValues(clips.parameters('video', undefined, mediaEntry, {}))
  return nanogptFormat.listPrice?.('video', values, undefined, mediaEntry, {})
}

function entryPrice(values: ParameterValues, mediaEntry: unknown) {
  return clips.entryPrice?.('video', values, undefined, mediaEntry, {})
}

describe('the price of a NanoGPT video request by the length that it asks for', () => {
  // copycat/talking: $0.70 a request, plus the rate of the resolution for
  // each second, 8 to 60 seconds billed.
  it('adds the price of a request to the rate of the resolution, for the billed seconds', () => {
    const talking = nanogptVideoEntry('copycat/talking')

    expect(entryPrice({ duration: 15, resolution: '720p' }, talking)).toStrictEqual({ usd: 2.2 })
    expect(entryPrice({ duration: 15 }, talking)).toStrictEqual({ usd: 2.2 })
    expect(entryPrice({ duration: 5, resolution: '480p' }, talking)).toStrictEqual({ usd: 1.1 })
    expect(entryPrice({ duration: 90, resolution: '1080P' }, talking)).toStrictEqual({ usd: 12.7 })
    expect(entryPrice({ duration: 15, resolution: '4k' }, talking)).toStrictEqual(priceError('`per_second_by_resolution` has no price over 0 for the resolution 4k'))
  })

  it('reads a length with its unit, and the default length of a request with none', () => {
    expect(entryPrice({ duration: '10s', resolution: '1080p' }, LUMA_RAY)).toStrictEqual({ usd: 4 })
    expect(entryPrice({}, LUMA_RAY)).toStrictEqual({ usd: 0.5 })
  })

  it('takes the one length of a model with no length row', () => {
    expect(entryPrice({}, HAILUO)).toStrictEqual({ usd: 0.49 })
    expect(entryPrice({}, VEO3)).toStrictEqual(priceError('the prices of `with_audio` and `without_audio` differ by sound, and the request does not tell whether the video has sound'))
  })

  it('reads the price of a length, and a price per video', () => {
    expect(entryPrice({ duration: '5' }, nanogptVideoEntry('bytedance-waver-1.0'))).toStrictEqual({ usd: 0.35 })
    expect(entryPrice({ duration: '10' }, nanogptVideoEntry('bytedance-waver-1.0'))).toStrictEqual(priceError('`per_duration` has no price over 0 for 10 s'))
    expect(entryPrice({}, nanogptVideoEntry('kling-lipsync-t2v'))).toStrictEqual({ usd: 0.14 })
  })

  it('counts the sound of the video', () => {
    expect([true, 'true', false].map((sound) => entryPrice({ duration: '10', sound }, KLING_V26_PRO))).toStrictEqual([{ usd: 1.4 }, { usd: 1.4 }, { usd: 0.7 }])
    expect(entryPrice({ duration: '5' }, KLING_V26_PRO)).toStrictEqual(priceError('the price of a video with sound is `audio_multiplier` times the price, and the request does not tell whether the video has sound'))
    expect([true, false].map((generateAudio) => entryPrice({ generateAudio }, VEO3))).toStrictEqual([{ usd: 4.8 }, { usd: 3.2 }])
  })

  // heygen/heygen-video-1: the mode `auto` lets the model pick the mode
  // from the inputs, and the reference mode costs more.
  it('reads the rate of the mode, and tells the price of a reference image', () => {
    expect(entryPrice({ mode: 'text-to-video', duration: '5' }, HEYGEN_VIDEO)).toStrictEqual({
      usd: 0.18,
      note: 'The price is for a request with no reference image: each reference image adds 0.04 USD.',
    })
    expect(entryPrice({ mode: 'auto', duration: '5' }, HEYGEN_VIDEO))
      .toStrictEqual(priceError('the prices of `per_second_by_mode_and_resolution` differ by mode, and the request leaves the mode to the model'))
  })
})

describe('the price of a NanoGPT video request by the length of its input clip', () => {
  it('reads the input clip from the unit of the price', () => {
    expect(entryPrice({}, nanogptVideoEntry('latentsync'))).toStrictEqual({ byInputLength: { clipKind: 'audio', usdPerSecond: 0.01, stepSeconds: 1, minSeconds: 3 } })
    expect(entryPrice({}, VEED_REFRAME)).toStrictEqual({ byInputLength: { clipKind: 'video', usdPerSecond: roundedPrice(0.5 / 60), stepSeconds: 60, minUsd: 0.5 } })
    expect(entryPrice({ resolution: '720p' }, nanogptVideoEntry('longcat-avatar-1.6')))
      .toStrictEqual({ byInputLength: { clipKind: 'audio', usdPerSecond: 0.08, stepSeconds: 1, minSeconds: 3, maxSeconds: 64 } })
  })

  // Their units tell no input clip, but their table rows do
  // (`NANOGPT_VIDEO_INPUTS`).
  it('reads the input clip of a model whose unit does not tell it from its table row', () => {
    expect(entryPrice({ resolution: '720p' }, nanogptVideoEntry('longcat-avatar')))
      .toStrictEqual({ byInputLength: { clipKind: 'audio', usdPerSecond: 0.08, stepSeconds: 1, minSeconds: 3, maxSeconds: 120 } })
    expect(entryPrice({}, nanogptVideoEntry('veed/dubbing'))).toStrictEqual({ byInputLength: { clipKind: 'video', usdPerSecond: 0.11, stepSeconds: 1, minUsd: 0.11 } })
    expect(entryPrice({}, nanogptVideoEntry('ai-video-editor/video-translator')))
      .toStrictEqual({ byInputLength: { clipKind: 'video', usdPerSecond: roundedPrice(0.425 / 60), stepSeconds: 60, minUsd: 0.425 } })
  })
})

describe('the NanoGPT video models that have no price', () => {
  it.each([
    ['heygen/avatar-6', 'the price is by the unit `generated_video_second`, and no data tells how many of them a request takes'],
    ['minimax/h3-lite', 'the model tells only a least price (`minimum`), and its note tells that the price comes from the length and the resolution of the request'],
    ['tbc/mischief-1', 'no data tells the rule of the prices `per_requested_second`, `durations_seconds`, `default_duration_seconds`'],
    ['longstories/story-fast', '`per_second` is no price over 0'],
    // Many lengths, and no row of the length of the request.
    ['kling-v2-avatar-pro', 'the price is by the length, and the request has no length (`duration`)'],
    // Two speech clips: their lengths add up, or the longer counts.
    ['longcat-avatar-1.5/multi', 'the price is by the length, and the request has no length (`duration`)'],
  ])('gives %s no price', (id, reason) => {
    const entry = nanogptVideoEntry(id)

    expect(entryPrice({}, entry)).toStrictEqual(priceError(reason))
    expect(listPrice(entry)).toBeUndefined()
  })

  it('gives no price of an entry with no prices', () => {
    expect(nanogptVideoEntryPrice({}, { id: 'test-model' })).toBeUndefined()
    expect(nanogptVideoListPrice({}, { id: 'test-model' })).toBeUndefined()
  })

  // A price without the fee, the least price, or the least length can be
  // too low.
  it.each(['fixed_per_request', 'minimum', 'minimum_billable_duration'])('gives no price when `%s` is no number', (key) => {
    const entry = { ...HAILUO, pricing: { ...HAILUO.pricing, [key]: { '720p': 0.5 } } }

    expect(entryPrice({}, entry)).toStrictEqual(priceError(`\`${key}\` is no number of 0 or more`))
    expect(listPrice(entry)).toBeUndefined()
  })
})

describe('the list price of a NanoGPT video model', () => {
  it('gives the price of one clip with the default values, with the length and the resolution in its note', () => {
    expect(listPrice(nanogptVideoEntry('copycat/talking'))).toStrictEqual({ unit: 'clip', usd: 2.2, note: '15 s, 720p' })
    expect(listPrice(LUMA_RAY)).toStrictEqual({ unit: 'clip', usd: 0.5, note: '5 s, 540p' })
    expect(listPrice(HAILUO)).toStrictEqual({ unit: 'clip', usd: 0.49, note: '5 s' })
    expect(listPrice(KLING_V26_PRO)).toStrictEqual({ unit: 'clip', usd: 0.7, note: '5 s' })
  })

  it('gives the rate of a price by the length of an input clip, with its rule', () => {
    expect(listPrice(nanogptVideoEntry('latentsync'))).toStrictEqual({ unit: 'second', usd: 0.01, note: 'input audio, whole seconds, at least 3 s billed' })
    expect(listPrice(nanogptVideoEntry('longcat-avatar'))).toStrictEqual({ unit: 'second', usd: 0.04, note: '480p, input audio, whole seconds, 3–120 s billed' })
    expect(listPrice(VEED_REFRAME)).toStrictEqual({ unit: 'second', usd: roundedPrice(0.5 / 60), note: 'input video, started minutes, at least $0.50' })
  })

  it('tells the price of a reference image, and gives none when the mode picks the rate', () => {
    expect(nanogptVideoListPrice({ mode: 'image-to-video', duration: '5' }, HEYGEN_VIDEO)).toStrictEqual({ unit: 'clip', usd: 0.18, note: '5 s, 768p; +$0.04 per reference image' })
    expect(listPrice(HEYGEN_VIDEO)).toBeUndefined()
  })
})

// The `pricing` objects of speech entries of the live audio list
// (2026-12-07).
const speechEntry = (id: string, pricing: Record<string, unknown>) => ({ id, pricing, supported_parameters: {} })
const KOKORO = speechEntry('Kokoro-82m', { per_thousand_chars: 0.0017, currency: 'USD' })
const MUREKA = speechEntry('mureka/api/generate/speech', { per_generation: 0.08169999999999998, currency: 'USD' })
const VIBEVOICE = speechEntry('microsoft/vibevoice', { per_generation: 0.15, per_thousand_chars: 0, currency: 'USD' })

describe('the prices of a NanoGPT speech model', () => {
  const speechEntryPrice = (mediaEntry: unknown) => clips.entryPrice?.('tts', {}, undefined, mediaEntry, {})
  const speechListPrice = (mediaEntry: unknown) => nanogptFormat.listPrice?.('tts', {}, undefined, mediaEntry, {})

  // The quote of a request counts the characters of its text at the list
  // price (`textLengthCost`).
  it('gives a price per 1000 characters as a list price per 1M characters, and no price of one request', () => {
    expect(speechListPrice(KOKORO)).toStrictEqual({ unit: 'character', usd: 1.7 })
    expect(speechEntryPrice(KOKORO)).toBeUndefined()
  })

  // Mureka charges at most the price of its entry (`NANOGPT_SPEECH_FACTS`).
  it('gives a price per request as the price of one clip, with the note of the model\'s row', () => {
    expect(speechEntryPrice(MUREKA)).toStrictEqual({ usd: 0.0817, note: 'at most; billed by the length of the speech' })
    expect(speechListPrice(MUREKA)).toStrictEqual({ unit: 'clip', usd: 0.0817, note: 'at most; billed by the length of the speech' })
    expect(speechEntryPrice(VIBEVOICE)).toStrictEqual({ usd: 0.15 })
    expect(speechListPrice(VIBEVOICE)).toStrictEqual({ unit: 'clip', usd: 0.15 })
  })

  it.each([
    ['a price per 1000 bytes', { per_thousand_utf8_bytes: 0.0255, currency: 'USD' }],
    ['token prices', { prompt: 0.391, completion: 3.179, currency: 'USD', unit: 'per_million_tokens', usage_source: 'provider_task_finished' }],
    ['two rates over 0', { per_generation: 0.15, per_thousand_chars: 0.01, currency: 'USD' }],
    ['another currency', { per_thousand_chars: 0.0017, currency: 'EUR' }],
    ['no rate over 0', { per_thousand_chars: 0, currency: 'USD' }],
  ])('gives no price for %s', (_name, pricing) => {
    const entry = speechEntry('test-speech', pricing)

    expect([speechEntryPrice(entry), speechListPrice(entry)]).toStrictEqual([undefined, undefined])
  })

  it('gives no price of an entry with no prices', () => {
    expect([nanogptSpeechEntryPrice({ id: 'test-speech' }), nanogptSpeechListPrice({ id: 'test-speech' })]).toStrictEqual([undefined, undefined])
  })
})

// The `pricing` objects of music entries of the live audio list
// (2026-12-07).
const musicEntry = (id: string, pricing: Record<string, unknown>) => ({ id, pricing, supported_parameters: {} })
const ELEVENLABS_V2 = musicEntry('elevenlabs/music/v2', {
  per_billing_interval: 0.75,
  billing_interval_seconds: 60,
  billing_interval_label: 'started minute',
  minimum: 0.75,
  currency: 'USD',
})
const ACE_STEP = musicEntry('ACE-Step', { per_second: 0.0004, minimum: 0.05, currency: 'USD' })
const ACE_TURBO = musicEntry('ACE-Step-v1.5-Turbo', { per_second: 0.0001, minimum: 0, currency: 'USD' })
const MIRELO = musicEntry('mirelo-ai/sfx1.6/text-to-audio', { per_second: 0.01, minimum: 0.01, currency: 'USD', multiplier_parameter: 'num_samples', multiplier_min: 1, multiplier_max: 4 })
const MUREKA_SONG = musicEntry('mureka-ai/mureka-v7.6/generate-song', { per_generation: 0.045, currency: 'USD', multiplier_parameter: 'number_of_songs' })
const YUE = musicEntry('yue2-3b/text-to-music', { per_generation: 0.1, currency: 'USD' })
const XL = musicEntry('ACE-Step-v1.5-XL-Turbo', {
  billing: 'compute',
  currency: 'USD',
  default_prepaid_ceiling: 0.00528,
  ceiling_step_parameter: 'steps',
  reconciliation: 'reported_provider_cost_with_10_percent_markup_capped_at_prepaid_ceiling',
})
// Elevenlabs Sound Effects V3: a price per whole second, with its length
// rows.
const SFX_V3 = {
  id: 'elevenlabs/sound-effects/v3',
  pricing: {
    per_second: 0.002,
    minimum: 0,
    currency: 'USD',
    billing_unit: 'second',
    billing_basis: 'requested_seconds_or_output_seconds',
    rounding: 'whole_seconds_including_codec_padding_when_output_billed',
    reservation: 'ceil(requested_seconds) + 1; automatic: 31',
    reconciled_on_completion: true,
  },
  supported_parameters: {
    duration: { label: 'Duration (seconds)', type: 'number', default: 5, min: 0.5, max: 30, step: 0.1 },
    automatic_duration: { label: 'Automatic duration', type: 'boolean', default: false },
  },
}

describe('the prices of a NanoGPT music model', () => {
  const musicEntryPrice = (values: ParameterValues, mediaEntry: unknown) => clips.entryPrice?.('music', values, undefined, mediaEntry, {})
  const musicListPrice = (mediaEntry: unknown) => nanogptFormat.listPrice?.('music', {}, undefined, mediaEntry, {})

  // Live: $0.05 for 5 s of elevenlabs/music, $0.0031 for 31 s of ACE-Step
  // v1.5 Turbo, $0.04 for two clips of 2 s of Mirelo.
  it('gives the price of a length by the second, by the started step, and at least the least price', () => {
    expect(musicEntryPrice({ duration: 31 }, ACE_TURBO)).toStrictEqual({ usd: 0.0031 })
    expect(musicEntryPrice({ duration: 5 }, ACE_STEP)).toStrictEqual({ usd: 0.05 })
    expect(musicEntryPrice({ duration: 200 }, ACE_STEP)).toStrictEqual({ usd: 0.08 })
    expect(musicEntryPrice({ duration: 61 }, ELEVENLABS_V2)).toStrictEqual({ usd: 1.5 })
    expect(musicEntryPrice({ duration: 3 }, ELEVENLABS_V2)).toStrictEqual({ usd: 0.75 })
  })

  it('multiplies the price of one clip by the count of clips of the field that the prices name', () => {
    expect(musicEntryPrice({ duration: 2, num_samples: 2 }, MIRELO)).toStrictEqual({ usd: 0.04 })
    expect(musicEntryPrice({ number_of_songs: 3 }, MUREKA_SONG)).toStrictEqual({ usd: 0.135 })
    expect(musicEntryPrice({}, MUREKA_SONG)).toStrictEqual({ usd: 0.045 })
    expect(musicEntryPrice({}, YUE)).toStrictEqual({ usd: 0.1 })
    expect(musicEntryPrice({ number_of_songs: 1.5 }, MUREKA_SONG))
      .toStrictEqual(priceError('the price is per clip, and the count of clips (`number_of_songs`) is no whole number over 0'))
  })

  it('gives the list price per clip, or per second with its step and its least price', () => {
    expect(musicListPrice(MUREKA_SONG)).toStrictEqual({ unit: 'clip', usd: 0.045 })
    expect(musicListPrice(ACE_STEP)).toStrictEqual({ unit: 'second', usd: 0.0004, note: 'at least $0.05' })
    expect(musicListPrice(ACE_TURBO)).toStrictEqual({ unit: 'second', usd: 0.0001 })
    expect(musicListPrice(ELEVENLABS_V2)).toStrictEqual({ unit: 'second', usd: roundedPrice(0.75 / 60), note: 'started minutes, at least $0.75' })
  })

  // A model with no default length makes a length that no data tells.
  it('gives no price of a request with no length when the price is by the length', () => {
    expect(musicEntryPrice({}, ACE_STEP)).toStrictEqual(priceError('the price is by the length, and the request has no length (`duration`)'))
  })

  // Live: $0.004 for 2 s of V3, after NanoGPT gave back the second more
  // that the submit held. With an automatic length, the model picks it.
  it('counts started seconds of a model billed by whole seconds, and gives no price when the model picks the length', () => {
    const values = (chosen: Record<string, unknown>) => effectiveParameterValues(clips.parameters('music', undefined, SFX_V3, {}), chosen)

    expect(musicEntryPrice(values({ duration: 2 }), SFX_V3)).toStrictEqual({ usd: 0.004 })
    expect(musicEntryPrice(values({ duration: 2.3 }), SFX_V3)).toStrictEqual({ usd: 0.006 })
    expect(musicEntryPrice(values({ automatic_duration: true }), SFX_V3)).toStrictEqual(priceError('the price is by the length, and the request has no length (`duration`)'))
    expect(musicListPrice(SFX_V3)).toStrictEqual({ unit: 'second', usd: 0.002, note: 'whole seconds' })
  })

  it.each([
    // HeartMuLa.
    ['a least price with no rate', { per_second: 0, minimum: 0.1, currency: 'USD' }, 'the model tells only a least price ($0.10, `minimum`), and no rate over 0'],
    ['no rate over 0', { per_generation: 0, currency: 'USD' }, 'the model tells no rate over 0'],
    ['two rates over 0', { per_generation: 0.1, per_second: 0.01, currency: 'USD' }, 'the model tells several rates (`per_generation`, `per_second`), and no data tells which one applies'],
    ['another currency', { per_generation: 0.1, currency: 'EUR' }, 'the prices are in EUR, not in USD'],
    ['a rule that Dez does not know', { per_generation: 0.1, per_token: 0.01, currency: 'USD' }, 'no data tells the rule of the prices `per_token`'],
    ['a step that is no number', { per_billing_interval: 0.75, billing_interval_seconds: 0, currency: 'USD' }, '`billing_interval_seconds` is no number over 0'],
    ['a unit of the bill that Dez does not know', { per_second: 0.002, billing_unit: 'minute', currency: 'USD' }, 'no data tells the rule of `billing_unit` "minute"'],
    ['a basis of the bill that Dez does not know', { per_second: 0.002, billing_basis: 'tokens', currency: 'USD' }, 'no data tells the rule of `billing_basis` "tokens"'],
    ['a rounding that Dez does not know', { per_second: 0.002, rounding: 'nearest_second', currency: 'USD' }, 'no data tells the rule of `rounding` "nearest_second"'],
    ['a unit of the bill with no rate per second', { per_generation: 0.1, billing_unit: 'second', currency: 'USD' }, '`billing_unit` goes with no rate per second'],
    ['a least price that is no number', { per_second: 0.01, minimum: { short: 0.1 }, currency: 'USD' }, '`minimum` is no number of 0 or more'],
  ])('gives no price for %s', (_name, pricing, reason) => {
    const entry = musicEntry('test-music', pricing)

    expect([musicEntryPrice({ duration: 10 }, entry), musicListPrice(entry)]).toStrictEqual([priceError(reason), undefined])
  })

  // NanoGPT tells the cost of the compute only when the job ends.
  it('gives no price of a model billed by its compute, and tells what the submit holds', () => {
    expect(musicEntryPrice({}, XL)).toStrictEqual(priceError('the price is the cost of the compute of the job, which NanoGPT tells only when the job ends (`billing` `compute`); the submit holds $0.00528 for the default values (`default_prepaid_ceiling`)'))
    expect(musicListPrice(XL)).toBeUndefined()
  })

  it('gives no price of an entry with no prices', () => {
    expect([nanogptMusicEntryPrice({}, { id: 'test-music' }), nanogptMusicListPrice({ id: 'test-music' })]).toStrictEqual([undefined, undefined])
  })
})

describe('the prices of a NanoGPT transcription model', () => {
  const textEntryPrice = (id: string) => texts.entryPrice?.('transcription', {}, undefined, nanogptAudioEntry(id), {})
  const textListPrice = (id: string) => nanogptFormat.listPrice?.('transcription', {}, undefined, nanogptAudioEntry(id), {})
  const byLength = (usdPerSecond: number, more: Partial<InputLengthPrice> = {}) => ({ byInputLength: { clipKind: 'audio', usdPerSecond, stepSeconds: 1, ...more } })

  it('gives a price per minute as a price per second of the input clip, by whole seconds', () => {
    expect(textEntryPrice('whisper-1')).toStrictEqual(byLength(0.00017))
    expect(textListPrice('whisper-1')).toStrictEqual({ unit: 'second', usd: 0.00017, note: 'input audio, whole seconds' })
  })

  // Dez counts started steps for each rounding of the entries, so that no
  // price is too low by the rounding.
  it('takes the price per second, the step of the bill, and the least and the most seconds billed', () => {
    const perSecond = roundedPrice(0.01 / 60)
    const scribe = textEntryPrice('elevenlabs/scribe-v3')

    expect(textEntryPrice('qwen/qwen3-asr-0.6b')).toStrictEqual(byLength(0.00000333))
    expect(scribe).toStrictEqual(byLength(perSecond, { minSeconds: 10, maxSeconds: 3600 }))
    expect(textListPrice('elevenlabs/scribe-v3')).toStrictEqual({ unit: 'second', usd: perSecond, note: 'input audio, whole seconds, 10–3600 s billed' })
    const price = scribe !== undefined && 'byInputLength' in scribe ? scribe.byInputLength : undefined
    expect([4, 20.2].map((seconds) => inputLengthCost(price, [{ kind: 'audio', seconds }]))).toStrictEqual([roundedPrice(10 * perSecond), roundedPrice(21 * perSecond)])
  })

  it('gives the price per request of a model that writes down lyrics', () => {
    const reader = 'mureka-ai/mureka-v7.6/recognize-song'
    expect([textEntryPrice(reader), textListPrice(reader)]).toStrictEqual([{ usd: 0.03 }, { unit: 'clip', usd: 0.03 }])
  })

  it.each([
    ['a rule that Dez does not know', { per_minute: 0.01, per_token: 0.001, currency: 'USD' }],
    ['another currency', { per_minute: 0.01, currency: 'EUR' }],
    ['a rounding that Dez does not know', { per_minute: 0.01, rounding: 'floor', currency: 'USD' }],
    ['a price per request beside a rate', { per_generation: 0.03, per_minute: 0.01, currency: 'USD' }],
    ['no rate over 0', { per_minute: 0, currency: 'USD' }],
    ['a least length that is no number', { per_minute: 0.01, minimum_billable_seconds: 'ten', currency: 'USD' }],
    ['a step of the bill that is no number over 0', { per_minute: 0.01, billing_increment_seconds: 0, currency: 'USD' }],
  ])('gives no price for %s', (_name, pricing) => {
    const entry = { id: 'test-stt', pricing }
    expect([nanogptTranscriptionEntryPrice(entry), nanogptTranscriptionListPrice(entry)]).toStrictEqual([undefined, undefined])
  })
})

describe('the prices of a NanoGPT model that writes lyrics', () => {
  const lyricsEntry = (pricing: Record<string, unknown>) => ({ id: 'test-lyrics', category: 'audio_lyrics', pricing, supported_parameters: {} })

  // Live: each check cost the price of its entry.
  it('gives the price per request of the entry', () => {
    const entry = nanogptAudioEntry('mureka-ai/generate-lyrics')

    expect(texts.entryPrice?.('lyrics', {}, undefined, entry, {})).toStrictEqual({ usd: 0.015 })
    expect(nanogptFormat.listPrice?.('lyrics', {}, undefined, entry, {})).toStrictEqual({ unit: 'request', usd: 0.015 })
  })

  it.each([
    ['a rule that Dez does not know', { per_generation: 0.01, per_token: 0.001, currency: 'USD' }],
    ['another currency', { per_generation: 0.01, currency: 'EUR' }],
    ['no rate over 0', { per_generation: 0, currency: 'USD' }],
  ])('gives no price for %s', (_name, pricing) => {
    expect([nanogptLyricsEntryPrice(lyricsEntry(pricing)), nanogptLyricsListPrice(lyricsEntry(pricing))]).toStrictEqual([undefined, undefined])
  })
})

describe('the prices of a NanoGPT image model', () => {
  const quote = (values: ParameterValues, mediaEntry: unknown) => images.quote?.usd('image', values, { entry: undefined, mediaEntry, records: undefined, priceAnswer: undefined })
  // The list price for the default values of the model's parameters.
  const listPrice = (id: string, kind: 'image' | 'upscale' = 'image') => {
    const mediaEntry = nanogptImageEntry(id)
    return nanogptFormat.listPrice?.(kind, effectiveParameterValues(images.parameters?.(kind, undefined, mediaEntry) ?? []), undefined, mediaEntry, {})
  }
  const priced = (pricing: Record<string, unknown>) => ({ id: 'test-image', pricing })

  // Live: rev-animated at 512x512 cost $0.0017.
  it('gives the price of the size of the request, else of `auto`, else the one price of every size', () => {
    expect([
      quote({ size: '512x512' }, nanogptImageEntry('rev-animated')),
      quote({ size: '2048x2048' }, nanogptImageEntry('boltning')),
      quote({}, nanogptImageEntry('bria/rmbg-3')),
      quote({}, nanogptImageEntry('Upscaler')),
      quote({ size: '2048x2048' }, priced({ per_image: { '1024*1024': 0.01, '2048*2048': 0.04 }, currency: 'USD' })),
    ]).toStrictEqual([0.0017, 0.0068, 0.018, 0.005, 0.04])
  })

  it('takes the table of the rendering speed of the request, and `per_image` with no speed', () => {
    const ideogram = nanogptImageEntry('ideogram/v4/fast')

    expect([
      quote({ size: '2048x2048', rendering_speed: 'TURBO' }, ideogram),
      quote({ size: '2048x2048' }, ideogram),
      quote({ rendering_speed: 'QUALITY' }, ideogram),
      quote({ rendering_speed: 'SLOW' }, ideogram),
    ]).toStrictEqual([0.021, 0.042, 0.0175, undefined])
  })

  it('gives the list price per image, with the size and the speed in its note when the price depends on them', () => {
    expect([
      listPrice('rev-animated'),
      listPrice('boltning'),
      listPrice('ideogram/v4/fast'),
      listPrice('bria/rmbg-3', 'upscale'),
      listPrice('kitani/morgana-v1.2'),
    ]).toStrictEqual([
      { unit: 'image', usd: 0.0017 },
      { unit: 'image', usd: 0.0051, note: '1024x1024' },
      { unit: 'image', usd: 0.010499, note: '1024x1024' },
      { unit: 'image', usd: 0.018 },
      { unit: 'image', usd: 0.01 },
    ])
    expect(nanogptImageListPrice({ size: '1024x1024', rendering_speed: 'TURBO' }, nanogptImageEntry('ideogram/v4/fast'))).toStrictEqual({ unit: 'image', usd: 0.00525, note: '1024x1024, TURBO' })
  })

  // Token prices (gpt-image), a bill by blocks of megapixels (Topaz), and
  // a tier that no request field chooses (Recraft `pro`, MAI `flash`).
  it.each([
    ['gpt-image-2.6-flare', 'image'],
    ['topaz-image-upscale', 'upscale'],
    ['recraft-ai/recraft-vectorize/image-to-vector', 'upscale'],
    ['microsoft/mai-image-2.7', 'image'],
  ] as const)('gives no price of %s, whose prices Dez cannot count', (id, kind) => {
    expect([quote({}, nanogptImageEntry(id)), listPrice(id, kind)]).toStrictEqual([undefined, undefined])
  })

  it.each([
    ['another currency', { per_image: { auto: 0.01 }, currency: 'EUR' }],
    ['an empty table', { per_image: {}, currency: 'USD' }],
    ['sizes of more than one price and no size of the request', { per_image: { '512x512': 0.01, '1024x1024': 0.02 }, currency: 'USD' }],
    ['a price that is no number', { per_image: { a: 0.01, b: 'free' }, currency: 'USD' }],
    // Cropper and auto-image-selection.
    ['a price of 0', { per_image: { auto: 0 }, currency: 'USD' }],
    ['a price by the count of reference images', { per_image: { auto: 0.01 }, per_image_with_references: { auto: 0.02 }, currency: 'USD' }],
  ])('gives no price for %s', (_name, pricing) => {
    expect([nanogptImagePrice({}, priced(pricing)), nanogptImageListPrice({}, priced(pricing))]).toStrictEqual([undefined, undefined])
  })
})
