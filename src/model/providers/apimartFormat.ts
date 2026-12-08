import { ExplainedError } from '../../utils/errorText'
import type { JsonObject } from '../../utils/json'
import { sanitizeErrorText } from '../../utils/protocol/errors'
import { imageExtension } from '../chat/images'
import type { MediaTagKind } from '../chat/mediaTags'
import { mediaFileExtension } from '../chat/mediaFiles'
import { docPageCandidates, modelDocsOfPage } from './apimartDocs'
import { APIMART_AS_REFERENCES, APIMART_IMAGE_MODELS, APIMART_IMAGES_AS, APIMART_IMAGES_AS_PARAMETER, APIMART_MUSIC_MODELS, APIMART_TIMED_TRANSCRIPTION_MODELS, APIMART_VIDEO_CLIPS, APIMART_VIDEO_IMAGES, APIMART_WHOLE_NUMBER_FIELDS, type ApimartVideoImages } from './apimartModels'
import { usageNumber } from './chatUsage'
import type { InputImageRules } from './clipImages'
import { cloneInputClipRules } from './clipInputs'
import { cloneClipTextRules } from './clipText'
import { trimTrailingSlashes } from './config'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import { clipFormFile, clipUrl, isClipUrl, jobStateText, jsonBody, lengthSeconds, listedValues, lowestFirstParameter, optionsParameter, resolutionLines, sourceClip, transcriptText, transcriptTimes } from './mediaFormatParts'
import type { AnswerCost, ClipInput, FileUrls, ImageJobFormat, InputClipPart, InputUploadFile, InputUploadFormat, MediaFormat } from './mediaFormats'
import type { ModelDocs, DocField } from './modelDocs'
import { cloneModelParameter, parameterTakes, type ModelParameter, type OptionValue, type ParameterValues, type RangeParameter } from './modelParameters'
import { isRecord, ownEntry, valueAtPath } from './modelParsing'

// The media format of APIMart (`mediaApi.format: 'apimart'`): image,
// video, and music requests as tasks, and transcriptions. An image, video,
// or music request starts a task, and Dez asks for its state until it
// ends. These endpoints take images and clips at web addresses (some image
// models also take images as data, but Dez sends none so): so Dez uploads
// each input image and clip of a request first (`inputUpload`). Only the
// video models of `APIMART_VIDEO_CLIPS` take clips. A transcription model
// gets its clip as the file of a form. The rows of an image or a video
// model come from its doc page (`ModelInfo.docs`), else from its schema in
// the model list. The music models have no schema in the model list, so
// only the music models of `APIMART_MUSIC_MODELS` take a request.
// https://docs.apimart.ai/en/api-reference/tasks/status (checked 2026-11-24)

// The fields of the schema of the model list or of the docs that get no
// row: those that Dez fills (`model`, `prompt`; the image and the clip
// fields of a model of `APIMART_VIDEO_IMAGES` or `APIMART_VIDEO_CLIPS`, and
// `omni_reference_task_type`, the mode of its images, which its "Images
// as" row and its clips set), those that Dez never sends (`webhook`: Dez
// asks for the state; `metadata`, `messages`, `url`, `from_task`; the
// image fields, the clip fields, and the input mode of another model, the
// mask of an edit, and `return_last_frame` of Seedance 2.5 Flash, as Dez
// does not take the image of the last frame), and `multi_shot` and
// `sequential_image_generation`, which need a list or an object
// (`multi_prompt`, `sequential_image_generation_options`) that the panel
// cannot hold. The fields whose price the quote does not count get no row
// either, so that a request does not go over the money limit of its tab:
// - `official_fallback` (gpt-image-2, Gemini): another channel, at another
//   price.
// - `google_search`, `google_image_search` (Gemini 3.1 Flash): the docs
//   tell no price.
// - `layer_decomposition` (Seedream 5.5): up to 30 images from one, at a
//   price that the docs do not tell.
// (Docs checked 2026-11-27.)
const UNSHOWN_FIELDS: ReadonlySet<string> = new Set([
  'model',
  'prompt',
  'messages',
  'metadata',
  'webhook',
  'webhook_secret',
  'url',
  'from_task',
  'omni_reference_task_type',
  'first_frame_image',
  'last_frame_image',
  'image_urls',
  'image_with_roles',
  'mask_url',
  'video_urls',
  'audio_urls',
  'multi_prompt',
  'multi_shot',
  'sequential_image_generation',
  'sequential_image_generation_options',
  'return_last_frame',
  'official_fallback',
  'google_search',
  'google_image_search',
  'layer_decomposition',
])

// The names of the rows of the schema fields whose request names do not
// tell them well. Any other row gets its field name, with spaces.
const SCHEMA_LABELS: ReadonlyMap<string, string> = new Map([
  ['duration', 'Length (seconds)'],
  ['generate_audio', 'Audio'],
  ['nsfw_check', 'Moderation check'],
  ['output_format', 'File type'],
  ['n', 'Image count'],
])

function schemaLabel(name: string): string {
  const spaced = name.replaceAll('_', ' ')
  return SCHEMA_LABELS.get(name) ?? `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`
}

// A row with no list that takes one line of text.
function textParameter(name: string): ModelParameter[] {
  return optionsParameter(name, schemaLabel(name), [], undefined, true)
}

// A list of a schema that holds a value in two cases (`2K`, `2k`) gives
// one option, the first one.
function withoutCaseCopies(list: readonly unknown[]): unknown[] {
  const seen = new Set<string>()
  return list.filter((value) => {
    if (typeof value !== 'string') return true
    const key = value.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// The two limits of a number field of a schema, when it has both and they
// make a range.
function schemaRange(schema: Record<string, unknown>): { min: number, max: number } | undefined {
  const { minimum: min, maximum: max } = schema
  const isNumberField = schema.type === 'integer' || schema.type === 'number'
  return isNumberField && typeof min === 'number' && typeof max === 'number' && Number.isFinite(min) && Number.isFinite(max) && min < max ? { min, max } : undefined
}

// The row of one field of a model's schema (JSON Schema), only when the
// schema states it safely: a list (`enum`) gives its options, a boolean a
// switch, a number with both limits a range, and a text a text field. A
// whole number with no upper limit is a text field only for the fields of
// `APIMART_WHOLE_NUMBER_FIELDS`, which the request sends as numbers; so a
// text with no list in such a field gets no row. As in the other formats,
// a length or a resolution has its lowest value as its default
// (`lowestFirstParameter`); another field has the default of its schema,
// when the row takes it.
function schemaParameter(name: string, schema: Record<string, unknown>): ModelParameter[] {
  const label = schemaLabel(name)
  if (Array.isArray(schema.enum)) {
    const options = withoutCaseCopies(schema.enum)
    if (name === 'duration') return lowestFirstParameter(name, label, options, lengthSeconds)
    if (name === 'resolution') return lowestFirstParameter(name, label, options, resolutionLines)
    return optionsParameter(name, label, listedValues(options), schema.default)
  }
  switch (schema.type) {
    case 'boolean':
      return [{ name, label, ...(typeof schema.default === 'boolean' && { default: schema.default }) }]
    case 'string':
      return APIMART_WHOLE_NUMBER_FIELDS.has(name) ? [] : textParameter(name)
    case 'integer':
    case 'number': {
      const limits = schemaRange(schema)
      if (limits) {
        const range: RangeParameter = { name, label, ...limits, ...(schema.type === 'number' && { anyNumber: true as const }) }
        const defaultValue = name === 'duration' ? limits.min : schema.default
        if (parameterTakes(range, defaultValue)) range.default = defaultValue
        return [range]
      }
      return schema.type === 'integer' && APIMART_WHOLE_NUMBER_FIELDS.has(name) ? textParameter(name) : []
    }
    default:
      return []
  }
}

// The rows of an image or a video model from the schema of its entry
// (`parameters.input_schema.properties`), for a model with no doc facts
// (`ModelInfo.docs`).
function schemaParameters(entry: unknown): ModelParameter[] {
  const properties = valueAtPath(entry, 'parameters.input_schema.properties')
  if (!isRecord(properties)) return []
  return Object.entries(properties).flatMap(([name, schema]) => (UNSHOWN_FIELDS.has(name) || !isRecord(schema) ? [] : schemaParameter(name, schema)))
}

// The doc fields that hold an input of the request (an image, a clip, the
// id of an earlier task) or an address: Dez fills the inputs itself, and
// the docs name every input field of a model, by many names
// (`end_frame_image`, `audio_url`, `extend_from_task_id`). The prose of
// such a field also gives junk values.
const INPUT_DOC_FIELD = /_(?:url|urls|image|images|id)$/

// The most numbers of a doc range that shows as a list of its whole
// numbers: a length of 4 to 30 seconds is a list, a seed of 0 to
// 2147483647 is a text row.
const MAX_DOC_RANGE_VALUES = 31

// The rows of the doc field `field`, which no schema list or range
// closes. Each row with values is an open list (`custom`): the docs are
// prose, and a wrong parse must never make Dez refuse a value that the
// provider takes. A small range of whole numbers is a list of them, and
// the values outside the range are left out (magi-2 tells the seed `-1`
// next to the range of its seeds). A larger range, or no value, gives a
// text row, and a number field gets one only when the request sends its
// text as a number (`APIMART_WHOLE_NUMBER_FIELDS`). As in
// `schemaParameter`, a length or a resolution has its lowest value as its
// default, and a switch has the default of the docs. Any other row has no
// default: a sent value can break a rule of the provider (a sent
// `aspect_ratio` of magi-2 stops `auto`, which follows the first frame).
function docParameter(field: DocField): ModelParameter[] {
  const { name } = field
  const label = schemaLabel(name)
  const wholeNumberField = APIMART_WHOLE_NUMBER_FIELDS.has(name)
  const listRow = (values: readonly OptionValue[]) => {
    if (name === 'duration') return lowestFirstParameter(name, label, values, lengthSeconds, true)
    if (name === 'resolution') return lowestFirstParameter(name, label, values, resolutionLines, true)
    return optionsParameter(name, label, [...values], undefined, true)
  }
  switch (field.type) {
    case 'boolean':
      return [{ name, label, ...(field.default !== undefined && { default: field.default }) }]
    case 'string':
      if (field.values && field.values.length > 0) return listRow(field.values)
      return wholeNumberField ? [] : textParameter(name)
    default: {
      const { range, values } = field
      if (range && Number.isInteger(range.min) && Number.isInteger(range.max) && range.min <= range.max && range.max - range.min < MAX_DOC_RANGE_VALUES) {
        return listRow(Array.from({ length: range.max - range.min + 1 }, (_, index) => range.min + index))
      }
      if (!range && values && values.length > 0) return listRow(values)
      return wholeNumberField ? textParameter(name) : []
    }
  }
}

// The rows of an image or a video model whose docs tell its fields
// (`ModelInfo.docs`): a row for each doc field, in the order of the docs,
// with the text of the docs as its help. A field that the schema of the
// entry closes (a list, or a range with both limits) gets the row of the
// schema: only the provider's data makes Dez refuse a value. A field of
// the schema that the docs do not name gets no row: the general schema
// names fields that a model does not take (`quality` of magi-2). Docs with
// no field give the rows of the schema.
function docParameters(entry: unknown, docs: ModelDocs): ModelParameter[] {
  if (docs.fields.length === 0) return schemaParameters(entry)
  const properties = valueAtPath(entry, 'parameters.input_schema.properties')
  return docs.fields.flatMap((field) => {
    if (UNSHOWN_FIELDS.has(field.name) || INPUT_DOC_FIELD.test(field.name)) return []
    const schema = isRecord(properties) ? ownEntry(properties, field.name) : undefined
    const closed = isRecord(schema) && (Array.isArray(schema.enum) || schemaRange(schema) !== undefined)
    const rows = closed ? schemaParameter(field.name, schema) : docParameter(field)
    return field.help === undefined ? rows : rows.map((row) => ({ ...row, help: field.help }))
  })
}

// The rows of an image or a video model: from its docs, else from its
// schema.
function modelParameters(entry: unknown, docs: ModelDocs | undefined): ModelParameter[] {
  return docs ? docParameters(entry, docs) : schemaParameters(entry)
}

// `rows` with the price defaults of an image model
// (`ApimartImageModel.defaults`). An open list that does not list such a
// default gets it as its first option, so that the panel shows it as the
// chosen value, not as "Other…". A row that does not take the value gets
// no default.
function withPriceDefaults(rows: ModelParameter[], defaults: Readonly<Record<string, OptionValue>> | undefined): ModelParameter[] {
  if (!defaults) return rows
  return rows.map((row) => {
    const value = ownEntry(defaults, row.name)
    if (!('options' in row) || !parameterTakes(row, value)) return row
    return { ...row, options: row.options.includes(value) ? row.options : [value, ...row.options], default: value }
  })
}

// The whole number of `text`, with spaces around it or none; undefined for
// a text that is no whole number. The request (`sentValues`) and the quote
// (`wholeSeconds`) read a length with it, so both read the same length.
function wholeNumber(text: string): number | undefined {
  const trimmed = text.trim()
  return /^-?\d+$/.test(trimmed) ? Number(trimmed) : undefined
}

// The number of `text`, with spaces around it or none; undefined for a
// text that is no number.
function decimalNumber(text: string): number | undefined {
  const trimmed = text.trim()
  return /^-?\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : undefined
}

// `values` as the request sends them, with the rows that gave them
// (`MediaInput.parameters`). A listed option goes as it is. A text that
// its row does not list is the text of a text row, or the "Other…" text of
// an open list: in a field of `APIMART_WHOLE_NUMBER_FIELDS` it goes as the
// whole number, and in a list of numbers (a doc list, `docParameter`) as
// the number. Throws for a text that is no such number: the request would
// fail.
function sentValues(values: ParameterValues, parameters: readonly ModelParameter[] = []): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => {
    if (typeof value !== 'string') return [name, value]
    const row = parameters.find((parameter) => parameter.name === name)
    const options = row && 'options' in row ? row.options : []
    if (options.includes(value)) return [name, value]
    const wholeNumberField = APIMART_WHOLE_NUMBER_FIELDS.has(name)
    if (!wholeNumberField && (options.length === 0 || options.some((option) => typeof option !== 'number'))) return [name, value]
    const number = wholeNumberField ? wholeNumber(value) : decimalNumber(value)
    if (number === undefined) {
      throw new ExplainedError(`The parameter ${JSON.stringify(name)} of this model takes ${wholeNumberField ? 'a whole number' : 'a number'}, not ${JSON.stringify(sanitizeErrorText(value, 40))}. Change its value.`)
    }
    return [name, number]
  }))
}

// The whole number of seconds of the length of a request: a number, or the
// text of one; undefined for none.
function wholeSeconds(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isInteger(value) ? value : undefined
  return typeof value === 'string' ? wholeNumber(value) : undefined
}

// The URL of the account's own price of a request with the fields of
// `query` (`quote`).
function priceUrl(baseUrl: string, query: URLSearchParams): string {
  return `${trimTrailingSlashes(baseUrl)}/pricing/model?${query.toString()}`
}

// The most bytes of the file of a transcription request (the docs).
const MAX_TRANSCRIPTION_BYTES = 25 * 1024 ** 2

function refusedKind(): never {
  throw new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.')
}

// The URL of the task `taskId` of a request of `kind`: music tasks have
// their own endpoint. The URL is built from the id, never taken from a
// response: it gets the API key. `language=en` gives the reason of a
// failure in English.
function taskUrl(kind: 'image' | 'video' | 'music', baseUrl: string, taskId: string): string {
  const tasks = kind === 'music' ? 'music/tasks' : 'tasks'
  return `${trimTrailingSlashes(baseUrl)}/${tasks}/${encodeURIComponent(taskId)}?language=en`
}

// The id of the task that the answer to an image, video, or music request
// names: `{ code, data: [{ status: 'submitted', task_id }] }`. Undefined
// when it names none.
function submittedTaskId(data: unknown): string | undefined {
  const first = isRecord(data) && Array.isArray(data.data) ? data.data[0] : undefined
  const taskId = isRecord(first) ? first.task_id : undefined
  return typeof taskId === 'string' && taskId !== '' ? taskId : undefined
}

// The answer to a request cut down to the id of its task, which
// `submittedTaskId` reads (`MediaJob.resume`).
function taskResume(taskId: string): JsonObject {
  return { data: [{ task_id: taskId }] }
}

// What the answer to a poll of a task tells:
// `{ code, data: { status, cost, result, error } }`. `running` for a task
// that runs (with `unknownRuns`, also for the state `unknown`: a music task
// can tell it for a time, and the docs tell to keep its id and ask again),
// else the task when it is done. Throws a `JobNotMadeError` (of `made`)
// for a task that ended with nothing made, with the cost that the answer
// tells: a task that failed costs nothing (`cost` 0: APIMart gives the
// money back).
// https://docs.apimart.ai/en/api-reference/tasks/status
// https://docs.apimart.ai/en/api-reference/audios/suno/overview
function doneTask(answer: unknown, made: 'clip' | 'image', unknownRuns: boolean): 'running' | Record<string, unknown> {
  const task = isRecord(answer) ? answer.data : undefined
  const status = isRecord(task) ? task.status : undefined
  if (status === 'submitted' || status === 'pending' || status === 'processing' || (unknownRuns && status === 'unknown')) return 'running'
  if (isRecord(task) && status === 'completed') return task
  // `failed`, `cancelled`, or a state that is new.
  throw new JobNotMadeError(jobStateText(status, valueAtPath(task, 'error.message')), { cost: usageNumber(valueAtPath(task, 'cost')), made })
}

// The price of a done task: `cost`, what APIMart took in USD for the whole
// task. Seedance settles its price by tokens a few seconds after the end,
// so a cost of 0 then is no price yet: the quote counts.
function taskCost(task: Record<string, unknown>): AnswerCost {
  const cost = usageNumber(task.cost)
  return cost !== undefined && cost > 0 ? { cost } : {}
}

// The end of a file URL of a done task: its entry's `expires_at`, in Unix
// seconds (the docs; about 24 hours). Undefined when the entry has none
// that a Date can hold.
function fileUrlEnd(entry: unknown): number | undefined {
  const seconds = valueAtPath(entry, 'expires_at')
  if (typeof seconds !== 'number') return undefined
  const end = seconds * 1000
  return Number.isNaN(new Date(end).getTime()) ? undefined : end
}

// The URL of the video of a done task: `result.videos[0].url`, a list of
// one URL in a live answer of MiniMax-H3 (2026-11-24) and in the docs of
// Seedance 2.5 Flash, a text in the docs of MiniMax-H3. Its `expires_at`
// is the end of the URL.
// https://docs.apimart.ai/en/api-reference/videos/seedance-2-5-flash/generation
function videoFiles(task: Record<string, unknown>): { fileUrls: [string], fetchExpires?: number } {
  const videos = valueAtPath(task, 'result.videos')
  const video: unknown = Array.isArray(videos) ? videos[0] : undefined
  const url = isRecord(video) && Array.isArray(video.url) ? video.url[0] : valueAtPath(video, 'url')
  if (!isClipUrl(url)) throw new UnusableAnswerError('The task is done, and its answer holds no video URL.')
  const end = fileUrlEnd(video)
  return { fileUrls: [url], ...(end !== undefined && { fetchExpires: end }) }
}

// The URLs of the songs of a done music task: `audio_url` of each entry of
// `result.music` (two for a live Suno task, one for Flow Music, MP3 and
// M4A; 2026-11-24). Flow Music also gives a `wav_url`, which Dez does not
// copy. An entry with no usable URL is left out. The URLs end at the
// earliest `expires_at` of the entries that are kept; an entry with none
// makes the end unknown.
// https://docs.apimart.ai/en/api-reference/audios/suno/overview
// https://docs.apimart.ai/en/api-reference/audios/flow-music/query
function musicFiles(task: Record<string, unknown>): { fileUrls: FileUrls, fetchExpires?: number } {
  const songs = valueAtPath(task, 'result.music')
  const kept = (Array.isArray(songs) ? songs : []).flatMap((song): { url: string, end: number | undefined }[] => {
    const url = valueAtPath(song, 'audio_url')
    return isClipUrl(url) ? [{ url, end: fileUrlEnd(song) }] : []
  })
  const [first, ...rest] = kept.map((song) => song.url)
  if (first === undefined) throw new UnusableAnswerError('The task is done, and its answer holds no song URL.')
  const ends = kept.map((song) => song.end)
  const end = ends.every((value): value is number => value !== undefined) ? Math.min(...ends) : undefined
  return { fileUrls: [first, ...rest], ...(end !== undefined && { fetchExpires: end }) }
}

// The URLs of the images of a done image task: each `url` list of
// `result.images` (`{ url: [..], expires_at }` for each image, in the docs
// and in a live answer of gpt-image-2). A URL that is not usable is left
// out.
// https://docs.apimart.ai/en/api-reference/images/gpt-image-2/generation
function imageFiles(task: Record<string, unknown>): FileUrls {
  const images = valueAtPath(task, 'result.images')
  const urls = (Array.isArray(images) ? images : []).flatMap((image): unknown[] => {
    const url = isRecord(image) ? image.url : undefined
    return Array.isArray(url) ? url : [url]
  }).filter(isClipUrl)
  const [first, ...rest] = urls
  if (first === undefined) throw new UnusableAnswerError('The task is done, and its answer holds no image URL.')
  return [first, ...rest]
}

// The image rules of a video model that takes images: a first and a last
// frame, or, when the user chooses references (`APIMART_IMAGES_AS`), as
// many references as the model takes. Copies, which share no object with
// `APIMART_VIDEO_IMAGES`.
function videoImageRules(images: ApimartVideoImages): InputImageRules {
  return {
    maxImages: 2,
    size: { ...images.size },
    whenParameter: {
      name: APIMART_IMAGES_AS,
      value: APIMART_AS_REFERENCES,
      rules: { maxImages: images.maxReferences, size: { ...images.size }, references: { ...images.references } },
    },
  }
}

const FRAME_ROLES = ['first_frame', 'last_frame'] as const

// The image fields of a video request, with the web addresses of its
// uploaded images (`MediaInput.imageUrls`): the references, or the first
// and the last frame. The fields that the mode needs (`referenceFields`,
// `frameFields`) take the place of the values of the panel. A clip makes
// the request one of references, where "all images are references", so a
// request with a clip sends its images as references whatever the user
// chose; its images stay as many as the rules of the user's choice take.
// https://docs.apimart.ai/en/api-reference/videos/magi-2/generation
// (checked 2026-12-07)
function videoImageFields(images: ApimartVideoImages | undefined, { imageUrls = [], imagesAsReferences, clips = [] }: ClipInput): Record<string, unknown> {
  if (imageUrls.length === 0) return {}
  if (imagesAsReferences || clips.length > 0) return { ...images?.referenceFields, image_urls: [...imageUrls] }
  return {
    ...images?.frameFields,
    image_with_roles: imageUrls.slice(0, FRAME_ROLES.length).map((url, index) => ({ url, role: FRAME_ROLES[index] })),
  }
}

const CLIP_URL_FIELDS: Readonly<Record<MediaTagKind, string>> = { audio: 'audio_urls', video: 'video_urls' }

// The clip fields of a video request: the web addresses of the uploaded
// clips (`MediaFormat.inputUpload`), one list of each kind, in the user's
// order.
function videoClipFields(clips: readonly InputClipPart[] = []): Record<string, string[]> {
  const fields: Record<string, string[]> = {}
  for (const clip of clips) (fields[CLIP_URL_FIELDS[clip.kind]] ??= []).push(clipUrl(clip))
  return fields
}

// The upload of an input file of a request (`inputUpload`): an image, an
// audio clip, or a video clip, each to the endpoint of its kind. The field
// `retention_days` is a field of the query only, and 3 days is the one
// tier with free uploads: with no field, the default tier of the account
// goes, which can be a paid one. The Help panel tells the days.
// https://docs.apimart.ai/en/api-reference/uploads/images (checked
// 2026-11-25), https://docs.apimart.ai/en/api-reference/uploads/audios,
// https://docs.apimart.ai/en/api-reference/uploads/videos (checked
// 2026-12-07)
export const APIMART_UPLOAD_DAYS = 3

// The upload endpoint of each kind of input file. The three endpoints
// answer and refuse in one form, and share one free allowance.
const UPLOAD_PATHS: Readonly<Record<InputUploadFile['kind'], string>> = {
  image: 'uploads/images',
  audio: 'uploads/audios',
  video: 'uploads/videos',
}

// The neutral name of the file of an upload: `<kind>-<n>.<ext>`. APIMart
// tells the type of a file from its bytes, not from its name, so a clip
// of a type whose extension Dez does not know goes as `.bin`, as a form
// file of a clip does (`clipFormFile`, mediaFormatParts.ts).
function uploadFileName(file: InputUploadFile, number: number): string {
  const extension = file.kind === 'image' ? imageExtension(file.mediaType) : mediaFileExtension(file.mediaType, null) ?? 'bin'
  return `${file.kind}-${number}.${extension}`
}

// Statuses of a refused upload whose body can tell its cause.
const TOO_MANY_UPLOADS = 429
const PAYMENT_REQUIRED = 402

// The upload answers `{ url, …, overage? }`: `overage` comes only for a
// charged upload (`charged`, `cost_usd`), so an answer with none was free.
// A refusal has a root `error` and can have a root `overage` that tells
// its cause: a 429 with `overage`, or with the type `rate_limit_exceeded`,
// tells that the free uploads are used up and that the account takes no
// paid one now; a 402 with the reason `insufficient_key_quota` tells the
// spending limit of the key. A 429 with the type `rate_limit_error` is the
// limit of requests in time.
// https://docs.apimart.ai/en/api-reference/uploads/images (checked
// 2026-11-25)
const inputUpload: InputUploadFormat = {
  request: (baseUrl, file, number) => ({
    url: `${trimTrailingSlashes(baseUrl)}/${UPLOAD_PATHS[file.kind]}?retention_days=${APIMART_UPLOAD_DAYS}`,
    form: [{ name: 'file', file: { bytes: file.bytes, mediaType: file.mediaType, fileName: uploadFileName(file, number) } }],
  }),
  cost: (data) => {
    const overage = isRecord(data) ? data.overage : undefined
    if (!isRecord(overage) || overage.charged === false) return { cost: 0 }
    const cost = usageNumber(overage.cost_usd)
    return cost === undefined ? {} : { cost }
  },
  url: (data) => {
    const url = isRecord(data) ? data.url : undefined
    if (!isClipUrl(url)) throw new UnusableAnswerError('The answer to the upload holds no web address.')
    return url
  },
  refusal: (status, body) => {
    const overage = isRecord(body) ? body.overage : undefined
    if (status === TOO_MANY_UPLOADS && (isRecord(overage) || valueAtPath(body, 'error.type') === 'rate_limit_exceeded')) return 'freeUploadsUsed'
    if (status === PAYMENT_REQUIRED && isRecord(overage) && overage.reason === 'insufficient_key_quota') return 'keySpendingLimit'
    return undefined
  },
}

// The most pixels of an input image: the upload takes at most 40 million,
// and Seedream 5.5 at most 36 million. The rule is of the request, not of
// a model, so the lower one counts for each model.
// https://docs.apimart.ai/en/api-reference/images/seedream-5-5/generation
const MAX_INPUT_IMAGE_PIXELS = 36_000_000

// The image requests (kind `image`; an edit is an image request with input
// images). The answer names a task, and a done task gives the URLs of its
// images, which end after about 24 hours, so Dez copies the files.
// https://docs.apimart.ai/en/api-reference/images/gpt-image-2/generation
// (checked 2026-11-25)
const images: ImageJobFormat = {
  parameters: (kind, entry, _mediaEntry, docs) => {
    if (kind !== 'image') return []
    return withPriceDefaults(modelParameters(entry, docs), ownEntry(APIMART_IMAGE_MODELS, valueAtPath(entry, 'id'))?.defaults)
  },
  request: (kind, baseUrl, modelId, { prompt, values, parameters, imageUrls = [] }) => {
    if (kind !== 'image') refusedKind()
    return {
      url: `${trimTrailingSlashes(baseUrl)}/images/generations`,
      body: { ...sentValues(values, parameters), ...(imageUrls.length > 0 && { image_urls: [...imageUrls] }), model: modelId, prompt },
    }
  },
  job: (_kind, baseUrl, _modelId, data) => {
    const taskId = submittedTaskId(data)
    if (taskId === undefined) throw new UnusableAnswerError('The answer to the image request names no task.')
    return {
      id: taskId,
      resume: taskResume(taskId),
      poll: { url: taskUrl('image', baseUrl, taskId) },
      state: (answer) => {
        const task = doneTask(answer, 'image', false)
        return task === 'running' ? task : { fileUrls: imageFiles(task), ...taskCost(task) }
      },
    }
  },
  inputImageSize: { image: { maxPixels: MAX_INPUT_IMAGE_PIXELS } },
  // The account's own price of the request, as `total_usd`, as for a clip
  // (`clips.quote`): the price of the resolution, the size, the quality,
  // and the count of images. It does not count the price of the input
  // images of a few models (Seedream 5.5, Kling) or of the moderation
  // check: the task's `cost` gives the real price. A model that APIMart
  // bills by tokens (MiniMax-H3 Image) has no price in the answer
  // (`total_usd` null), and a model with no price at all gets a refusal
  // (`no_valid_pricing`).
  quote: {
    priceRequest: (kind, baseUrl, modelId, values) => {
      if (kind !== 'image') return null
      const query = new URLSearchParams({ model: modelId })
      const priced = ownEntry(APIMART_IMAGE_MODELS, modelId)?.pricedResolutions
      for (const name of ['resolution', 'size', 'quality', 'n']) {
        const value = values[name]
        if (typeof value !== 'string' && typeof value !== 'number') continue
        if (name === 'resolution' && priced && !priced.includes(String(value))) continue
        query.set(name, String(value))
      }
      return { url: priceUrl(baseUrl, query) }
    },
    usd: (_kind, _values, { priceAnswer }) => (isRecord(priceAnswer) ? usageNumber(priceAnswer.total_usd) : undefined),
  },
}

export const apimartFormat: MediaFormat = {
  images,
  inputUpload,
  clips: {
    // A video model that takes input images gets the `images_as` row
    // after the rows of its docs or its schema.
    parameters: (kind, entry, _mediaEntry, _paths, docs) => {
      const modelId = valueAtPath(entry, 'id')
      if (kind === 'music') return structuredClone(ownEntry(APIMART_MUSIC_MODELS, modelId)?.parameters ?? []) as ModelParameter[]
      if (kind !== 'video') return []
      const rows = modelParameters(entry, docs)
      return ownEntry(APIMART_VIDEO_IMAGES, modelId) ? [...rows, cloneModelParameter(APIMART_IMAGES_AS_PARAMETER)] : rows
    },
    textRules: (kind, entry, _mediaEntry, _paths, docs) => {
      if (kind === 'music') {
        const music = ownEntry(APIMART_MUSIC_MODELS, valueAtPath(entry, 'id'))
        return music && cloneClipTextRules(music.textRules)
      }
      // The docs tell the longest prompt of a video model.
      const maxPromptLength = kind === 'video' ? docs?.maxPromptLength : undefined
      return maxPromptLength === undefined ? undefined : { maxPromptLength }
    },
    // A video request with no length gets the model's default length, and
    // its price is then unknown (`quote`). No `webhook`: Dez asks for the
    // state. `images_as` is a choice of Dez, not a field of the request.
    request: (kind, baseUrl, modelId, input) => {
      if (kind === 'music') {
        const music = ownEntry(APIMART_MUSIC_MODELS, modelId)
        if (!music) throw new ExplainedError('Dez does not know the request fields of this music model. Choose another model.')
        return { url: `${trimTrailingSlashes(baseUrl)}/music/generations`, body: { ...music.body(input), model: modelId } }
      }
      if (kind !== 'video') refusedKind()
      const values = { ...input.values }
      delete values[APIMART_IMAGES_AS]
      return {
        url: `${trimTrailingSlashes(baseUrl)}/videos/generations`,
        body: {
          ...sentValues(values, input.parameters),
          ...videoImageFields(ownEntry(APIMART_VIDEO_IMAGES, modelId), input),
          ...videoClipFields(input.clips),
          model: modelId,
          prompt: input.prompt,
        },
      }
    },
    // A done task gives the URLs of its files, which end after about 24
    // hours, so Dez copies the files.
    job: (kind, baseUrl, _modelId, data) => {
      const taskId = submittedTaskId(data)
      if ((kind !== 'video' && kind !== 'music') || taskId === undefined) throw new UnusableAnswerError('The answer to the clip request is neither a clip nor a job.')
      return {
        id: taskId,
        resume: taskResume(taskId),
        poll: { url: taskUrl(kind, baseUrl, taskId) },
        state: (answer) => {
          const task = doneTask(answer, 'clip', kind === 'music')
          if (task === 'running') return task
          return { ...(kind === 'music' ? musicFiles(task) : videoFiles(task)), ...taskCost(task) }
        },
      }
    },
    // The account's own price of the request (APIMart's rules, with its
    // discounts), as `total_usd`. The request is free, with the key (a URL
    // that Dez builds), at most 60 each minute. The price does not count
    // the extra price of a few models (the sound of Kling, the moderation
    // check): the task's `cost` gives the real price.
    // - Video: the price of the length and the resolution. With no length
    //   the answer tells only the price of one second, and a length under
    //   1 (`-1`: the model picks it) gets a refusal (HTTP 400, "`duration`
    //   must be an integer between 1 and 3600", checked 2026-11-27). So no
    //   request goes, the price is unknown, and `model_info` tells that
    //   the price needs a length.
    // - Music: one price for each task. The answer reads `version` (the
    //   tier `custom` is the price of a custom model), but not `max_mode`,
    //   which doubles the price: `usd` doubles it, also for a request in
    //   which the mode leaves max mode out. A live Suno quote told $0.068
    //   for a task that cost $0.05 (2026-11-24): a quote over the price is
    //   the safe side of a money limit, and the cost of the task counts at
    //   the end.
    // https://docs.apimart.ai/en/api-reference/account/request-logs
    // (checked 2026-11-24)
    quote: {
      request: (kind, baseUrl, modelId, values) => {
        const query = new URLSearchParams({ model: modelId })
        if (kind === 'music') {
          const version = values.custom_model_id === undefined ? values.version : 'custom'
          if (typeof version === 'string') query.set('version', version)
        } else {
          if (kind !== 'video') return null
          const seconds = wholeSeconds(values.duration)
          if (seconds === undefined || seconds < 1) return { needs: ['duration'] }
          query.set('duration', String(seconds))
          if (typeof values.resolution === 'string') query.set('resolution', values.resolution)
        }
        return { url: priceUrl(baseUrl, query) }
      },
      usd: (data, values) => {
        const usd = isRecord(data) ? usageNumber(data.total_usd) : undefined
        if (usd === undefined) throw new UnusableAnswerError('The answer holds no price.')
        return values.max_mode === true ? usd * 2 : usd
      },
    },
  },
  // The video models of `APIMART_VIDEO_IMAGES` take images, and so do the
  // image models of `APIMART_IMAGE_MODELS` and those whose schema tells the
  // most images (`image_urls.maxItems`). The schema of another model tells
  // no image rules.
  imageRules: (kind, entry) => {
    const modelId = valueAtPath(entry, 'id')
    if (kind === 'image') {
      const maxImages = ownEntry(APIMART_IMAGE_MODELS, modelId)?.maxImages ?? valueAtPath(entry, 'parameters.input_schema.properties.image_urls.maxItems')
      return typeof maxImages === 'number' && Number.isInteger(maxImages) && maxImages > 0 ? { maxImages } : undefined
    }
    const images = kind === 'video' ? ownEntry(APIMART_VIDEO_IMAGES, modelId) : undefined
    return images && videoImageRules(images)
  },
  // A transcription model takes one audio clip, of the types of the docs
  // that Dez stores (mp3, mp4, m4a, wav; the docs also tell mpeg, mpga,
  // and webm). Another audio clip goes as a WAV copy (`needsWavCopy`). A
  // video model takes the clips of its entry in `APIMART_VIDEO_CLIPS`,
  // each in a public upload, so an audio clip as a WAV copy
  // (`wavCopyReason`).
  // https://docs.apimart.ai/en/api-reference/audios/whisper-1
  clipRules: (kind, entry) => {
    if (kind === 'transcription') return { audio: { use: 'source', maxClips: 1, maxBytes: MAX_TRANSCRIPTION_BYTES, types: ['audio/mpeg', 'audio/mp4', 'audio/wav'] } }
    const clips = kind === 'video' ? ownEntry(APIMART_VIDEO_CLIPS, valueAtPath(entry, 'id')) : undefined
    return clips && cloneInputClipRules(clips)
  },
  // The doc pages of the image and video models tell their request fields
  // and values (apimartDocs.ts).
  docs: { pageCandidates: docPageCandidates, pageFacts: modelDocsOfPage },
  // The transcription endpoint takes a form (`file`, `model`,
  // `response_format`, `language`, `prompt`, `temperature`; Dez sends no
  // `language`, `prompt`, or `temperature`) and answers `{ text, usage }`
  // for `json`. The times of the words and the segments (`wordTimes`) need
  // `verbose_json` with two `timestamp_granularities[]` fields, which only
  // the models of `APIMART_TIMED_TRANSCRIPTION_MODELS` take; that answer
  // adds `duration`, `words` (`{ word, start, end }`), and `segments`
  // (`{ text, start, end, … }`). The answer tells no cost, only `usage`
  // (seconds or tokens), so the price of a transcription is unknown.
  // https://docs.apimart.ai/en/api-reference/audios/whisper-1 (and live
  // checks of whisper-1 and gpt-4o-mini-transcribe, 2026-11-24)
  texts: {
    request: (kind, baseUrl, modelId, { clips = [], wordTimes }) => {
      if (kind !== 'transcription') refusedKind()
      const timed = wordTimes === true && APIMART_TIMED_TRANSCRIPTION_MODELS.has(modelId)
      return {
        url: `${trimTrailingSlashes(baseUrl)}/audio/transcriptions`,
        form: [
          { name: 'model', value: modelId },
          { name: 'response_format', value: timed ? 'verbose_json' : 'json' },
          ...(timed ? [{ name: 'timestamp_granularities[]', value: 'word' }, { name: 'timestamp_granularities[]', value: 'segment' }] : []),
          clipFormFile('file', sourceClip(clips)),
        ],
      }
    },
    parseResponse: (_kind, body) => {
      const data = jsonBody(body)
      const times = transcriptTimes(data, { words: 'words', segments: 'segments' })
      return { text: transcriptText(data), ...(times && { times }) }
    },
  },
}
