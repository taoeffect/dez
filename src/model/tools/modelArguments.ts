import { rawErrorText } from '../../utils/errorText'
import { modelRefKey, parseModelRefKey } from '../chat/modelRef'
import type { ModelRef } from '../chat/types'
import { availableModels } from '../modelSearch'
import type { ModelCache } from '../persistence/types'
import { checkedParameterValues, type ParameterValues } from '../providers/modelParameters'
import type { ModelInfo, ProviderInfo } from '../providers/types'
import { ToolError, type ToolArguments } from './types'

// The arguments that the tools of one model share (`model_info`,
// `model_invoke`): the model that a call names by its full id, and the
// values of its parameters. One reader for each, so that both tools take
// the same ids and the same values, and answer a bad one with the same
// text.

/** Where a model finds the full id of a model. */
export const FIND_MODELS = 'Use model_list to find the full ids of the models that the user can use.'

/** The provider and the cached model of a call. */
export interface ModelTarget {
  provider: ProviderInfo
  model: ModelInfo
}

/** The provider of `ref`, and its model among the models that `model_list`
 *  lists (`availableModels`); each one is absent when there is none. */
export function listedModel(cache: ModelCache, providers: readonly ProviderInfo[], ref: ModelRef): Partial<ModelTarget> {
  const provider = providers.find((candidate) => candidate.id === ref.providerId)
  const model = provider && availableModels(cache, [provider]).find((candidate) => candidate.id === ref.modelId)
  return { ...(provider && { provider }), ...(model && { model }) }
}

// The most ids that the error of a wrong id names.
const MAX_NEAR_IDS = 3

// The letters and the digits of an id, in lower case: a model that copies
// an id writes `2-6` for `2.6`, `_` for `-`, or a capital.
function idLetters(id: string): string {
  return id.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

// How many single-character changes (insert, delete, replace) turn `a`
// into `b`: the Levenshtein distance, with one row of the table at a time.
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    row = next
  }
  return row[b.length]
}

// The fewest letters and digits of an id that count as a part of another
// id: a shorter text (`o1`) is in too many ids by chance.
const MIN_PART_LENGTH = 4

// How near the id letters `letters` are to the text letters `wanted`: the
// number of changes, or null when the id is not near (`nearModelIds`).
function idDistance(wanted: string, letters: string): number | null {
  const distance = editDistance(wanted, letters)
  const mostChanges = Math.max(1, Math.floor(wanted.length / 5))
  const [shorter, longer] = wanted.length < letters.length ? [wanted, letters] : [letters, wanted]
  return distance <= mostChanges || (shorter.length >= MIN_PART_LENGTH && longer.includes(shorter)) ? distance : null
}

/** The full ids of the models of `models` whose ids are nearest to one of
 *  `names`, the texts of a call, the nearest first, at most `MAX_NEAR_IDS`;
 *  none when no id is near. An id counts with its smallest number of
 *  changes to a text that it is near. Only the letters and the digits count
 *  (`idLetters`). An id is near when a few changes make it (one for each
 *  five characters), or when one id holds the other (`gpt-4o` for
 *  `openai/gpt-4o`). */
export function nearModelIds(models: readonly ModelInfo[], names: readonly string[]): string[] {
  const wanted = names.map(idLetters).filter((letters) => letters !== '')
  return models
    .flatMap((model) => {
      const letters = idLetters(model.id)
      const distances = wanted.flatMap((text) => idDistance(text, letters) ?? [])
      if (distances.length === 0) return []
      return [{ id: modelRefKey({ providerId: model.provider, modelId: model.id }), distance: Math.min(...distances) }]
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, MAX_NEAR_IDS)
    .map(({ id }) => id)
}

// What the error of a wrong id adds: the near ids among `models`, so that
// the next call needs no `model_list` call first. Empty with none.
function nearIdsText(models: readonly ModelInfo[], names: readonly string[]): string {
  const ids = nearModelIds(models, names).map((id) => JSON.stringify(id))
  if (ids.length === 0) return ''
  return ids.length === 1
    ? ` The nearest id of a model that the user can use is ${ids[0]}.`
    : ` The nearest ids of models that the user can use are ${ids.join(', ')}.`
}

/** The provider and the model that a call names with `named`, a full id
 *  (`provider/model`, split at the first `/`), among the models that
 *  `model_list` lists.
 *
 *  Throws for a text that is not a full id, an unknown provider, and a
 *  model that the user cannot use; the error names the near ids
 *  (`nearModelIds`) and points to `model_list`, for the model to read.
 *  `advice` is what the error of a text that is no full id adds: a tool
 *  whose `model` is optional tells there what a call with no `model`
 *  gets. */
export function namedModelTarget(cache: ModelCache, providers: readonly ProviderInfo[], named: string, advice = ''): ModelTarget {
  const ref = parseModelRefKey(named)
  if (!ref) {
    const near = nearIdsText(availableModels(cache, providers), [named])
    throw new ToolError(`${JSON.stringify(named)} is not a full model id (provider/model).${near} ${FIND_MODELS}${advice === '' ? '' : ` ${advice}`}`)
  }
  const { provider, model } = listedModel(cache, providers, ref)
  if (provider && model) return { provider, model }
  // The provider part can be the start of a model id of another provider:
  // a model that copies the OpenRouter id `openai/gpt-5` leaves out
  // `openrouter/`, and `minimax/minimax-m2` names a provider of Dez too.
  // So the whole name counts next to the model part.
  const names = [named, ref.modelId]
  if (!provider) {
    throw new ToolError(`No provider has the id ${JSON.stringify(ref.providerId)}.${nearIdsText(availableModels(cache, providers), names)} ${FIND_MODELS}`)
  }
  // A provider with no key, or whose last model check failed, lists no
  // models: then the call can mean the same model at another provider.
  const ownModels = availableModels(cache, [provider])
  const candidates = ownModels.length > 0 ? ownModels : availableModels(cache, providers)
  throw new ToolError(`The user cannot use the model ${JSON.stringify(named)}.${nearIdsText(candidates, names)} ${FIND_MODELS}`)
}

/** The parameter values that the `parameters` argument of a call names (the
 *  text of a JSON object); none when the call has no such argument.
 *  `stored` holds the values that the user chose for the model, which the
 *  call's values go over.
 *
 *  Throws for a text that is not a JSON object, a name that is not a
 *  parameter of the model, a value that its parameter does not take, and a
 *  parameter that does not take effect with the values of the request
 *  (`checkedParameterValues`); the model reads the error. */
export function parameterValuesArgument(model: ModelInfo, args: ToolArguments, stored?: Readonly<ParameterValues>): ParameterValues {
  if (typeof args.parameters !== 'string') return {}
  let chosen: unknown
  try {
    chosen = JSON.parse(args.parameters)
  } catch {
    chosen = undefined
  }
  if (typeof chosen !== 'object' || chosen === null || Array.isArray(chosen)) {
    throw new ToolError('`parameters` must be the text of a JSON object, for example {"duration": "5s"}.')
  }
  try {
    return checkedParameterValues(model.parameters ?? [], chosen as Record<string, unknown>, stored)
  } catch (error) {
    // A provider module throws plain errors, but their texts tell the
    // calling model which names and values the media model takes.
    throw new ToolError(rawErrorText(error), '', { cause: error })
  }
}
