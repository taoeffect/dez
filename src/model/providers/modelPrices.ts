import type { ModelOutput } from '../modelOutputs'
import { isFresh } from '../../utils/freshness'
import type { ProviderConfig, TokenPricePaths } from './config'
import type { ParameterValues } from './modelParameters'
import { isRecord, valueAtPath } from './modelParsing'
import { effectiveRequest, type MediaKind, type ModelInfo } from './types'

// The units of a price with one number (`usd`), in the order of
// `PRICE_UNITS`.
export const SINGLE_PRICE_UNITS = ['character', 'second', 'image', 'clip', 'request'] as const

// Every price unit, in the order that a sort by price uses: two prices of
// different units cannot be compared, so the rows of one unit stay
// together.
export const PRICE_UNITS = ['token', ...SINGLE_PRICE_UNITS] as const

// The price of one request unit of a model, in USD, from the provider's
// model list (`ModelInfo.price`):
// - `token`: per 1M input tokens, per 1M output tokens, and, when the list
//   tells them, per 1M input tokens that the provider's prompt cache gives
//   (`cachedInput`) and per 1M input tokens that a request puts into that
//   cache (`cacheWrite`).
// - `character`: per 1M characters of the request's text (speech).
// - `second`: per second of audio that the model makes or reads, or per
//   second of the input clip of a price by its length (the note tells it,
//   `inputLengthText`).
// - `image`: per image that the model makes.
// - `clip`: per clip that the model makes or reads (one request), for the
//   default values of its parameters.
// - `request`: per request of a model that makes no image and no clip
//   (lyrics).
// `note` tells the parameter values or the tier of the price, or that some
// requests have another price. Never empty.
export type ModelPrice =
  | { unit: 'token', input: number, output: number, cachedInput?: number, cacheWrite?: number, note?: string }
  | { unit: typeof SINGLE_PRICE_UNITS[number], usd: number, note?: string }

/** What the price request of a provider (`modelPriceRequest` in config.ts)
 *  tells of one chat model; each is missing when the answer tells none. */
export interface LoadedModelPrice {
  price?: ModelPrice
  contextWindow?: number
}

// A price of a list: a number, or a text of a number (OpenRouter gives its
// prices as texts). A value under 0 is no price: OpenRouter gives `-1` to a
// router model, whose price is that of the model that it picks.
export function priceNumber(value: unknown): number | undefined {
  const number = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(number) && number >= 0 ? number : undefined
}

// A price after a sum or a product, with no float noise (`0.0115` and not
// `0.011500000000000002`). Twelve significant digits keep the smallest
// rates of the lists (a dollar per token is 1e-7 and less).
export function roundedPrice(usd: number): number {
  return Number(usd.toPrecision(12))
}

// A price of one number in `unit`, rounded; none with no number.
export function unitPrice(unit: typeof SINGLE_PRICE_UNITS[number], usd: number | undefined, note?: string): ModelPrice | undefined {
  return usd === undefined ? undefined : { unit, usd: roundedPrice(usd), ...(note && { note }) }
}

/** The price in USD of a request whose price is by the characters of its
 *  text (`price` of the unit `character`, per 1M characters), for `text`;
 *  undefined for a price of another unit. A character is a code point, as
 *  a person counts it. */
export function textLengthCost(price: ModelPrice | undefined, text: string): number | undefined {
  return price?.unit === 'character' ? roundedPrice(Array.from(text).length * price.usd / 1_000_000) : undefined
}

/** A price by the length of the one input clip of `clipKind` of a request
 *  (a lip sync by its speech, an upscale by its video): `usdPerSecond` for
 *  each second of the clip, which counts in whole steps of `stepSeconds`
 *  (1: whole seconds; 60: started minutes), then within `minSeconds` and
 *  `maxSeconds`; plus `baseUsd` for each request, and at least `minUsd`.
 *  Dez knows the length of a clip only after it reads the clip, so the
 *  price of a request is known only before it goes (`inputLengthCost`). */
export interface InputLengthPrice {
  clipKind: 'audio' | 'video'
  usdPerSecond: number
  stepSeconds: number
  minSeconds?: number
  maxSeconds?: number
  baseUsd?: number
  minUsd?: number
}

/** The length of one input clip of a request; `seconds` is null when Dez
 *  cannot tell it (a clip that goes by its link, unread; an audio clip
 *  that the webview cannot decode). */
export interface ClipLength {
  kind: 'audio' | 'video'
  seconds: number | null
}

/** The price in USD of a request whose price is by the length of its input
 *  clip (`InputLengthPrice`), with the lengths of its input clips.
 *  Undefined unless the request has exactly one clip of the kind, of a
 *  known length: no data tells the price of two. */
export function inputLengthCost(price: InputLengthPrice | undefined, lengths: readonly ClipLength[]): number | undefined {
  if (!price) return undefined
  const [clip, ...others] = lengths.filter(({ kind }) => kind === price.clipKind)
  if (clip?.seconds == null || others.length > 0) return undefined
  const stepped = Math.ceil(clip.seconds / price.stepSeconds) * price.stepSeconds
  const billed = Math.min(Math.max(stepped, price.minSeconds ?? 0), price.maxSeconds ?? Infinity)
  return roundedPrice(Math.max(price.minUsd ?? 0, (price.baseUsd ?? 0) + billed * price.usdPerSecond))
}

/** How a price per second counts the seconds, by the step of its bill:
 *  `whole seconds`, `started minutes`, or `steps of 30 s`. */
export function billingStepText(stepSeconds: number): string {
  return stepSeconds === 1 ? 'whole seconds' : stepSeconds === 60 ? 'started minutes' : `steps of ${stepSeconds} s`
}

/** The rule of a price by the length of an input clip as a short text:
 *  `input audio, whole seconds, 3–64 s billed, +$0.70 a request`. */
export function inputLengthText(price: InputLengthPrice): string {
  const { minSeconds: min, maxSeconds: max } = price
  const step = billingStepText(price.stepSeconds)
  const billed = min !== undefined && max !== undefined
    ? `${min}–${max} s billed`
    : min !== undefined ? `at least ${min} s billed` : max !== undefined ? `at most ${max} s billed` : undefined
  return [
    `input ${price.clipKind}`,
    step,
    ...(billed === undefined ? [] : [billed]),
    ...(price.baseUsd ? [`+${usdText(price.baseUsd)} a request`] : []),
    ...(price.minUsd ? [`at least ${usdText(price.minUsd)}`] : []),
  ].join(', ')
}

/** How long a price stays good without a new check (`isFresh`): a quote
 *  of the provider, or the list prices of the provider's model check.
 *  Short, so that a sale of the provider shows soon. */
export const PRICE_LIFETIME_MS = 3_600_000

/** The provider's price of one media request (`dez.provider/mediaQuote`):
 *  a model, its request kind, and the parameter values of the request,
 *  with the price in USD, the note of the quote, and the time of the quote.
 *  Kept in model_cache.json while it is fresh (PRICE_LIFETIME_MS). */
export interface PriceQuote {
  providerId: string
  modelId: string
  kind: MediaKind
  values: ParameterValues
  usd: number
  note?: string
  at: number
}

/** What a quote is the price of. */
export type QuoteRequest = Pick<PriceQuote, 'providerId' | 'modelId' | 'kind' | 'values'>

// The values of a request as one text that does not depend on the order of
// the names.
function valuesKey(values: ParameterValues): string {
  return JSON.stringify(Object.keys(values).sort().map((name) => [name, values[name]]))
}

function isQuoteOf(quote: PriceQuote, request: QuoteRequest): boolean {
  return quote.providerId === request.providerId && quote.modelId === request.modelId
    && quote.kind === request.kind && valuesKey(quote.values) === valuesKey(request.values)
}

/** The quotes that are fresh at `now`. */
export function freshQuotes(quotes: readonly PriceQuote[], now: number): PriceQuote[] {
  return quotes.filter((quote) => isFresh(quote.at, now, PRICE_LIFETIME_MS))
}

/** The fresh quotes with `quote` in place of an older quote of the same
 *  request. */
export function withQuote(quotes: readonly PriceQuote[], quote: PriceQuote, now: number): PriceQuote[] {
  return [...freshQuotes(quotes, now).filter((kept) => !isQuoteOf(kept, quote)), quote]
}

/** The newest fresh quote of `request`, if any. */
export function freshQuote(quotes: readonly PriceQuote[], request: QuoteRequest, now: number): PriceQuote | undefined {
  return freshQuotes(quotes, now).filter((quote) => isQuoteOf(quote, request))
    .reduce<PriceQuote | undefined>((newest, quote) => (newest && newest.at >= quote.at ? newest : quote), undefined)
}

/** A price in USD as a short text: `$0` for 0, else at least 2 decimals,
 *  and about 4 significant digits for a small price (`$0.0115`, `$0.10`,
 *  `$3.50`), never with an exponent. */
export function usdText(usd: number): string {
  if (usd === 0) return '$0'
  const decimals = Math.min(100, Math.max(2, Math.ceil(-Math.log10(usd)) + 3))
  // The zeros at the end go, but never the first 2 decimals.
  return `$${usd.toFixed(decimals).replace(/(\.\d\d\d*?)0+$/, '$1')}`
}

const UNIT_TEXTS = { character: 'per 1M chars', second: 'per second', image: 'per image', clip: 'per clip', request: 'per request' } as const

/** A price as a short text, for a column of a list: `$0.10/$0.50 per 1M
 *  tokens` (input/output), `$0.01 per image`, with its note in
 *  parentheses. */
export function priceText(price: ModelPrice): string {
  const text = price.unit === 'token'
    ? `${usdText(price.input)}/${usdText(price.output)} per 1M tokens`
    : `${usdText(price.usd)} ${UNIT_TEXTS[price.unit]}`
  return price.note === undefined ? text : `${text} (${price.note})`
}

// The token price of a JSON object at the config's paths: a chat model's
// list entry (`modelTokenPrices` in config.ts), or the answer of a price
// request (`modelPriceRequest`). Both the input and the output price are
// needed; with one missing or under 0 the price is unknown. A list that
// has other rates for some requests (a long prompt, a time of day) gives
// its base rate, and the note says so. `outputs`: what the model makes
// (`effectiveOutputs`). A model whose tokens are free but that makes
// images or audio with no price of its own for them has an unknown price,
// not 0: OpenRouter's music models (Lyria) list "0" for their tokens and
// tell their price per clip only in their description.
export function modelTokenPrice(entry: Record<string, unknown>, config: TokenPricePaths | undefined, outputs: readonly ModelOutput[]): ModelPrice | undefined {
  if (config === undefined) return undefined
  const input = priceNumber(valueAtPath(entry, config.input))
  const output = priceNumber(valueAtPath(entry, config.output))
  if (input === undefined || output === undefined) return undefined
  // A router or a panel of models has no one price: unknown, never its
  // cheapest rate (`variableRate`, `variableRateBy` in config.ts).
  if (config.variableRate !== undefined && priceNumber(valueAtPath(entry, config.variableRate)) !== undefined) return undefined
  if (config.variableRateBy !== undefined) {
    const kind = valueAtPath(entry, config.variableRateBy.path)
    if (typeof kind === 'string' && config.variableRateBy.values.includes(kind)) return undefined
  }
  const perMillion = (usd: number, perTokens = config.perTokens): number => roundedPrice(usd * 1_000_000 / perTokens)
  const pathPrice = (path: string | undefined) => path === undefined ? undefined : priceNumber(valueAtPath(entry, path))
  const cachedInput = pathPrice(config.cachedInput)
  const cacheWrite = [config.cacheWrite ?? []].flat().map(pathPrice).find((price) => price !== undefined)
  const cachePerTokens = config.cachePerTokens ?? config.perTokens
  const mediaPrices = { image: pathPrice(config.imageOutput), audio: pathPrice(config.audioOutput) }
  const unpricedMedia = (['image', 'audio'] as const).some((media) => outputs.includes(media) && mediaPrices[media] === undefined)
  if (input === 0 && output === 0 && unpricedMedia) return undefined
  const otherRates = [config.otherRates ?? []].flat().some((path) => tellsRates(valueAtPath(entry, path)))
  const notes = [
    ...(otherRates ? ['base rate, some requests have other rates'] : []),
    ...(mediaPrices.image ? [`images: ${usdText(perMillion(mediaPrices.image))} per 1M output tokens`] : []),
    ...(mediaPrices.audio ? [`audio: ${usdText(perMillion(mediaPrices.audio))} per 1M output tokens`] : []),
  ]
  return {
    unit: 'token',
    input: perMillion(input),
    output: perMillion(output),
    ...(cachedInput !== undefined && { cachedInput: perMillion(cachedInput, cachePerTokens) }),
    ...(cacheWrite !== undefined && { cacheWrite: perMillion(cacheWrite, cachePerTokens) }),
    ...(notes.length > 0 && { note: notes.join('; ') }),
  }
}

// The token price of a chat model from the config's price table
// (`tokenPrices` in config.ts): the first row whose expression finds the
// model id, read with no case, as modelFamilies.json is; none when no row
// finds it.
export function tokenTablePrice(modelId: string, rows: ProviderConfig['tokenPrices']): ModelPrice | undefined {
  const row = rows?.find(({ match }) => new RegExp(match, 'i').test(modelId))
  if (!row) return undefined
  const { input, output, cachedInput, cacheWrite, note } = row
  return {
    unit: 'token',
    input,
    output,
    ...(cachedInput !== undefined && { cachedInput }),
    ...(cacheWrite !== undefined && { cacheWrite }),
    ...(note && { note }),
  }
}

/** `models`, the list of a model check of a provider with a price request
 *  (`modelPriceRequest` in config.ts), each chat model with what the last
 *  answer of that request told of it in `cached` (the models that the
 *  model cache has of the provider): `priceLoadedAt`, the price, and the
 *  context window. A model list tells none of it, so without this each
 *  check would drop the prices that Dez loaded. An old price stays: it is
 *  the best price that Dez knows, and the next need of it loads it again
 *  (PRICE_LIFETIME_MS). A window that the new model has (its config's) wins.
 *
 *  The result shares the kept prices with `cached`: the caller copies the
 *  models before it stores them. */
export function withKeptLoadedPrices(models: readonly ModelInfo[], cached: readonly ModelInfo[]): ModelInfo[] {
  const cachedById = new Map(cached.map((model) => [model.id, model]))
  return models.map((model) => {
    const known = cachedById.get(model.id)
    if (known?.priceLoadedAt === undefined || effectiveRequest(model) !== 'chat' || model.price !== undefined) return model
    return {
      ...model,
      priceLoadedAt: known.priceLoadedAt,
      ...(known.price && { price: known.price }),
      ...(model.contextWindow === undefined && known.contextWindow !== undefined && { contextWindow: known.contextWindow }),
    }
  })
}

// Whether a value at an `otherRates` path tells other rates: a list or an
// object with at least one item (a list gives `null` or `[]` for "no other
// rates"), or a number (NanoGPT: the token count of a prompt from which
// other rates apply, or the rate of the audio tokens of a request).
function tellsRates(value: unknown): boolean {
  if (typeof value === 'number') return true
  if (Array.isArray(value)) return value.length > 0
  return isRecord(value) && Object.keys(value).length > 0
}
