import { effectiveRequest, type ModelInfo } from './types'

// The clip data of a model: what a media request to it can set, the rules
// of its text, the rules of its input images and clips, the file type of
// an image that Dez cannot store, and the list price of a model of a media
// request kind. Image models have some of it too (the parameters of an
// upscale, the image rules of an edit; `Provider.withClipData`,
// `Provider.withPrices`). A media format can read it from model lists that
// only the media API has (`MediaFormat.modelLists`), and such a list can
// fail while the provider's own model list loads.

/** `models`, the list of a model check of which the media lists of the
 *  indexes `failedLists` (`MediaFormat.modelLists` order) did not load,
 *  each model with the clip data that it lacks and that `cached` (the
 *  models that the model cache has of the provider, from the checks
 *  before) has for it, and after them each model of `cached` that only
 *  such a list gave (`ModelInfo.mediaList`) and that `models` lacks.
 *  Without this, a video model would lose its lengths, and a request to it
 *  would be refused until the next good check; and a model that only a
 *  media list holds (NanoGPT's media models) would leave the picker.
 *
 *  Data that the new list has wins, field by field: it is newer (the
 *  voices of a speech model come from the provider's own list). So a
 *  model of a media list that loaded keeps an old field only when the new
 *  data has none of it. Only a model that has the same request kind as
 *  before keeps data, because the parameters of another kind are not its
 *  request fields. A model that the cache does not have keeps nothing. A
 *  chat model keeps no price here: its price comes from the provider's own
 *  list, which loaded, or from a price request (`withKeptLoadedPrices`,
 *  modelPrices.ts).
 *
 *  The result shares the kept data and models with `cached`: the caller
 *  copies the models before it stores them. */
export function withKeptClipData(models: readonly ModelInfo[], cached: readonly ModelInfo[], failedLists: readonly number[]): ModelInfo[] {
  const cachedById = new Map(cached.map((model) => [model.id, model]))
  const withData = models.map((model) => {
    const known = cachedById.get(model.id)
    if (!known || effectiveRequest(known) !== effectiveRequest(model)) return model
    return {
      ...model,
      ...(model.parameters === undefined && known.parameters && { parameters: known.parameters }),
      ...(model.text === undefined && known.text && { text: known.text }),
      ...(model.images === undefined && known.images && { images: known.images }),
      ...(model.clips === undefined && known.clips && { clips: known.clips }),
      ...(model.unstoredOutput === undefined && known.unstoredOutput !== undefined && { unstoredOutput: known.unstoredOutput }),
      ...(model.price === undefined && known.price && effectiveRequest(model) !== 'chat' && { price: known.price }),
    }
  })
  const listed = new Set(models.map((model) => model.id))
  const kept = cached.filter((model) => model.mediaList !== undefined && failedLists.includes(model.mediaList) && !listed.has(model.id))
  return [...withData, ...kept]
}
