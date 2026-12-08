import type { ModelOutput } from '../modelOutputs'
import { clipMediaTypeOfExtension } from '../chat/mediaFiles'
import { bytesToBase64 } from '../../utils/base64'
import { byteSizeText } from '../../utils/byteSize'
import { ExplainedError } from '../../utils/errorText'
import type { JsonObject } from '../../utils/json'
import { usageNumber } from './chatUsage'
import { cloneInputImageRules, type InputImageRules } from './clipImages'
import { cloneInputClipRules, type ClipKindRules, type InputClipRules, type InputField } from './clipInputs'
import type { ClipTextRules } from './clipText'
import { trimTrailingSlashes } from './config'
import { JobNotMadeError, UnusableAnswerError } from './errors'
import { generatedBase64Image } from './generatedImages'
import { imageSizeRules, positiveLimit } from './imageSize'
import { clipFormFile, clipUrl, isClipUrl, isStoredImageFormat, jobStateText, jsonBody, listedValues, optionsParameter, sourceClip, switchParameter, transcriptTimes } from './mediaFormatParts'
import type { AnswerCost, ClipFormat, ClipInput, ClipJob, ClipLocation, ImageAnswerFormat, MediaFormat, MediaListModel, MediaWireRequest, TextFormat, TextJob, TextResult } from './mediaFormats'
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
import { roundedPrice } from './modelPrices'
import { isRecord, modelData, modelReleased, ownEntry, valueAtPath } from './modelParsing'
import { NANOGPT_AUDIO_KINDS, NANOGPT_IMAGE_KINDS, NANOGPT_LYRICS_READERS, NANOGPT_LYRICS_TEXT_FIELDS, NANOGPT_MUSIC_FACTS, NANOGPT_SPEECH_FACTS, NANOGPT_TIMED_TRANSCRIPTION, NANOGPT_VIDEO_INPUTS, type NanogptVideoInputs } from './nanogptModels'
import {
  nanogptImageListPrice,
  nanogptImagePrice,
  nanogptLyricsEntryPrice,
  nanogptLyricsListPrice,
  nanogptMusicEntryPrice,
  nanogptMusicListPrice,
  nanogptSpeechEntryPrice,
  nanogptSpeechListPrice,
  nanogptTranscriptionEntryPrice,
  nanogptTranscriptionListPrice,
  nanogptVideoEntryPrice,
  nanogptVideoListPrice,
} from './nanogptPrices'
import { CLIP_KINDS, isClipKind, isTextKind, sendsPrompt, type ClipKind, type MediaKind, type TextKind, type TranscriptTimes } from './types'

// The media format of NanoGPT (`mediaApi.format: 'nanogpt'`). NanoGPT's
// model list holds only its text models (every entry tells the output
// `text`), and its video, audio, and image models are only in the three
// lists of its media API, so they come from those (`listModels`). The
// parameters and the prompt rules of a video model come from the rows of
// its entry (`videoParameters`, `videoTextRules`), and so do the fields of
// its input images and clips (`imageRules`, `clipRules`); the facts that
// an entry does not tell come from `NANOGPT_VIDEO_INPUTS`. A video request
// sends its input files in those fields, as data URLs or as links, and
// starts a job; Dez asks for its state until it ends (`clips`). A speech
// model reads its parameters from the flat facts of its entry in the audio
// list (`speechParameters`), with the facts of `NANOGPT_SPEECH_FACTS`; its
// request goes to the speech route of the OpenAI form, which answers with
// the clip, or with a job for some models. A music model (sound effects
// too) reads the same flat facts (`musicParameters`, `musicTextRules`),
// with the facts of `NANOGPT_MUSIC_FACTS`, and the rows of its entry that
// tell their type; its request goes to the same route, which answers with
// a job. The prices of a video, a speech, a music, a transcription, and a
// lyrics model come from the `pricing` object of its entry
// (nanogptPrices.ts). A transcription model reads its language and the
// rules of its clip from the flat facts of its entry in the audio list
// (`transcriptionParameters`, `transcriptionClipRules`); its request goes
// to the transcription route, which answers with the text, or with a job
// for some models (`texts`). A model that writes down the lyrics of a song
// (`NANOGPT_LYRICS_READERS`), and a model that writes lyrics (the request
// kind `lyrics`), run on the TTS route as a job. An image model reads its
// parameters, the rules of its input images, and its price from its entry
// in the image list (`imageParameters`, `imageModelRules`,
// nanogptPrices.ts); its request goes to the image route of the OpenAI
// form, which answers with the images (`images`).
// https://docs.nano-gpt.com/api-reference/endpoint/video-models.md
// https://docs.nano-gpt.com/api-reference/endpoint/audio-models.md
// https://docs.nano-gpt.com/api-reference/endpoint/image-api-models.md
// https://docs.nano-gpt.com/api-reference/video-generation.md
// https://docs.nano-gpt.com/api-reference/endpoint/video-status-unified.md
// https://docs.nano-gpt.com/api-reference/endpoint/speech.md
// https://docs.nano-gpt.com/api-reference/endpoint/tts-status.md
// https://docs.nano-gpt.com/api-reference/endpoint/transcribe
// https://docs.nano-gpt.com/api-reference/endpoint/image-generation-openai.md
// https://docs.nano-gpt.com/api-reference/image-generation.md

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

// The row of `NANOGPT_VIDEO_INPUTS` of an entry of the video list.
function videoInputs(mediaEntry: unknown): NanogptVideoInputs | undefined {
  return isRecord(mediaEntry) ? ownEntry(NANOGPT_VIDEO_INPUTS, mediaEntry.id) : undefined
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

// The kind of a video model: its row's (`NANOGPT_VIDEO_INPUTS`), else from
// its entry. A field that the request needs wins: a video makes the model
// one that changes a video, an image one that makes a video from an image.
// Else the inputs tell it: a model that takes a video but not both a text
// and an image (an extend, an edit, an upscale, a motion control) needs
// the video; one that takes a text makes a video from it (some also take
// images or clips); one that takes an image needs it. Every entry of the
// video list is a model, also one whose entry tells too little for these
// rules (a preset avatar that takes only an audio clip).
function videoKind(entry: Entry): MediaKind {
  const own = videoInputs(entry)?.kind
  if (own !== undefined) return own
  if (needsField(entry, VIDEO_FIELDS)) return 'videoToVideo'
  if (needsField(entry, IMAGE_FIELDS)) return 'imageToVideo'
  const inputs = inputKinds(entry)
  if (inputs.has('video') && !(inputs.has('text') && inputs.has('image'))) return 'videoToVideo'
  if (inputs.has('text')) return 'video'
  if (inputs.has('image')) return 'imageToVideo'
  return 'video'
}

// The request kind of each category of the audio list that Dez has a
// request of. `audio_generation` holds the sound effect models, whose
// request is that of a music model; its other models have a row of
// `NANOGPT_AUDIO_KINDS`. The others (`audio_processing`, `voice_clone`,
// and `audio_analysis` but for the rows of `NANOGPT_AUDIO_KINDS`) give no
// model: each one needs a clip at a public web address, or the id of an
// upload, or gives stems or an archive.
const AUDIO_CATEGORY_KINDS: Readonly<Record<string, MediaKind>> = {
  audio_tts: 'tts',
  text_to_speech: 'tts',
  audio_stt: 'transcription',
  audio_music: 'music',
  audio_generation: 'music',
  audio_lyrics: 'lyrics',
}

function audioKind(entry: Entry): MediaKind | null {
  const listed = ownEntry(NANOGPT_AUDIO_KINDS, entry.id)
  return listed !== undefined ? listed : ownEntry(AUDIO_CATEGORY_KINDS, entry.category) ?? null
}

// The kind of an image model: its row's (`NANOGPT_IMAGE_KINDS`), else from
// its inputs. A model that takes no text (`image->image`: upscalers, and
// models that remove a background or a text, or that turn an image into
// vectors) changes its one input image with no prompt, as an `upscale`
// model does. The others make an image from a text, and some of them also
// take input images as references or as the image to edit
// (`supported_parameters.input_image_constraints`).
function imageKind(entry: Entry): MediaKind | null {
  const listed = ownEntry(NANOGPT_IMAGE_KINDS, entry.id)
  if (listed !== undefined) return listed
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
// is required needs a prompt. The row of the model in
// `NANOGPT_VIDEO_INPUTS` adds what its entry does not tell.
function videoTextRules(mediaEntry: unknown): ClipTextRules | undefined {
  const most = valueAtPath(mediaEntry, 'supported_parameters.max_prompt_characters')
  const unit = valueAtPath(mediaEntry, 'supported_parameters.prompt_length.unit')
  const prompt = videoRows(mediaEntry).find(([name]) => name === 'prompt')?.[1]
  const rules: ClipTextRules = {
    ...(prompt?.required === true && { minPromptLength: 1 }),
    ...(unit === 'utf16_code_units' && typeof most === 'number' && Number.isInteger(most) && most > 0 && { maxPromptLength: most }),
    ...videoInputs(mediaEntry)?.text,
  }
  return Object.keys(rules).length > 0 ? rules : undefined
}

// A fact of an entry of the audio list. Its `supported_parameters` are
// flat: the rows of the request fields (`speed: { min, max, default }`)
// are beside facts that are no field (`max_chars`, `voices`).
function speechRow(mediaEntry: unknown, name: string): unknown {
  return valueAtPath(mediaEntry, `supported_parameters.${name}`)
}

function speechFacts(mediaEntry: unknown) {
  return isRecord(mediaEntry) ? ownEntry(NANOGPT_SPEECH_FACTS, mediaEntry.id) : undefined
}

function musicFacts(mediaEntry: unknown) {
  return isRecord(mediaEntry) ? ownEntry(NANOGPT_MUSIC_FACTS, mediaEntry.id) : undefined
}

// The audio formats that Dez asks NanoGPT for: the ones that it has a
// file type for (mediaFiles.ts). The Qwen speech rows also list `pcm`: raw
// samples, whose size no data of NanoGPT tells (`pcmSampleBits`).
const AUDIO_FORMATS: ReadonlySet<OptionValue> = new Set(['mp3', 'wav', 'flac', 'aac', 'opus', 'ogg'])

// The range rows of a speech entry (`{ min, max, default }`), in the order
// of the settings popup, each with the step of the arrows of its field.
// The list tells no step and no type. A seed is a whole number; each other
// row takes every number of its range (`anyNumber`), as a `number` row of
// the video list does (`rowParameter`).
const SPEECH_RANGES: readonly { name: string, label: string, step: number, anyNumber: boolean }[] = [
  { name: 'speed', label: 'Speed', step: 0.05, anyNumber: true },
  { name: 'pitch', label: 'Pitch', step: 0.05, anyNumber: true },
  { name: 'volume', label: 'Volume', step: 1, anyNumber: true },
  { name: 'expressiveness_boost', label: 'Expressiveness boost', step: 0.05, anyNumber: true },
  { name: 'seed', label: 'Seed', step: 1, anyNumber: false },
]

// A range row, with its default when the range takes it; none when the
// row tells no range. A range with no `anyNumber` takes the whole steps
// from `min`. The YuE rows name the bounds `minimum` and `maximum`.
function speechRange(name: string, label: string, row: unknown, step: number, anyNumber: boolean): RangeParameter[] {
  const min = numberValue(valueAtPath(row, 'min') ?? valueAtPath(row, 'minimum'))
  const max = numberValue(valueAtPath(row, 'max') ?? valueAtPath(row, 'maximum'))
  if (min === undefined || max === undefined || !(min < max)) return []
  const range: RangeParameter = { name, label, min, max, step, ...(anyNumber && { anyNumber: true as const }) }
  const value = numberValue(valueAtPath(row, 'default'))
  return [value !== undefined && parameterTakes(range, value) ? { ...range, default: value } : range]
}

// A row `{ values, default }` as a list: its values that `keep` takes,
// with its default when it is one of them. The empty value of the
// language lists of some rows is no value (`listedValues`): with no
// value, NanoGPT picks.
function speechList(name: string, label: string, row: unknown, keep: (value: OptionValue) => boolean = () => true): ModelParameter[] {
  return optionsParameter(name, label, listedValues(valueAtPath(row, 'values')).filter(keep), valueAtPath(row, 'default'))
}

// The `voice` of a speech model: the voices of its entry, with its
// default voice when it lists it, else the voices of its row in
// `NANOGPT_SPEECH_FACTS`. Each list is closed: NanoGPT answers another
// voice with a 400 `unsupported_voice` (no cost) that lists the voices
// (checked live 2026-12-08). A model with no default picks a voice of its
// own (Kokoro-82m, gpt-4o-mini-tts, xai-tts: checked live), but for one
// whose row tells that it needs one.
function speechVoice(mediaEntry: unknown): ModelParameter[] {
  const facts = speechFacts(mediaEntry)
  const listed = listedValues(speechRow(mediaEntry, 'voices'))
  // `listedValues` copies the voices of the table, which no parameter shares.
  const voices = optionsParameter('voice', 'Voice', listed.length > 0 ? listed : listedValues(facts?.voices), speechRow(mediaEntry, 'default_voice'))
  return facts?.voiceRequired ? voices.map((voice) => ({ ...voice, required: true as const })) : voices
}

// The bit rate of a speech file (`{ min, max, default, formats }`), which
// takes effect only for the formats of the row (`mp3`): it shows only
// while the format parameter has one of them, and not at all for a model
// with no such format parameter.
function speechBitRate(row: unknown, format: readonly ModelParameter[]): ModelParameter[] {
  const formats = listedValues(valueAtPath(row, 'formats'))
  const values = format.flatMap((parameter) => ('options' in parameter ? parameter.options.filter((option) => formats.includes(option)) : []))
  if (values.length === 0) return []
  return speechRange('bit_rate', 'Bit rate (kbps)', row, 1, false).map((range) => ({ ...range, shownWhen: { name: 'response_format', values } }))
}

// The text of `instructions` (`{ type: 'string', max_length }`): how to
// speak (the tone, the pace), which the model does not speak. A `string`
// row is one line, as in the video list (`rowParameter`).
function speechInstructions(row: unknown): ModelParameter[] {
  if (valueAtPath(row, 'type') !== 'string') return []
  const maxLength = numberValue(valueAtPath(row, 'max_length'))
  const text: TextFacts = maxLength !== undefined && Number.isInteger(maxLength) && maxLength > 0 ? { maxLength } : {}
  return [{ name: 'instructions', label: 'Instructions', options: [], custom: true, text }]
}

// The parameters of a speech model, from the rows of its entry that are a
// request field. Dez leaves out `word_timestamp_enabled` (its answer is
// JSON, not a clip), `stream`, `reference_audio_url` (a voice clone), and
// the facts that are no field.
function speechParameters(mediaEntry: unknown): ModelParameter[] {
  const row = (name: string) => speechRow(mediaEntry, name)
  const format = speechList('response_format', 'Format', row('response_format'), (value) => AUDIO_FORMATS.has(value))
  const ssml = row('enable_ssml')
  const ssmlDefault = valueAtPath(ssml, 'default')
  return [
    ...speechVoice(mediaEntry),
    ...format,
    ...speechBitRate(row('bit_rate'), format),
    ...speechList('sample_rate', 'Sample rate (Hz)', row('sample_rate')),
    ...speechList('language', 'Language', row('language')),
    ...SPEECH_RANGES.flatMap(({ name, label, step, anyNumber }) => speechRange(name, label, row(name), step, anyNumber)),
    ...speechInstructions(row('instructions')),
    ...switchParameter('enable_ssml', 'SSML', valueAtPath(ssml, 'type') === 'boolean', typeof ssmlDefault === 'boolean' ? ssmlDefault : undefined),
  ]
}

// The text rules of a speech model: NanoGPT refuses an empty text (400
// `TTS_INVALID_TEXT`, checked live 2026-12-08). Dez does not check
// `max_chars`: NanoGPT counts code points (nanogptPrices.ts), and Dez
// counts UTF-16 units (`clipTextProblem`), so Dez would refuse a text of
// emoji that NanoGPT takes. A text that is too long gets a 400 that costs
// nothing and tells the limit ("Text too long (10001 > 10000)").
function speechTextRules(): ClipTextRules {
  return { minPromptLength: 1 }
}

// The range rows of a music entry that take whole numbers (`{ min, max,
// default }`), in the order of the settings popup. ACE-Step v1.5 XL
// Turbo refuses a number off the steps ("'steps' must be an integer
// between 1 and 20", "'bpm' must be between 30 and 300 in increments of
// 1"; checked live 2026-12-08).
const MUSIC_RANGES: readonly { name: string, label: string }[] = [
  { name: 'steps', label: 'Steps' },
  { name: 'bpm', label: 'BPM' },
  { name: 'seed', label: 'Seed' },
]

// The length of a music clip (`duration`, in seconds), from the flat
// facts `min_duration`, `max_duration`, `duration_step` (missing: whole
// seconds, or any length for a least length that is no whole number), and
// `default_duration`. NanoGPT makes and bills the least
// length for a shorter one (ACE-Step v1.5 Turbo, checked live
// 2026-12-08), so the range keeps the price of a request true. A model
// with no default makes a length of its own, which no data tells, so the
// price of a request with no length is not known (nanogptPrices.ts).
function musicLength(row: (name: string) => unknown): ModelParameter[] {
  const step = numberValue(row('duration_step'))
  const bounds = { min: row('min_duration'), max: row('max_duration'), default: row('default_duration') }
  if (step !== undefined && step > 0) return speechRange('duration', 'Length (seconds)', bounds, step, false)
  // A least length that is no whole number (Elevenlabs Sound Effects V2:
  // 0.5 s) tells that the model takes parts of a second: a live check of
  // 2026-12-08 asked V2 for 1 s, which whole steps from 0.5 do not take.
  const least = numberValue(bounds.min)
  const anyLength = least !== undefined && !Number.isInteger(least)
  return speechRange('duration', 'Length (seconds)', bounds, anyLength ? 0.5 : 1, anyLength)
}

// The count of the clips of one request, in the field that the entry
// names: `generation_count_parameter` (Mureka's `number_of_songs`, 1 to
// `max_generations`) or `sample_count_parameter` (`num_samples`,
// `min_samples` to `max_samples`). Its default is the least count: the
// price is by the count (`multiplier_parameter` of `pricing`).
function musicCount(row: (name: string) => unknown): ModelParameter[] {
  const songs = nonEmptyText(row('generation_count_parameter'))
  if (songs !== undefined) return speechRange(songs, 'Clips', { min: 1, max: row('max_generations'), default: 1 }, 1, false)
  const samples = nonEmptyText(row('sample_count_parameter'))
  if (samples === undefined) return []
  return speechRange(samples, 'Clips', { min: row('min_samples'), max: row('max_samples'), default: row('min_samples') }, 1, false)
}

// The key of the music (`key_scale`), for a row that tells its form as a
// text ("Note[#|b] major|minor"): a free text, with the example of
// NanoGPT's refusal of another form ("Key must use a note and
// major/minor scale, for example 'F# minor'.", checked live 2026-12-08).
function musicKey(row: unknown): ModelParameter[] {
  if (typeof row !== 'string') return []
  return [{ name: 'key_scale', label: 'Key', options: [], custom: true, text: { placeholder: 'F# minor' } }]
}

// The rows of a music entry that tell their type and their label, read as
// the rows of a video entry are (`rowParameter`): those of Elevenlabs
// Sound Effects V3. A row with no label is not for the user (the input
// files of YuE, ACE-Step v1.5 XL Turbo, and Lyria 3.5). When the rows have
// a switch `automatic_duration`, the model picks the length when it is
// on, so `duration` takes effect only when it is off.
function typedMusicRows(mediaEntry: unknown): ModelParameter[] {
  const rows = valueAtPath(mediaEntry, 'supported_parameters')
  if (!isRecord(rows)) return []
  const parameters = Object.entries(rows).flatMap(([name, row]) => {
    if (!isRecord(row) || typeof row.type !== 'string' || nonEmptyText(row.label) === undefined) return []
    const parameter = rowParameter(name, row, undefined)
    if (parameter === null) return []
    return name === 'output_format' ? knownAudioFormats(parameter) : [parameter]
  })
  const automatic = parameters.some((parameter) => parameter.name === 'automatic_duration' && !('options' in parameter) && !('min' in parameter))
  if (!automatic) return parameters
  return parameters.map((parameter) => (parameter.name === 'duration' ? { ...parameter, shownWhen: { name: 'automatic_duration', values: [false] } } : parameter))
}

// The options of a row of formats whose codec (`mp3` of `mp3_44100_128`)
// has a file type (`AUDIO_FORMATS`), with their labels; none when no
// option is left.
function knownAudioFormats(parameter: ModelParameter): ModelParameter[] {
  if (!('options' in parameter)) return []
  const kept = parameter.options.flatMap((option, index) => (AUDIO_FORMATS.has(String(option).split('_')[0]) ? [index] : []))
  if (kept.length === 0) return []
  const { optionLabels, default: defaultValue, ...rest } = parameter
  const options = kept.map((index) => parameter.options[index])
  return [{
    ...rest,
    options,
    ...(optionLabels && { optionLabels: kept.map((index) => optionLabels[index]) }),
    ...(defaultValue !== undefined && options.includes(defaultValue) && { default: defaultValue }),
  }]
}

// The parameters of a music model: the rows that tell their type
// (`typedMusicRows`), then the flat facts of its entry that are a request
// field, but for the names that a typed row gave. The rows that are plain
// lists (`output_format`, `vocal_language`, `time_signature`) have no
// default: NanoGPT picks.
// Dez leaves out the modes of ACE-Step v1.5 XL Turbo other than its
// default text mode (`music_mode`), with their rows (`audio_url`,
// `strength`, `repainting_start`, `repainting_end`): they need a song at a
// web address or in NanoGPT's files, as `audio_url` refuses a data URL
// ("'audio_url' must be an HTTP(S) URL or an audio UUID.", checked live
// 2026-12-08). It leaves out `image_url` of Lyria 3.5 too: no check
// showed what it does. The prompt and the lyrics are no parameters
// (`musicTextRules`).
function musicParameters(mediaEntry: unknown): ModelParameter[] {
  const row = (name: string) => speechRow(mediaEntry, name)
  const typed = typedMusicRows(mediaEntry)
  const typedNames = new Set(typed.map(({ name }) => name))
  const flat = [
    ...musicLength(row),
    ...musicCount(row),
    ...optionsParameter('output_format', 'Format', listedValues(row('output_format')).filter((format) => AUDIO_FORMATS.has(format))),
    ...optionsParameter('vocal_language', 'Vocal language', listedValues(row('vocal_language'))),
    ...optionsParameter('time_signature', 'Time signature', listedValues(row('time_signature'))),
    ...musicKey(row('key_scale')),
    ...MUSIC_RANGES.flatMap(({ name, label }) => speechRange(name, label, row(name), 1, false)),
  ]
  return [...typed, ...flat.filter(({ name }) => !typedNames.has(name))]
}

// The lyrics of a music model: the row of the model in
// `NANOGPT_MUSIC_FACTS`, else the `lyrics` row of its entry (`required`:
// true for YuE, false for ACE-Step v1.5 XL Turbo). None: the model takes
// no lyrics.
function musicLyrics(mediaEntry: unknown): ClipTextRules['lyrics'] {
  const own = musicFacts(mediaEntry)?.lyrics
  if (own) return { ...own }
  const required = valueAtPath(speechRow(mediaEntry, 'lyrics'), 'required')
  return typeof required === 'boolean' ? { required } : undefined
}

// The text rules of a music model. The speech route refuses an empty
// `input` (400 `TTS_INVALID_TEXT`), and ACE-Step v1.5 XL Turbo a prompt of
// fewer characters than `min_prompt_characters`, with no cost (checked
// live 2026-12-08). As for speech (`speechTextRules`), Dez checks no most
// length of the prompt (`max_chars`) or of the lyrics (`max_length`): a
// text that is too long or too short gets a 400 that costs nothing and
// tells the limits ("Lyrics must contain 10–3000 characters, or be
// omitted.").
function musicTextRules(mediaEntry: unknown): ClipTextRules {
  const least = numberValue(speechRow(mediaEntry, 'min_prompt_characters'))
  const lyrics = musicLyrics(mediaEntry)
  return {
    minPromptLength: least !== undefined && Number.isInteger(least) && least > 1 ? least : 1,
    ...(lyrics && { lyrics }),
  }
}

// The language of a transcription (`language`): the codes of
// `supported_languages` of the entry, with `auto` (NanoGPT finds the
// language, the default of the docs) as the default when the list has
// it. A model whose entry tells `language_required` needs one
// (kotoba-stt). An entry with no list, or with only `auto`, gives no
// parameter: NanoGPT finds the language.
function transcriptionParameters(mediaEntry: unknown): ModelParameter[] {
  const languages = listedValues(speechRow(mediaEntry, 'supported_languages'))
  if (!languages.some((language) => language !== 'auto')) return []
  const language = optionsParameter('language', 'Language', languages, languages.includes('auto') ? 'auto' : undefined)
  return speechRow(mediaEntry, 'language_required') === true ? language.map((parameter) => ({ ...parameter, required: true as const })) : language
}

function isVideoKind(kind: ClipKind): boolean {
  return CLIP_KINDS[kind] === 'video'
}

// The input files of a video request. The docs: each media field takes a
// public HTTPS link or a data URL, and "Uploads sent via the API must be
// 4 MB or smaller. For larger assets, host them externally". The submit
// checks no size: video data URLs of 4.1 and 4.3 MB (5.5 and 5.7 MB as
// base64 text) made their videos (checked live 2026-12-07). So the limit
// counts the file, not its base64 text, and Dez keeps the 4 MB of the docs
// in its smaller reading, which NanoGPT can start to check at any time. A
// larger clip goes by its link (`takesLinks`), and a larger image does not
// go.
export const NANOGPT_MAX_INPUT_BYTES = 4_000_000

// The host of the API takes a body of at most 32 MiB (a live check), and
// the fields that are no file (the prompt, at most 32,000 characters, and
// the parameters) get this room in it.
const MAX_BODY_BYTES = 32 * 1024 * 1024
const BODY_ROOM_BYTES = 256 * 1024

// The most bytes of one input image whose data URL (a head such as
// `data:image/png;base64,`, then 4 characters of base64 text for each 3
// bytes) fits in the room of the files in the body.
const MAX_DATA_URL_IMAGE_BYTES = 3 * Math.floor((MAX_BODY_BYTES - BODY_ROOM_BYTES - 'data:image/svg+xml;base64,'.length) / 4)

// The list rows of input files, each one by its own name: a list row can
// have the alias of a single field (`audios` has `audioUrl`). `keyframes`
// takes images with times, which Dez does not send.
const IMAGE_LISTS: ReadonlySet<string> = new Set(['reference_images', 'images'])
const AUDIO_LISTS: ReadonlySet<string> = new Set(['reference_audios', 'audios', 'reference_audio'])
const VIDEO_LISTS: ReadonlySet<string> = new Set(['reference_videos', 'videos'])
const LIST_FIELDS: ReadonlySet<string> = new Set([...IMAGE_LISTS, ...AUDIO_LISTS, ...VIDEO_LISTS, 'keyframes'])

// The single image rows: the first frame (the generic image field, by name
// or by alias, or `start_image`), the last frame, and the images of the
// people of a model that makes a show (copycat).
const FIRST_FRAME_FIELDS: ReadonlySet<string> = new Set([...IMAGE_FIELDS, 'start_image'])
const LAST_FRAME_FIELDS: ReadonlySet<string> = new Set(['lastImageUrl', 'last_image', 'end_image'])
const PERSON_IMAGE_FIELDS: readonly string[] = ['presenter_image', 'guest_image']

// The single clip rows of each kind: the generic field (by name or by
// alias), with the API's own field for a data URL, then the named fields.
const CLIP_FIELDS = {
  audio: { generic: new Set(['audio', 'audioUrl', 'audio_url', 'audioDataUrl']), dataName: 'audioDataUrl', named: ['left_audio', 'right_audio', 'presenter_audio', 'guest_audio', 'background_music'], lists: AUDIO_LISTS },
  video: { generic: VIDEO_FIELDS, dataName: 'videoDataUrl', named: [], lists: VIDEO_LISTS },
} as const

// The clip fields that refuse a data URL and an `http:` link: "<field> must
// be an HTTPS audio URL" (a live check of copycat/clone).
const LINK_ONLY_FIELDS: ReadonlySet<string> = new Set(['presenter_audio', 'guest_audio', 'background_music'])

// The fields of a request whose model's rules name none (a model cache
// from before the rules had fields): the generic fields of the docs.
const GENERIC_FIELDS: Readonly<Record<'images' | 'audio' | 'video', readonly InputField[]>> = {
  images: [{ name: 'imageUrl', dataName: 'imageDataUrl', frame: 'first' }],
  audio: [{ name: 'audioUrl', dataName: 'audioDataUrl' }],
  video: [{ name: 'videoUrl', dataName: 'videoDataUrl' }],
}

// The count of a list of reference images whose row tells no
// `max_items`: the MiniMax H3 rows of the same field tell 9.
const UNTOLD_REFERENCE_IMAGES = 9

// The value of a mode row (`mode`, `generation_mode`) that makes a video
// from reference images, not from frames.
const REFERENCE_MODE = 'reference-to-video'

// The names by which a row takes its value: its own name, then its aliases.
function rowNames(name: string, row: Entry): string[] {
  return [name, ...(Array.isArray(row.aliases) ? row.aliases.filter((alias): alias is string => typeof alias === 'string') : [])]
}

// The field of the first row of `rows` that takes one of `names`, by its
// name or by an alias, with `dataName` when the row lists it (the API's own
// field for a data URL).
function singleField(rows: readonly [string, Entry][], names: ReadonlySet<string>, dataName?: string): InputField | undefined {
  const found = rows.find(([name, row]) => rowNames(name, row).some((each) => names.has(each)))
  if (!found) return undefined
  const [name, row] = found
  return { name, ...(dataName !== undefined && name !== dataName && rowNames(name, row).includes(dataName) && { dataName }) }
}

// The list row of `names`, the one that tells its most items first, with
// that count (undefined when it tells none).
function listField(rows: readonly [string, Entry][], names: ReadonlySet<string>): { field: InputField, maxItems: number | undefined } | undefined {
  const lists = rows.filter(([name]) => names.has(name)).map(([name, row]) => {
    const most = numberValue(row.max_items)
    return { field: { name, list: true as const }, maxItems: most !== undefined && Number.isInteger(most) && most > 0 ? most : undefined }
  })
  return lists.find((list) => list.maxItems !== undefined) ?? lists[0]
}

// The rows of an entry that take one file each (no list row).
function singleRows(mediaEntry: unknown): [string, Entry][] {
  return videoRows(mediaEntry).filter(([name]) => !LIST_FIELDS.has(name))
}

// The input images of a video model, from the rows of its entry: the first
// frame (the generic field when the model takes images and no row names
// one), the last frame, the images of the people, then the list of
// reference images. With no frame, the images are references. A model
// whose mode row has `reference-to-video` takes the list only in that
// mode, and the single fields in the others. Each image goes as a data
// URL, at most `NANOGPT_MAX_INPUT_BYTES`.
function entryImageRules(mediaEntry: unknown): InputImageRules | undefined {
  const singles = singleRows(mediaEntry)
  const first = singleField(singles, FIRST_FRAME_FIELDS, 'imageDataUrl') ?? (isRecord(mediaEntry) && inputKinds(mediaEntry).has('image') ? { name: 'imageDataUrl' } : undefined)
  const last = singleField(singles, LAST_FRAME_FIELDS, 'lastImageDataUrl')
  const fields: InputField[] = [
    ...(first ? [{ ...first, frame: 'first' as const }] : []),
    ...(last ? [{ ...last, frame: 'last' as const }] : []),
    ...PERSON_IMAGE_FIELDS.flatMap((name) => singleField(singles, new Set([name])) ?? []),
  ]
  const list = listField(videoRows(mediaEntry), IMAGE_LISTS)
  const listCount = list?.maxItems ?? UNTOLD_REFERENCE_IMAGES
  const asReferences = first === undefined && last === undefined
  const own = (ruleFields: InputField[], count: number, references: boolean): Omit<InputImageRules, 'whenParameter'> => ({
    maxImages: count,
    maxBytes: NANOGPT_MAX_INPUT_BYTES,
    ...(references && { references: {} }),
    fields: ruleFields,
  })
  if (!list) return fields.length > 0 ? own(fields, fields.length, asReferences) : undefined
  const mode = videoRows(mediaEntry).find(([name, row]) => (name === 'mode' || name === 'generation_mode') && rowOptions(row, false).options.includes(REFERENCE_MODE))
  if (!mode || fields.length === 0) return own([...fields, list.field], fields.length + listCount, asReferences)
  return { ...own(fields, fields.length, asReferences), whenParameter: { name: mode[0], value: REFERENCE_MODE, rules: own([list.field], listCount, true) } }
}

// The image rules of a video model's entry, with the facts of the model's
// row in `NANOGPT_VIDEO_INPUTS` over them (each image at most
// `NANOGPT_MAX_INPUT_BYTES` in every mode). A row adds to the images of
// an entry, and makes no model of an entry with no image take one. An
// image model has the rules of its entry in the image list
// (`imageModelRules`).
function imageRules(kind: MediaKind, _entry: unknown, mediaEntry: unknown): InputImageRules | undefined {
  if (!isClipKind(kind)) return isTextKind(kind) ? undefined : imageModelRules(mediaEntry)
  if (!isVideoKind(kind)) return undefined
  const rules = entryImageRules(mediaEntry)
  const own = videoInputs(mediaEntry)?.images
  if (!rules || !own) return rules
  const { whenParameter, ...fewest } = own
  return cloneInputImageRules({
    ...rules,
    ...fewest,
    ...(whenParameter && { whenParameter: { ...whenParameter, rules: { ...whenParameter.rules, maxBytes: NANOGPT_MAX_INPUT_BYTES } } }),
  })
}

// The input images of an image model, from its entry in the image list:
// at most `input_image_constraints.max_items` (else `max_input_images`,
// else 1), each one in the limits of NanoGPT's route and of the model's
// provider (`input_image_constraints.route` and `.provider`; each pair of
// limits of the list has one value for the width and the height). The
// docs tell "Uploads should be 4 MB or smaller after encoding", but the
// limits of the entries are NanoGPT's own checks of each model ("route-
// level validation before provider submission"), so they win; an entry
// with no limit of bytes gets `NANOGPT_MAX_INPUT_BYTES`. Each image also
// fits as base64 text in the body that the API takes. A model that takes
// only a text takes no image.
function imageModelRules(mediaEntry: unknown): InputImageRules | undefined {
  if (!isRecord(mediaEntry) || !inputKinds(mediaEntry).has('image')) return undefined
  const constraints = valueAtPath(mediaEntry, 'supported_parameters.input_image_constraints')
  const maxImages = positiveLimit(valueAtPath(constraints, 'max_items'), true)
    ?? positiveLimit(valueAtPath(mediaEntry, 'supported_parameters.max_input_images'), true)
    ?? 1
  const limits = [valueAtPath(constraints, 'route'), valueAtPath(constraints, 'provider')].filter(isRecord)
  const listed = (names: string[]) => limits.flatMap((limit) => names.flatMap((name) => positiveLimit(limit[name], true) ?? []))
  const most = (...names: string[]) => (listed(names).length > 0 ? Math.min(...listed(names)) : undefined)
  const least = (...names: string[]) => (listed(names).length > 0 ? Math.max(...listed(names)) : undefined)
  const size = imageSizeRules({
    minShortSide: least('min_width', 'min_height'),
    maxLongSide: most('max_width', 'max_height'),
    maxPixels: most('max_total_pixels'),
  })
  const maxBytes = Math.min(most('max_bytes') ?? NANOGPT_MAX_INPUT_BYTES, MAX_DATA_URL_IMAGE_BYTES)
  return { maxImages, maxBytes, ...(size && { size }) }
}

// The rules of the input clips of `clipKind` of a video model of `kind`,
// from the rows of its entry: the generic field, the named fields, then
// the list. A model that needs a clip row (`required`) needs a clip for
// it. The facts of the model's row in `NANOGPT_VIDEO_INPUTS` go over
// these. A kind that the model takes with no row of its own (by the inputs
// of its entry, or by its row in the table) goes into the generic field
// of the docs: a link in `audioUrl` or `videoUrl`, a data URL in
// `audioDataUrl` or `videoDataUrl`. A clip goes as a data URL, and one
// larger than `NANOGPT_MAX_INPUT_BYTES` by its link; a kind with a field
// that takes only links takes every clip by its link (`urlOnly`).
function clipKindRules(kind: ClipKind, clipKind: 'audio' | 'video', mediaEntry: unknown): ClipKindRules | undefined {
  const names = CLIP_FIELDS[clipKind]
  const own = videoInputs(mediaEntry)?.[clipKind]
  const singles = singleRows(mediaEntry)
  const named = names.named.flatMap((name) => singleField(singles, new Set([name])) ?? [])
  const list = listField(videoRows(mediaEntry), names.lists)
  const takesKind = own !== undefined || (isRecord(mediaEntry) && inputKinds(mediaEntry).has(clipKind))
  const generic = singleField(singles, names.generic, names.dataName)
    ?? (named.length === 0 && !list && takesKind ? { ...GENERIC_FIELDS[clipKind][0] } : undefined)
  const single = [...(generic ? [generic] : []), ...named]
  const fields = [...single, ...(list ? [list.field] : [])]
  if (fields.length === 0) return undefined
  const firstIsSingle = single.length > 0
  const use = clipKind === 'video'
    ? (kind === 'videoToVideo' || firstIsSingle ? 'source' : 'reference')
    : (firstIsSingle ? 'background' : 'reference')
  const maxClips = list ? (list.maxItems === undefined ? undefined : single.length + list.maxItems) : single.length
  const required = singles.filter(([name, row]) => row.required === true && single.some((field) => field.name === name)).length
  const rules: ClipKindRules & { fields: InputField[] } = {
    use,
    ...(maxClips !== undefined && { maxClips }),
    ...(required > 0 && { minClips: required }),
    fields,
    ...own,
  }
  return {
    ...rules,
    ...(rules.urlOnly || rules.fields.some((field) => LINK_ONLY_FIELDS.has(field.name))
      ? { urlOnly: true as const }
      : { maxBytes: NANOGPT_MAX_INPUT_BYTES, takesLinks: true as const }),
  }
}

// The clip rules of a model, as copies: the rows of the tables share
// their objects. A video model reads the rows of its entry. A music model
// takes only the clip of its row in `NANOGPT_MUSIC_FACTS` (the song that
// Mureka's Extend Song extends), as a data URL in its field, at most
// `NANOGPT_MAX_INPUT_BYTES`: no check sent one by a link. A transcription
// model reads the flat facts of its entry (`transcriptionClipRules`).
function clipRules(kind: MediaKind, _entry: unknown, mediaEntry: unknown): InputClipRules | undefined {
  if (kind === 'transcription') return transcriptionClipRules(mediaEntry)
  if (kind === 'music') {
    const audio = musicFacts(mediaEntry)?.audio
    return audio && cloneInputClipRules({ audio: { use: 'source', ...audio, maxBytes: NANOGPT_MAX_INPUT_BYTES } })
  }
  if (!isClipKind(kind) || !isVideoKind(kind)) return undefined
  const audio = clipKindRules(kind, 'audio', mediaEntry)
  const video = clipKindRules(kind, 'video', mediaEntry)
  return audio || video ? cloneInputClipRules({ ...(audio && { audio }), ...(video && { video }) }) : undefined
}

// The most bytes of a clip that the transcription route takes in its
// form: "Direct File Upload (≤3MB)" in the docs, in its smaller reading.
// A larger clip needs a public link (`audioUrl`), which Dez does not
// send.
export const NANOGPT_TRANSCRIBE_MAX_BYTES = 3_000_000

// The types of the docs ("MP3, WAV, M4A, OGG, AAC"), for an entry that
// lists none.
const TRANSCRIBE_TYPES = ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'audio/aac']

// The types of a lyrics model: the Mureka docs tell mp3 and m4a.
const LYRICS_TYPES = ['audio/mpeg', 'audio/mp4']

// A size of an entry in MB, as bytes; none for a value that is no number
// over 0.
function megabytes(value: unknown): number | undefined {
  const size = numberValue(value)
  return size !== undefined && size > 0 ? size * 1_000_000 : undefined
}

// The one audio clip of a transcription. Its entry tells its most size
// (`max_file_size_mb`, and `max_request_body_mb` of the whole form), its
// formats (`supported_formats`, as extension names: Dez keeps the audio
// types), and its most length (`max_duration_seconds`); a value of
// another form counts as none. A model that writes down lyrics takes its
// clip as a data URL in a JSON body, at most `NANOGPT_MAX_INPUT_BYTES`.
function transcriptionClipRules(mediaEntry: unknown): InputClipRules {
  const id = valueAtPath(mediaEntry, 'id')
  if (typeof id === 'string' && NANOGPT_LYRICS_READERS.has(id)) {
    return { audio: { use: 'source', maxClips: 1, maxBytes: NANOGPT_MAX_INPUT_BYTES, types: [...LYRICS_TYPES] } }
  }
  const listed = listedValues(speechRow(mediaEntry, 'supported_formats')).flatMap((name) => {
    const type = typeof name === 'string' ? clipMediaTypeOfExtension(name) : null
    return type?.startsWith('audio/') ? [type] : []
  })
  const sizes = [speechRow(mediaEntry, 'max_file_size_mb'), speechRow(mediaEntry, 'max_request_body_mb')].map(megabytes)
  const maxSeconds = numberValue(speechRow(mediaEntry, 'max_duration_seconds'))
  return cloneInputClipRules({
    audio: {
      use: 'source',
      maxClips: 1,
      maxBytes: Math.min(NANOGPT_TRANSCRIBE_MAX_BYTES, ...sizes.filter((size) => size !== undefined)),
      ...(maxSeconds !== undefined && maxSeconds > 0 && { maxSeconds }),
      types: listed.length > 0 ? [...new Set(listed)] : [...TRANSCRIBE_TYPES],
    },
  })
}

// One input file of a request, as its field takes it: a data URL, or a
// link that the provider downloads.
type FileValue = { data: string } | { link: string }

// Puts `files` into `body`, the n-th file in the n-th of `fields`
// (`InputField`), and the files that are left in the last field when it is
// a list. The checks of the request gave it no more files than the fields
// take.
function placeFiles(body: Record<string, unknown>, files: readonly FileValue[], fields: readonly InputField[]): void {
  let next = 0
  for (const field of fields) {
    if (next >= files.length) return
    if (field.list) {
      body[field.name] = files.slice(next).map((file) => ('data' in file ? file.data : file.link))
      return
    }
    const file = files[next++]
    if ('data' in file) body[field.dataName ?? field.name] = file.data
    else body[field.name] = file.link
  }
  if (next < files.length) throw new Error(`The request has ${files.length} input files of a kind, and the model has fields for ${next}.`)
}

// Throws when the data URLs of a request, `dataLength` characters in all,
// do not fit in the body that the API takes. `files` names them for the
// user: `images`, or `images and clips`.
function checkDataRoom(dataLength: number, files: string): void {
  const room = MAX_BODY_BYTES - BODY_ROOM_BYTES
  if (dataLength <= room) return
  throw new ExplainedError(`The ${files} of this request are ${byteSizeText(dataLength)} as data, and the provider takes at most ${byteSizeText(room)} of them in one request. Send fewer or smaller ${files}.`)
}

// The input fields of a request: its images and clips, each kind in its
// fields (`ClipInput.inputFields`, else the generic fields). Throws when
// the data URLs do not fit in the body that the API takes.
function inputFileFields(input: ClipInput): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const images = input.images.map((image): FileValue => ({ data: `data:${image.mediaType};base64,${image.data}` }))
  const clipFiles = (kind: 'audio' | 'video') => (input.clips ?? []).filter((clip) => clip.kind === kind).map((clip): FileValue => (
    'url' in clip ? { link: clip.url } : { data: `data:${clip.mediaType};base64,${bytesToBase64(clip.bytes)}` }
  ))
  const audio = clipFiles('audio')
  const video = clipFiles('video')
  checkDataRoom([...images, ...audio, ...video].reduce((sum, file) => sum + ('data' in file ? file.data.length : 0), 0), 'images and clips')
  placeFiles(body, images, input.inputFields?.images ?? GENERIC_FIELDS.images)
  placeFiles(body, audio, input.inputFields?.audio ?? GENERIC_FIELDS.audio)
  placeFiles(body, video, input.inputFields?.video ?? GENERIC_FIELDS.video)
  return body
}

// Dez has no request of NanoGPT for a kind that none of its lists gives
// (a voice change).
function noClipRequest(): never {
  throw new ExplainedError('This provider has no request of this kind that Dez can use. Choose another model.')
}

// The routes of the video requests and of the states of the jobs are
// under `/api` on the host of the API, beside the `/api/v1` of the base
// URL (`https://api.nano-gpt.com/api/v1`).
function nativeApiRoot(baseUrl: string): string {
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
// A speech job also fails in `error`, the failed state of its docs.
const SPEECH_FAILED_STATES: ReadonlySet<string> = new Set([...FAILED_STATES, 'error'])

const NOT_A_JOB = 'The answer to the clip request is neither a clip nor a job.'

// Whether the `cost` of an answer is in USD: its `paymentSource` is `USD`,
// or it names none. `XNO` is a payment from a Nano balance, which is no
// price in USD.
function costInUsd(data: unknown): boolean {
  const paymentSource = valueAtPath(data, 'paymentSource')
  return typeof paymentSource !== 'string' || paymentSource.toUpperCase() === 'USD'
}

// What a submit answer tells of its job, or a resume record of it: its id,
// and `cost`, the estimated or charged price, in the currency of
// `paymentSource` (`costInUsd`; `submitCost` is undefined for a price in
// another currency). `ticket`, the resume record, keeps only these.
function jobTicket(data: unknown): { runId: string, ticket: JsonObject, paidInUsd: boolean, submitCost: number | undefined } {
  const runId = submittedRunId(data)
  if (runId === undefined) throw new UnusableAnswerError(NOT_A_JOB)
  const cost = valueAtPath(data, 'cost')
  const paymentSource = valueAtPath(data, 'paymentSource')
  const paidInUsd = costInUsd(data)
  return {
    runId,
    ticket: { runId, ...(typeof cost === 'number' && { cost }), ...(typeof paymentSource === 'string' && { paymentSource }) },
    paidInUsd,
    submitCost: paidInUsd ? usageNumber(cost) : undefined,
  }
}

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
// `VIDEO_URL_PATHS`. A URL that is not usable is left out. NanoGPT's own
// content URL tells its end (`expires`, in Unix seconds, about a day after
// the answer): the end of the fetch links is the earliest one, and there
// is none when a URL does not tell its end.
function videoFiles(answer: unknown, baseUrl: string): Extract<ClipLocation, { fileUrls: unknown }> {
  const listed = statusField(answer, 'output.videoUrls')
  const urls = Array.isArray(listed) && listed.length > 0
    ? listed.map((value) => outputUrl(value, baseUrl))
    : [VIDEO_URL_PATHS.map((path) => outputUrl(statusField(answer, path), baseUrl)).find((url) => url !== undefined)]
  const [first, ...rest] = [...new Set(urls.filter((url): url is string => url !== undefined))]
  if (first === undefined) throw new UnusableAnswerError('The job is done, and its answer holds no video URL.')
  const ends = [first, ...rest].map((url) => Number(new URL(url).searchParams.get('expires') ?? Number.NaN) * 1000)
  const known = ends.every((end) => Number.isFinite(end) && end > 0)
  return { fileUrls: [first, ...rest], ...(known && { fetchExpires: Math.min(...ends) }) }
}

// The URLs of the clips of a done speech job: each one of `audioUrls` (a
// list that some models give, such as Omnivoice), else `audioUrl`. A URL
// that is not usable is left out. The URLs tell no end (fal.media and
// CloudFront links in the live answers of 2026-12-08), so Dez copies the
// clips.
function speechFiles(answer: unknown, baseUrl: string): Extract<ClipLocation, { fileUrls: unknown }> {
  const listed = valueAtPath(answer, 'audioUrls')
  const values: unknown[] = Array.isArray(listed) && listed.length > 0 ? listed : [valueAtPath(answer, 'audioUrl')]
  const [first, ...rest] = [...new Set(values.map((value) => outputUrl(value, baseUrl)).filter((url): url is string => url !== undefined))]
  if (first === undefined) throw new UnusableAnswerError('The job is done, and its answer holds no audio URL.')
  return { fileUrls: [first, ...rest] }
}

// The cost of a done speech or music job paid in USD: the cost that the
// done answer tells (ACE-Step v1.5 XL Turbo holds a most price at the
// submit, and its done answer tells the real one, with
// `billingReconciled`; checked live 2026-12-08), else the submit cost,
// less what NanoGPT gave back after the job
// (`billingReconciliationAmount`, when `billingReconciliationRefunded` is
// true). Mureka's speech charges the price of 60 s at the submit, and
// gives back the price of the time that the speech did not take (checked
// live 2026-12-08).
function speechCost(answer: unknown, paidInUsd: boolean, submitCost: number | undefined): number | undefined {
  if (!paidInUsd) return undefined
  const finalCost = usageNumber(valueAtPath(answer, 'cost'))
  if (finalCost !== undefined) return roundedPrice(finalCost)
  if (submitCost === undefined) return undefined
  const refunded = valueAtPath(answer, 'billingReconciliationRefunded') === true
  const refund = refunded ? usageNumber(valueAtPath(answer, 'billingReconciliationAmount')) ?? 0 : 0
  return roundedPrice(Math.max(0, submitCost - refund))
}

// The TTS status route of a job, with the ticket of its submit: the docs
// ask for its `cost`, `paymentSource`, and `isApiRequest`, so that
// NanoGPT can give the money back when the model's provider refuses the
// request after the charge.
function ttsStatusPoll(baseUrl: string, modelId: string, runId: string, ticket: JsonObject): MediaWireRequest {
  const query = new URLSearchParams({ runId, model: modelId })
  if (ticket.cost !== undefined) query.set('cost', String(ticket.cost))
  if (ticket.paymentSource !== undefined) query.set('paymentSource', String(ticket.paymentSource))
  query.set('isApiRequest', 'true')
  return { url: `${nativeApiRoot(baseUrl)}/tts/status?${query}` }
}

// The state of a job of the TTS route or of the transcription route:
// `running`, or `completed`. A failed job costs nothing only when its
// answer tells that NanoGPT gave the money back (`refundProcessed`, which
// failed Mureka jobs of the TTS route told); else Dez does not know its
// cost.
function speechJobState(answer: unknown): 'running' | 'completed' {
  const status = valueAtPath(answer, 'status')
  const state = typeof status === 'string' ? status.toLowerCase() : ''
  if (RUNNING_STATES.has(state)) return 'running'
  if (SPEECH_FAILED_STATES.has(state)) {
    throw new JobNotMadeError(jobStateText(status, failureReason(answer)), valueAtPath(answer, 'refundProcessed') === true ? { cost: 0 } : {})
  }
  if (state !== 'completed') throw new UnusableAnswerError(`The job is in a state that Dez does not know (${jobStateText(status)}).`)
  return 'completed'
}

// The job of a speech model whose answer is JSON, not the clip (checked
// live 2026-12-08: Elevenlabs-Turbo-V2.5 and Qwen-3-TTS-1.7B answer 200,
// Mureka and Omnivoice 202), and of every music model (each one that made
// a song answered 202). Dez asks for its state at the TTS status route.
function speechJob(baseUrl: string, modelId: string, data: unknown): ClipJob {
  const { runId, ticket, paidInUsd, submitCost } = jobTicket(data)
  return {
    id: runId,
    resume: ticket,
    poll: ttsStatusPoll(baseUrl, modelId, runId, ticket),
    state: (answer) => {
      if (speechJobState(answer) === 'running') return 'running'
      const cost = speechCost(answer, paidInUsd, submitCost)
      return { ...speechFiles(answer, baseUrl), ...(cost !== undefined && { cost }) }
    },
  }
}

// The job of a video. A done job can tell its final cost, which then
// counts over the submit cost. A job that failed costs nothing: NanoGPT
// gives the money back ("Refunds are automatically issued when the job
// returns a failure"). NanoGPT keeps a video for about a day, so Dez
// copies it.
function videoJob(baseUrl: string, data: unknown): ClipJob {
  const { runId, ticket, paidInUsd, submitCost } = jobTicket(data)
  return {
    id: runId,
    resume: ticket,
    poll: { url: `${nativeApiRoot(baseUrl)}/video/status?requestId=${encodeURIComponent(runId)}` },
    state: (answer) => {
      const status = statusField(answer, 'status')
      const state = typeof status === 'string' ? status.toLowerCase() : ''
      if (RUNNING_STATES.has(state)) return 'running'
      if (FAILED_STATES.has(state)) throw new JobNotMadeError(jobStateText(status, failureReason(answer)), { cost: 0 })
      if (state !== 'completed') throw new UnusableAnswerError(`The job is in a state that Dez does not know (${jobStateText(status)}).`)
      const finalCost = paidInUsd ? usageNumber(statusField(answer, 'cost')) ?? submitCost : undefined
      return { ...videoFiles(answer, baseUrl), ...(finalCost !== undefined && { cost: finalCost }) }
    },
  }
}

// The clip models: a video model reads the rows of its entry in the video
// list, and a speech or music model the facts of its entry in the audio
// list.
const clips: ClipFormat = {
  parameters: (kind, _entry, mediaEntry) => {
    if (isVideoKind(kind)) return videoParameters(mediaEntry)
    if (kind === 'tts') return speechParameters(mediaEntry)
    return kind === 'music' ? musicParameters(mediaEntry) : []
  },
  textRules: (kind, _entry, mediaEntry) => {
    if (isVideoKind(kind)) return videoTextRules(mediaEntry)
    if (kind === 'tts') return speechTextRules()
    return kind === 'music' ? musicTextRules(mediaEntry) : undefined
  },
  entryPrice: (kind, values, _entry, mediaEntry) => {
    if (isVideoKind(kind)) return nanogptVideoEntryPrice(values, mediaEntry)
    if (kind === 'tts') return nanogptSpeechEntryPrice(mediaEntry)
    return kind === 'music' ? nanogptMusicEntryPrice(values, mediaEntry) : undefined
  },
  // A video: the values of the rows of the model (a select value goes as
  // its text, as the rows list it), with the model, the prompt, and the
  // input files (`inputFileFields`). No `callback_url`: Dez asks for the
  // state. Speech: the speech route of the OpenAI form, for every speech
  // model (Mureka's too: it reads `input` there, checked live 2026-12-08).
  // It answers with the clip, or with a job (`speechJob`). Music: the same
  // route, which needs a text in `input`, with the prompt also in the
  // field that the model reads it from (`NANOGPT_MUSIC_FACTS`), the lyrics
  // in `lyrics`, and the song of an extend in its field.
  request: (kind, baseUrl, modelId, input) => {
    const speechUrl = `${trimTrailingSlashes(baseUrl)}/audio/speech`
    if (kind === 'tts') return { url: speechUrl, body: { ...input.values, model: modelId, input: input.prompt } }
    if (kind === 'music') {
      const promptField = ownEntry(NANOGPT_MUSIC_FACTS, modelId)?.promptField
      return {
        url: speechUrl,
        body: {
          ...input.values,
          model: modelId,
          input: input.prompt,
          ...(promptField !== undefined && { [promptField]: input.prompt }),
          ...(input.lyrics !== undefined && { lyrics: input.lyrics }),
          ...inputFileFields(input),
        },
      }
    }
    if (!isVideoKind(kind)) noClipRequest()
    return {
      url: `${nativeApiRoot(baseUrl)}/generate-video`,
      body: { ...input.values, model: modelId, ...(input.prompt.trim() !== '' && { prompt: input.prompt }), ...inputFileFields(input) },
    }
  },
  job: (kind, baseUrl, modelId, data) => {
    if (kind === 'tts' || kind === 'music') return speechJob(baseUrl, modelId, data)
    if (!isVideoKind(kind)) throw new UnusableAnswerError(NOT_A_JOB)
    return videoJob(baseUrl, data)
  },
}

// A list of an answer of the transcription route: in `metadata`
// (Whisper-Large-V3, Elevenlabs-STT), else at the top, as the docs tell
// it.
function transcribeList(answer: unknown, name: string): unknown {
  return valueAtPath(answer, `metadata.${name}`) ?? valueAtPath(answer, name)
}

// The times of an answer of the transcription route, in the form that
// `transcriptTimes` reads. A word is an entry whose `type` is `word`, or
// that has no type (Elevenlabs-STT also lists the spaces, as `spacing`),
// with its text in `text` or `word`, as the model wrote it
// (Whisper-Large-V3 puts a space in front of each word). Elevenlabs-STT
// gives its words with no request for them.
function transcribeTimes(answer: unknown): TranscriptTimes | undefined {
  const listed = transcribeList(answer, 'words')
  const words = (Array.isArray(listed) ? listed : []).flatMap((entry) => {
    if (!isRecord(entry) || (entry.type !== undefined && entry.type !== 'word')) return []
    return [{ word: entry.text ?? entry.word, start: entry.start, end: entry.end }]
  })
  const times = { duration: valueAtPath(answer, 'metadata.duration'), words, segments: transcribeList(answer, 'segments') }
  return transcriptTimes(times, { words: 'words', segments: 'segments' })
}

// The price in USD that an answer of the transcription route tells
// (`metadata.cost`, in `metadata.currency`); none in another currency.
function transcribeCost(answer: unknown): number | undefined {
  const currency = valueAtPath(answer, 'metadata.currency')
  if (currency !== undefined && (typeof currency !== 'string' || currency.toUpperCase() !== 'USD')) return undefined
  const cost = usageNumber(valueAtPath(answer, 'metadata.cost'))
  return cost === undefined ? undefined : roundedPrice(cost)
}

// The text of an answer of the transcription route (`transcription`, with
// the space that some models put in front of it cut), with its times and
// its price.
function transcribeResult(answer: unknown): TextResult {
  const text = valueAtPath(answer, 'transcription')
  if (typeof text !== 'string') throw new UnusableAnswerError('The answer holds no text.')
  const times = transcribeTimes(answer)
  const cost = transcribeCost(answer)
  return { text: text.trim(), ...(times && { times }), ...(cost !== undefined && { cost }) }
}

// A list of the lyrics, or an empty one.
function lyricsList(value: unknown, key: string): unknown[] {
  const list = valueAtPath(value, key)
  return Array.isArray(list) ? list : []
}

// An entry of the lyrics with a text and its times, in seconds (the
// lyrics tell ms), in the form that `transcriptTimes` reads.
function lyricsTimed(entry: unknown, key: 'word' | 'text'): Record<string, unknown> {
  const seconds = (value: unknown) => (typeof value === 'number' ? value / 1000 : undefined)
  return { [key]: valueAtPath(entry, 'text'), start: seconds(valueAtPath(entry, 'start')), end: seconds(valueAtPath(entry, 'end')) }
}

// The value of a JSON text of an answer; undefined for no text, or for a
// text that is no JSON.
function outputJson(output: unknown): unknown {
  if (typeof output !== 'string') return undefined
  try {
    return JSON.parse(output)
  } catch {
    return undefined
  }
}

// The lyrics of a done job of a model that writes down the lyrics of a
// song. Its `output` is a JSON text: `{ duration, lyrics_sections: [{
// lines: [{ text, start, end, words: [{ text, start, end }] }] }] }`, with
// all times in ms. The text has one line for each line of the lyrics, and
// a blank line between two sections. A live job of a cut clip gave no
// `lyrics_sections` (checked 2026-12-07): an empty text. The lines are the
// segments of the times.
function heardLyricsResult(answer: unknown): TextResult {
  const lyrics = outputJson(valueAtPath(answer, 'output'))
  if (!isRecord(lyrics)) throw new UnusableAnswerError('The job is done, and its answer holds no lyrics.')
  const sections = lyricsList(lyrics, 'lyrics_sections').map((section) => lyricsList(section, 'lines'))
  const text = sections
    .map((lines) => lines.flatMap((line) => nonEmptyText(valueAtPath(line, 'text')) ?? []).join('\n'))
    .filter((section) => section !== '')
    .join('\n\n')
  const lines = sections.flat()
  const times = transcriptTimes({
    duration: typeof lyrics.duration === 'number' ? lyrics.duration / 1000 : undefined,
    words: lines.flatMap((line) => lyricsList(line, 'words')).map((word) => lyricsTimed(word, 'word')),
    segments: lines.map((line) => lyricsTimed(line, 'text')),
  }, { words: 'words', segments: 'segments' })
  return { text, ...(times && { times }) }
}

// The text of a done job of a model that writes lyrics (the request kind
// `lyrics`). Its `output` (else the first entry of `outputs`) is a JSON
// text: `{ lyrics }`, or `{ title, lyrics }` (checked live 2026-12-07).
// The text is the title, a blank line, then the lyrics.
function writtenLyricsResult(answer: unknown): TextResult {
  const outputs = valueAtPath(answer, 'outputs')
  const written = outputJson(valueAtPath(answer, 'output') ?? (Array.isArray(outputs) ? outputs[0] : undefined))
  const lyrics = nonEmptyText(valueAtPath(written, 'lyrics'))
  if (lyrics === undefined) throw new UnusableAnswerError('The job is done, and its answer holds no lyrics.')
  const title = nonEmptyText(valueAtPath(written, 'title'))
  return { text: title === undefined ? lyrics : `${title}\n\n${lyrics}` }
}

// The job of a transcription: of the transcription route for some models
// (Elevenlabs-STT answered 202, checked live 2026-12-08), whose state Dez
// asks for with a POST of the ticket of the submit to its status route;
// and of a model of lyrics on the TTS route (`ttsStatusPoll`), which
// answers with a job each time. The cost of a job paid in USD is the one
// that the done answer tells, else that of the submit (`speechCost`).
// Undefined for an answer that names no job: it holds the text.
function textJob(kind: TextKind, baseUrl: string, modelId: string, data: unknown): TextJob | undefined {
  if (submittedRunId(data) === undefined) return undefined
  const { runId, ticket, paidInUsd, submitCost } = jobTicket(data)
  const heard = NANOGPT_LYRICS_READERS.has(modelId)
  const result = kind === 'lyrics' ? writtenLyricsResult : heard ? heardLyricsResult : transcribeResult
  return {
    id: runId,
    resume: ticket,
    poll: kind === 'lyrics' || heard
      ? ttsStatusPoll(baseUrl, modelId, runId, ticket)
      : { url: `${nativeApiRoot(baseUrl)}/transcribe/status`, body: { ...ticket, isApiRequest: true } },
    state: (answer) => {
      if (speechJobState(answer) === 'running') return 'running'
      const { cost: answerCost, ...text } = result(answer)
      const cost = paidInUsd ? answerCost ?? speechCost(answer, paidInUsd, submitCost) : undefined
      return { ...text, ...(cost !== undefined && { cost }) }
    },
  }
}

// The transcription and lyrics models. A model of the transcription route
// gets a form: `model`, the language when the request has one, and the
// clip in `audio` (named `clip.<ext>`). With `wordTimes`, a model of
// `NANOGPT_TIMED_TRANSCRIPTION` also gets `verbose_json` and its one kind
// of times. A model that writes down lyrics gets a JSON body on the TTS
// route, with the clip as a data URL in `audio`. A model that writes
// lyrics gets a JSON body on the same route, with the text of the message
// in its field (`NANOGPT_LYRICS_TEXT_FIELDS`, else `prompt`); it has no
// parameters (its entry lists none).
const texts: TextFormat = {
  parameters: (kind, _entry, mediaEntry) => (kind === 'lyrics' ? [] : transcriptionParameters(mediaEntry)),
  entryPrice: (kind, _values, _entry, mediaEntry) => (kind === 'lyrics' ? nanogptLyricsEntryPrice(mediaEntry) : nanogptTranscriptionEntryPrice(mediaEntry)),
  request: (kind, baseUrl, modelId, { prompt, clips = [], values, wordTimes }) => {
    if (kind === 'lyrics') {
      const field = ownEntry(NANOGPT_LYRICS_TEXT_FIELDS, modelId) ?? 'prompt'
      return { url: `${nativeApiRoot(baseUrl)}/tts`, body: { model: modelId, [field]: prompt } }
    }
    const clip = sourceClip(clips)
    if (NANOGPT_LYRICS_READERS.has(modelId)) return { url: `${nativeApiRoot(baseUrl)}/tts`, body: { model: modelId, audio: clipUrl(clip) } }
    const times = wordTimes ? ownEntry(NANOGPT_TIMED_TRANSCRIPTION, modelId) : undefined
    return {
      url: `${nativeApiRoot(baseUrl)}/transcribe`,
      form: [
        { name: 'model', value: modelId },
        ...(values.language !== undefined ? [{ name: 'language', value: String(values.language) }] : []),
        ...(times ? [{ name: 'response_format', value: 'verbose_json' }, { name: 'timestamp_granularities[]', value: times }] : []),
        clipFormFile('audio', clip),
      ],
    }
  },
  job: (kind, baseUrl, modelId, data) => textJob(kind, baseUrl, modelId, data),
  parseResponse: (kind, data) => (kind === 'lyrics' ? writtenLyricsResult(data) : transcribeResult(data)),
}

// The values of `resolutions` that are no size: the modes of an upscaler
// (by a factor, or at the size of the source image), in which the request
// sends no size.
const SIZE_MODES: ReadonlySet<unknown> = new Set(['scale', 'source'])

// The option lists of an image entry (`supported_parameters`) that give a
// row, each one with its label. `size` and `output_format` have rules of
// their own (`imageParameters`). The other fields of the list give no row:
// a seed, the helpers of a prompt (`negative_prompt`, `guidance_scale`,
// `num_inference_steps`, `system_prompt`, `optional_prompt`,
// `enable_prompt_expansion`), fields of inputs or extras that Dez does not
// send (`loras`, `markup`, `gif`, `enable_web_search`), and the facts of an
// upscale (`upscale_factor`, `image_size`, `output_compression`, the other
// Topaz fields).
const IMAGE_OPTION_ROWS: readonly (readonly [name: string, label: string])[] = [
  ['aspect_ratio', 'Aspect ratio'],
  ['quality', 'Quality'],
  ['rendering_speed', 'Rendering speed'],
  ['background', 'Background'],
  ['complexity', 'Complexity'],
  ['thinking_level', 'Thinking'],
  ['topaz_model', 'Algorithm'],
]

// The values and the default of one option list of an image entry: a
// list, or `{ values, default }`.
function imageOptions(mediaEntry: unknown, name: string): { options: OptionValue[], defaultValue?: unknown } {
  const list = valueAtPath(mediaEntry, `supported_parameters.${name}`)
  return isRecord(list) ? { options: listedValues(list.values), defaultValue: list.default } : { options: listedValues(list) }
}

// The size of the image (`size`), from `resolutions`: a row only for a
// choice (two sizes or more), as a model with one size makes it with no
// value. Its default is `auto` when the list has it, else the first size,
// so that each request has a size that `per_image` prices
// (nanogptPrices.ts). A list with a mode of the upscaler (`SIZE_MODES`)
// has no default, so that the request stays in that mode.
function sizeParameter(mediaEntry: unknown): ModelParameter[] {
  const listed = listedValues(valueAtPath(mediaEntry, 'supported_parameters.resolutions'))
  const sizes = listed.filter((size) => !SIZE_MODES.has(size))
  if (sizes.length < 2) return []
  const defaultSize = sizes.length < listed.length ? undefined : sizes.includes('auto') ? 'auto' : sizes[0]
  return optionsParameter('size', 'Size', sizes, defaultSize)
}

// The parameters of an image model (`ImageFormat.parameters`). No default
// for a list that tells none: the model's own default applies. The one
// exception: `output_format` holds only the types that Dez stores, and a
// model whose list also holds another type gets the first stored type, so
// that it never makes the other one.
function imageParameters(mediaEntry: unknown): ModelParameter[] {
  const formats = imageOptions(mediaEntry, 'output_format').options
  const storedFormats = formats.filter(isStoredImageFormat)
  return [
    ...sizeParameter(mediaEntry),
    ...IMAGE_OPTION_ROWS.flatMap(([name, label]) => {
      const { options, defaultValue } = imageOptions(mediaEntry, name)
      return optionsParameter(name, label, options, defaultValue)
    }),
    ...optionsParameter('output_format', 'Format', storedFormats, storedFormats.length < formats.length ? storedFormats[0] : undefined),
  ]
}

// The price that an answer tells in USD (`costInUsd`).
function answerCost(data: unknown): AnswerCost {
  const cost = costInUsd(data) ? usageNumber(valueAtPath(data, 'cost')) : undefined
  return cost === undefined ? {} : { cost: roundedPrice(cost) }
}

// The image requests go to the image route of the OpenAI form, beside the
// `/api` of the base URL (`https://api.nano-gpt.com/v1/images/generations`;
// the route of the newer image API, `/api/v1/images`, takes other fields).
// The body has the prompt (none for an `upscale` model: a live check of
// 2026-12-08 ran a model with no prompt), the values of the parameters,
// and the input images as data URLs: one in `imageDataUrl`, more in
// `imageDataUrls`. Dez sends no `response_format`: the default answer
// holds each image as base64 text (`b64_json`).
const images: ImageAnswerFormat = {
  parameters: (_kind, _entry, mediaEntry) => imageParameters(mediaEntry),
  // A model whose list holds only types that Dez does not store: its
  // answer would be a file that Dez cannot keep, at the full price. On
  // 2026-12-08 no model did.
  unstoredOutput: (_kind, _entry, mediaEntry) => {
    const formats = imageOptions(mediaEntry, 'output_format').options
    if (formats.length === 0 || formats.some(isStoredImageFormat)) return undefined
    return new Intl.ListFormat('en', { type: 'disjunction' }).format(formats.map((format) => String(format).toUpperCase()))
  },
  request: (kind, baseUrl, modelId, { prompt, images: inputImages, values }) => {
    const dataUrls = inputImages.map((image) => `data:${image.mediaType};base64,${image.data}`)
    checkDataRoom(dataUrls.reduce((sum, url) => sum + url.length, 0), 'images')
    return {
      url: `${nativeApiRoot(baseUrl).replace(/\/api$/, '')}/v1/images/generations`,
      body: {
        ...values,
        model: modelId,
        ...(sendsPrompt(kind) && { prompt }),
        ...(dataUrls.length === 1 && { imageDataUrl: dataUrls[0] }),
        ...(dataUrls.length > 1 && { imageDataUrls: dataUrls }),
      },
    }
  },
  // The answer is JSON `{ data: [{ b64_json }], cost, paymentSource }`, one
  // entry for each image (a request asks for one), with the price that
  // NanoGPT charged (checked live 2026-12-08).
  parseResponse: (_kind, _head, body) => {
    const data = jsonBody(body)
    const made = isRecord(data) && Array.isArray(data.data) ? data.data : []
    if (made.length === 0) throw new UnusableAnswerError('The answer holds no image.')
    return { media: made.map((image) => generatedBase64Image(isRecord(image) ? image.b64_json : undefined)), ...answerCost(data) }
  },
  quote: {
    usd: (_kind, values, { mediaEntry }) => nanogptImagePrice(values, mediaEntry),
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
  imageRules,
  clipRules,
  listPrice: (kind, values, _entry, mediaEntry) => {
    if (kind === 'lyrics') return nanogptLyricsListPrice(mediaEntry)
    if (kind === 'transcription') return nanogptTranscriptionListPrice(mediaEntry)
    if (!isClipKind(kind)) return nanogptImageListPrice(values, mediaEntry)
    if (isVideoKind(kind)) return nanogptVideoListPrice(values, mediaEntry)
    if (kind === 'tts') return nanogptSpeechListPrice(mediaEntry)
    return kind === 'music' ? nanogptMusicListPrice(mediaEntry) : undefined
  },
  images,
  clips,
  texts,
}
