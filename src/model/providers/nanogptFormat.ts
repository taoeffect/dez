import type { ModelOutput } from '../modelOutputs'
import { ExplainedError } from '../../utils/errorText'
import { usageNumber } from './chatUsage'
import type { ClipTextRules } from './clipText'
import { trimTrailingSlashes } from './config'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import { isClipUrl, jobStateText } from './mediaFormatParts'
import type { ClipFormat, FileUrls, MediaFormat, MediaListModel } from './mediaFormats'
import {
  isOptionValue,
  OPEN_BOUND,
  parameterTakes,
  type ModelParameter,
  type OptionsParameter,
  type OptionValue,
  type ParameterValue,
  type RangeParameter,
  type TextFacts,
} from './modelParameters'
import { isRecord, modelData, modelReleased, ownEntry, valueAtPath } from './modelParsing'
import { NANOGPT_AUDIO_KINDS } from './nanogptModels'
import { CLIP_KINDS, isClipKind, isTextKind, type ClipKind, type MediaKind } from './types'

// The media format of NanoGPT (`mediaApi.format: 'nanogpt'`). NanoGPT's
// model list holds only its text models (every entry tells the output
// `text`), and its video, audio, and image models are only in the three
// lists of its media API, so they come from those (`listModels`). The
// parameters and the prompt rules of a video model come from the rows of
// its entry (`videoParameters`, `videoTextRules`). A video request starts a
// job, and Dez asks for its state until it ends (`clips`). The format has
// no request of the speech and music models yet, so a request to one fails
// with a text that tells the user to choose another model.
// https://docs.nano-gpt.com/api-reference/endpoint/video-models.md
// https://docs.nano-gpt.com/api-reference/endpoint/audio-models.md
// https://docs.nano-gpt.com/api-reference/endpoint/image-api-models.md
// https://docs.nano-gpt.com/api-reference/video-generation.md
// https://docs.nano-gpt.com/api-reference/endpoint/video-status-unified.md

type Entry = Record<string, unknown>

// The names of the request fields of a video model that take a video and
// an image (each one with its aliases, as the list tells them).
const VIDEO_FIELDS: ReadonlySet<string> = new Set(['videoUrl', 'video', 'video_url', 'videoDataUrl'])
const IMAGE_FIELDS: ReadonlySet<string> = new Set(['imageUrl', 'image', 'image_url', 'imageDataUrl'])

// The names of every request field of a video model that takes an input
// file (an image, a video, an audio clip, or a list of them), by name or by
// alias. The inputs of a request come from the message, not from a
// parameter, so these rows give no parameter.
const INPUT_FIELDS: ReadonlySet<string> = new Set([
  ...VIDEO_FIELDS,
  ...IMAGE_FIELDS,
  'lastImageUrl', 'last_image', 'end_image', 'start_image',
  'audio', 'audioUrl', 'audio_url', 'audioDataUrl',
  'audios', 'images', 'videos', 'reference_images', 'reference_videos', 'reference_audios', 'reference_audio', 'keyframes',
  'presenter_image', 'presenter_audio', 'guest_image', 'guest_audio', 'left_audio', 'right_audio',
  'mask_image', 'background_image', 'background_video', 'background_music', 'cover_url', 'upload_audio_id', 'reference_conditions',
])

// The kinds of the input of a model: the list `architecture.input_modalities`
// of its entry (`text`, `image`, `video`, `audio`).
function inputKinds(entry: Entry): ReadonlySet<unknown> {
  const inputs = valueAtPath(entry, 'architecture.input_modalities')
  return new Set(Array.isArray(inputs) ? inputs : [])
}

// Whether a row of `supported_parameters.parameters` (an object by field
// name) that the request needs (`required`) takes one of `fields`, by its
// name or by an alias.
function needsField(entry: Entry, fields: ReadonlySet<string>): boolean {
  const rows = valueAtPath(entry, 'supported_parameters.parameters')
  if (!isRecord(rows)) return false
  return Object.entries(rows).some(([name, row]) => isRecord(row) && row.required === true
    && (fields.has(name) || (Array.isArray(row.aliases) && row.aliases.some((alias) => fields.has(alias)))))
}

// The kind of a video model. A field that the request needs wins: a video
// makes the model one that changes a video, an image one that makes a
// video from an image. Else the inputs tell it: a model that takes a video
// but not both a text and an image (an extend, an edit, an upscale, a
// motion control) needs the video; one that takes a text makes a video
// from it (some also take images or clips); one that takes an image needs
// it. Every entry of the video list is a model, also one whose entry tells
// too little for these rules (a preset avatar that takes only an audio
// clip).
function videoKind(entry: Entry): MediaKind {
  if (needsField(entry, VIDEO_FIELDS)) return 'videoToVideo'
  if (needsField(entry, IMAGE_FIELDS)) return 'imageToVideo'
  const inputs = inputKinds(entry)
  if (inputs.has('video') && !(inputs.has('text') && inputs.has('image'))) return 'videoToVideo'
  if (inputs.has('text')) return 'video'
  if (inputs.has('image')) return 'imageToVideo'
  return 'video'
}

// The request kind of each category of the audio list that Dez has a
// request of. The others (`audio_lyrics`, `audio_generation`,
// `audio_processing`, `voice_clone`, and `audio_analysis` but for the rows
// of `NANOGPT_AUDIO_KINDS`) give no model.
const AUDIO_CATEGORY_KINDS: Readonly<Record<string, MediaKind>> = {
  audio_tts: 'tts',
  text_to_speech: 'tts',
  audio_stt: 'transcription',
  audio_music: 'music',
}

function audioKind(entry: Entry): MediaKind | null {
  const listed = ownEntry(NANOGPT_AUDIO_KINDS, entry.id)
  return listed !== undefined ? listed : ownEntry(AUDIO_CATEGORY_KINDS, entry.category) ?? null
}

// An image model that takes no text (`image->image`: upscalers, and models
// that remove a background or a text, or that turn an image into vectors)
// changes its one input image with no prompt, as an `upscale` model does.
// The others make an image from a text, and some of them also take input
// images (`supported_parameters.input_image_constraints`).
function imageKind(entry: Entry): MediaKind {
  return inputKinds(entry).has('text') ? 'image' : 'upscale'
}

// The lists of the media API, in `modelLists` order: the path of each one
// under the base URL, and the kind of a model of its entry (null: no
// model). Video entries hold the rows of their requests only with
// `detailed=true`.
const MEDIA_LISTS: readonly { path: string, kind(entry: Entry): MediaKind | null }[] = [
  { path: 'video-models?detailed=true', kind: videoKind },
  { path: 'audio-models', kind: audioKind },
  { path: 'images/models', kind: imageKind },
]

// What a model of `kind` makes.
function kindOutputs(kind: MediaKind): ModelOutput[] {
  if (isClipKind(kind)) return [CLIP_KINDS[kind]]
  return isTextKind(kind) ? ['text'] : ['image']
}

// The rows of `supported_parameters.parameters` of an entry of the video
// list (an object by request field name); none when it has no such object.
function videoRows(mediaEntry: unknown): [string, Entry][] {
  const rows = valueAtPath(mediaEntry, 'supported_parameters.parameters')
  if (!isRecord(rows)) return []
  return Object.entries(rows).flatMap(([name, row]) => (isRecord(row) ? [[name, row] as [string, Entry]] : []))
}

// The row of the prompt, which gives the text rules (`videoTextRules`), and
// the row of a price quote, which is not a choice of the user (NanoGPT's
// quote request gives it).
const NOT_PARAMETER_FIELDS: ReadonlySet<string> = new Set(['prompt', 'quote_token'])

function takesInput(name: string, row: Entry): boolean {
  return INPUT_FIELDS.has(name) || (Array.isArray(row.aliases) && row.aliases.some((alias) => typeof alias === 'string' && INPUT_FIELDS.has(alias)))
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

// The label of a row: its own, else its name as words (`max_price_usd`:
// "Max price usd").
function rowLabel(name: string, row: Entry): string {
  const label = nonEmptyText(row.label)
  if (label !== undefined) return label
  const words = name.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

// A value of a row as a number: a number, or the text of one (the list
// writes some numbers as text, such as a default of `"5"`).
function numberValue(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

// The values of the closed list of a row: its `options` (objects with a
// `value` and a `label`), else its `enum`. A row of a number type takes
// numbers, so the number texts of its options become numbers. The empty
// option (the "not selected" or "auto" entry of NanoGPT's page) is no
// value: with no value, the provider's own default applies. An option can
// tell the values of other rows that it needs (`showWhen`); Dez does not
// read it, and the provider refuses a value that does not go with them.
function rowOptions(row: Entry, numbers: boolean): { options: OptionValue[], labels: string[] } {
  const listed: unknown[] = Array.isArray(row.options) ? row.options : Array.isArray(row.enum) ? row.enum : []
  const options: OptionValue[] = []
  const labels: string[] = []
  for (const option of listed) {
    const raw = isRecord(option) ? option.value : option
    const value = numbers ? numberValue(raw) ?? raw : raw
    if (!isOptionValue(value) || options.includes(value)) continue
    options.push(value)
    labels.push((isRecord(option) ? nonEmptyText(option.label) : undefined) ?? String(value))
  }
  return { options, labels }
}

// The parameter of one row, with no condition yet (`videoParameters`), or
// null for a row that Dez does not show: a field that takes an input
// file, the prompt, the quote, and a list with no label (the roles of the
// input images). `fallback` is the row's value in
// `supported_parameters.defaults`, which counts only when the row has no
// default of its own. An empty text is no default.
function rowParameter(name: string, row: Entry, fallback: unknown): ModelParameter | null {
  if (NOT_PARAMETER_FIELDS.has(name) || takesInput(name, row)) return null
  const type = row.type
  const own = row.default
  const given = own === undefined || own === null || own === '' ? fallback : own
  const defaultValue = given === null || given === '' ? undefined : given
  const help = nonEmptyText(row.description)
  const base = {
    name,
    label: rowLabel(name, row),
    ...(help !== undefined && { help }),
    ...(row.required === true && { required: true as const }),
  }
  const numbers = type === 'integer' || type === 'number'

  if (Array.isArray(row.options) || Array.isArray(row.enum)) {
    const { options, labels } = rowOptions(row, numbers)
    if (options.length === 0) return null
    const defaultOption = defaultValue === undefined ? undefined : options.find((option) => String(option) === String(defaultValue))
    const differs = labels.some((label, index) => label !== String(options[index]))
    return {
      ...base,
      options,
      ...(differs && { optionLabels: labels }),
      ...(defaultOption !== undefined && { default: defaultOption }),
    }
  }

  if (numbers) {
    // A bound that the row does not tell is open (`OPEN_BOUND`): a seed
    // takes any whole number, and a price cap any number.
    const min = numberValue(row.min) ?? -OPEN_BOUND
    const max = numberValue(row.max) ?? OPEN_BOUND
    if (min > max) return null
    const step = numberValue(row.step)
    // A whole number type steps by the row's step, else by 1. A `number`
    // type takes every number of its range: its step is only the step of
    // the arrows of the field, as the list does not tell that the provider
    // refuses other values.
    const range: RangeParameter = type === 'integer'
      ? { ...base, min, max, ...(step !== undefined && step > 0 && { step }) }
      : { ...base, min, max, ...(step !== undefined && step > 0 && { step }), anyNumber: true }
    const value = numberValue(defaultValue)
    return value !== undefined && parameterTakes(range, value) ? { ...range, default: value } : range
  }

  if (type === 'switch' || type === 'boolean') {
    return { ...base, ...(typeof defaultValue === 'boolean' && { default: defaultValue }) }
  }

  // A text of the user. A `text` row is a text box of NanoGPT's page, so
  // its text can have lines; a `string` row and an `object` row (a JSON
  // value, which NanoGPT also takes as its JSON text) are one line. A list
  // with a label takes a text too (`tier_labels`: "a comma-separated
  // string is also accepted"); a list with no label is not for the user.
  if (type === 'text' || type === 'string' || type === 'object' || (type === 'array' && nonEmptyText(row.label) !== undefined)) {
    const maxLength = numberValue(row.maxLength)
    const placeholder = nonEmptyText(row.placeholder)
    const text: TextFacts = {
      ...(maxLength !== undefined && Number.isInteger(maxLength) && maxLength > 0 && { maxLength }),
      ...(type === 'text' && { lines: true as const }),
      ...(placeholder !== undefined && { placeholder }),
    }
    const parameter: OptionsParameter = { ...base, options: [], custom: true, text }
    return parameterTakes(parameter, defaultValue) ? { ...parameter, default: defaultValue } : parameter
  }
  return null
}

// The value of the parameter `named` that a condition value of the list
// means: its option with the same text (`"5"` for the option 5), `true` or
// `false` for a switch, and the value itself for a range or a text.
// Undefined when the parameter has no such value.
function conditionValue(named: ModelParameter, value: unknown): ParameterValue | undefined {
  if ('options' in named) {
    const option = named.options.find((candidate) => String(candidate) === String(value))
    if (option !== undefined || !named.custom) return option
  } else if (!('min' in named)) {
    return value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined
  }
  const taken = 'min' in named ? numberValue(value) : value
  return parameterTakes(named, taken) ? taken : undefined
}

// The parameters of a model of the video list, from the rows of its entry,
// in their order. A row's `showWhen` (one field, and the value or the
// values of it) is the condition of its parameter (`shownWhen`). A
// condition on a field that gives no parameter does not count; a row whose
// condition no value of its field can meet gives no parameter.
function videoParameters(mediaEntry: unknown): ModelParameter[] {
  const defaults = valueAtPath(mediaEntry, 'supported_parameters.defaults')
  const rows = videoRows(mediaEntry)
  const built = rows.flatMap(([name, row]) => {
    const parameter = rowParameter(name, row, isRecord(defaults) && Object.hasOwn(defaults, name) ? defaults[name] : undefined)
    return parameter ? [{ parameter, showWhen: row.showWhen }] : []
  })
  const byName = new Map(built.map(({ parameter }) => [parameter.name, parameter]))
  return built.flatMap(({ parameter, showWhen }) => {
    const fields = isRecord(showWhen) ? Object.entries(showWhen) : []
    const [condition] = fields
    const named = condition && fields.length === 1 ? byName.get(condition[0]) : undefined
    if (!condition || !named) return [parameter]
    const listed: unknown[] = Array.isArray(condition[1]) ? condition[1] : [condition[1]]
    const values = [...new Set(listed.map((value) => conditionValue(named, value)).filter((value) => value !== undefined))]
    return values.length > 0 ? [{ ...parameter, shownWhen: { name: named.name, values } }] : []
  })
}

// The prompt rules of a model of the video list. Dez counts a prompt in
// UTF-16 code units, so the most characters count only in that unit (the
// list tells the unit, `prompt_length.unit`); for a model with limits by
// mode, `max_prompt_characters` is the largest. A model whose prompt row
// is required needs a prompt.
function videoTextRules(mediaEntry: unknown): ClipTextRules | undefined {
  const most = valueAtPath(mediaEntry, 'supported_parameters.max_prompt_characters')
  const unit = valueAtPath(mediaEntry, 'supported_parameters.prompt_length.unit')
  const prompt = videoRows(mediaEntry).find(([name]) => name === 'prompt')?.[1]
  const rules: ClipTextRules = {
    ...(prompt?.required === true && { minPromptLength: 1 }),
    ...(unit === 'utf16_code_units' && typeof most === 'number' && Number.isInteger(most) && most > 0 && { maxPromptLength: most }),
  }
  return Object.keys(rules).length > 0 ? rules : undefined
}

function isVideoKind(kind: ClipKind): boolean {
  return CLIP_KINDS[kind] === 'video'
}

// Dez has no request of a NanoGPT speech or music model yet.
function noClipRequest(): never {
  throw new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.')
}

// The routes of the video jobs are under `/api` on the host of the API,
// beside the `/api/v1` of the base URL (`https://api.nano-gpt.com/api/v1`).
function videoApiRoot(baseUrl: string): string {
  return trimTrailingSlashes(baseUrl).replace(/\/v1$/, '')
}

// The id of the job that a submit answer names (`runId`, and `id`, which is
// the same id), or a resume record of it.
function submittedRunId(data: unknown): string | undefined {
  return isRecord(data) ? [data.runId, data.id].find((id): id is string => typeof id === 'string' && id !== '') : undefined
}

// The states of a job (`status`), in any case: the names of the docs and
// those of the status schema. The schema gives no meaning of `unknown`, so
// Dez asks again; the time limit of the job ends a job that stays in it.
const RUNNING_STATES: ReadonlySet<string> = new Set(['in_queue', 'in_progress', 'queued', 'processing', 'pending', 'generating', 'delivering', 'unknown'])
const FAILED_STATES: ReadonlySet<string> = new Set(['failed', 'canceled', 'cancelled', 'timed_out'])

// A field of a status answer: under `data` in the live answers and in the
// examples of the docs, at the top in the status schema of the docs.
function statusField(answer: unknown, path: string): unknown {
  return valueAtPath(answer, `data.${path}`) ?? valueAtPath(answer, path)
}

// Why a job ended with nothing made: the text for people
// (`userFriendlyError`), else `error`, a text or `{ message }`.
function failureReason(answer: unknown): string | undefined {
  const error = statusField(answer, 'error')
  return nonEmptyText(statusField(answer, 'userFriendlyError')) ?? nonEmptyText(error) ?? nonEmptyText(valueAtPath(error, 'message'))
}

// An output URL of a done job as a whole URL. NanoGPT's own content route
// comes as a path on the host of the API
// (`/api/generate-video/content?…&expires=…&sig=…`, in a live answer of
// 2026-12-07); a URL of the model's provider comes whole.
function outputUrl(value: unknown, baseUrl: string): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  try {
    const url = new URL(value, baseUrl).href
    return isClipUrl(url) ? url : undefined
  } catch {
    return undefined
  }
}

// The fields that hold the one URL of the video of a done job. A live
// answer holds the same URL in the first three, and in `output.videoUrls`.
const VIDEO_URL_PATHS = ['output.video.url', 'videoUrl', 'video_url', 'output.url']

// The URLs of the videos of a done job: each one of `output.videoUrls`
// (one URL for each video that the job made), else the first URL of
// `VIDEO_URL_PATHS`. A URL that is not usable is left out.
function videoFiles(answer: unknown, baseUrl: string): FileUrls {
  const listed = statusField(answer, 'output.videoUrls')
  const urls = Array.isArray(listed) && listed.length > 0
    ? listed.map((value) => outputUrl(value, baseUrl))
    : [VIDEO_URL_PATHS.map((path) => outputUrl(statusField(answer, path), baseUrl)).find((url) => url !== undefined)]
  const [first, ...rest] = [...new Set(urls.filter((url): url is string => url !== undefined))]
  if (first === undefined) throw new UnusableAnswerError('The job is done, and its answer holds no video URL.')
  return [first, ...rest]
}

// The clip models: only an entry of the video list has rows of its
// request; a speech or music model of the audio list has none.
const clips: ClipFormat = {
  parameters: (kind, _entry, mediaEntry) => (isVideoKind(kind) ? videoParameters(mediaEntry) : []),
  textRules: (kind, _entry, mediaEntry) => (isVideoKind(kind) ? videoTextRules(mediaEntry) : undefined),
  // The values of the rows of the model (a select value goes as its text,
  // as the rows list it), with the model and the prompt. No `callback_url`:
  // Dez asks for the state. Until Dez sends input images and clips, a
  // request with one does not go: the video would leave it out.
  request: (kind, baseUrl, modelId, input) => {
    if (!isVideoKind(kind)) noClipRequest()
    if (input.images.length > 0 || (input.clips?.length ?? 0) > 0) {
      throw new ExplainedError('Dez cannot send input images or clips to the video models of this provider yet. Send the request with no image or clip, or choose another model.')
    }
    return {
      url: `${videoApiRoot(baseUrl)}/generate-video`,
      body: { ...input.values, model: modelId, ...(input.prompt.trim() !== '' && { prompt: input.prompt }) },
    }
  },
  // The submit answer tells `cost`, the estimated or charged price, in the
  // currency of `paymentSource`: `USD`, or `XNO` for a job paid from a
  // Nano balance, which is no price in USD. A done job can tell its final
  // cost, which then counts. A job that failed costs nothing: NanoGPT gives
  // the money back ("Refunds are automatically issued when the job returns
  // a failure"). NanoGPT keeps a video for about a day, so Dez copies it.
  job: (kind, baseUrl, _modelId, data) => {
    const runId = submittedRunId(data)
    if (!isVideoKind(kind) || runId === undefined) throw new UnusableAnswerError('The answer to the clip request is neither a clip nor a job.')
    const cost = valueAtPath(data, 'cost')
    const paymentSource = valueAtPath(data, 'paymentSource')
    const paidInUsd = typeof paymentSource !== 'string' || paymentSource.toUpperCase() === 'USD'
    const submitCost = paidInUsd ? usageNumber(cost) : undefined
    return {
      id: runId,
      resume: { runId, ...(typeof cost === 'number' && { cost }), ...(typeof paymentSource === 'string' && { paymentSource }) },
      poll: { url: `${videoApiRoot(baseUrl)}/video/status?requestId=${encodeURIComponent(runId)}` },
      state: (answer) => {
        const status = statusField(answer, 'status')
        const state = typeof status === 'string' ? status.toLowerCase() : ''
        if (RUNNING_STATES.has(state)) return 'running'
        if (FAILED_STATES.has(state)) throw new JobNotMadeError(jobStateText(status, failureReason(answer)), { cost: 0 })
        if (state !== 'completed') throw new UnusableAnswerError(`The job is in a state that Dez does not know (${jobStateText(status)}).`)
        const finalCost = paidInUsd ? usageNumber(statusField(answer, 'cost')) ?? submitCost : undefined
        return { fileUrls: videoFiles(answer, baseUrl), ...(finalCost !== undefined && { cost: finalCost }) }
      },
    }
  },
}

function listModels(list: number, data: unknown): MediaListModel[] {
  const kindOf = MEDIA_LISTS[list]?.kind
  if (!kindOf) return []
  return modelData<Entry>(data).flatMap((entry) => {
    const { id, name } = entry
    if (typeof id !== 'string' || id.length === 0) return []
    const request = kindOf(entry)
    if (request === null) return []
    const released = modelReleased(entry, { path: 'created', format: 'unixSeconds' })
    return [{
      id,
      name: typeof name === 'string' && name.trim().length > 0 ? name.trim() : id,
      request,
      outputs: kindOutputs(request),
      ...(released && { released }),
    }]
  })
}

export const nanogptFormat: MediaFormat = {
  modelLists: (baseUrl) => MEDIA_LISTS.map(({ path }) => ({ url: `${trimTrailingSlashes(baseUrl)}/${path}` })),
  listModels,
  clips,
}
