import type { ClipEntryPrice } from './mediaFormats'
import { lengthSeconds, videoPriceError } from './mediaFormatParts'
import type { ParameterValues } from './modelParameters'
import { billingStepText, inputLengthText, priceNumber, roundedPrice, unitPrice, usdText, type InputLengthPrice, type ModelPrice } from './modelPrices'
import { isRecord, ownEntry, valueAtPath } from './modelParsing'
import { NANOGPT_SPEECH_FACTS, NANOGPT_VIDEO_INPUTS } from './nanogptModels'

// The prices of the NanoGPT video models, from the `pricing` object of
// their entries in the video list. The objects have many shapes: a rate
// per second (one rate, or rates by resolution, by mode, or by sound), a
// price by length, or a price per video; with a price for each request, a
// least price, a factor for sound, and the lengths that count. Dez reads
// only the keys whose rule it knows (`KNOWN_KEYS`): an object with another
// key gives no price, as that key can change the price in a way that Dez
// does not count, and the error tells the calling model to read `pricing`
// itself. A price never comes from a guess: a rate of 0, a least price
// with no rate (`minimum`, with a `note` that tells "the generation
// quote"), and a unit whose count Dez cannot tell (`job`: a live quote of
// the input video, which needs a public link of it) are no price.
//
// Most models bill the length that the request asks for (`duration`).
// Some bill the length of an input clip: their `unit` tells it, or their
// row in `NANOGPT_VIDEO_INPUTS` (`priceBy`). Dez knows that length only
// when it has read the clip, so their price is an `InputLengthPrice`.
// https://docs.nano-gpt.com/api-reference/endpoint/video-models.md
// https://api.nano-gpt.com/api/v1/video-models?detailed=true (2026-12-07)

type Pricing = Record<string, unknown>

// The price of one request with the values of a call, with the facts that
// a list price tells in its note: the length and the resolution that the
// price is for, and the price of each reference image.
type VideoPrice =
  | { usd: number, seconds?: number, resolution?: string, referenceImageUsd?: number }
  | { byInputLength: InputLengthPrice, resolution?: string, referenceImageUsd?: number }
  | { error: string }

const WHERE = 'The prices of the model are in `pricing` of `mediaEntry` (model_info with `part: mediaEntry`).'

function priceError(reason: string): { error: string } {
  return videoPriceError(reason, WHERE)
}

// The keys of `pricing` whose rule Dez knows. The texts (`billing`,
// `note`) tell the rules for people; the limits of a request or of its
// input are in the parameters and the clip rules of the model.
const KNOWN_KEYS: ReadonlySet<string> = new Set([
  'currency', 'unit', 'billing', 'note',
  'per_second', 'per_second_by_resolution', 'per_second_by_mode_and_resolution',
  'with_audio_per_second_by_resolution', 'without_audio_per_second_by_resolution',
  'pricePerSecond', 'pricePerMinute', 'per_duration', 'per_video', 'with_audio', 'without_audio',
  'fixed_per_request', 'minimum', 'audio_multiplier', 'audio_surcharge', 'reference_image_price',
  'minimum_billable_duration', 'maximum_billable_duration', 'supported_durations', 'default_duration', 'default_resolution', 'fixed_duration_seconds',
  'min_duration', 'max_duration', 'maxSeconds', 'maxMinutes', 'maximum_input_audio_seconds', 'variant',
])

// The rates of `pricing`, each with the keys that it needs: a request has
// the price of the one rate of its model.
const RATES: readonly (readonly string[])[] = [
  ['per_second'],
  ['per_second_by_resolution'],
  ['per_second_by_mode_and_resolution'],
  ['with_audio_per_second_by_resolution', 'without_audio_per_second_by_resolution'],
  ['pricePerSecond'],
  ['pricePerMinute'],
  ['per_duration'],
  ['per_video'],
  ['with_audio', 'without_audio'],
]

// The units of a price by the length that the request asks for, or by the
// request.
const REQUEST_UNITS: ReadonlySet<unknown> = new Set(['per_video', 'per_second', 'USD/requested_second', 'USD/clip'])

// The switch of the sound of a video, by the name of its request field.
const SOUND_FIELDS = ['generateAudio', 'generate_audio', 'enable_audio', 'sound']

const code = (key: string) => `\`${key}\``

// A rate of `pricing`: a price over 0. A rate of 0 is no price.
function rateNumber(value: unknown): number | undefined {
  const rate = priceNumber(value)
  return rate !== undefined && rate > 0 ? rate : undefined
}

function keyRate(pricing: Pricing, key: string): number | { error: string } {
  return rateNumber(pricing[key]) ?? priceError(`${code(key)} is no price over 0`)
}

// A term of `pricing` that raises the price (a fee of each request, a
// least price, a least length): 0 when the entry has none. A value that is
// no number of 0 or more gives no price, as the price without the term
// can be too low.
function priceTerm(pricing: Pricing, key: string): number | { error: string } {
  if (!Object.hasOwn(pricing, key)) return 0
  return priceNumber(pricing[key]) ?? priceError(`${code(key)} is no number of 0 or more`)
}

// The seconds of a length: a number, or a text such as `5` or `5s`.
function secondsOf(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const seconds = lengthSeconds(value)
  return Number.isFinite(seconds) ? seconds : undefined
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

// Whether the video of a request has sound: the value of the first sound
// switch of the model's rows (a switch, or the text `true` or `false`);
// undefined for a model with no such row, or a request with no value.
function requestSound(values: ParameterValues, mediaEntry: unknown): boolean | undefined {
  const rows = valueAtPath(mediaEntry, 'supported_parameters.parameters')
  const field = SOUND_FIELDS.find((name) => isRecord(rows) && Object.hasOwn(rows, name))
  const value = field === undefined ? undefined : values[field]
  return value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined
}

// The length in seconds that a request asks for: the value of its
// `duration` row, else the default length of `pricing`. A model with no
// such row makes a video of one length: `fixed_duration_seconds`, or the
// only length of `supported_durations`. Else undefined: the default
// length of `pricing` alone is not the length of the video (an avatar
// model makes a video as long as its speech).
function requestSeconds(pricing: Pricing, values: ParameterValues, mediaEntry: unknown): number | undefined {
  const rows = valueAtPath(mediaEntry, 'supported_parameters.parameters')
  if (isRecord(rows) && Object.hasOwn(rows, 'duration')) return secondsOf(values.duration ?? pricing.default_duration)
  const fixed = secondsOf(pricing.fixed_duration_seconds)
  if (fixed !== undefined) return fixed
  const listed = pricing.supported_durations
  return Array.isArray(listed) && listed.length === 1 ? secondsOf(listed[0]) : undefined
}

// The rate of `table` (rates by resolution, at `key`) for `resolution`.
// The names compare with no case (`2K`, `2k`). With no resolution, the
// rate only when all are the same.
function resolutionRate(table: unknown, resolution: string | undefined, key: string): number | { error: string } {
  if (!isRecord(table)) return priceError(`${code(key)} is no table of prices by resolution`)
  const rates = new Map(Object.entries(table).map(([name, value]) => [name.toLowerCase(), rateNumber(value)]))
  if (resolution === undefined) {
    const distinct = new Set(rates.values())
    const [only] = distinct
    return distinct.size === 1 && only !== undefined ? only : priceError(`the prices of ${code(key)} differ by resolution, and the request has no resolution`)
  }
  return rates.get(resolution.toLowerCase()) ?? priceError(`${code(key)} has no price over 0 for the resolution ${resolution}`)
}

// The rate of `per_second_by_mode_and_resolution` (tables by resolution,
// by mode) for the mode of a request (`text-to-video` is the key
// `text_to_video`) and `resolution`. With no mode, or the mode `auto`
// (the model picks it from the inputs), the rate only when all the modes
// have the same one.
function modeRate(table: unknown, mode: unknown, resolution: string | undefined): number | { error: string } {
  const key = 'per_second_by_mode_and_resolution'
  if (!isRecord(table)) return priceError(`${code(key)} is no table of prices by mode`)
  const named = typeof mode === 'string' && mode !== 'auto' ? mode.replaceAll('-', '_') : undefined
  if (named !== undefined) {
    return Object.hasOwn(table, named) ? resolutionRate(table[named], resolution, key) : priceError(`${code(key)} has no prices of the mode ${String(mode)}`)
  }
  const rates = Object.values(table).map((rows) => resolutionRate(rows, resolution, key))
  const [first] = rates
  return typeof first === 'number' && rates.every((rate) => rate === first)
    ? first
    : priceError(`the prices of ${code(key)} differ by mode, and the request leaves the mode to the model`)
}

// The one of two prices that the sound of a request picks; with no known
// sound, the price only when both are the same.
function soundRate(sound: boolean | undefined, withSound: number | { error: string }, withoutSound: number | { error: string }, keys: string): number | { error: string } {
  if (sound !== undefined) return sound ? withSound : withoutSound
  return typeof withSound === 'number' && withSound === withoutSound
    ? withSound
    : priceError(`the prices of ${keys} differ by sound, and the request does not tell whether the video has sound`)
}

// The factor of the price of a video with sound (`audio_multiplier`); 1
// for a model with none, and for a video with no sound.
function soundFactor(pricing: Pricing, sound: boolean | undefined): number | { error: string } {
  if (!Object.hasOwn(pricing, 'audio_multiplier')) return 1
  const factor = rateNumber(pricing.audio_multiplier)
  if (factor === undefined) return priceError(`${code('audio_multiplier')} is no number over 0`)
  if (factor === 1 || sound === false) return 1
  return sound ? factor : priceError(`the price of a video with sound is ${code('audio_multiplier')} times the price, and the request does not tell whether the video has sound`)
}

// The rate of a request: a price per second (counted in whole steps of
// `stepSeconds`), with the resolution that it is for; or a price per
// request, for the length that the request asks for (`seconds`).
type Rate = { perSecond: number, stepSeconds: number, resolution?: string } | { perRequest: number }

function pricingRate(pricing: Pricing, rateKeys: readonly string[], values: ParameterValues, sound: boolean | undefined, seconds: number | undefined, resolution: string | undefined): Rate | { error: string } {
  const perSecond = (rate: number | { error: string }, used?: string): Rate | { error: string } => (typeof rate === 'number'
    ? { perSecond: rate, stepSeconds: 1, ...(used !== undefined && { resolution: used }) }
    : rate)
  const perRequest = (rate: number | { error: string }): Rate | { error: string } => (typeof rate === 'number' ? { perRequest: rate } : rate)
  switch (rateKeys[0]) {
    case 'per_second':
    case 'pricePerSecond':
      return perSecond(keyRate(pricing, rateKeys[0]))
    case 'pricePerMinute': {
      const rate = keyRate(pricing, 'pricePerMinute')
      return typeof rate === 'number' ? { perSecond: rate / 60, stepSeconds: 60 } : rate
    }
    case 'per_second_by_resolution':
      return perSecond(resolutionRate(pricing.per_second_by_resolution, resolution, 'per_second_by_resolution'), resolution)
    case 'per_second_by_mode_and_resolution':
      return perSecond(modeRate(pricing.per_second_by_mode_and_resolution, values.mode, resolution), resolution)
    case 'with_audio_per_second_by_resolution':
      return perSecond(soundRate(
        sound,
        resolutionRate(pricing.with_audio_per_second_by_resolution, resolution, 'with_audio_per_second_by_resolution'),
        resolutionRate(pricing.without_audio_per_second_by_resolution, resolution, 'without_audio_per_second_by_resolution'),
        `${code('with_audio_per_second_by_resolution')} and ${code('without_audio_per_second_by_resolution')}`,
      ), resolution)
    case 'per_duration': {
      const table = pricing.per_duration
      if (seconds === undefined) return priceError(`the prices of ${code('per_duration')} are by length, and the request has no length (\`duration\`)`)
      const listed = isRecord(table) && Object.hasOwn(table, String(seconds)) ? table[String(seconds)] : undefined
      return perRequest(rateNumber(listed) ?? priceError(`${code('per_duration')} has no price over 0 for ${seconds} s`))
    }
    case 'per_video':
      return perRequest(keyRate(pricing, 'per_video'))
    case 'with_audio':
      return perRequest(soundRate(sound, keyRate(pricing, 'with_audio'), keyRate(pricing, 'without_audio'), `${code('with_audio')} and ${code('without_audio')}`))
    default:
      return priceError('no data tells the rule of the prices')
  }
}

// What the price of a request counts: the length that it asks for
// (`request`), or the length of its input clip of a kind.
function priceBasis(pricing: Pricing, mediaEntry: unknown): 'request' | 'audio' | 'video' | { error: string } {
  const unit = pricing.unit
  if (unit === 'USD/input_audio_second') return 'audio'
  if (unit === 'USD/input_video_second' || unit === 'input_video_minute') return 'video'
  if (unit === undefined || REQUEST_UNITS.has(unit)) return (isRecord(mediaEntry) ? ownEntry(NANOGPT_VIDEO_INPUTS, mediaEntry.id)?.priceBy : undefined) ?? 'request'
  return priceError(typeof unit === 'string' ? `the price is by the unit ${code(unit)}, and no data tells how many of them a request takes` : `${code('unit')} is no text`)
}

// The price of one request with `values` from the `pricing` object of a
// model's entry in the video list (`mediaEntry`); undefined for an entry
// with none.
function videoPrice(values: ParameterValues, mediaEntry: unknown): VideoPrice | undefined {
  const pricing = valueAtPath(mediaEntry, 'pricing')
  if (!isRecord(pricing)) return undefined
  const unknownKeys = Object.keys(pricing).filter((key) => !KNOWN_KEYS.has(key))
  if (unknownKeys.length > 0) return priceError(`no data tells the rule of the prices ${unknownKeys.map(code).join(', ')}`)
  if (pricing.currency !== undefined && pricing.currency !== 'USD') return priceError(`the prices are in ${String(pricing.currency)}, not in USD`)
  if (Object.hasOwn(pricing, 'audio_surcharge') && priceNumber(pricing.audio_surcharge) !== 0) return priceError(`no data tells the rule of ${code('audio_surcharge')}`)

  const rates = RATES.filter((keys) => keys.some((key) => Object.hasOwn(pricing, key)))
  if (rates.length === 0) {
    return priceError(Object.hasOwn(pricing, 'minimum')
      ? `the model tells only a least price (${code('minimum')}), and its note tells that the price comes from the length and the resolution of the request`
      : 'the model tells no rate')
  }
  if (rates.length > 1) return priceError(`the model tells several rates (${rates.map((keys) => keys.map(code).join(', ')).join('; ')}), and no data tells which one applies`)
  const [rateKeys] = rates

  const basis = priceBasis(pricing, mediaEntry)
  if (typeof basis === 'object') return basis
  const sound = requestSound(values, mediaEntry)
  const seconds = requestSeconds(pricing, values, mediaEntry)
  const resolution = textOf(values.resolution) ?? textOf(pricing.default_resolution)
  const rate = pricingRate(pricing, rateKeys, values, sound, seconds, resolution)
  if ('error' in rate) return rate
  const factor = soundFactor(pricing, sound)
  if (typeof factor === 'object') return factor

  const baseUsd = priceTerm(pricing, 'fixed_per_request')
  if (typeof baseUsd === 'object') return baseUsd
  const minUsd = priceTerm(pricing, 'minimum')
  if (typeof minUsd === 'object') return minUsd
  const minSeconds = priceTerm(pricing, 'minimum_billable_duration')
  if (typeof minSeconds === 'object') return minSeconds
  const maxSeconds = rateNumber(pricing.maximum_billable_duration)
  const referenceImageUsd = rateNumber(pricing.reference_image_price)
  const facts = {
    ...('resolution' in rate && rate.resolution !== undefined && { resolution: rate.resolution }),
    ...(referenceImageUsd !== undefined && { referenceImageUsd }),
  }

  if (basis !== 'request') {
    if (!('perSecond' in rate)) return priceError(`the price is by the length of the input ${basis} clip, and the rate of the model is no rate per second`)
    const byInputLength: InputLengthPrice = {
      clipKind: basis,
      usdPerSecond: roundedPrice(rate.perSecond * factor),
      stepSeconds: rate.stepSeconds,
      ...(minSeconds > 0 && { minSeconds }),
      ...(maxSeconds !== undefined && { maxSeconds }),
      ...(baseUsd > 0 && { baseUsd }),
      ...(minUsd > 0 && { minUsd }),
    }
    return { byInputLength, ...facts }
  }

  let usd: number
  if ('perSecond' in rate) {
    if (seconds === undefined) return priceError('the price is by the length, and the request has no length (`duration`)')
    const stepped = Math.ceil(seconds / rate.stepSeconds) * rate.stepSeconds
    const billed = Math.min(Math.max(stepped, minSeconds), maxSeconds ?? Infinity)
    usd = baseUsd + billed * rate.perSecond * factor
  } else {
    usd = baseUsd + rate.perRequest * factor
  }
  return { usd: roundedPrice(Math.max(usd, minUsd)), ...(seconds !== undefined && { seconds }), ...facts }
}

/** The price of one request of a NanoGPT video model with `values`, from
 *  its entry in the video list, for the model that reads `model_info`
 *  (`ClipFormat.entryPrice`); undefined for an entry with no `pricing`. */
export function nanogptVideoEntryPrice(values: ParameterValues, mediaEntry: unknown): ClipEntryPrice | undefined {
  const price = videoPrice(values, mediaEntry)
  if (price === undefined || 'error' in price) return price
  const note = price.referenceImageUsd === undefined ? undefined : `The price is for a request with no reference image: each reference image adds ${price.referenceImageUsd} USD.`
  return 'usd' in price
    ? { usd: price.usd, ...(note !== undefined && { note }) }
    : { byInputLength: price.byInputLength, ...(note !== undefined && { note }) }
}

/** The list price of a NanoGPT video model for the default values of its
 *  parameters (`MediaFormat.listPrice`): the price of one clip, with the
 *  length and the resolution in its note, or the price of each second of
 *  the input clip that sets the price; undefined when Dez has no price. */
export function nanogptVideoListPrice(values: ParameterValues, mediaEntry: unknown): ModelPrice | undefined {
  const price = videoPrice(values, mediaEntry)
  if (price === undefined || 'error' in price) return undefined
  const resolution = price.resolution === undefined ? [] : [price.resolution]
  const reference = price.referenceImageUsd === undefined ? [] : [`+${usdText(price.referenceImageUsd)} per reference image`]
  if ('byInputLength' in price) {
    return unitPrice('second', price.byInputLength.usdPerSecond, [[...resolution, inputLengthText(price.byInputLength)].join(', '), ...reference].join('; '))
  }
  const options = [...(price.seconds === undefined ? [] : [`${price.seconds} s`]), ...resolution].join(', ')
  return unitPrice('clip', price.usd, [...(options === '' ? [] : [options]), ...reference].join('; '))
}

// The keys of the `pricing` object of a speech entry in the audio list
// whose rule Dez knows: a price per 1000 characters of the text
// (`per_thousand_chars`), and a price per request (`per_generation`).
// NanoGPT counts a character as a code point, as `textLengthCost` does: a
// live check of 2026-12-08 on Kokoro-82m (at most 10,000 characters) got
// the 400 `MAX_TEXT_LENGTH_EXCEEDED` for 10,001 letters, and not for 5001
// emoji (10,002 UTF-16 units).
// Other keys give no price: a price per 1000 bytes
// (`per_thousand_utf8_bytes`), the token prices of a model's task
// (`prompt`, `completion`), and a key whose rule Dez does not know.
// https://api.nano-gpt.com/api/v1/audio-models (2026-12-07)
const SPEECH_PRICE_KEYS: ReadonlySet<string> = new Set(['currency', 'per_thousand_chars', 'per_generation'])

// The one rate of a speech entry, or undefined. A rate of 0 is no rate
// (`microsoft/vibevoice` lists a price per request and 0 per 1000
// characters); an entry with two rates over 0 tells no rule of their sum.
function speechPrice(mediaEntry: unknown): { unit: 'clip' | 'character', usd: number } | undefined {
  const pricing = valueAtPath(mediaEntry, 'pricing')
  if (!isRecord(pricing) || Object.keys(pricing).some((key) => !SPEECH_PRICE_KEYS.has(key))) return undefined
  if (pricing.currency !== undefined && pricing.currency !== 'USD') return undefined
  const perRequest = rateNumber(pricing.per_generation)
  const perThousandCharacters = rateNumber(pricing.per_thousand_chars)
  if (perRequest !== undefined && perThousandCharacters !== undefined) return undefined
  if (perRequest !== undefined) return { unit: 'clip', usd: roundedPrice(perRequest) }
  return perThousandCharacters === undefined ? undefined : { unit: 'character', usd: roundedPrice(perThousandCharacters * 1000) }
}

function speechPriceNote(mediaEntry: unknown): string | undefined {
  return isRecord(mediaEntry) ? ownEntry(NANOGPT_SPEECH_FACTS, mediaEntry.id)?.priceNote : undefined
}

/** The price of one request of a NanoGPT speech model with a price per
 *  request, from its entry in the audio list (`ClipFormat.entryPrice`);
 *  undefined for any other entry. A price by the characters of the text
 *  is the list price (`nanogptSpeechListPrice`), which the quote of a
 *  request counts for its text (`textLengthCost`). */
export function nanogptSpeechEntryPrice(mediaEntry: unknown): ClipEntryPrice | undefined {
  const price = speechPrice(mediaEntry)
  if (price?.unit !== 'clip') return undefined
  const note = speechPriceNote(mediaEntry)
  return { usd: price.usd, ...(note !== undefined && { note }) }
}

/** The list price of a NanoGPT speech model (`MediaFormat.listPrice`): per
 *  1M characters, or per clip with the note of its row in
 *  `NANOGPT_SPEECH_FACTS`; undefined when Dez has no price. */
export function nanogptSpeechListPrice(mediaEntry: unknown): ModelPrice | undefined {
  const price = speechPrice(mediaEntry)
  if (price === undefined) return undefined
  return unitPrice(price.unit, price.usd, price.unit === 'clip' ? speechPriceNote(mediaEntry) : undefined)
}

// The keys of the `pricing` object of a music entry in the audio list
// whose rule Dez knows (the music rows of the live list, 2026-12-07):
// - `per_generation`: a price per clip;
// - `per_second`: a price per second of the length that the request asks
//   for (`duration`), at least `minimum` a clip;
// - `per_billing_interval`: a price per started step of
//   `billing_interval_seconds` of that length, at least `minimum`
//   (`billing_interval_label` tells the step to people);
// - `multiplier_parameter`: the request field of the count of clips, which
//   multiplies the price (`multiplier_min` and `multiplier_max` are its
//   limits, which the parameters of the model tell);
// - `billing: compute`, with `default_prepaid_ceiling`,
//   `ceiling_step_parameter`, and `reconciliation`: the price is the cost
//   of the compute of the job, which NanoGPT tells only at its end.
// A least price with no rate over 0 (HeartMuLa: `per_second: 0`,
// `minimum: 0.1`) is no price: no data tells what the request costs over
// it. Live checks of 2026-12-08 agree with these rules: `elevenlabs/music`
// cost $0.05 for 5 s, `ACE-Step-v1.5-Turbo` $0.0031 for 31 s,
// `sonilo/text-to-music` $0.03 for 12 s, `mirelo-ai/sfx1.6/text-to-audio`
// $0.04 for two clips of 2 s, and Mureka v7.6 Generate Song $0.045.
// The rows of Elevenlabs Sound Effects V3 also tell:
// - `billing_unit`: `second`, the unit of `per_second`;
// - `billing_basis`: `requested_seconds_or_output_seconds`, the length
//   that the request asks for, or that of the clip;
// - `rounding`: whole seconds (`whole_seconds_…`); Dez counts started
//   seconds of the length of the request, so a price is never too low by
//   the rounding;
// - `reservation`, `reconciled_on_completion`: the submit holds the price
//   of one second more (of 31 s for a length that the model picks), and
//   the done answer tells what NanoGPT gave back (`speechCost`,
//   nanogptFormat.ts).
// A live check of 2026-12-08 asked V3 for 2 s: the submit held $0.006, and
// NanoGPT gave back $0.002 of it ($0.004 for 2 s).
const MUSIC_PRICE_KEYS: ReadonlySet<string> = new Set([
  'currency', 'per_generation', 'per_second', 'minimum',
  'per_billing_interval', 'billing_interval_seconds', 'billing_interval_label',
  'multiplier_parameter', 'multiplier_min', 'multiplier_max',
  'billing', 'default_prepaid_ceiling', 'ceiling_step_parameter', 'reconciliation',
  'billing_unit', 'billing_basis', 'rounding', 'reservation', 'reconciled_on_completion',
])

// The values of the keys of a music entry's `pricing` that tell how
// NanoGPT counts the seconds of a `per_second` rate.
const MUSIC_BILLING_UNITS: ReadonlySet<unknown> = new Set(['second'])
const MUSIC_BILLING_BASES: ReadonlySet<unknown> = new Set(['requested_seconds_or_output_seconds'])

// Whether a music entry bills whole seconds (`rounding`).
function billsWholeSeconds(pricing: Pricing): boolean {
  return typeof pricing.rounding === 'string' && pricing.rounding.startsWith('whole_seconds')
}

const MUSIC_RATES = ['per_generation', 'per_second', 'per_billing_interval'] as const

// The `pricing` object of a music entry, with its one rate over 0 and its
// least price; an error when Dez does not know its rule; undefined for an
// entry with no `pricing`.
function musicRate(mediaEntry: unknown): { pricing: Pricing, key: typeof MUSIC_RATES[number], usd: number, leastUsd: number } | { error: string } | undefined {
  const pricing = valueAtPath(mediaEntry, 'pricing')
  if (!isRecord(pricing)) return undefined
  const unknownKeys = Object.keys(pricing).filter((key) => !MUSIC_PRICE_KEYS.has(key))
  if (unknownKeys.length > 0) return priceError(`no data tells the rule of the prices ${unknownKeys.map(code).join(', ')}`)
  if (pricing.currency !== undefined && pricing.currency !== 'USD') return priceError(`the prices are in ${String(pricing.currency)}, not in USD`)
  if (pricing.billing === 'compute') {
    const ceiling = rateNumber(pricing.default_prepaid_ceiling)
    const hold = ceiling === undefined ? '' : `; the submit holds ${usdText(ceiling)} for the default values (${code('default_prepaid_ceiling')})`
    return priceError(`the price is the cost of the compute of the job, which NanoGPT tells only when the job ends (${code('billing')} ${code('compute')})${hold}`)
  }
  if (pricing.billing !== undefined) return priceError(`no data tells the rule of ${code('billing')} ${JSON.stringify(pricing.billing)}`)
  if (pricing.billing_unit !== undefined && !MUSIC_BILLING_UNITS.has(pricing.billing_unit)) return priceError(`no data tells the rule of ${code('billing_unit')} ${JSON.stringify(pricing.billing_unit)}`)
  if (pricing.billing_basis !== undefined && !MUSIC_BILLING_BASES.has(pricing.billing_basis)) return priceError(`no data tells the rule of ${code('billing_basis')} ${JSON.stringify(pricing.billing_basis)}`)
  if (pricing.rounding !== undefined && !billsWholeSeconds(pricing)) return priceError(`no data tells the rule of ${code('rounding')} ${JSON.stringify(pricing.rounding)}`)
  const rates = MUSIC_RATES.flatMap((key) => {
    const usd = rateNumber(pricing[key])
    return usd === undefined ? [] : [{ key, usd }]
  })
  const leastUsd = priceTerm(pricing, 'minimum')
  if (typeof leastUsd === 'object') return leastUsd
  if (rates.length > 1) return priceError(`the model tells several rates (${rates.map(({ key }) => code(key)).join(', ')}), and no data tells which one applies`)
  if (rates.length === 0) {
    return priceError(leastUsd > 0
      ? `the model tells only a least price (${usdText(leastUsd)}, ${code('minimum')}), and no rate over 0`
      : 'the model tells no rate over 0')
  }
  if (pricing.billing_unit !== undefined && rates[0].key !== 'per_second') return priceError(`${code('billing_unit')} goes with no rate per second`)
  return { pricing, ...rates[0], leastUsd }
}

// The count of the clips of a request: the value of the field that
// `multiplier_parameter` names (with no value, NanoGPT makes one clip),
// else 1.
function musicCount(pricing: Pricing, values: ParameterValues): number | { error: string } {
  const field = pricing.multiplier_parameter
  if (field === undefined) return 1
  if (typeof field !== 'string' || field === '') return priceError(`${code('multiplier_parameter')} is no field name`)
  const count = values[field] ?? 1
  return typeof count === 'number' && Number.isInteger(count) && count >= 1
    ? count
    : priceError(`the price is per clip, and the count of clips (${code(field)}) is no whole number over 0`)
}

/** The price of one request of a NanoGPT music model with `values`, from
 *  its entry in the audio list (`ClipFormat.entryPrice`): the price of one
 *  clip, for the length of the request when the rate is by the length,
 *  times the count of clips. Undefined for an entry with no `pricing`. */
export function nanogptMusicEntryPrice(values: ParameterValues, mediaEntry: unknown): ClipEntryPrice | undefined {
  const rate = musicRate(mediaEntry)
  if (rate === undefined || 'error' in rate) return rate
  const count = musicCount(rate.pricing, values)
  if (typeof count === 'object') return count
  if (rate.key === 'per_generation') return { usd: roundedPrice(rate.usd * count) }
  const asked = secondsOf(values.duration)
  if (asked === undefined) return priceError('the price is by the length, and the request has no length (`duration`)')
  const seconds = billsWholeSeconds(rate.pricing) ? Math.ceil(asked) : asked
  let clipUsd = rate.usd * seconds
  if (rate.key === 'per_billing_interval') {
    const interval = rateNumber(rate.pricing.billing_interval_seconds)
    if (interval === undefined) return priceError(`${code('billing_interval_seconds')} is no number over 0`)
    clipUsd = Math.ceil(seconds / interval) * rate.usd
  }
  return { usd: roundedPrice(Math.max(clipUsd, rate.leastUsd) * count) }
}

/** The list price of a NanoGPT music model (`MediaFormat.listPrice`): per
 *  clip, or per second of the length that a request asks for, with its
 *  step and its least price in the note; undefined when Dez has no
 *  price. */
export function nanogptMusicListPrice(mediaEntry: unknown): ModelPrice | undefined {
  const rate = musicRate(mediaEntry)
  if (rate === undefined || 'error' in rate) return undefined
  if (rate.key === 'per_generation') return unitPrice('clip', rate.usd)
  const least = rate.leastUsd > 0 ? `at least ${usdText(rate.leastUsd)}` : undefined
  if (rate.key === 'per_second') return unitPrice('second', rate.usd, [...(billsWholeSeconds(rate.pricing) ? ['whole seconds'] : []), ...(least === undefined ? [] : [least])].join(', '))
  const interval = rateNumber(rate.pricing.billing_interval_seconds)
  return interval === undefined ? undefined : unitPrice('second', rate.usd / interval, [billingStepText(interval), ...(least === undefined ? [] : [least])].join(', '))
}

// The keys of the `pricing` object of a transcription entry in the audio
// list whose rule Dez knows (the `audio_stt` rows of the live list,
// 2026-12-08):
// - `per_minute`: a price per minute of the input clip, billed in parts of
//   a minute (a live answer of Whisper-Large-V3 billed 0.163 min for
//   9.8 s);
// - `per_second`: the same price per second, beside `per_minute` in the
//   rows that bill in steps of `billing_increment_seconds`;
// - `rounding`: `ceil` (started steps) or `proportional` (parts of a
//   step); Dez counts started steps in both, so a price is never too low
//   by the rounding;
// - `minimum_billable_seconds`, `maximum_billable_seconds`: the least and
//   the most seconds billed (`elevenlabs/scribe-v3`);
// - `with_keyterms_per_minute`: the price of a request with key terms,
//   which Dez does not send;
// - `per_generation`: a price per request, whatever the clip
//   (recognize-song).
// NanoGPT also has a least charge that no data tells: Whisper-Large-V3
// cost $0.001 for a clip of 10 s, more than 10 times its list price
// (checked live 2026-12-08). So the price of a short clip is too low,
// and the cost that the answer tells takes its place after the request.
const TRANSCRIPTION_PRICE_KEYS: ReadonlySet<string> = new Set([
  'currency', 'per_minute', 'per_second', 'billing_increment_seconds', 'rounding',
  'minimum_billable_seconds', 'maximum_billable_seconds', 'with_keyterms_per_minute', 'per_generation',
])
const TRANSCRIPTION_ROUNDINGS: ReadonlySet<unknown> = new Set(['ceil', 'proportional'])

// The price of a transcription entry: per request, or by the length of
// its input clip; undefined when Dez does not know its rule.
function transcriptionPrice(mediaEntry: unknown): { usd: number } | { byInputLength: InputLengthPrice } | undefined {
  const pricing = valueAtPath(mediaEntry, 'pricing')
  if (!isRecord(pricing) || Object.keys(pricing).some((key) => !TRANSCRIPTION_PRICE_KEYS.has(key))) return undefined
  if (pricing.currency !== undefined && pricing.currency !== 'USD') return undefined
  if (pricing.rounding !== undefined && !TRANSCRIPTION_ROUNDINGS.has(pricing.rounding)) return undefined
  const perRequest = rateNumber(pricing.per_generation)
  const perSecond = rateNumber(pricing.per_second)
  const perMinute = rateNumber(pricing.per_minute)
  if (perRequest !== undefined) return perSecond === undefined && perMinute === undefined ? { usd: roundedPrice(perRequest) } : undefined
  const usdPerSecond = perSecond ?? (perMinute === undefined ? undefined : perMinute / 60)
  if (usdPerSecond === undefined) return undefined
  const minSeconds = priceTerm(pricing, 'minimum_billable_seconds')
  const stepSeconds = Object.hasOwn(pricing, 'billing_increment_seconds') ? rateNumber(pricing.billing_increment_seconds) : 1
  if (typeof minSeconds === 'object' || stepSeconds === undefined) return undefined
  const maxSeconds = rateNumber(pricing.maximum_billable_seconds)
  return {
    byInputLength: {
      clipKind: 'audio',
      usdPerSecond: roundedPrice(usdPerSecond),
      stepSeconds,
      ...(minSeconds > 0 && { minSeconds }),
      ...(maxSeconds !== undefined && { maxSeconds }),
    },
  }
}

/** The price of one request of a NanoGPT transcription model, from its
 *  entry in the audio list (`TextFormat.entryPrice`): per request, or by
 *  the length of its input clip. Undefined when Dez has no price. */
export function nanogptTranscriptionEntryPrice(mediaEntry: unknown): ClipEntryPrice | undefined {
  return transcriptionPrice(mediaEntry)
}

/** The list price of a NanoGPT transcription model
 *  (`MediaFormat.listPrice`): per clip, or per second of the input clip
 *  with the rule of its bill in the note; undefined when Dez has no
 *  price. */
export function nanogptTranscriptionListPrice(mediaEntry: unknown): ModelPrice | undefined {
  const price = transcriptionPrice(mediaEntry)
  if (price === undefined) return undefined
  return 'usd' in price ? unitPrice('clip', price.usd) : unitPrice('second', price.byInputLength.usdPerSecond, inputLengthText(price.byInputLength))
}

// The keys of the `pricing` object of a lyrics entry in the audio list
// (the `audio_lyrics` rows of the live list, 2026-12-08): a price per
// request (`per_generation`). Live checks of 2026-12-07 cost the list
// price.
const LYRICS_PRICE_KEYS: ReadonlySet<string> = new Set(['currency', 'per_generation'])

function lyricsPrice(mediaEntry: unknown): number | undefined {
  const pricing = valueAtPath(mediaEntry, 'pricing')
  if (!isRecord(pricing) || Object.keys(pricing).some((key) => !LYRICS_PRICE_KEYS.has(key))) return undefined
  if (pricing.currency !== undefined && pricing.currency !== 'USD') return undefined
  const usd = rateNumber(pricing.per_generation)
  return usd === undefined ? undefined : roundedPrice(usd)
}

/** The price of one request of a NanoGPT lyrics model, from its entry in
 *  the audio list (`TextFormat.entryPrice`); undefined when Dez has no
 *  price. */
export function nanogptLyricsEntryPrice(mediaEntry: unknown): ClipEntryPrice | undefined {
  const usd = lyricsPrice(mediaEntry)
  return usd === undefined ? undefined : { usd }
}

/** The list price of a NanoGPT lyrics model (`MediaFormat.listPrice`): per
 *  request; undefined when Dez has no price. */
export function nanogptLyricsListPrice(mediaEntry: unknown): ModelPrice | undefined {
  return unitPrice('request', lyricsPrice(mediaEntry))
}

// The keys of the `pricing` object of an entry in the image list whose
// rule Dez knows (the image list of 2026-12-08):
// - `per_image`: the price of one image by its size, the `size` of the
//   request (a value of `supported_parameters.resolutions`). Some keys
//   write `1024*1024` for the size `1024x1024`. A model whose sizes all
//   have one price has that price for any size; a request with no size
//   has the price of `auto`.
// - `by_rendering_speed`: a `per_image` table for each value of
//   `rendering_speed`. A request with no value has the price of
//   `per_image`, which is the table of the provider's default speed.
// - `lora`: the price of a request with LoRA weights, which Dez does not
//   send.
// - `per_megapixel`, `megapixel_pixels`: the rule that gave `per_image`.
// Other keys give no price, as they change the price in a way that Dez
// does not count: a price that changes with the count of reference images
// (`per_image_with_references`, `included_reference_images`,
// `extra_reference_image_per_output`), token prices
// (`token_rates_per_million`), a bill by the size of the output
// (`billing` with `bands` or `tariffs`), and a tier that the entry does
// not tell how to choose (`pro`, `flash`). An empty `per_image` (the
// Topaz models) and a price of 0 (`Cropper`) are no price. A live check
// of 2026-12-08 agrees: rev-animated at `512x512` cost the $0.0017 of its
// `per_image`.
// https://api.nano-gpt.com/api/v1/images/models (2026-12-08)
const IMAGE_PRICE_KEYS: ReadonlySet<string> = new Set(['currency', 'per_image', 'by_rendering_speed', 'lora', 'per_megapixel', 'megapixel_pixels'])

// A size as a key of `per_image`: `1024*1024` and `1024x1024` are the same
// size.
function sizeKey(size: string): string {
  return size.replaceAll('*', 'x')
}

function optionText(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
}

// The price of one image of a `per_image` table for the size `size`
// (undefined: the request sends no size), with whether the sizes of the
// table have more than one price.
function perImagePrice(table: unknown, size: string | undefined): { usd: number, bySize: boolean } | undefined {
  if (!isRecord(table)) return undefined
  const prices = new Map(Object.entries(table).map(([key, usd]) => [sizeKey(key), rateNumber(usd)] as const))
  const all = [...prices.values()]
  const onePrice = all.length > 0 && all.every((usd) => usd !== undefined && usd === all[0]) ? all[0] : undefined
  const usd = prices.get(sizeKey(size ?? 'auto')) ?? onePrice
  return usd === undefined ? undefined : { usd, bySize: onePrice === undefined }
}

// The price of one request of a NanoGPT image model with `values`, with
// the values that it depends on; undefined when Dez has no price.
function imagePrice(values: ParameterValues, mediaEntry: unknown): { usd: number, options: string[] } | undefined {
  const pricing = valueAtPath(mediaEntry, 'pricing')
  if (!isRecord(pricing) || Object.keys(pricing).some((key) => !IMAGE_PRICE_KEYS.has(key))) return undefined
  if (pricing.currency !== undefined && pricing.currency !== 'USD') return undefined
  const size = optionText(values.size)
  const speedTables = isRecord(pricing.by_rendering_speed) ? pricing.by_rendering_speed : undefined
  const speed = speedTables && optionText(values.rendering_speed)
  const price = perImagePrice(speedTables && speed !== undefined ? ownEntry(speedTables, speed) : pricing.per_image, size)
  if (price === undefined) return undefined
  const options = [...(price.bySize && size !== undefined ? [size] : []), ...(speed === undefined ? [] : [speed])]
  return { usd: roundedPrice(price.usd), options }
}

/** The price in USD of one request of a NanoGPT image model with `values`
 *  (`ImageQuoteFormat.usd`), from its entry in the image list; undefined
 *  when Dez has no price. */
export function nanogptImagePrice(values: ParameterValues, mediaEntry: unknown): number | undefined {
  return imagePrice(values, mediaEntry)?.usd
}

/** The list price of a NanoGPT image model for the default values of its
 *  parameters (`MediaFormat.listPrice`): the price of one image, with the
 *  size and the rendering speed that it is for in its note; undefined when
 *  Dez has no price. */
export function nanogptImageListPrice(values: ParameterValues, mediaEntry: unknown): ModelPrice | undefined {
  const price = imagePrice(values, mediaEntry)
  return price === undefined ? undefined : unitPrice('image', price.usd, price.options.join(', '))
}
