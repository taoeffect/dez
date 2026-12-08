import { describe, expect, it } from 'vitest'
import { emptyModelCache, MODEL_CACHE_VERSION, parseModelCacheJson, serializeModelCacheJson } from './modelCache'

describe('model cache persistence format', () => {
  it('falls back to an empty cache when JSON is malformed', () => {
    expect(parseModelCacheJson('{')).toEqual(emptyModelCache())
  })

  it('falls back to an empty cache for non-object JSON', () => {
    expect(parseModelCacheJson('[]')).toEqual(emptyModelCache())
  })

  it('parses valid providers and round-trips', () => {
    const cache = {
      version: MODEL_CACHE_VERSION,
      providers: {
        openrouter: {
          models: [{ id: 'm1', name: 'Model 1', provider: 'openrouter' }],
          working: true,
          updatedAt: 100,
          lastCheckedAt: 200,
        },
      },
    }
    const parsed = parseModelCacheJson(JSON.stringify(cache))
    expect(parsed).toEqual(cache)
    expect(serializeModelCacheJson(parsed)).toBe(JSON.stringify(parsed, null, 2))
  })

  it('round-trips capability flags, the cache marks, the readable name, and the release date, and reads a model without one as unknown', () => {
    const models = [
      { id: 'vision', name: 'Vision', provider: 'venice', imageInput: true, audioInput: true, videoInput: false, toolCalling: true, thinking: true, cacheMarks: true },
      { id: 'text', name: 'Text', provider: 'venice', imageInput: false, toolCalling: false, thinking: false, cacheMarks: false, unsupportedSettings: ['xSearch'] },
      { id: 'named-by-id', name: 'named-by-id', provider: 'venice', readableName: 'Named By Id', released: '2025-11-18' },
      // A cache written before the thinking flag and the unsupported toggles
      // existed.
      { id: 'tools-only', name: 'Tools only', provider: 'venice', imageInput: true, toolCalling: true },
      // A cache written before the tool flag existed.
      { id: 'image-only', name: 'Image only', provider: 'venice', imageInput: true },
      // A cache written before the flags existed.
      { id: 'old', name: 'Old', provider: 'venice' },
    ]
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: { venice: { models, working: true, updatedAt: 1, lastCheckedAt: 2 } },
    }))

    expect(parsed.providers.venice?.models).toStrictEqual(models)
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  // A hand-edited file: the next model check reads the date again.
  it('drops only a release date that is not a YYYY-MM-DD date, and keeps the model', () => {
    const model = { id: 'm', name: 'M', provider: 'venice' }
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: { venice: { models: ['2025-11-18T00:00:00Z', 1763424000, '', null].map((released) => ({ ...model, released })), working: true, updatedAt: 1, lastCheckedAt: 2 } },
    }))

    expect(parsed.providers.venice?.models).toStrictEqual([model, model, model, model])
  })

  // A hand-edited file: the next model check reads the numbers again.
  it('round-trips the context window and the two image limits, and drops only one that is no positive whole number', () => {
    const model = { id: 'm', name: 'M', provider: 'venice' }
    const counted = { ...model, contextWindow: 1_000_000, imageLimit: 20, messageImageLimit: 10 }
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            counted,
            { ...counted, contextWindow: 0 },
            { ...counted, imageLimit: 2.5 },
            { ...counted, messageImageLimit: -1 },
            { ...model, contextWindow: '200000', imageLimit: null, messageImageLimit: '10' },
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models).toStrictEqual([
      counted,
      { ...model, imageLimit: 20, messageImageLimit: 10 },
      { ...model, contextWindow: 1_000_000, messageImageLimit: 10 },
      { ...model, contextWindow: 1_000_000, imageLimit: 20 },
      model,
    ])
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  // A model that only a media list gave stays in the cache when that list
  // fails (`withKeptClipData`); with no mark, it would leave the picker.
  it('round-trips the media list of a model, and drops only a mark that is no list index', () => {
    const model = { id: 'm', name: 'M', provider: 'nanogpt', request: 'video' }
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: { nanogpt: { models: [0, 2, -1, 1.5, '1'].map((mediaList) => ({ ...model, mediaList })), working: true, updatedAt: 1, lastCheckedAt: 2 } },
    }))

    expect(parsed.providers.nanogpt?.models).toStrictEqual([{ ...model, mediaList: 0 }, { ...model, mediaList: 2 }, model, model, model])
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  it('round-trips the price of a model, and drops only a price that is not valid', () => {
    const model = { id: 'm', name: 'M', provider: 'openrouter' }
    const prices = [
      { unit: 'token', input: 2.5, output: 10, cachedInput: 0.25, cacheWrite: 3.125, note: 'base rate, some requests have other rates' },
      { unit: 'token', input: 0, output: 0 },
      { unit: 'character', usd: 115 },
      { unit: 'clip', usd: 0.03, note: '60 s' },
      { unit: 'request', usd: 0.015 },
    ]
    const badPrices = [
      { unit: 'token', input: 1 },
      { unit: 'clip', usd: -1 },
      { unit: 'job', usd: 0.1 },
      { unit: 'second', usd: 0.1, note: '' },
      '0.1',
    ]
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: { openrouter: { models: [...prices, ...badPrices].map((price) => ({ ...model, price })), working: true, updatedAt: 1, lastCheckedAt: 2 } },
    }))

    expect(parsed.providers.openrouter?.models).toStrictEqual([...prices.map((price) => ({ ...model, price })), ...badPrices.map(() => model)])
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  // The time of a price load keeps a fresh loaded price (or the fact that
  // the provider has none) over a restart, so no send waits for a load.
  it('round-trips the time of a price load, with or without a price, and drops only a time that is not valid', () => {
    const model = { id: 'm', name: 'M', provider: 'apimart' }
    const loaded = [
      { ...model, price: { unit: 'token', input: 1.6, output: 8, note: 'list price' }, contextWindow: 1_000_000, priceLoadedAt: 1000 },
      { ...model, priceLoadedAt: 1000 },
    ]
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: { apimart: { models: [...loaded, { ...model, priceLoadedAt: -1 }, { ...model, priceLoadedAt: '1000' }], working: true, updatedAt: 1, lastCheckedAt: 2 } },
    }))

    expect(parsed.providers.apimart?.models).toStrictEqual([...loaded, model, model])
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  // The doc facts keep the rows of a media model over a restart, so that
  // its rows do not fall back to those of its schema until a new load.
  it('round-trips the doc facts of a model, the time of their load, and the help of a row, and drops facts that are not valid with their time', () => {
    const model = { id: 'magi-2', name: 'Magi 2', provider: 'apimart', request: 'video' }
    const docs = {
      fields: [
        { name: 'duration', type: 'integer', range: { min: 4, max: 30 }, values: [4, 30, 5], default: 5, help: 'Whole seconds from 4 to 30.' },
        { name: 'resolution', type: 'string', values: ['1080p'] },
        { name: 'generate_audio', type: 'boolean', default: true },
      ],
      maxPromptLength: 15000,
    }
    const documented = [
      { ...model, parameters: [{ name: 'duration', label: 'Length (seconds)', options: [4, 5], default: 4, custom: true, help: 'Whole seconds from 4 to 30.' }], docs, docsLoadedAt: 1000 },
      // No page told of the model: the time stays, with no facts.
      { ...model, docsLoadedAt: 1000 },
    ]
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        apimart: {
          models: [
            ...documented,
            { ...model, docs: { fields: [{ name: 'duration', type: 'date' }] }, docsLoadedAt: 1000 },
            { ...model, docs, docsLoadedAt: -1 },
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.apimart?.models).toStrictEqual([...documented, model, { ...model, docs }])
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  it('round-trips the price quotes, drops only a quote that is not valid, and writes no quote list with no quote', () => {
    const quotes = [
      { providerId: 'venice', modelId: 'wan', kind: 'video', values: { duration: '5s', duration_seconds: 5, audio: true }, usd: 0.5, at: 10 },
      { providerId: 'openrouter', modelId: 'x/y', kind: 'image', values: {}, usd: 0, note: 'free today', at: 20 },
    ]
    const badQuotes = [
      { ...quotes[0], providerId: 'Bad Id' },
      { ...quotes[0], kind: 'chat' },
      { ...quotes[0], values: { duration: null } },
      { ...quotes[0], usd: -1 },
      { ...quotes[0], note: '' },
      { ...quotes[0], at: '10' },
      'quote',
    ]
    const parsed = parseModelCacheJson(JSON.stringify({ version: MODEL_CACHE_VERSION, providers: {}, quotes: [quotes[0], ...badQuotes, quotes[1]] }))

    expect(parsed.quotes).toStrictEqual(quotes)
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
    for (const json of [{ version: MODEL_CACHE_VERSION, providers: {} }, { version: MODEL_CACHE_VERSION, providers: {}, quotes: 'none' }, { version: MODEL_CACHE_VERSION, providers: {}, quotes: badQuotes }]) {
      expect(Object.hasOwn(parseModelCacheJson(JSON.stringify(json)), 'quotes')).toBe(false)
    }
  })

  it('round-trips outputs and request kinds, and drops only a model with an unknown one', () => {
    const models = [
      { id: 'edit', name: 'Edit', provider: 'venice', outputs: ['image'], request: 'imageEdit' },
      { id: 'chat', name: 'Chat', provider: 'venice', imageInput: true, outputs: ['text', 'image'], request: 'chat' },
      // Known to make none of the types.
      { id: 'embed', name: 'Embed', provider: 'venice', outputs: [], request: 'none' },
      { id: 'listen', name: 'Listen', provider: 'venice', outputs: ['text'], request: 'transcription' },
      // A cache written before outputs and request kinds existed.
      { id: 'old', name: 'Old', provider: 'venice' },
    ]
    // A cache of an older Dez told the clip that a model with no request
    // needed; the next model check gives the model its request.
    const oldClipInput = { id: 'old-listen', name: 'Old listen', provider: 'venice', outputs: ['text'], request: 'none' }
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            ...models,
            { id: 'new-output', name: 'New output', provider: 'venice', outputs: ['text', 'embedding'] },
            { id: 'new-request', name: 'New request', provider: 'venice', request: 'speech' },
            { ...oldClipInput, clipInput: 'audio' },
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models).toStrictEqual([...models, oldClipInput])
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  it('round-trips the parameters, text rules, image rules, clip rules, unstored file type, and learned image limit of a model, and drops only a model whose data is not valid', () => {
    const models = [
      {
        id: 'film',
        name: 'Film',
        provider: 'venice',
        request: 'video',
        parameters: [
          { name: 'duration', label: 'Length', options: ['5s', '10s'], default: '5s' },
          { name: 'seconds', label: 'Length (seconds)', options: [1, 5] },
          { name: 'duration_seconds', label: 'Length (seconds)', min: 1, max: 30, default: 5 },
          { name: 'steps', label: 'Steps', min: 1, max: 8 },
          { name: 'speed', label: 'Speed', min: 0.7, max: 1.2, step: 0.05, default: 1 },
          { name: 'pace', label: 'Pace', min: 0.25, max: 4, step: 0.05, anyNumber: true },
          // Lists that also take a text that they do not hold.
          { name: 'voice', label: 'Voice', options: ['Aria', 'Roger'], default: 'Aria', custom: true },
          { name: 'speaker', label: 'Speaker', options: [], custom: true },
          { name: 'loop', label: 'Loop' },
          { name: 'enhance', label: 'Enhance', default: true },
          // The names of options, a text of the user, a condition, and a
          // parameter that a request needs.
          { name: 'resolution', label: 'Resolution', options: ['480p', '720p'], optionLabels: ['480p ($0.05/s)', '720p ($0.10/s)'], required: true },
          { name: 'script', label: 'Script', options: [], custom: true, text: { maxLength: 1000, lines: true, placeholder: 'Hello' }, shownWhen: { name: 'enhance', values: [true] } },
        ],
      },
      {
        id: 'song',
        name: 'Song',
        provider: 'venice',
        request: 'music',
        text: { minPromptLength: 10, maxPromptLength: 300, lyrics: { required: true, maxLength: 3000 } },
      },
      { id: 'sound', name: 'Sound', provider: 'venice', request: 'music', text: { lyrics: { required: false, note: 'Lyrics turn on Custom mode.' } } },
      { id: 'frames', name: 'Frames', provider: 'venice', request: 'imageToVideo', images: { maxImages: 2 } },
      { id: 'first-frame', name: 'First frame', provider: 'venice', request: 'imageToVideo', images: { maxImages: 2 }, learnedImageLimit: { maxImages: 1, entry: '0badf00d' } },
      {
        id: 'sized',
        name: 'Sized',
        provider: 'venice',
        request: 'imageToVideo',
        images: { maxImages: 2, size: { minShortSide: 300, minAspectRatio: 0.4, maxAspectRatio: 2.5 } },
      },
      { id: 'styles', name: 'Styles', provider: 'venice', request: 'image', images: { maxImages: 1, minImages: 1 }, unstoredOutput: 'TIFF' },
      { id: 'references', name: 'References', provider: 'venice', request: 'imageToVideo', images: { maxImages: 7, references: { promptName: '@Image{n}' } } },
      {
        id: 'frames-or-references',
        name: 'Frames or references',
        provider: 'venice',
        request: 'video',
        images: { maxImages: 2, whenParameter: { name: 'images_as', value: 'references', rules: { maxImages: 16, references: {} } } },
      },
      {
        id: 'clip-references',
        name: 'Clip references',
        provider: 'venice',
        request: 'video',
        clips: {
          audio: { use: 'reference', maxClips: 3, minSeconds: 0.5, maxSeconds: 15, maxTotalSeconds: 15, maxBytes: 15_000_000, types: ['audio/wav', 'audio/mpeg'], promptName: '@Audio{n}' },
          // One length only: the least length is the most length.
          video: { use: 'reference', maxClips: 3, minSeconds: 2, maxSeconds: 2, maxBytes: 50_000_000, types: ['video/mp4'] },
          audioNeedsVisual: true,
        },
      },
      { id: 'voices', name: 'Voices', provider: 'venice', request: 'video', clips: { audio: { use: 'voice', types: ['audio/wav'] } } },
      { id: 'by-address', name: 'By address', provider: 'venice', request: 'video', clips: { audio: { use: 'reference', urlOnly: true }, video: { use: 'reference', urlOnly: true } } },
      { id: 'soundtrack', name: 'Soundtrack', provider: 'venice', request: 'imageToVideo', clips: { audio: { use: 'background', maxClips: 1, maxSeconds: 30 } } },
      {
        id: 'fields',
        name: 'Fields',
        provider: 'venice',
        request: 'imageToVideo',
        images: {
          maxImages: 3,
          maxBytes: 4_000_000,
          fields: [{ name: 'imageUrl', dataName: 'imageDataUrl', frame: 'first' }, { name: 'end_image', frame: 'last' }],
          whenParameter: { name: 'mode', value: 'reference-to-video', rules: { maxImages: 9, references: {}, fields: [{ name: 'images', list: true }] } },
        },
        clips: {
          audio: { use: 'background', maxClips: 2, minClips: 2, maxBytes: 4_000_000, takesLinks: true, fields: [{ name: 'audio', dataName: 'audioDataUrl' }, { name: 'audios', list: true }] },
          video: { use: 'source', maxClips: 1, urlOnly: true, fields: [{ name: 'videoUrl' }] },
        },
      },
      // A cache written before parameters existed.
      { id: 'old', name: 'Old', provider: 'venice', request: 'video' },
    ]
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            ...models,
            { id: 'no-options', name: 'No options', provider: 'venice', parameters: [{ name: 'voice', label: 'Voice', options: [] }] },
            { id: 'bad-mark', name: 'Bad mark', provider: 'venice', parameters: [{ name: 'voice', label: 'Voice', options: ['a'], custom: 'yes' }] },
            { id: 'bad-option', name: 'Bad option', provider: 'venice', parameters: [{ name: 'loop', label: 'Loop', options: [true, false] }] },
            { id: 'half-range', name: 'Half range', provider: 'venice', parameters: [{ name: 'seconds', label: 'Length', min: 1 }] },
            { id: 'no-list', name: 'No list', provider: 'venice', parameters: { name: 'voice', label: 'Voice', options: ['a'] } },
            { id: 'no-step', name: 'No step', provider: 'venice', parameters: [{ name: 'speed', label: 'Speed', min: 1, max: 2, step: 0 }] },
            { id: 'bad-switch', name: 'Bad switch', provider: 'venice', parameters: [{ name: 'loop', label: 'Loop', default: 'on' }] },
            { id: 'few-labels', name: 'Few labels', provider: 'venice', parameters: [{ name: 'size', label: 'Size', options: ['s', 'm'], optionLabels: ['Small'] }] },
            { id: 'no-condition', name: 'No condition', provider: 'venice', parameters: [{ name: 'loop', label: 'Loop', shownWhen: { name: 'mode', values: [] } }] },
            { id: 'bad-text', name: 'Bad text', provider: 'venice', parameters: [{ name: 'script', label: 'Script', options: [], custom: true, text: { maxLength: 0 } }] },
            { id: 'bad-limit', name: 'Bad limit', provider: 'venice', text: { maxPromptLength: -1 } },
            { id: 'bad-lyrics', name: 'Bad lyrics', provider: 'venice', text: { lyrics: true } },
            { id: 'no-frame', name: 'No frame', provider: 'venice', images: { maxImages: 0 } },
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models).toStrictEqual(models)
    expect(parseModelCacheJson(serializeModelCacheJson(parsed))).toStrictEqual(parsed)
  })

  it('drops a size rule or a fewest count of the input images that is not valid, and keeps the model and its other rules', () => {
    const model = (id: string, size: unknown, minImages?: unknown) => ({ id, name: id, provider: 'venice', request: 'imageToVideo', images: { maxImages: 2, size, minImages } })
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            model('one-bad', { minShortSide: -5, maxAspectRatio: 2.5 }),
            model('all-bad', { minShortSide: 'wide', maxPixels: 1.5 }),
            model('no-object', 300),
            model('ratios-apart', { minAspectRatio: 2.5, maxAspectRatio: 0.4, minShortSide: 240 }),
            model('more-than-most', undefined, 3),
            model('part-image', undefined, 1.5),
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models.map(({ id, images }) => [id, images])).toStrictEqual([
      ['one-bad', { maxImages: 2, size: { maxAspectRatio: 2.5 } }],
      ['all-bad', { maxImages: 2 }],
      ['no-object', { maxImages: 2 }],
      ['ratios-apart', { maxImages: 2, size: { minShortSide: 240 } }],
      ['more-than-most', { maxImages: 2 }],
      ['part-image', { maxImages: 2 }],
    ])
  })

  it('drops a prompt name with no number or a parameter rule that is not valid, and keeps the model and its other rules', () => {
    const model = (id: string, images: Record<string, unknown>) => ({ id, name: id, provider: 'venice', request: 'video', images: { maxImages: 2, ...images } })
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            model('no-number', { references: { promptName: '@Image' } }),
            model('name-not-text', { references: { promptName: 1 } }),
            model('no-name', { whenParameter: { value: 'references', rules: { maxImages: 16 } } }),
            model('bad-value', { whenParameter: { name: 'images_as', value: true, rules: { maxImages: 16 } } }),
            model('no-count', { whenParameter: { name: 'images_as', value: 'references', rules: { references: {} } } }),
            // A bad part of the other rules is dropped alone, as in the
            // model's own rules.
            model('bad-name-inside', { whenParameter: { name: 'images_as', value: 'references', rules: { maxImages: 16, references: { promptName: '@Image' } } } }),
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models.map(({ id, images }) => [id, images])).toStrictEqual([
      ['no-number', { maxImages: 2, references: {} }],
      ['name-not-text', { maxImages: 2, references: {} }],
      ['no-name', { maxImages: 2 }],
      ['bad-value', { maxImages: 2 }],
      ['no-count', { maxImages: 2 }],
      ['bad-name-inside', { maxImages: 2, whenParameter: { name: 'images_as', value: 'references', rules: { maxImages: 16, references: {} } } }],
    ])
  })

  it('drops a learned image limit that is not valid, and keeps the model', () => {
    const model = (id: string, learnedImageLimit: unknown) => ({ id, name: id, provider: 'venice', request: 'imageToVideo', images: { maxImages: 2 }, learnedImageLimit })
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            model('none', 0),
            model('no-images', { maxImages: 0, entry: '0badf00d' }),
            model('part-image', { maxImages: 1.5, entry: '0badf00d' }),
            model('text', { maxImages: '1', entry: '0badf00d' }),
            model('no-entry', { maxImages: 1 }),
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models).toStrictEqual(['none', 'no-images', 'part-image', 'text', 'no-entry']
      .map((id) => ({ id, name: id, provider: 'venice', request: 'imageToVideo', images: { maxImages: 2 } })))
  })

  it('drops a clip rule that is not valid alone, and keeps the model, the kind, and its other rules', () => {
    const model = (id: string, audio: Record<string, unknown>) => ({ id, name: id, provider: 'venice', request: 'video', clips: { audio: { use: 'reference', maxClips: 2, maxSeconds: 10, ...audio } } })
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            model('no-count', { maxClips: 0 }),
            model('part-count', { maxClips: 1.5 }),
            model('type-not-text', { types: ['audio/wav', 3] }),
            model('no-types', { types: [] }),
            model('least-above-most', { minSeconds: 20 }),
            model('no-least-count', { minClips: 0 }),
            model('least-count-above-most', { minClips: 3 }),
            model('no-number', { promptName: '@Audio' }),
            model('url-only-not-true', { urlOnly: 'yes' }),
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    const kept = { audio: { use: 'reference', maxClips: 2, maxSeconds: 10 } }
    expect(parsed.providers.venice?.models.map(({ id, clips }) => [id, clips])).toStrictEqual([
      ['no-count', { audio: { use: 'reference', maxSeconds: 10 } }],
      ['part-count', { audio: { use: 'reference', maxSeconds: 10 } }],
      ['type-not-text', kept],
      ['no-types', kept],
      ['least-above-most', kept],
      ['no-least-count', kept],
      ['least-count-above-most', kept],
      ['no-number', kept],
      ['url-only-not-true', kept],
    ])
  })

  // Each file would go in a field that the model does not read.
  it('drops the model or the clip kind whose fields are not valid, and a link rule that is not true alone', () => {
    const model = (id: string, rules: Record<string, unknown>) => ({ id, name: id, provider: 'venice', request: 'video', ...rules })
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            model('list-first', { images: { maxImages: 2, fields: [{ name: 'images', list: true }, { name: 'imageUrl' }] } }),
            model('bad-frame', { images: { maxImages: 1, fields: [{ name: 'imageUrl', frame: 'middle' }] } }),
            model('no-fields', { images: { maxImages: 1, fields: [] } }),
            model('more-keys', { clips: { audio: { use: 'background', fields: [{ name: 'audio', path: 'body.audio' }] }, video: { use: 'source' } } }),
            model('links-not-true', { clips: { video: { use: 'source', maxBytes: 5, takesLinks: 'yes', fields: [{ name: 'videoUrl' }] } } }),
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models.map(({ id, clips }) => [id, clips])).toStrictEqual([
      ['more-keys', { video: { use: 'source' } }],
      ['links-not-true', { video: { use: 'source', maxBytes: 5, fields: [{ name: 'videoUrl' }] } }],
    ])
  })

  it('drops a clip kind that is not valid alone, and keeps the model and its other kind', () => {
    const video = { use: 'reference', maxClips: 2 }
    const model = (id: string, clips: Record<string, unknown>) => ({ id, name: id, provider: 'venice', request: 'video', clips })
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        venice: {
          models: [
            model('unknown-use', { audio: { use: 'lipsync', maxClips: 1 }, video }),
            model('no-object', { audio: 'wav', video }),
            // The rule of the audio clips goes with them.
            model('needs-visual', { audio: { use: 'lipsync' }, video, audioNeedsVisual: true }),
            // As a model with no clip rules, it takes no clip.
            model('no-kind', { audio: { use: 'lipsync' }, audioNeedsVisual: true }),
          ],
          working: true,
          updatedAt: 1,
          lastCheckedAt: 2,
        },
      },
    }))

    expect(parsed.providers.venice?.models.map((model) => [model.id, 'clips' in model ? model.clips : 'no field'])).toStrictEqual([
      ['unknown-use', { video }],
      ['no-object', { video }],
      ['needs-visual', { video }],
      ['no-kind', 'no field'],
    ])
  })

  it('keeps custom provider ids and drops keys that are not valid provider ids', () => {
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        'my-server_2': { models: [], working: true, updatedAt: 0, lastCheckedAt: 0 },
        'ollama/local': { models: [], working: true, updatedAt: 0, lastCheckedAt: 0 },
        '': { models: [], working: true, updatedAt: 0, lastCheckedAt: 0 },
        zai: { models: [], working: false, updatedAt: 1, lastCheckedAt: 2 },
      },
    }))
    expect(Object.keys(parsed.providers)).toEqual(['my-server_2', 'zai'])
    expect(parsed.providers.zai).toEqual({ models: [], working: false, updatedAt: 1, lastCheckedAt: 2 })
  })

  it('drops models whose provider id is not valid', () => {
    const parsed = parseModelCacheJson(JSON.stringify({
      version: MODEL_CACHE_VERSION,
      providers: {
        'my-server': {
          models: [
            { id: 'good', name: 'Good', provider: 'my-server' },
            { id: 'bad', name: 'Bad', provider: 'has space' },
          ],
          working: true,
          updatedAt: 0,
          lastCheckedAt: 0,
        },
      },
    }))
    // A model with a bad provider id is dropped individually; the rest of
    // the provider entry is preserved.
    expect(parsed.providers['my-server']?.models).toEqual([
      { id: 'good', name: 'Good', provider: 'my-server' },
    ])
  })

  it('serializes the empty cache with the current version', () => {
    expect(serializeModelCacheJson(emptyModelCache()))
      .toBe(JSON.stringify({ providers: {}, version: MODEL_CACHE_VERSION }, null, 2))
  })
})
