import { describe, expect, it } from 'vitest'
import { BUILT_IN_PROVIDER_CONFIGS } from './builtins'
import { freshQuote, inputLengthCost, inputLengthText, modelTokenPrice, PRICE_LIFETIME_MS, priceText, tokenTablePrice, usdText, withQuote, type InputLengthPrice, type PriceQuote } from './modelPrices'

const tokenPrices = (id: string) => BUILT_IN_PROVIDER_CONFIGS.find((config) => config.id === id)?.modelTokenPrices

// Entry shapes of the live model lists (2026-11-13).
describe('chat token prices', () => {
  const openRouter = tokenPrices('openrouter')
  const venice = tokenPrices('venice')
  const usd = (value: number) => ({ usd: value, diem: value })
  const TEXT = ['text'] as const

  it('gives an OpenRouter price per token in USD per 1M tokens, with the cache read and the cache write price', () => {
    const entry = { id: 'm', pricing: { prompt: '0.0000025', completion: '0.00001', input_cache_read: '0.00000025', input_cache_write: '0.000003125', input_cache_write_1h: '0.000005' } }

    expect(modelTokenPrice(entry, openRouter, TEXT)).toStrictEqual({ unit: 'token', input: 2.5, output: 10, cachedInput: 0.25, cacheWrite: 3.125 })
  })

  it('gives a Venice price per 1M tokens as it is, and tells that a long prompt has another rate', () => {
    const entry = { id: 'm', model_spec: { pricing: { input: usd(0.5), cache_input: usd(0.05), cache_write: usd(0.625), output: usd(2), extended: { context_token_threshold: 256000, input: usd(1.5), output: usd(6) } } } }

    expect(modelTokenPrice(entry, venice, TEXT)).toStrictEqual({ unit: 'token', input: 0.5, output: 2, cachedInput: 0.05, cacheWrite: 0.625, note: 'base rate, some requests have other rates' })
  })

  it('tells the other rates of an OpenRouter model and the price of its output images, in one note', () => {
    const pricing = { prompt: '0.000002', completion: '0.000012', image_output: '0.00012', overrides: [{ min_prompt_tokens: 200000, prompt: '0.000004' }] }

    expect(modelTokenPrice({ id: 'm', pricing }, openRouter, ['text', 'image'])).toStrictEqual({
      unit: 'token',
      input: 2,
      output: 12,
      note: 'base rate, some requests have other rates; images: $120.00 per 1M output tokens',
    })
  })

  it('tells the price of the output audio of an OpenRouter voice model', () => {
    const pricing = { prompt: '0.0000006', completion: '0.0000024', audio: '0.0000006', audio_output: '0.0000024' }

    expect(modelTokenPrice({ id: 'openai/gpt-audio-mini', pricing }, openRouter, ['text', 'audio']))
      .toStrictEqual({ unit: 'token', input: 0.6, output: 2.4, note: 'audio: $2.40 per 1M output tokens' })
  })

  it.each([
    ['an empty list of other rates', { overrides: [] }],
    ['no other rates', { overrides: null }],
    ['an image output price of 0', { image_output: '0' }],
  ])('gives no note for %s', (_name, more) => {
    expect(modelTokenPrice({ id: 'm', pricing: { prompt: '0.000001', completion: '0.000002', ...more } }, openRouter, TEXT))
      .toStrictEqual({ unit: 'token', input: 1, output: 2 })
  })

  it.each([
    ['a text model', { prompt: '0', completion: '0' }, TEXT],
    ['a model that makes images, with a price of 0 for them', { prompt: '0', completion: '0', image_output: '0' }, ['text', 'image'] as const],
  ])('gives a price of 0 to a free model: %s', (_name, pricing, outputs) => {
    expect(modelTokenPrice({ id: 'm', pricing }, openRouter, outputs)).toStrictEqual({ unit: 'token', input: 0, output: 0 })
  })

  // OpenRouter's Lyria models list "0" for their tokens, and tell their
  // price per clip only in their description (live, 2026-11-14).
  it.each([['audio'], ['image']] as const)('gives no price to a model with free tokens that makes %s with no price for it', (media) => {
    expect(modelTokenPrice({ id: 'google/lyria-3-clip-preview', pricing: { prompt: '0', completion: '0' } }, openRouter, ['text', media])).toBeUndefined()
  })

  // OpenRouter gives `-1` to a router, whose price is that of the model
  // that it picks.
  it.each([
    ['a router', { prompt: '-1', completion: '-1' }],
    ['no output price', { prompt: '0.000001' }],
    ['a price that is no number', { prompt: 'free', completion: '0' }],
    ['an empty price', { prompt: '', completion: '0' }],
  ])('gives no price for %s', (_name, pricing) => {
    expect(modelTokenPrice({ id: 'm', pricing }, openRouter, TEXT)).toBeUndefined()
  })

  // TrustedRouter's routers give their cheapest rate and, in `prompt_max`,
  // their dearest; some panels list "0" with no `prompt_max`. Entry shapes
  // of the live list (2026-11-19).
  describe('TrustedRouter routers and panels', () => {
    const trustedRouter = tokenPrices('trustedrouter')

    it.each([
      ['a router with a dearest rate', { prompt: '0.000000026375', completion: '0.00000007385', prompt_max: '0.000003165', completion_max: '0.000015825' }, { route_kind: 'auto_pool' }],
      ['a panel that lists 0', { prompt: '0', completion: '0' }, { route_kind: 'fusion_panel' }],
      ['an orchestration that lists 0', { prompt: '0', completion: '0' }, { route_kind: 'advisor_orchestration' }],
    ])('gives no price for %s', (_name, pricing, trustedrouter) => {
      expect(modelTokenPrice({ id: 'm', pricing, trustedrouter }, trustedRouter, TEXT)).toBeUndefined()
    })

    it.each([
      ['a model', { prompt: '0.000001', completion: '0.000002', input_cache_read: '0.0000001' }, { route_kind: 'model' }, { unit: 'token', input: 1, output: 2, cachedInput: 0.1 }],
      ['a free pool', { prompt: '0', completion: '0' }, { route_kind: 'free_pool' }, { unit: 'token', input: 0, output: 0 }],
      ['a dearest rate that is no number', { prompt: '0.000001', completion: '0.000002', prompt_max: null }, { route_kind: 'model' }, { unit: 'token', input: 1, output: 2 }],
    ])('gives the price of %s', (_name, pricing, trustedrouter, price) => {
      expect(modelTokenPrice({ id: 'm', pricing, trustedrouter }, trustedRouter, TEXT)).toStrictEqual(price)
    })
  })

  // Entry shapes of NanoGPT's detailed list (2026-12-07): `prompt` and
  // `completion` per 1M tokens, the cache prices per 1K.
  describe('NanoGPT', () => {
    const nanogpt = tokenPrices('nanogpt')
    const pricing = { prompt: 5, completion: 30, cacheReadInputPer1kTokens: 0.0005, currency: 'USD', unit: 'per_million_tokens' }

    it.each([
      ['a long prompt', { highContextThresholdTokens: 272000, inputPer1kTokensAbove200k: 0.01, outputPer1kTokensAbove200k: 0.045 }],
      ['the audio of a request', { audio_input: 1 }],
    ])('tells that %s has another rate', (_name, more) => {
      expect(modelTokenPrice({ id: 'm', pricing: { ...pricing, ...more } }, nanogpt, TEXT))
        .toStrictEqual({ unit: 'token', input: 5, output: 30, cachedInput: 0.5, note: 'base rate, some requests have other rates' })
    })

    it('gives no price for a model with a price per request', () => {
      const perRequest = { currency: 'USD', unit: 'per_million_tokens', note: 'per_request', request: 0.015, cached_request: 0 }

      expect(modelTokenPrice({ id: 'fastgpt', pricing: perRequest }, nanogpt, TEXT)).toBeUndefined()
    })
  })

  it('gives no price for a provider whose config has no token price paths', () => {
    expect(modelTokenPrice({ id: 'm', pricing: { prompt: '0.000001', completion: '0.000002' } }, undefined, TEXT)).toBeUndefined()
  })
})

// The ids of the model ID page and the rates of the pricing page
// (2026-11-24).
// https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions
// https://platform.claude.com/docs/en/about-claude/pricing
describe('the price table of Anthropic Console', () => {
  const table = BUILT_IN_PROVIDER_CONFIGS.find((config) => config.id === 'anthropic')?.tokenPrices
  const rates = (input: number, output: number, cachedInput: number, cacheWrite: number) => ({ unit: 'token', input, output, cachedInput, cacheWrite })

  it.each([
    ['claude-fable-5-2', rates(8, 40, 0.2, 10)],
    ['claude-mythos-5-2', rates(8, 40, 0.2, 10)],
    ['claude-fable-5-1', rates(10, 50, 0.25, 12.5)],
    ['claude-fable-5', rates(10, 50, 1, 12.5)],
    ['claude-opus-5-5', rates(4, 20, 0.2, 5)],
    ['claude-opus-5', rates(5, 25, 0.5, 6.25)],
    ['claude-opus-4-8', rates(5, 25, 0.5, 6.25)],
    ['claude-opus-4-7', rates(5, 25, 0.5, 6.25)],
    ['claude-opus-4-6', rates(5, 25, 0.5, 6.25)],
    ['claude-opus-4-5-20251101', rates(5, 25, 0.5, 6.25)],
    ['claude-opus-4-1-20250805', rates(15, 75, 1.5, 18.75)],
    // Opus 4, not a later Opus 4 model whose version starts with `2`.
    ['claude-opus-4-20250514', rates(15, 75, 1.5, 18.75)],
    ['claude-sonnet-5-5', rates(2, 10, 0.1, 2.5)],
    ['claude-sonnet-5', rates(2, 10, 0.2, 2.5)],
    ['claude-sonnet-4-6', rates(3, 15, 0.3, 3.75)],
    ['claude-sonnet-4-5-20250929', rates(3, 15, 0.3, 3.75)],
    ['claude-sonnet-4-20250514', rates(3, 15, 0.3, 3.75)],
    ['claude-haiku-5-5', { ...rates(0.1, 0.5, 0.01, 0.125), note: 'base rate, a prompt of over 100,000 tokens costs 5 times as much' }],
    ['claude-haiku-4-5-20251001', rates(1, 5, 0.1, 1.25)],
    ['CLAUDE-Opus-4-1', rates(15, 75, 1.5, 18.75)],
  ])('gives %s its rates', (id, price) => {
    expect(tokenTablePrice(id, table)).toStrictEqual(price)
  })

  it.each(['claude-opus-6', 'claude-opus-5-6', 'claude-mythos-preview', 'claude-sonnet-4-7', 'claude-haiku-5', 'claude-3-7-sonnet-20250219', 'claude-opus-4-5-latest'])(
    'gives %s, which the table does not know, no price',
    (id) => {
      expect(tokenTablePrice(id, table)).toBeUndefined()
    },
  )

  it('gives no price with no table', () => {
    expect(tokenTablePrice('claude-opus-5', undefined)).toBeUndefined()
  })
})

describe('price texts', () => {
  // At least 2 decimals, and about 4 significant digits for a small price,
  // with no other zeros at the end; `$0` for 0; never an exponent.
  it.each([
    [0.1, '$0.10'],
    [3.5, '$3.50'],
    [120, '$120.00'],
    [0.0115, '$0.0115'],
    [0.034, '$0.034'],
    [0.0001, '$0.0001'],
    [0.00000012345, '$0.0000001235'],
    [0, '$0'],
  ])('writes %s USD as %s', (usd, text) => {
    expect(usdText(usd)).toBe(text)
  })

  it('tells the unit of a price and its note', () => {
    expect(priceText({ unit: 'token', input: 0.25, output: 2 })).toBe('$0.25/$2.00 per 1M tokens')
    expect(priceText({ unit: 'character', usd: 30 })).toBe('$30.00 per 1M chars')
    expect(priceText({ unit: 'second', usd: 0.006, note: 'turbo' })).toBe('$0.006 per second (turbo)')
    expect(priceText({ unit: 'image', usd: 0.04 })).toBe('$0.04 per image')
    expect(priceText({ unit: 'clip', usd: 1.2 })).toBe('$1.20 per clip')
    expect(priceText({ unit: 'request', usd: 0.015 })).toBe('$0.015 per request')
  })
})

describe('prices by the length of an input clip', () => {
  const speech: InputLengthPrice = { clipKind: 'audio', usdPerSecond: 0.04, stepSeconds: 1, minSeconds: 3, maxSeconds: 30 }
  const audio = (seconds: number | null) => ({ kind: 'audio' as const, seconds })

  it('counts whole seconds within the billed lengths', () => {
    expect(inputLengthCost(speech, [audio(10.2)])).toBe(0.44)
    expect(inputLengthCost(speech, [audio(1)])).toBe(0.12)
    expect(inputLengthCost(speech, [audio(95)])).toBe(1.2)
  })

  it('counts started minutes, the price of a request, and the least price', () => {
    const minutes: InputLengthPrice = { clipKind: 'video', usdPerSecond: 0.5 / 60, stepSeconds: 60, minUsd: 0.5 }
    const video = (seconds: number) => ({ kind: 'video' as const, seconds })

    expect([inputLengthCost(minutes, [video(61)]), inputLengthCost(minutes, [video(10)])]).toStrictEqual([1, 0.5])
    expect(inputLengthCost({ ...speech, baseUsd: 0.7 }, [audio(5)])).toBe(0.9)
    expect(inputLengthCost({ clipKind: 'audio', usdPerSecond: 0.01, stepSeconds: 1, minUsd: 0.11 }, [audio(2)])).toBe(0.11)
  })

  // No data tells the price of two clips, nor of one whose length Dez
  // cannot tell (sent by its link).
  it('gives no price unless the request has exactly one clip of the kind, of a known length', () => {
    expect(inputLengthCost(speech, [{ kind: 'video', seconds: 5 }])).toBeUndefined()
    expect(inputLengthCost(speech, [audio(5), audio(5)])).toBeUndefined()
    expect(inputLengthCost(speech, [audio(null)])).toBeUndefined()
    expect(inputLengthCost(undefined, [audio(5)])).toBeUndefined()
    expect(inputLengthCost(speech, [{ kind: 'video', seconds: 5 }, audio(5)])).toBe(0.2)
  })

  it('tells the rule of the price', () => {
    expect(inputLengthText({ ...speech, baseUsd: 0.7 })).toBe('input audio, whole seconds, 3–30 s billed, +$0.70 a request')
    expect(inputLengthText({ clipKind: 'video', usdPerSecond: 0.11, stepSeconds: 60, minUsd: 0.11 })).toBe('input video, started minutes, at least $0.11')
    expect(inputLengthText({ clipKind: 'video', usdPerSecond: 0.11, stepSeconds: 1, maxSeconds: 600 })).toBe('input video, whole seconds, at most 600 s billed')
  })
})

describe('the quote cache', () => {
  const quote = (values: PriceQuote['values'], at: number, usd = 1): PriceQuote =>
    ({ providerId: 'venice', modelId: 'wan', kind: 'video', values, usd, at })
  const request = { providerId: 'venice', modelId: 'wan', kind: 'video' as const, values: { resolution: '720p', duration: '5s' } }

  it('finds the newest fresh quote of the same values in any name order, and only of the same request', () => {
    const quotes = [quote({ duration: '5s', resolution: '720p' }, 10, 2), quote({ resolution: '720p', duration: '5s' }, 20, 3), quote({ resolution: '720p', duration: '5s' }, 5, 4)]
    expect(freshQuote(quotes, request, 30)?.usd).toBe(3)
    expect(freshQuote(quotes, request, 15 + PRICE_LIFETIME_MS)?.usd).toBe(3)
    expect(freshQuote(quotes, request, 20 + PRICE_LIFETIME_MS)).toBeUndefined()
    expect(freshQuote(quotes, { ...request, values: { resolution: '1080p', duration: '5s' } }, 30)).toBeUndefined()
    expect(freshQuote(quotes, { ...request, kind: 'imageToVideo' }, 30)).toBeUndefined()
    expect(freshQuote(quotes, { ...request, modelId: 'other' }, 30)).toBeUndefined()
    expect(freshQuote(quotes, { ...request, providerId: 'openrouter' }, 30)).toBeUndefined()
  })

  it('replaces the quote of the same request and drops the old quotes when it adds one', () => {
    const old = quote({ duration: '8s' }, 0)
    const other = quote({ duration: '10s' }, PRICE_LIFETIME_MS)
    const same = quote({ duration: '5s', resolution: '720p' }, PRICE_LIFETIME_MS)
    const added = quote({ resolution: '720p', duration: '5s' }, PRICE_LIFETIME_MS + 1, 9)
    expect(withQuote([old, other, same], added, PRICE_LIFETIME_MS + 1)).toStrictEqual([other, added])
  })
})
