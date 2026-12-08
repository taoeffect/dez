import { describe, expect, it } from 'vitest'
import { withKeptClipData } from './keptClipData'
import type { ModelInfo } from './types'

describe('withKeptClipData', () => {
  const lengths = [{ name: 'duration', label: 'Length (seconds)', options: [4, 8], default: 4 }]
  const voices = [{ name: 'voice', label: 'Voice', options: ['alloy', 'bella'], default: 'alloy' }]
  const text = { maxPromptLength: 300 }
  const images = { maxImages: 2 }
  const clips = { audio: { use: 'background' as const, maxClips: 1 } }
  const model = (id: string, fields: Partial<ModelInfo> = {}): ModelInfo => ({ id, name: id, provider: 'p', ...fields })

  it('gives a model the parameters, text rules, image rules, and clip rules that the cache has and the new list lacks', () => {
    const cached = [model('film', { request: 'video', parameters: lengths, text, images, clips })]

    expect(withKeptClipData([model('film', { request: 'video' })], cached, [0]))
      .toStrictEqual([model('film', { request: 'video', parameters: lengths, text, images, clips })])
  })

  // Else a request would go to it after a failed image list, and the
  // provider would bill an image that Dez cannot store.
  it('gives an image model the file type that Dez cannot store, which the cache has and the new list lacks', () => {
    const cached = [model('scanner', { request: 'image', images, unstoredOutput: 'TIFF' })]

    expect(withKeptClipData([model('scanner', { request: 'image' })], cached, [0])).toStrictEqual(cached)
  })

  it('gives a media model the list price that the cache has and the new list lacks, and lets a new price win', () => {
    const oldPrice = { unit: 'clip' as const, usd: 0.5, note: '5 s' }
    const newPrice = { unit: 'clip' as const, usd: 0.4, note: '5 s' }
    const cached = [model('film', { request: 'video', price: oldPrice }), model('song', { request: 'music', price: oldPrice })]

    expect(withKeptClipData([model('film', { request: 'video' }), model('song', { request: 'music', price: newPrice })], cached, [0])).toStrictEqual([
      model('film', { request: 'video', price: oldPrice }),
      model('song', { request: 'music', price: newPrice }),
    ])
  })

  // Its price comes from the provider's own list, which loaded: a chat
  // model with no price there now has none.
  it('keeps no price of a chat model', () => {
    const fresh = model('chat', { request: 'chat' })

    expect(withKeptClipData([fresh], [model('chat', { request: 'chat', price: { unit: 'token', input: 1, output: 2 } })], [0])).toStrictEqual([fresh])
  })

  // The voices of a speech model come from the provider's own list, which
  // did load.
  it('lets the data of the new list win, field by field', () => {
    const cached = [model('speech', { request: 'tts', parameters: lengths, text, images })]
    const fresh = model('speech', { request: 'tts', parameters: voices })

    expect(withKeptClipData([fresh], cached, [0])).toStrictEqual([model('speech', { request: 'tts', parameters: voices, text, images })])
  })

  it('keeps the new name and flags of a model, and the order of the new list', () => {
    const cached = [model('film', { name: 'Old name', request: 'video', toolCalling: true, parameters: lengths }), model('gone', { request: 'video', parameters: lengths })]
    const fresh = [model('chat'), model('film', { name: 'New name', request: 'video', imageInput: false })]

    expect(withKeptClipData(fresh, cached, [0])).toStrictEqual([
      model('chat'),
      model('film', { name: 'New name', request: 'video', imageInput: false, parameters: lengths }),
    ])
  })

  // The parameters of another request kind are not fields of its request.
  it.each([
    ['another request kind', model('m', { request: 'imageToVideo' }), model('m', { request: 'video', parameters: lengths })],
    ['a request kind where it had none', model('m', { request: 'video' }), model('m', { parameters: lengths })],
    ['no request any more', model('m', { request: 'none' }), model('m', { request: 'video', parameters: lengths })],
    ['another id', model('m', { request: 'video' }), model('other', { request: 'video', parameters: lengths })],
  ])('keeps nothing for a model that now has %s', (_name, fresh, cached) => {
    expect(withKeptClipData([fresh], [cached], [0])).toStrictEqual([fresh])
  })

  it('keeps nothing when the cache has no model', () => {
    const fresh = [model('film', { request: 'video' })]

    expect(withKeptClipData(fresh, [], [0])).toStrictEqual(fresh)
  })

  // A model that only a media list gives (NanoGPT's media models) would
  // else leave the picker each time its list fails once.
  it('keeps, after the new models, a model of the cache that only a list that failed gave', () => {
    const song = model('song', { request: 'music', mediaList: 1 })
    const cached = [model('film', { request: 'video', mediaList: 0 }), song, model('chat')]

    expect(withKeptClipData([model('chat')], cached, [1])).toStrictEqual([model('chat'), song])
    expect(withKeptClipData([model('chat')], cached, [0, 1])).toStrictEqual([model('chat'), cached[0], song])
  })

  it('keeps no second copy of a model that the new list has', () => {
    const cached = [model('song', { request: 'music', mediaList: 1, parameters: lengths })]
    const fresh = model('song', { request: 'music' })

    expect(withKeptClipData([fresh], cached, [1])).toStrictEqual([model('song', { request: 'music', parameters: lengths })])
  })
})
