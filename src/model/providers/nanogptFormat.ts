import type { ModelOutput } from '../modelOutputs'
import { trimTrailingSlashes } from './config'
import type { MediaFormat, MediaListModel } from './mediaFormats'
import { isRecord, modelData, modelReleased, ownEntry, valueAtPath } from './modelParsing'
import { NANOGPT_AUDIO_KINDS } from './nanogptModels'
import { CLIP_KINDS, isClipKind, isTextKind, type MediaKind } from './types'

// The media format of NanoGPT (`mediaApi.format: 'nanogpt'`). NanoGPT's
// model list holds only its text models (every entry tells the output
// `text`), and its video, audio, and image models are only in the three
// lists of its media API, so they come from those (`listModels`). The
// format has no request of them yet, so a request to one fails with the
// text of a provider that has no such API (`Provider.clipFormat`).
// https://docs.nano-gpt.com/api-reference/endpoint/video-models.md
// https://docs.nano-gpt.com/api-reference/endpoint/audio-models.md
// https://docs.nano-gpt.com/api-reference/endpoint/image-api-models.md

type Entry = Record<string, unknown>

// The names of the request fields of a video model that take a video and
// an image (each one with its aliases, as the list tells them).
const VIDEO_FIELDS: ReadonlySet<string> = new Set(['videoUrl', 'video', 'video_url', 'videoDataUrl'])
const IMAGE_FIELDS: ReadonlySet<string> = new Set(['imageUrl', 'image', 'image_url', 'imageDataUrl'])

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
}
