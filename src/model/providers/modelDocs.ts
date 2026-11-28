import { oneLineCut } from '../../utils/oneLineCut'

// The facts that the API docs of a provider tell of one media model: the
// fields that a request can hold, with their values, and the longest
// prompt. A format with a doc reader (`MediaFormat.docs`) reads them from
// the doc page of the model (dez.provider/modelDocs). The docs are prose,
// so each fact is a hint: values and ranges here never make Dez refuse a
// value (the rule at the top of modelParameters.ts).

interface DocFieldBase {
  name: string
  // The text of the field in the docs, as plain text on one line.
  help?: string
}

/** One scalar field of a request, as the docs tell it. `values` are the
 *  values that its text names, in the order of the text; `range` the
 *  smallest and the largest number that its text allows. */
export type DocField = DocFieldBase & (
  | { type: 'string', default?: string, values?: string[] }
  | { type: 'integer' | 'number', default?: number, values?: number[], range?: { min: number, max: number } }
  | { type: 'boolean', default?: boolean }
)

export interface ModelDocs {
  fields: DocField[]
  // The most characters of the prompt of a request.
  maxPromptLength?: number
}

// Caps of the facts of one page: a doc page is text of the provider's
// web site, and the facts go into model_cache.json and into tool texts.
export const MAX_DOC_FIELDS = 60
export const MAX_DOC_VALUES = 64
export const MAX_DOC_VALUE_LENGTH = 100
export const MAX_DOC_HELP_LENGTH = 400
const MAX_DOC_NAME_LENGTH = 100

/** How long the doc facts of a model stay fresh: a change of the docs
 *  shows within this time, with no new build of Dez. */
export const DOCS_LIFETIME_MS = 60 * 60 * 1000

/** Whether doc facts that Dez read at `at` are fresh at `now`. A time of
 *  the future (a clock that went back) is not fresh. */
export function isFreshDocs(at: number, now: number): boolean {
  return now >= at && now - at < DOCS_LIFETIME_MS
}

/** A copy that shares no list or object with `docs`. */
export function cloneModelDocs(docs: ModelDocs): ModelDocs {
  return { ...docs, fields: docs.fields.map(cloneDocField) }
}

function cloneDocField(field: DocField): DocField {
  if (field.type === 'boolean') return { ...field }
  if (field.type === 'string') return { ...field, ...(field.values && { values: [...field.values] }) }
  return { ...field, ...(field.values && { values: [...field.values] }), ...(field.range && { range: { ...field.range } }) }
}

/** `docs` within the caps above. A value or a name that is too long is
 *  dropped, not cut: a cut value is a wrong value. A help text is cut. */
export function cappedModelDocs(docs: ModelDocs): ModelDocs {
  const fields = docs.fields
    .filter((field) => field.name.length <= MAX_DOC_NAME_LENGTH)
    .slice(0, MAX_DOC_FIELDS)
    .map(cappedField)
  return { fields, ...(docs.maxPromptLength !== undefined && { maxPromptLength: docs.maxPromptLength }) }
}

function cappedField(field: DocField): DocField {
  const help = field.help === undefined ? {} : { help: oneLineCut(field.help, MAX_DOC_HELP_LENGTH) }
  if (field.type === 'boolean') return { ...field, ...help }
  if (field.type === 'string') {
    const { values, default: fallback, ...rest } = field
    const kept = values?.filter((value) => value.length <= MAX_DOC_VALUE_LENGTH).slice(0, MAX_DOC_VALUES)
    return {
      ...rest,
      ...(fallback !== undefined && fallback.length <= MAX_DOC_VALUE_LENGTH && { default: fallback }),
      ...(kept && kept.length > 0 && { values: kept }),
      ...help,
    }
  }
  return { ...field, ...(field.values && { values: field.values.slice(0, MAX_DOC_VALUES) }), ...help }
}
