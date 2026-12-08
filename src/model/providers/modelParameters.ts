import type { RequestReader } from './requestReader'

// The parameters of a media model: what a request to it can set, such as
// the scale of an upscale, the length of a clip, or the voice of speech. A
// media format reads them from the provider's model data or its docs
// (`ImageFormat.parameters`, `ClipFormat.parameters` in mediaFormats.ts).
// The user sets values in the provider settings popup, and the `model_info`
// tool shows the parameters to a chat model.
// A parameter states only the limits that the provider's data tells, as
// Dez refuses each value that it does not take (`parameterTakes`): a list
// that may not be complete has `custom`, and a range with no step rule has
// `anyNumber`.

// A value of a list of options.
export type OptionValue = string | number

// A value of a parameter, as the provider's API takes it.
export type ParameterValue = OptionValue | boolean

interface ParameterBase {
  // The name of the request field that gets the value. The one exception
  // is a parameter that the format's request reads itself and sends as no
  // field (OpenRouter's `images_as`, mediaFormats.ts).
  name: string
  // The name that the UI shows.
  label: string
  // What the provider's docs tell of the parameter (`ModelDocs`,
  // modelDocs.ts): plain text of the provider, never shown as HTML.
  help?: string
  // The parameter takes effect only while another parameter has one of
  // some values, such as the style of the captions while the captions are
  // on (`shownParameters`): else the UI hides it, and a request sends no
  // value of it. Missing: it always takes effect.
  shownWhen?: ParameterCondition
  // A request needs a value of the parameter while it takes effect
  // (`missingValueProblem`). Missing: with no value, the provider's own
  // default applies.
  required?: true
}

// The parameter `name` has one of `values` (never empty). A switch with
// no value counts as `false`, as its request sends none.
export interface ParameterCondition {
  name: string
  values: ParameterValue[]
}

// The text that a parameter with `custom` takes, when it is a text of the
// user (a negative prompt, a script, a color) and not the id or the name
// of a thing of the provider.
export interface TextFacts {
  // The most characters. Missing: the provider tells no limit.
  maxLength?: number
  // The text can have line breaks (a script, one term a line). Missing:
  // one line.
  lines?: true
  // An example value of the provider, which the empty field shows.
  placeholder?: string
}

// A parameter that takes one value of a list.
export interface OptionsParameter extends ParameterBase {
  // The values that the model lists, each once. Empty only with `custom`.
  options: OptionValue[]
  // The name that the UI shows for each option, in the order of `options`.
  // Missing: the UI shows each value.
  optionLabels?: string[]
  // What Dez sends when no one chose a value. Missing: Dez sends no value,
  // and the provider's own default applies.
  default?: OptionValue
  // The list is not complete: the model also takes a text that `options`
  // does not hold, such as a voice id of its provider that the model list
  // leaves out (`isCustomValue`). Dez cannot check such a text, so the
  // provider does. Missing: the list is closed, and the provider refuses
  // every other value.
  custom?: true
  // With `custom`: the text is a text of the user, with these rules.
  // Missing: the text is an id or a name, so it is one line of at most
  // `MAX_CUSTOM_VALUE_LENGTH` characters.
  text?: TextFacts
}

// A parameter that takes the numbers from `min` to `max`: each number that
// is a whole count of steps away from `min`, or, with `anyNumber`, every
// number of the range.
export interface RangeParameter extends ParameterBase {
  min: number
  max: number
  // The distance between two values, over 0. Missing: 1, so a range with a
  // whole `min` takes whole numbers.
  step?: number
  // The model takes every number of the range. `step` is then no rule of
  // the model: it is only the step of the arrows of the settings field.
  // Missing: the model takes only the numbers on a step.
  anyNumber?: true
  // As for OptionsParameter.
  default?: number
}

// A parameter that is on or off. It has no field of its own that tells its
// kind: a parameter with no `options` and no `min` is a switch.
export interface SwitchParameter extends ParameterBase {
  // As for OptionsParameter.
  default?: boolean
}

export type ModelParameter = OptionsParameter | RangeParameter | SwitchParameter

// Parameter name -> value.
export type ParameterValues = Record<string, ParameterValue>

export function isOptionValue(value: unknown): value is OptionValue {
  return (typeof value === 'string' && value !== '') || (typeof value === 'number' && Number.isFinite(value))
}

export function isParameterValue(value: unknown): value is ParameterValue {
  return isOptionValue(value) || typeof value === 'boolean'
}

// A copy that shares no list or object with `parameter`.
export function cloneModelParameter(parameter: ModelParameter): ModelParameter {
  const { shownWhen } = parameter
  const copy = { ...parameter, ...(shownWhen && { shownWhen: { ...shownWhen, values: [...shownWhen.values] } }) }
  if (!('options' in copy)) return copy
  return {
    ...copy,
    options: [...copy.options],
    ...(copy.optionLabels && { optionLabels: [...copy.optionLabels] }),
    ...(copy.text && { text: { ...copy.text } }),
  }
}

/** A bound of a range that the provider does not tell: a range from
 *  `-OPEN_BOUND` takes every number under its `max`, and one to
 *  `OPEN_BOUND` every number over its `min` (a seed with no limits). It is
 *  far over every value of a provider, and small enough that each whole
 *  number between the two bounds stays exact in the step math
 *  (`rangeSteps`). */
export const OPEN_BOUND = 2 ** 51

/** The limits of a range as text ("from 1 to 10", "of at least -1"), with
 *  no open bound (`OPEN_BOUND`); empty when both are open. */
export function rangeLimitsText(parameter: RangeParameter): string {
  const min = parameter.min > -OPEN_BOUND ? parameter.min : undefined
  const max = parameter.max < OPEN_BOUND ? parameter.max : undefined
  if (min !== undefined && max !== undefined) return `from ${min} to ${max}`
  if (min !== undefined) return `of at least ${min}`
  return max === undefined ? '' : `of at most ${max}`
}

// The count of steps from `min` to `value`; a whole number for a value that
// the range takes.
function rangeSteps(parameter: RangeParameter, value: number): number {
  return (value - parameter.min) / (parameter.step ?? 1)
}

// The numbers of a range with a step under 1 are not exact in binary
// (0.7 + 2 * 0.05 is 0.7999999999999999), so a value counts as on a step
// when it is this near to one.
const STEP_TOLERANCE = 1e-9

/** The most characters of a text that the list of a parameter with
 *  `custom` does not hold, when the text is an id or a name (no `text`).
 *  It is the longest voice id that the docs of a provider tell (Venice's
 *  speech request: "`voice` | string, ≤ 512"). A longer text is a mistake
 *  of the caller, such as a prompt in the wrong field. */
export const MAX_CUSTOM_VALUE_LENGTH = 512

// A control character or a line break.
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u
// A control character other than a tab or a line break, for a text of
// lines.
const NOT_TEXT_LINES = /[^\P{Cc}\t\n\r]/u

// The rules of a text that `parameter` (with `custom`) takes: one line or
// lines, and the most characters (none: no limit).
function customTextRules({ text }: OptionsParameter): { oneLine: boolean, maxLength?: number } {
  if (!text) return { oneLine: true, maxLength: MAX_CUSTOM_VALUE_LENGTH }
  return { oneLine: !text.lines, ...(text.maxLength !== undefined && { maxLength: text.maxLength }) }
}

// Whether `value` is a text that `parameter` (with `custom`) takes in
// place of a listed value: a text that is not blank, within the rules of
// `customTextRules`. The text goes to the provider as it is, and only the
// provider knows if it names a thing.
function isCustomValue(parameter: OptionsParameter, value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '') return false
  const { oneLine, maxLength } = customTextRules(parameter)
  return (maxLength === undefined || value.length <= maxLength) && !(oneLine ? NOT_ONE_LINE : NOT_TEXT_LINES).test(value)
}

// A text `5` is not the number 5: the value goes to the provider as it is.
// (A tool call that writes a number as a text gets the number:
// `valueOfCall`.)
export function parameterTakes(parameter: OptionsParameter, value: unknown): value is OptionValue
export function parameterTakes(parameter: RangeParameter, value: unknown): value is number
export function parameterTakes(parameter: ModelParameter, value: unknown): value is ParameterValue
export function parameterTakes(parameter: ModelParameter, value: unknown): boolean {
  if ('options' in parameter) return isOptionValue(value) && (parameter.options.includes(value) || (parameter.custom === true && isCustomValue(parameter, value)))
  if (!('min' in parameter)) return typeof value === 'boolean'
  if (typeof value !== 'number' || !Number.isFinite(value) || value < parameter.min || value > parameter.max) return false
  if (parameter.anyNumber) return true
  const steps = rangeSteps(parameter, value)
  return Math.abs(steps - Math.round(steps)) < STEP_TOLERANCE
}

/** The value of a range that is nearest to `value`: a number under `min`
 *  gives `min`, one over `max` gives the highest value, and one between
 *  two steps gives the nearer step. A range with `anyNumber` has no steps,
 *  so a number of the range stays as it is. */
export function nearestRangeValue(parameter: RangeParameter, value: number): number {
  if (parameter.anyNumber) return Math.min(parameter.max, Math.max(parameter.min, value))
  const step = parameter.step ?? 1
  const lastStep = Math.floor(rangeSteps(parameter, parameter.max) + STEP_TOLERANCE)
  const steps = Math.min(lastStep, Math.max(0, Math.round(rangeSteps(parameter, value))))
  // 10 decimals take away the binary noise of the product (0.25 + 11 *
  // 0.05 is 0.8000000000000002), and keep every step that a provider names.
  return Number((parameter.min + steps * step).toFixed(10))
}

// The value of each parameter as if each one took effect: the chosen
// value when the parameter takes it, else the parameter's default. A
// parameter with neither gets no entry.
function ownValues(parameters: readonly ModelParameter[], chosen: Readonly<Record<string, unknown>>): ParameterValues {
  const values: ParameterValues = {}
  for (const parameter of parameters) {
    const choice = Object.hasOwn(chosen, parameter.name) ? chosen[parameter.name] : undefined
    const value = parameterTakes(parameter, choice) ? choice : parameter.default
    if (value !== undefined) values[parameter.name] = value
  }
  return values
}

// The names of the parameters that take effect with `values` (`ownValues`):
// each one with no `shownWhen`, and each one whose condition holds, when
// the parameter that the condition names takes effect too. A condition on
// a parameter that the model does not have never holds, and nor does one
// of a loop of conditions.
function shownNames(parameters: readonly ModelParameter[], values: Readonly<ParameterValues>): Set<string> {
  const byName = new Map(parameters.map((parameter) => [parameter.name, parameter]))
  const known = new Map<string, boolean>()
  const visiting = new Set<string>()
  const shows = (parameter: ModelParameter): boolean => {
    const done = known.get(parameter.name)
    if (done !== undefined) return done
    const condition = parameter.shownWhen
    if (!condition) return true
    if (visiting.has(parameter.name)) return false
    visiting.add(parameter.name)
    const named = byName.get(condition.name)
    const value = named && (values[named.name] ?? (isSwitch(named) ? false : undefined))
    const result = named !== undefined && value !== undefined && condition.values.includes(value) && shows(named)
    visiting.delete(parameter.name)
    known.set(parameter.name, result)
    return result
  }
  return new Set(parameters.filter(shows).map(({ name }) => name))
}

function isSwitch(parameter: ModelParameter): parameter is SwitchParameter {
  return !('options' in parameter) && !('min' in parameter)
}

/** The parameters that take effect with the values `chosen`, as the UI
 *  shows them (`ModelParameter.shownWhen`). */
export function shownParameters(parameters: readonly ModelParameter[], chosen: Readonly<Record<string, unknown>> = {}): ModelParameter[] {
  const shown = shownNames(parameters, ownValues(parameters, chosen))
  return parameters.filter(({ name }) => shown.has(name))
}

/** The value that a request sends for each parameter of a model: the chosen
 *  value when the parameter takes it, else the parameter's default. A
 *  parameter with neither gets no entry, and so does a parameter that does
 *  not take effect (`shownParameters`). A chosen value that the model does
 *  not take counts as not chosen, so a stored choice never breaks a request
 *  after the provider changed the model. */
export function effectiveParameterValues(parameters: readonly ModelParameter[], chosen: Readonly<Record<string, unknown>> = {}): ParameterValues {
  const values = ownValues(parameters, chosen)
  const shown = shownNames(parameters, values)
  return Object.fromEntries(Object.entries(values).filter(([name]) => shown.has(name)))
}

/** Why a request with the values `chosen` cannot go to the model
 *  `modelName`: a required parameter that takes effect has no value
 *  (`ModelParameter.required`). The text is for `reader`; null when no
 *  value is missing. The check costs nothing, and its text is clearer than
 *  the provider's error. */
export function missingValueProblem(modelName: string, parameters: readonly ModelParameter[], chosen: Readonly<Record<string, unknown>> | undefined, reader: RequestReader): string | null {
  const values = ownValues(parameters, chosen ?? {})
  const shown = shownNames(parameters, values)
  const missing = parameters.find(({ name, required }) => required && shown.has(name) && values[name] === undefined)
  if (!missing) return null
  return reader === 'user'
    ? `${modelName} needs a value of "${missing.label}". Set it under "Model Parameters" in the settings popup (the gear button next to the model picker), then send again.`
    : `${modelName} needs a value of the parameter ${JSON.stringify(missing.name)} (${missing.label}). Give it in \`parameters\`.`
}

function takesText(parameter: ModelParameter): string {
  if ('options' in parameter) {
    const options = parameter.options.map((option) => JSON.stringify(option)).join(', ')
    if (!parameter.custom) return `one of: ${options}`
    const { oneLine, maxLength } = customTextRules(parameter)
    const most = maxLength === undefined ? '' : `at most ${maxLength} characters`
    if (options === '') return `a text${oneLine ? ' of one line' : ''}${most && ` (${most})`}`
    const rules = [oneLine ? 'one line' : '', most].filter(Boolean).join(', ')
    return `one of: ${options}, or the text of another value that the provider takes${rules && ` (${rules})`}`
  }
  if (!('min' in parameter)) return 'true or false'
  const limits = rangeLimitsText(parameter)
  const within = limits && ` ${limits}`
  if (parameter.anyNumber) return `a number${within}`
  const step = parameter.step ?? 1
  return step === 1 && Number.isInteger(parameter.min)
    ? `a whole number${within}`
    : `a number${within} in steps of ${step}`
}

// The values of a condition as text: `"captions"` or `one of "a", "b"`.
function conditionValuesText({ values }: ParameterCondition): string {
  const texts = values.map((value) => JSON.stringify(value))
  return texts.length === 1 ? texts[0] : `one of ${texts.join(', ')}`
}

// The text of a number, as a calling model writes one (`"30"` for 30).
const NUMBER_TEXT = /^-?\d+(?:\.\d+)?$/

// A value of a tool call as its parameter takes it. A calling model
// writes a number as a text at times. When the parameter does not take
// the text and takes the number, the value is clear, so it counts as the
// number. A stored choice gets no such help (`effectiveParameterValues`):
// Dez wrote it.
function valueOfCall(parameter: ModelParameter, value: unknown): unknown {
  if (typeof value !== 'string' || parameterTakes(parameter, value) || !NUMBER_TEXT.test(value)) return value
  const number = Number(value)
  return parameterTakes(parameter, number) ? number : value
}

/** `chosen` as parameter values, for values that a caller names one by one
 *  (a tool call). Throws for a name that is not a parameter of the model,
 *  for a value that its parameter does not take, and for a parameter that
 *  does not take effect with these values over the values `stored` (the
 *  user's). The message tells what the model takes, for a chat model to
 *  read. A provider can take a field that Dez has no parameter for, so the
 *  text of an unknown name tells only what Dez has. */
export function checkedParameterValues(parameters: readonly ModelParameter[], chosen: Readonly<Record<string, unknown>>, stored: Readonly<Record<string, unknown>> = {}): ParameterValues {
  const values: ParameterValues = {}
  for (const [name, value] of Object.entries(chosen)) {
    const parameter = parameters.find((candidate) => candidate.name === name)
    if (!parameter) {
      const names = parameters.map((candidate) => candidate.name).join(', ')
      throw new Error(names === ''
        ? 'Dez has no parameters for this model: leave out `parameters`.'
        : `Dez has no parameter ${JSON.stringify(name)} for this model. Its parameters: ${names}.`)
    }
    const taken = valueOfCall(parameter, value)
    if (!parameterTakes(parameter, taken)) throw new Error(`The parameter ${JSON.stringify(name)} takes ${takesText(parameter)}.`)
    values[name] = taken
  }
  const shown = shownNames(parameters, ownValues(parameters, { ...stored, ...values }))
  for (const name of Object.keys(values)) {
    const condition = parameters.find((parameter) => parameter.name === name)?.shownWhen
    if (condition && !shown.has(name)) {
      throw new Error(`The parameter ${JSON.stringify(name)} takes effect only when ${JSON.stringify(condition.name)} is ${conditionValuesText(condition)}. Give ${JSON.stringify(condition.name)} such a value in \`parameters\` too, or leave out ${JSON.stringify(name)}.`)
    }
  }
  return values
}
