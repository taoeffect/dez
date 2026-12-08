import { byteSizeText } from '../../utils/byteSize'
import { canonicalMediaType } from '../chat/mediaFiles'
import type { MediaTagData, MediaTagKind } from '../chat/mediaTags'
import { requestHas, type RequestReader } from './requestReader'
import type { MediaKind } from './types'

// The input clips of a media request: the audio and video clips that the
// newest user message holds or names with an @id mention
// (`mediaRequestInput`).
// What a model takes is data on the model (`ModelInfo.clips`), which a
// media format reads from the provider's model data
// (`MediaFormat.clipRules` in mediaFormats.ts). Also the checks of a
// request's clips: the ones that need only the tags (the submit, and
// `generateMedia` for a caller that did not check), and the ones that need
// the bytes (`generateMedia`, which reads them).

/** How a model uses the clips of one kind:
 *  - `reference`: a reference for the video (a look, a motion, a voice, a
 *    sound), which the prompt can name.
 *  - `background`: the sound of the video, as it is.
 *  - `voice`: the voice of one reference of the request, by order: the
 *    n-th audio clip is the voice of the n-th reference, with the images
 *    first and then the videos (Venice's Wan 2.7).
 *  - `source`: the clip that the model changes or writes down (a video to
 *    edit, speech to say in another voice, speech to write down); the
 *    kinds of `NEEDS_INPUT_CLIP`. */
export const CLIP_USES = ['reference', 'background', 'voice', 'source'] as const

export type ClipUse = typeof CLIP_USES[number]

/** One request field of the input images or clips of a kind (`fields` of
 *  `InputImageRules` and `ClipKindRules`), for an API that names a field
 *  for each input: the n-th file of the kind goes in the n-th field. A
 *  `list` field takes all the files that are left, as a JSON array; only
 *  the last field can be one. A file that goes as data (a data URL) goes
 *  in `dataName` when the API has a field of its own for data, else in
 *  `name`; one that goes by a link goes in `name`. `frame`: the field of
 *  an image is the first or the last frame of the video (the use text of
 *  `model_info` reads it). */
export interface InputField {
  name: string
  dataName?: string
  list?: true
  frame?: 'first' | 'last'
}

/** What a model takes of the clips of one kind. */
export interface ClipKindRules {
  use: ClipUse
  /** The most clips of the kind in one request. Missing: no known limit
   *  (a `voice` model takes one for each reference). */
  maxClips?: number
  /** The least clips of the kind in one request, 1 or more, for a model
   *  that makes nothing without them (a lip-sync model needs its speech).
   *  Missing: none, but for the kinds that need a clip
   *  (`minInputClips`). */
  minClips?: number
  /** The least and the most seconds of one clip, and the most seconds of
   *  all clips of the kind in one request together. Missing: no known
   *  limit. */
  minSeconds?: number
  maxSeconds?: number
  maxTotalSeconds?: number
  /** The most bytes of one clip that goes as data. Missing: no known
   *  limit. A larger clip goes by its link with `takesLinks`. */
  maxBytes?: number
  /** The media types that the model takes (`canonicalMediaType` form).
   *  Missing: any. When the list holds `audio/wav`, an audio clip of
   *  another type, and every audio clip that goes in a public upload,
   *  goes as a WAV copy (`wavCopyReason`). Never empty. */
  types?: string[]
  /** The name that the model's prompt gives the n-th clip of the kind,
   *  with `{n}` for the number: `@Audio{n}`, `<Video {n}>`. Missing: the
   *  prompt keeps the @id. */
  promptName?: string
  /** The model takes a clip of the kind only by a web (`https`) address,
   *  which the provider downloads: the provider is known to refuse data
   *  URLs. Such a clip goes by its link (`clipLink`: the `url` of its tag,
   *  else its fetch link), which only a clip that a provider made can
   *  have; a clip that is only a file, or whose links ended, does not go
   *  (`clipTagProblem`). */
  urlOnly?: true
  /** The model takes a clip of the kind as data, and also by a public
   *  `https` link, which the provider downloads: a clip larger than
   *  `maxBytes` goes by its link (`clipLink`), while it works. */
  takesLinks?: true
  /** The request fields of the clips of the kind (`InputField`). Missing:
   *  the format knows its fields. */
  fields?: InputField[]
}

/** What a model takes as input clips. A kind with no rules is not taken. */
export interface InputClipRules {
  audio?: ClipKindRules
  video?: ClipKindRules
  /** Audio clips go only together with a reference image or video. */
  audioNeedsVisual?: true
}

/** The fields of a media tag that a request needs of a clip: its kind and
 *  id for the checks and the prompt, its type, its sources for the read
 *  (`dez.controller/media/readClip`), and its links. No path goes to a
 *  provider; a link goes only in the media request that sends the clip by
 *  it (`clipLink`). */
export type ClipAttachment = Pick<MediaTagData, 'kind' | 'id' | 'type' | 'src' | 'url' | 'expires' | 'fetchUrl' | 'fetchExpires'>

// The least time that a link must have left to go to a provider. A
// provider can download an input late: NanoGPT keeps a video job in its
// queue for minutes before it reads the inputs, and a link that ends in
// that time makes the job fail.
export const LINK_SAFETY_MS = 60 * 60 * 1000

/** The web address by which the clip `clip` can go to a provider at the
 *  time `now`: its `url` until its `expires`, else its `fetchUrl` until its
 *  `fetchExpires`, each only an `https:` link with at least
 *  `LINK_SAFETY_MS` left. A `url` with no `expires` works: its provider
 *  tells when it ends. Null when it has none that works. */
export function clipLink(clip: Pick<ClipAttachment, 'url' | 'expires' | 'fetchUrl' | 'fetchExpires'>, now: number): string | null {
  const works = (link: string | null, expires: string | null, endNeeded: boolean): link is string =>
    link !== null && /^https:\/\//i.test(link) && (expires === null ? !endNeeded : Date.parse(expires) - LINK_SAFETY_MS > now)
  if (works(clip.url, clip.expires, false)) return clip.url
  if (works(clip.fetchUrl, clip.fetchExpires, true)) return clip.fetchUrl
  return null
}

/** The link by which a clip with the rules `kindRules` goes in place of
 *  its file of `byteLength` bytes, at the time `now`: a file larger than
 *  `maxBytes` of a kind that `takesLinks` goes by the clip's link while it
 *  works (`clipLink`). Null when the file goes as data. Dez's WAV copy of
 *  a clip (`isWavCopy`) has no link. */
export function largeClipLink(kindRules: ClipKindRules, clip: ClipAttachment, byteLength: number, isWavCopy: boolean, now: number): string | null {
  const tooLarge = !isWavCopy && kindRules.maxBytes !== undefined && byteLength > kindRules.maxBytes
  return tooLarge && kindRules.takesLinks ? clipLink(clip, now) : null
}

const WAV_TYPE = 'audio/wav'

/** Whether a clip of `type` goes as a WAV copy for its type: an audio clip
 *  of a type that the model does not take, when it takes WAV. */
export function needsWavCopy(kind: MediaTagKind, rules: ClipKindRules, type: string): boolean {
  return kind === 'audio' && rules.types !== undefined && !rules.types.includes(canonicalMediaType(type)) && rules.types.includes(WAV_TYPE)
}

/** Why a clip goes as Dez's WAV copy, not as its own file:
 *  - `type`: the model does not take its type (`needsWavCopy`);
 *  - `upload`: it goes in an upload of the provider
 *    (`MediaFormat.inputUpload`), at a web address that anyone who has it
 *    can open (APIMart's: for 3 days). The copy holds no metadata of the
 *    clip's file (a title, a place, the name of a program), which can
 *    name private things, as the copies of chatClips.ts. */
export type WavCopyReason = 'type' | 'upload'

/** Why a clip of `type` goes as a WAV copy, in a request where it goes in
 *  an upload when `uploaded`; null when it goes as it is. A copy goes only
 *  to a model that takes WAV: to another, an uploaded clip goes as it
 *  is. */
export function wavCopyReason(kind: MediaTagKind, rules: ClipKindRules, type: string, uploaded: boolean): WavCopyReason | null {
  if (needsWavCopy(kind, rules, type)) return 'type'
  return uploaded && kind === 'audio' && rules.types?.includes(WAV_TYPE) ? 'upload' : null
}

/** The sentence that tells why Dez sends the audio clip `clip` to the
 *  model `modelName` as a WAV copy, for `reason`. */
export function wavCopyText(modelName: string, clip: ClipAttachment, reason: WavCopyReason): string {
  return reason === 'type'
    ? `Dez sends the audio clip @${clip.id} as a WAV copy, because ${modelName} takes no audio clip of the type ${canonicalMediaType(clip.type)}.`
    : `Dez sends the audio clip @${clip.id} as a WAV copy, with no metadata of its file, because the clip goes to a public web address.`
}

/** Whether `rules` limit the length of a clip or of all clips of the
 *  kind, so the request needs the length of each clip of the kind. */
export function hasLengthRules(rules: ClipKindRules): boolean {
  return rules.minSeconds !== undefined || rules.maxSeconds !== undefined || rules.maxTotalSeconds !== undefined
}

/** The most clips of `kind` that a request to a model with `rules` takes:
 *  0 for a kind with no rules, Infinity with no known limit. */
export function maxInputClips(rules: InputClipRules | undefined, kind: MediaTagKind): number {
  const kindRules = rules?.[kind]
  if (!kindRules) return 0
  return kindRules.maxClips ?? Infinity
}

/** `1 audio clip`, `2 video clips`. */
export function clipsText(count: number, kind: MediaTagKind): string {
  return `${count} ${kind} ${count === 1 ? 'clip' : 'clips'}`
}

// The media kinds that make nothing without a clip of the message, each
// with the kind of that clip and what a model of the kind does, as the
// end of a sentence for the user.
const NEEDS_INPUT_CLIP: Readonly<Partial<Record<MediaKind, { kind: MediaTagKind, does: string }>>> = {
  videoToVideo: { kind: 'video', does: 'makes a new video from a video clip' },
  voiceChange: { kind: 'audio', does: 'says the speech of an audio clip in another voice' },
  transcription: { kind: 'audio', does: 'writes down the speech of an audio clip' },
}

/** The fewest clips of `clipKind` of a request of `kind` to a model with
 *  `rules`: 1 for the clip that a kind needs (`NEEDS_INPUT_CLIP`), else
 *  what the rules tell, else 0. */
export function minInputClips(kind: MediaKind, rules: InputClipRules | undefined, clipKind: MediaTagKind): number {
  return Math.max(NEEDS_INPUT_CLIP[kind]?.kind === clipKind ? 1 : 0, rules?.[clipKind]?.minClips ?? 0)
}

/** Why a request of `kind` with the clips `clips` does not go to the
 *  model `modelName` with the clip rules `rules`, as a sentence for
 *  `reader` (the user, or the model that called `model_invoke`); null when
 *  it can go. A model that changes or writes down a clip needs one clip of
 *  its kind (`NEEDS_INPUT_CLIP`), and a model whose rules tell so needs
 *  that many (`minClips`). The video comes first, as it is the main input
 *  of a model that needs both. The check costs nothing, and the submit
 *  makes it before the reply starts. */
export function missingClipProblem(modelName: string, kind: MediaKind, rules: InputClipRules | undefined, clips: readonly Pick<ClipAttachment, 'kind'>[], reader: RequestReader = 'user'): string | null {
  for (const clipKind of ['video', 'audio'] as const) {
    const least = minInputClips(kind, rules, clipKind)
    const count = clips.filter((clip) => clip.kind === clipKind).length
    if (count >= least) continue
    if (least > 1) {
      const fix = reader === 'user' ? `Paste or drop more ${clipKind} clips into the message, or name them with @id.` : `Name more ${clipKind} clips with @id in \`prompt\`.`
      return `${modelName} needs at least ${clipsText(least, clipKind)}, and ${requestHas(reader)} ${count}. ${fix}`
    }
    const needed = NEEDS_INPUT_CLIP[kind]
    const clip = clipKind === 'audio' ? 'an audio clip' : 'a video clip'
    const does = needed?.kind === clipKind ? needed.does : `needs ${clip}`
    const fix = reader === 'user' ? `Paste or drop ${clip} into the message, or name one with @id.` : `Name ${clip} with @id in \`prompt\`.`
    return `${modelName} ${does}, and ${requestHas(reader)} no ${clipKind} clip. ${fix}`
  }
  return null
}

// A copy that shares no object with `rules`.
function cloneKindRules(rules: ClipKindRules): ClipKindRules {
  return {
    ...rules,
    ...(rules.types && { types: [...rules.types] }),
    ...(rules.fields && { fields: rules.fields.map((field) => ({ ...field })) }),
  }
}

/** A copy that shares no object with `rules`. */
export function cloneInputClipRules(rules: InputClipRules): InputClipRules {
  return {
    ...rules,
    ...(rules.audio && { audio: cloneKindRules(rules.audio) }),
    ...(rules.video && { video: cloneKindRules(rules.video) }),
  }
}

// The length of an audio clip comes from the decode of the webview, which
// resamples it and can lose or add a few samples: a 2 s WAV decodes as
// 1.9999 s. So a clip within this much of a limit passes, and the length
// of a clip that breaks a limit moves this much toward the limit before
// its text rounds it: a 1 s clip reads as "1 second", not "0.9 seconds".
const LENGTH_TOLERANCE_SECONDS = 0.01

// A length to 0.1 s. A length that breaks a limit is rounded away from the
// limit (`Math.ceil` above a most, `Math.floor` below a least), so that a
// clip of 10.04 s never reads as "10 seconds long" next to a most of 10.
function secondsText(seconds: number, round: (value: number) => number = Math.round): string {
  const rounded = round(seconds * 10) / 10
  return `${rounded} ${rounded === 1 ? 'second' : 'seconds'}`
}

// What makes a clip that breaks a rule of its kind fit: a cut (it is too
// long), another file type, or a smaller file. Null: no Dez tool helps.
type ClipFix = 'cut' | 'convert' | 'shrink' | null

const CLIP_FIX_ACTS: Readonly<Record<NonNullable<ClipFix>, string>> = {
  cut: 'cut it',
  convert: 'convert it',
  shrink: 'make its file smaller (a cut, a smaller picture, or a lower bit rate)',
}

// What to do about a clip that breaks a rule of its kind. Dez changes no
// clip of a request by itself (but for the WAV copy, `wavCopyReason`). A
// Dez tool can make a new clip that fits: `audio clip` cuts an audio clip,
// and the ffmpeg of the `video` tool cuts and converts audio and video
// clips. A model that reads the text can call the tool itself, and the
// user asks the chat model. `USAGE_TEXTS.clipTools` (tools/modelUsage.ts)
// names the same tools: keep the two the same.
function fixText(kind: MediaTagKind, fix: ClipFix, reader: RequestReader): string {
  if (fix === null) return `Use another ${kind} clip, or choose another model.`
  const tool = kind === 'audio' && fix === 'cut' ? 'the audio tool (`audio clip`)' : 'the video tool (`video ffmpeg`)'
  const act = CLIP_FIX_ACTS[fix]
  return reader === 'user'
    ? `Ask the chat model to ${act} with ${tool}, then name the new clip.`
    : `${act.charAt(0).toUpperCase()}${act.slice(1)} with ${tool}, then name the new clip in \`prompt\`.`
}

/** Why the clips `clips` (the clips of a request, `mediaRequestInput`)
 *  do not go to the model `modelName` with the clip rules `rules` in a
 *  request with `imageCount` input images, as a sentence for `reader`;
 *  null when they can go, as far as the tags tell at the time `now`. The
 *  submit gives only the clips that the model takes (`mediaRequestInput`
 *  cuts the others), so the kind and count checks are for a caller that
 *  did not cut them: a caller of `generateMedia`, and `model_invoke`,
 *  which refuses a prompt that names too many. The check costs nothing. */
export function clipTagProblem(
  modelName: string,
  rules: InputClipRules | undefined,
  clips: readonly ClipAttachment[],
  imageCount: number,
  now = Date.now(),
  reader: RequestReader = 'user',
): string | null {
  const counts = { audio: 0, video: 0 }
  for (const clip of clips) counts[clip.kind]++
  for (const kind of ['audio', 'video'] as const) {
    const max = maxInputClips(rules, kind)
    if (counts[kind] <= max) continue
    if (max > 0) return `${modelName} takes only ${clipsText(max, kind)}, and ${requestHas(reader)} ${counts[kind]}. Use fewer ${kind} clips.`
    const fix = reader === 'user'
      ? `Remove the ${kind} clips and their @id mentions from the message.`
      : 'Remove their @id mentions from `prompt`, or choose another model.'
    return `${modelName} takes no ${kind} clip, and ${requestHas(reader)} ${clipsText(counts[kind], kind)}. ${fix}`
  }
  for (const clip of clips) {
    const kindRules = rules?.[clip.kind]
    const types = kindRules?.types
    if (!kindRules || !types || types.includes(canonicalMediaType(clip.type)) || needsWavCopy(clip.kind, kindRules, clip.type)) continue
    const typeList = new Intl.ListFormat('en', { type: 'disjunction' }).format(types)
    // A converted clip is only a file, which a kind that goes only by its
    // web address does not take.
    return `${modelName} takes only ${clip.kind} clips of the type ${typeList}, and @${clip.id} is ${canonicalMediaType(clip.type)}. ${fixText(clip.kind, kindRules.urlOnly ? null : 'convert', reader)}`
  }
  for (const clip of clips) {
    if (!rules?.[clip.kind]?.urlOnly || clipLink(clip, now) !== null) continue
    const lead = `${modelName} takes ${clip.kind} clips only by a web address that its provider downloads, and`
    const fix = `Use a ${clip.kind} clip that a model made, while its web address works, or choose another model.`
    if (clip.url === null && clip.fetchUrl === null) return `${lead} @${clip.id} has none: Dez has it only as a file. ${fix}`
    return `${lead} the web address of @${clip.id} is not https, has ended, or ends within an hour. ${fix}`
  }
  if (counts.audio > 0 && rules?.audioNeedsVisual && imageCount + counts.video === 0) {
    const fix = reader === 'user' ? 'Add an image or a video clip to the message, or name one with @id.' : 'Name an image or a video clip with @id in `prompt`.'
    return `${modelName} takes an audio clip only together with a reference image or video. ${fix}`
  }
  const references = imageCount + counts.video
  if (rules?.audio?.use === 'voice' && counts.audio > references) {
    const has = requestHas(reader)
    return `${modelName} takes each audio clip as the voice of one reference, in order: the first audio clip is the voice of the first image, and so on, with the images first and then the video clips. `
      + `${has.charAt(0).toUpperCase()}${has.slice(1)} ${clipsText(counts.audio, 'audio')} and ${references} ${references === 1 ? 'image or video clip' : 'images and video clips'}. Use fewer audio clips, or more images or video clips.`
  }
  return null
}

/** One clip of a request, as `generateMedia` read it: its length in
 *  seconds (null when Dez could not tell it) and the length of the file
 *  that goes. */
export interface ReadInputClip {
  clip: ClipAttachment
  seconds: number | null
  byteLength: number
  /** Why the file that goes is Dez's WAV copy of the clip, not the clip's
   *  own file (`wavCopyReason`). Missing: the clip's own file. */
  wavCopy?: WavCopyReason
  /** The clip goes by its link (`clipLink`), not as data, so no size rule
   *  holds for it. */
  byLink?: true
}

/** Why the clips `read` do not go to the model `modelName` with the clip
 *  rules `rules`, by their lengths and sizes, as a sentence for `reader`;
 *  null when they can go, as far as Dez can tell. A clip whose length Dez
 *  could not tell gets no length check, and the provider's answer tells
 *  the reader then. Dez cuts nothing: a clip that is too long or too large
 *  gets the model's limit and the Dez tool that makes a clip that fits
 *  (`fixText`). The length of a clip comes before its size: the size of a
 *  WAV copy follows from its length, so a clip that is too long is the
 *  cause of a copy that is too large. */
export function clipFileProblem(modelName: string, rules: InputClipRules | undefined, read: readonly ReadInputClip[], reader: RequestReader = 'user'): string | null {
  for (const { clip, seconds, byteLength, wavCopy, byLink } of read) {
    const kindRules = rules?.[clip.kind]
    if (!kindRules) continue
    if (seconds !== null && kindRules.maxSeconds !== undefined && seconds > kindRules.maxSeconds + LENGTH_TOLERANCE_SECONDS) {
      return `The ${clip.kind} clip @${clip.id} is ${secondsText(seconds - LENGTH_TOLERANCE_SECONDS, Math.ceil)} long, and ${modelName} takes ${clip.kind} clips of at most ${secondsText(kindRules.maxSeconds)}. ${fixText(clip.kind, 'cut', reader)}`
    }
    if (seconds !== null && kindRules.minSeconds !== undefined && seconds < kindRules.minSeconds - LENGTH_TOLERANCE_SECONDS) {
      return `The ${clip.kind} clip @${clip.id} is ${secondsText(seconds + LENGTH_TOLERANCE_SECONDS, Math.floor)} long, and ${modelName} takes ${clip.kind} clips of at least ${secondsText(kindRules.minSeconds)}. ${fixText(clip.kind, null, reader)}`
    }
    if (!byLink && kindRules.maxBytes !== undefined && byteLength > kindRules.maxBytes) {
      const size = wavCopy
        ? `${wavCopyText(modelName, clip, wavCopy)} The copy is ${byteSizeText(byteLength)}`
        : `The ${clip.kind} clip @${clip.id} is ${byteSizeText(byteLength)}`
      // A clip with a link that ended (or ends soon) went as data; with a
      // working link, it would have gone by it.
      const ended = kindRules.takesLinks && !wavCopy && (clip.url !== null || clip.fetchUrl !== null)
        ? ` ${modelName} takes a larger clip by its web address, but that of @${clip.id} has ended, or ends within an hour.`
        : ''
      // The audio tool makes an audio clip smaller with a cut; the video
      // tool has more ways for a video.
      return `${size}, and ${modelName} takes ${clip.kind} clips of at most ${byteSizeText(kindRules.maxBytes)}.${ended} ${fixText(clip.kind, clip.kind === 'audio' ? 'cut' : 'shrink', reader)}`
    }
  }
  for (const kind of ['audio', 'video'] as const) {
    const most = rules?.[kind]?.maxTotalSeconds
    if (most === undefined) continue
    const total = read.reduce((sum, { clip, seconds }) => sum + (clip.kind === kind && seconds !== null ? seconds : 0), 0)
    if (total <= most + LENGTH_TOLERANCE_SECONDS) continue
    const clips = reader === 'user' ? `The ${kind} clips of this message` : `The ${kind} clips that the prompt names`
    return `${clips} are ${secondsText(total - LENGTH_TOLERANCE_SECONDS, Math.ceil)} long together, and ${modelName} takes at most ${secondsText(most)} of ${kind} clips in one request. Use fewer or shorter ${kind} clips.`
  }
  return null
}
