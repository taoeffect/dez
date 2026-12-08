import type { MediaTagKind } from '../chat/mediaTags'
import { effectiveOutputs, type ModelOutput } from '../modelOutputs'
import { takesChatClip } from '../modelInputs'
import { byteSizeText } from '../../utils/byteSize'
import { imagesText, maxInputImages, minInputImages } from '../providers/clipImages'
import { clipsText, maxInputClips, minInputClips, type ClipUse, type InputClipRules, type InputField } from '../providers/clipInputs'
import { lyricsHowTo } from '../providers/clipText'
import type { ChatClipRules } from '../providers/config'
import { toolsApply } from '../providers/modelToggles'
import { TOOLS_SETTING_KEY } from '../providers/toolsSetting'
import { CLIP_KINDS, effectiveRequest, isClipKind, isTextKind, type MediaKind, type ModelInfo, type NoPromptKind, type ProviderInputImageRules, type TextKind } from '../providers/types'

// The `usage` of a `model_info` result: how a request to a model is formed,
// what it needs, and what comes back. Each text tells what the code that
// builds the request does (`dez.model/streamMessagesForTab`,
// `mediaRequestInput`, `clipText`, `dez.provider/generateMedia`), and
// modelUsage.test.ts runs that code to check each choice of a text. The
// texts are about the model: they name no image and no file of the
// conversation.

const SETTINGS_POPUP = 'the provider settings popup (the gear button next to the model picker)'

// The start of the first text of a model that takes a request of
// `model_invoke`: the texts after it tell of a message of the user.
const INVOKE_LEAD = 'You can send this model a request with `model_invoke`. The user can too: they choose it in the model picker of the bottom bar, write a message, and send it. '
  + 'The sentences after these tell of such a message. '

// The parts of the first text of a text model that every one has.
const INVOKE_CHAT_START = INVOKE_LEAD
  + 'A `model_invoke` call sends another request: it holds only `prompt`, with no conversation and no system prompt, and the model gets no Dez tools. '
const INVOKE_CHAT_END = 'The text of the answer comes only as the result of the job, not into the reply.'

export const USAGE_TEXTS = {
  // A `model_invoke` call to a text model sends another request than a
  // message of the user (`chatContent`, modelInvoke.ts; `invokeTextModel`,
  // controller/modelInvoke.ts), and this text tells each difference. It
  // names no "other" model: a call can name the model that reads it.
  invokeSendsChat: INVOKE_CHAT_START
    + 'An image goes only when `prompt` names it with @id. '
    + 'Dez refuses a call whose `prompt` names a clip, and a call that names an image for a model that does not read images. '
    + INVOKE_CHAT_END,
  // The same for a text model that Dez sends clips in a `model_invoke`
  // call (`takesChatClip`; model/tools/chatClips.ts). A message of the
  // user carries no clip.
  invokeSendsChatClips: INVOKE_CHAT_START
    + 'An image or a clip goes only when `prompt` names it with @id, right after the text that names it; a clip goes as a copy with no metadata. '
    + 'Dez refuses a call that names a clip of a kind that `dez.inputs` does not list, or more video clips than the provider takes in one request, '
    + 'and a call that names an image for a model that does not read images. '
    + 'The job fails when the copies of the clips are larger than one request can carry. '
    + INVOKE_CHAT_END,
  // A `model_invoke` call to a media model sends the same request as a
  // message of the user, but for the differences that
  // streams/mediaRequest.ts and controller/modelInvoke.ts have, which
  // this text tells.
  invokeSends: INVOKE_LEAD
    + 'For a `model_invoke` call, read `prompt` for the message, with these differences. '
    + 'An image or a clip goes only when `prompt` names it with @id, and the newest image of the conversation never goes by itself. '
    + 'Dez refuses a call with more images or clips than the model takes. '
    + 'A value in `parameters` of the call goes in place of the `value` of that parameter in `dez.parameters`. '
    + 'Text that the model makes comes only as the result of the job, not into the reply.',
  cannotUse: 'Dez sends this model no request; `dez.cannotUse` tells why.',
  chatRequest: 'A request holds the whole conversation of the tab, with Dez\'s system prompt.',
  tools: 'It gets the Dez tools (the ones that you have).',
  toolsOff: 'It gets no Dez tools: the Tools toggle of its provider is off.',
  noTools: 'It gets no Dez tools: it does not call tools.',
  chatImages: 'The images of the messages of the user (pasted, or named with @id) go to it as images, in each request; any other image goes only as text with its id, such as `![id=a](image)`.',
  chatNoImages: 'It does not read images: each image goes only as text with its id, such as `![id=a](image)`.',
  textReply: 'It answers with text.',
  imageReply: 'It answers with text, and it can make images; each image gets a new id (@id).',
  audioReply: 'It answers with text and an audio clip; the reply shows the clip as a player with a new id (@id).',
  toggles: `Each request sends the toggles of \`dez.toggles\`; the user sets them in ${SETTINGS_POPUP}.`,
  mediaRequest: 'A request holds only the newest user message, not the rest of the conversation.',
  promptImages: 'An image in the text goes into the prompt as its id text, such as `![id=a](image)`.',
  noText: 'The text of the message does not go.',
  textLengths: 'Dez refuses a message whose text breaks the lengths of `dez.text` (in UTF-16 units).',
  noImages: 'It takes no input image: the images of the message do not go.',
  noImagesRead: 'It does not read images, so the images of the message do not go.',
  newestImage: 'With no image in the message, the newest image of the conversation goes.',
  newestImageOrVideo: 'With no image and no video clip in the message, the newest image of the conversation goes.',
  newestImageOnly: 'It does not read images, so only the newest image of the conversation goes.',
  fitted: 'Dez sends a fitted copy (cropped or scaled) of an image that breaks `dez.images.size`.',
  limits: 'Dez refuses an image that breaks `dez.images.limits`.',
  frames: 'The first one is the first frame of the video, and the second one is the last frame.',
  firstFrame: 'It is the first frame of the video.',
  // No request field sets this: a model that starts from a frame keeps the
  // shape of that frame (the square clips of a square first image), and
  // nothing else tells the calling model so.
  frameShape: 'The video usually gets the shape (the aspect ratio) of its first frame, so give an image that has the shape that the video must have; the image tool can crop one.',
  videoReferences: 'They are references for the video, not frames of it.',
  // A video-to-video model makes its video from a clip, so its image is no
  // frame, in whichever field it goes.
  videoToVideoImage: 'It is a reference for the new video, such as the person that a motion control model moves.',
  // Continuity: how to keep the characters of a story of several clips the
  // same (the next four texts). A clip that goes on from another one
  // starts from the last frame of that clip, which the help of the ffmpeg
  // subcommand shows how to take (FFMPEG_HELP, videoTool.ts). That clip
  // must be there first, so such clips cannot be jobs that run at the
  // same time.
  nextScene: 'For a scene that goes on from another video clip, give the last frame of that clip as the first frame, so that the characters and the place stay the same; '
    + 'the ffmpeg subcommand of the video tool takes that frame as an image (its help has the example). '
    + 'Such a clip needs the clip before it, so make these clips one after the other, not as jobs that run at the same time.',
  characterSheets: 'To keep a character the same in each clip, make one image of each character first (a character sheet), and name the same images with @id in each request of a clip where that character is.',
  // A voice clip of a speech model is a file with no web address, so only
  // a model that takes such a file gets this text (`inputClipsUsage`).
  characterVoices: 'To keep the voice of a character the same in each clip, make one voice clip of that character first (for example a line of a speech model), and name that same clip with @id in each request of a clip where that character speaks.',
  ttsVoice: 'To keep one voice for each character, send every line of a character with the same `voice`.',
  clipsMakeReferences: 'With a clip in the message (pasted, or named with @id), the images go as references for the video, not as its frames.',
  parameters: `Each request sends the \`value\` of each of \`dez.parameters\`; the user sets them under "Model Parameters" in ${SETTINGS_POPUP}.`,
  imageResult: 'It answers with an image, which goes into the reply with a new id (@id).',
  audioResult: 'It answers with an audio clip, which the reply shows as a player with a new id.',
  videoResult: 'It answers with a video clip, which the reply shows as a player with a new id.',
  transcriptResult: 'It answers with the words of the speech, which go into the reply as text.',
  // The NanoGPT lyrics format puts a title that the model gives on the
  // first line (`writtenLyricsResult`, nanogptFormat.ts).
  lyricsResult: 'It answers with the lyrics of a song, with its title on the first line when the model gives one, which go into the reply as text.',
  noClips: 'It takes no input clip: the clips of the message (pasted, or named with @id) do not go.',
  // `clipTagProblem`, `clipFileProblem` (clipInputs.ts). Dez cuts no clip of
  // a request, and the WAV copy (`wavCopyReason`) is its one conversion, so
  // a model gets either `wavCopy` or `noConversion`.
  clipRules: 'Dez refuses a clip that breaks the rules of its kind in `dez.clips` (media types, seconds, bytes). Dez cuts no clip by itself.',
  wavCopy: 'Dez converts no clip by itself, but an audio clip goes as a WAV copy when the model does not take its type, or when Dez must first upload it to a public web address for the provider.',
  noConversion: 'Dez converts no clip by itself.',
  // The refusal of a clip names the same tools (`fixText`, clipInputs.ts):
  // keep the two the same.
  clipTools: 'A Dez tool can make a new clip that fits: the audio tool cuts an audio clip, and the video tool (its ffmpeg subcommand) cuts and converts audio and video clips.',
  audioNeedsVisual: 'An audio clip goes only together with an image or a video clip.',
} as const

// What follows each text about the names that a model gives its inputs:
// a model that reads only the name writes it next to the `@id`, and Dez
// then sends the name twice.
const NAMES_ARE_PUT_IN = 'Dez puts these names in: write only the @id in the prompt, never such a name.'

// The prompt of a model that names its reference images (`promptName`,
// `mediaRequestInput`): the names of the first two images show the form.
export function referenceNamesUsage(promptName: string): string {
  const name = (n: number) => `\`${promptName.replaceAll('{n}', String(n))}\``
  return `Each image that goes is named in the prompt as the model names it, ${name(1)} for the first, ${name(2)} for the second, and so on, in place of its id text (such as \`![id=a](image)\`) and its @id mentions; any other image goes into the prompt as its id text. ${NAMES_ARE_PUT_IN}`
}

// What a model does with the clips of a kind (`ClipKindRules.use`).
const CLIP_USE_USAGE: Readonly<Record<ClipUse, string>> = {
  reference: 'They are references for the video (a look, a motion, a voice, a sound).',
  background: 'It is the sound of the video, as it is.',
  voice: 'Each one is the voice of one reference, in order: the first audio clip is the voice of the first image, with the images first and then the video clips.',
  source: 'It is the clip that the model changes or writes down.',
}

// A model that makes nothing without `least` clips of `kind`
// (`minInputClips`, `missingClipProblem`).
export function neededClipUsage(kind: MediaTagKind, least: number): string {
  return least === 1 ? `Dez refuses a message with no ${kind} clip.` : `Dez refuses a message with fewer than ${clipsText(least, kind)}.`
}

/** How many clips of `kind` of the message (pasted, or named with @id) a
 *  request takes, with at most `max` (`maxInputClips`, more than 0). */
export function takenClipsUsage(kind: MediaTagKind, max: number): string {
  const taken = max === Infinity ? `every ${kind} clip` : max === 1 ? clipsText(1, kind) : `up to ${clipsText(max, kind)}`
  return `It takes ${taken} of the message (pasted, or named with @id)${max === 1 ? '' : ', in text order'}.`
}

// The prompt of a model that names its clips of `kind` (`promptName`,
// `mediaRequestInput`): the names of the first two clips show the form.
export function clipNamesUsage(kind: MediaTagKind, promptName: string): string {
  const name = (n: number) => `\`${promptName.replaceAll('{n}', String(n))}\``
  return `Each ${kind} clip that goes is named in the prompt as the model names it, ${name(1)} for the first, ${name(2)} for the second, and so on, in place of its tag and its @id mentions. ${NAMES_ARE_PUT_IN}`
}

// The end of a web address must be an hour away or more for the clip to
// go by it (`LINK_SAFETY_MS`, `clipLink`).
const LINK_LIFE = 'it goes while its address works for at least an hour more'

// A model that takes the clips of `kind` only by their web address
// (`ClipKindRules.urlOnly`, `clipTagProblem`). A clip that the `audio` or
// the `video` tool made has no web address: Dez stores its file at once.
export function urlOnlyClipsUsage(kind: MediaTagKind): string {
  const clip = kind === 'audio' ? 'an audio clip' : 'a video clip'
  const lead = kind === 'audio' ? 'An audio clip' : 'A video clip'
  return `${lead} goes only by its web address, which the provider downloads: only a clip that a model made can have one, and ${LINK_LIFE}. Dez refuses ${clip} that is only a file (pasted, dropped, or made by the audio tool or the video tool).`
}

// A model that takes the clips of `kind` as files of at most `maxBytes`,
// and a larger one by its web address (`ClipKindRules.takesLinks`,
// `inputClipParts`).
export function linkClipsUsage(kind: MediaTagKind, maxBytes: number): string {
  const lead = kind === 'audio' ? 'An audio clip' : 'A video clip'
  return `${lead} of at most ${byteSizeText(maxBytes)} goes as a file. A larger one goes by its web address, which the provider downloads: only a clip that a model made can have one, and ${LINK_LIFE}. Dez refuses a larger clip that is only a file.`
}

// The request fields that the files of one kind go into, in text order
// (`InputField`): their names tell a model that knows the API what each
// file is.
export function inputFieldsUsage(fields: readonly InputField[]): string {
  const names = fields.map((field) => (field.list ? `the list \`${field.name}\` (all the others)` : `\`${field.name}\``))
  return `They go into the request fields of the model in text order: ${names.join(', then ')}.`
}

// What the input clips of a request are (`mediaRequestInput`), and what
// generateMedia checks and converts. Of the kinds that take clips, only a
// video model can have no clip rules (`MediaFormat.clipRules`), so only a
// video model gets told that it takes none. A model that needs clips
// (`minInputClips`) gets told so with or without rules, as the submit
// refuses a message with fewer either way.
function inputClipsUsage(kind: MediaKind, clips: InputClipRules | undefined): string[] {
  const neededText = (['audio', 'video'] as const).flatMap((clipKind) => {
    const least = minInputClips(kind, clips, clipKind)
    return least > 0 ? [neededClipUsage(clipKind, least)] : []
  })
  if (!clips) return [...(isClipKind(kind) && CLIP_KINDS[kind] === 'video' ? [USAGE_TEXTS.noClips] : []), ...neededText]
  const kinds = (['audio', 'video'] as const).flatMap((clipKind) => {
    const rules = clips[clipKind]
    if (!rules) return []
    return [
      takenClipsUsage(clipKind, maxInputClips(clips, clipKind)),
      CLIP_USE_USAGE[rules.use],
      ...(rules.fields && rules.fields.length > 1 ? [inputFieldsUsage(rules.fields)] : []),
      ...(rules.promptName === undefined ? [] : [clipNamesUsage(clipKind, rules.promptName)]),
      ...(clipKind === 'audio' && (rules.use === 'reference' || rules.use === 'voice') && !rules.urlOnly ? [USAGE_TEXTS.characterVoices] : []),
      ...(rules.urlOnly ? [urlOnlyClipsUsage(clipKind)] : []),
      ...(rules.takesLinks && rules.maxBytes !== undefined ? [linkClipsUsage(clipKind, rules.maxBytes)] : []),
    ]
  })
  return [
    ...kinds,
    ...neededText,
    ...(clips.audioNeedsVisual ? [USAGE_TEXTS.audioNeedsVisual] : []),
    USAGE_TEXTS.clipRules,
    clips.audio?.types?.includes('audio/wav') ? USAGE_TEXTS.wavCopy : USAGE_TEXTS.noConversion,
    USAGE_TEXTS.clipTools,
  ]
}

// What the text of the message is to a model of each media kind (none:
// the text does not go, `NO_PROMPT_KINDS`; the type keeps the two tables
// the same), and what its input images are (none: no model of the kind
// takes images, as far as the media formats tell).
type MediaUsage = { [Kind in MediaKind]: { images?: string } & (Kind extends NoPromptKind ? { prompt?: never } : { prompt: string }) }

const MEDIA_USAGE: Readonly<MediaUsage> = {
  image: { prompt: 'The text of the message is the prompt.', images: 'They are references for the new image.' },
  imageEdit: { prompt: 'The text of the message tells what to change.', images: 'The first one is the image to edit, and the others are references.' },
  upscale: { images: 'It changes that image: for example, it makes the image larger or removes its background.' },
  tts: { prompt: 'The text of the message is the text that it speaks.' },
  music: { prompt: 'The text of the message is the prompt (for a song: its style).' },
  video: { prompt: 'The text of the message is the prompt.', images: USAGE_TEXTS.frames },
  imageToVideo: { prompt: 'The text of the message is the prompt.', images: USAGE_TEXTS.frames },
  // A video upscale model takes no prompt (mediaFormats.ts).
  videoToVideo: { prompt: 'The text of the message tells what to change; a video upscale model gets no text.', images: USAGE_TEXTS.videoToVideoImage },
  voiceChange: {},
  transcription: {},
  lyrics: { prompt: 'The text of the message is the prompt: what the song is about, or, for a model that goes on from lyrics, the lyrics to go on from.' },
}

// The last text of a model whose answer is text.
const TEXT_RESULTS: Readonly<Record<TextKind, string>> = {
  transcription: USAGE_TEXTS.transcriptResult,
  lyrics: USAGE_TEXTS.lyricsResult,
}

/** What `model_info` knows besides the cached model, for `modelUsage`. */
export interface UsageFacts {
  /** The toggles that apply to the model, with their values. */
  toggles: readonly { key: string, on: boolean }[]
  inputImages: ProviderInputImageRules
  /** How the provider's chat requests carry clips; none when they carry
   *  no clip. */
  chatClips?: ChatClipRules
}

// How many images of the message a request takes: from the fewest that it
// needs to the most that it takes. Only a model with no image rules takes
// every image (`maxInputImages`), and it needs 1 or none.
function takenImages(min: number, max: number): string {
  if (max === Infinity) return 'every image'
  if (min === max) return imagesText(max)
  return min > 0 ? `${min} to ${imagesText(max)}` : `up to ${imagesText(max)}`
}

function chatUsage(model: ModelInfo, facts: UsageFacts): string[] {
  const tools = facts.toggles.find((toggle) => toggle.key === TOOLS_SETTING_KEY)
  return [
    USAGE_TEXTS.chatRequest,
    !toolsApply(model) ? USAGE_TEXTS.noTools : tools?.on === false ? USAGE_TEXTS.toolsOff : USAGE_TEXTS.tools,
    model.imageInput === false ? USAGE_TEXTS.chatNoImages : USAGE_TEXTS.chatImages,
    chatReplyText(effectiveOutputs(model)),
    ...(facts.toggles.length > 0 ? [USAGE_TEXTS.toggles] : []),
  ]
}

// What a chat answer holds besides its text: the audio of an answer that
// the request asks for (`audioOutput`), or the images.
function chatReplyText(outputs: readonly ModelOutput[]): string {
  if (outputs.includes('audio')) return USAGE_TEXTS.audioReply
  return outputs.includes('image') ? USAGE_TEXTS.imageReply : USAGE_TEXTS.textReply
}

function inputImagesUsage(kind: MediaKind, model: ModelInfo): string[] {
  const max = maxInputImages(kind, model.images)
  const min = minInputImages(kind, model.images)
  // With no image in the message, only a model whose lowest image count is
  // one gets the newest image of the conversation (`mediaRequestInput`).
  const takesNewest = min === 1
  if (max === 0) return [USAGE_TEXTS.noImages]
  // A message to a model that is known not to read images carries no
  // image (`dez.model/streamMessagesForTab`), so only the fallback of
  // `mediaRequestInput` gives one.
  if (model.imageInput === false) return [takesNewest ? USAGE_TEXTS.newestImageOnly : USAGE_TEXTS.noImagesRead]
  const references = model.images?.references
  // A model of a frames kind that names the fields of its images
  // (`InputImageRules.fields`) tells its frames by their fields: images
  // whose first field is no first frame are no frames, and only their
  // field names tell what they are. A kind whose images are no frames
  // keeps its own text, with fields or not.
  const fields = model.images?.fields
  const framesKind = MEDIA_USAGE[kind].images === USAGE_TEXTS.frames
  const frames = !references && framesKind && (fields === undefined || fields[0]?.frame === 'first')
  const lastFrame = fields === undefined ? max > 1 : fields[1]?.frame === 'last'
  const role = references ? USAGE_TEXTS.videoReferences : frames ? (lastFrame ? USAGE_TEXTS.frames : USAGE_TEXTS.firstFrame) : fields && framesKind ? undefined : MEDIA_USAGE[kind].images
  // A video request with a reference clip sends its images as references
  // too, whatever the image rules (OpenRouter: frames would drop the clips,
  // mediaFormats.ts; APIMart: a clip makes the request one of references,
  // apimartFormat.ts). A background clip keeps the frames (Venice), and so
  // does a clip of a model whose images have fields of their own (NanoGPT:
  // each file goes in its field).
  const clipsMakeReferences = frames && !fields && (model.clips?.audio?.use === 'reference' || model.clips?.video?.use === 'reference')
  // A video clip takes the place of the newest image (`mediaRequestInput`).
  const newest = model.clips?.video ? USAGE_TEXTS.newestImageOrVideo : USAGE_TEXTS.newestImage
  return [
    `It takes ${takenImages(min, max)} of the message (pasted, or named with @id)${max === 1 ? '' : ', in text order'}.`,
    ...(role === undefined ? [] : [role]),
    ...(fields && fields.length > 1 ? [inputFieldsUsage(fields)] : []),
    ...(references ? [USAGE_TEXTS.characterSheets] : []),
    ...(frames ? [USAGE_TEXTS.frameShape, USAGE_TEXTS.nextScene] : []),
    ...(clipsMakeReferences ? [USAGE_TEXTS.clipsMakeReferences] : []),
    ...(takesNewest ? [newest] : []),
  ]
}

function mediaUsage(kind: MediaKind, model: ModelInfo, facts: UsageFacts): string[] {
  const { prompt } = MEDIA_USAGE[kind]
  const lyrics = model.text?.lyrics
  const lengths = model.text && (model.text.minPromptLength !== undefined || model.text.maxPromptLength !== undefined || lyrics?.maxLength !== undefined)
  const takesImages = maxInputImages(kind, model.images) > 0
  // A message to a model that does not read images carries no image part
  // (`inputImagesUsage`), so no image gets a name.
  const promptName = takesImages && model.imageInput !== false ? model.images?.references?.promptName : undefined
  return [
    USAGE_TEXTS.mediaRequest,
    ...(prompt === undefined ? [USAGE_TEXTS.noText] : [prompt, promptName === undefined ? USAGE_TEXTS.promptImages : referenceNamesUsage(promptName)]),
    ...(lyrics ? [lyricsHowTo(lyrics)] : []),
    ...(lengths ? [USAGE_TEXTS.textLengths] : []),
    ...inputImagesUsage(kind, model),
    ...(takesImages && facts.inputImages.size ? [USAGE_TEXTS.fitted] : []),
    ...(takesImages && facts.inputImages.limits ? [USAGE_TEXTS.limits] : []),
    ...inputClipsUsage(kind, model.clips),
    ...(model.parameters ? [USAGE_TEXTS.parameters] : []),
    // Both media formats name the voice of a speech request `voice`.
    ...(kind === 'tts' && model.parameters?.some((parameter) => parameter.name === 'voice') ? [USAGE_TEXTS.ttsVoice] : []),
    isTextKind(kind) ? TEXT_RESULTS[kind] : !isClipKind(kind) ? USAGE_TEXTS.imageResult : CLIP_KINDS[kind] === 'audio' ? USAGE_TEXTS.audioResult : USAGE_TEXTS.videoResult,
  ]
}

/** How to use `model`, as short sentences for a chat model: who sends a
 *  request, what goes in it, what the model needs, and what comes back. A
 *  model that Dez sends no request (the request `none`, or an output that
 *  Dez does not store) gets only a pointer to the reason. The first
 *  sentence tells that `model_invoke` takes the model (`modelInvocation`,
 *  modelInvoke.ts), and how a call differs from a message of the user. */
export function modelUsage(model: ModelInfo, facts: UsageFacts): string[] {
  const kind = effectiveRequest(model)
  if (kind === 'none' || model.unstoredOutput !== undefined) return [USAGE_TEXTS.cannotUse]
  if (kind !== 'chat') return [USAGE_TEXTS.invokeSends, ...mediaUsage(kind, model, facts)]
  const takesClips = takesChatClip(model, facts.chatClips, 'audio') || takesChatClip(model, facts.chatClips, 'video')
  return [takesClips ? USAGE_TEXTS.invokeSendsChatClips : USAGE_TEXTS.invokeSendsChat, ...chatUsage(model, facts)]
}
