import { MARKER_ATTRIBUTES, markerAttributes } from '../../utils/markerAttribute'
import { EARLIER_REPLY_MARK_VALUE, IMAGE_ID_SOURCE, KEPT_MARK_VALUE, linkedPathCounts, type LinkedPathRule } from './images'
import { findLineTags, lineTagText, splitLineTags, type LineTagPiece } from './lineTags'

// A clip (audio or video) is plain text, as an image reference and a tool
// call are: no content node kind and no sentinel. It is one self-closing
// tag on a line of its own: in an agent section for a clip that a model or
// a Dez tool made, and in a user section for a clip that the user pasted
// or dropped. Conversation files and clipboard text hold it as it is. This
// module is the one place that writes and recognizes it; requests, the id
// sequence (mediaIds.ts), and the search, preview, and Markdown text all
// call it.
//
//   <dez:video id="b" type="video/mp4" src="https://cdn.example/v.mp4?sig=1" url="https://cdn.example/v.mp4?sig=1" expires="2026-11-11T09:30:00.000Z"/>
//
// - A tag is one whole line: it starts at the text start or after `\n`, and
//   ends at the text end or before `\n`. The name is `dez:audio` or
//   `dez:video`. A tag with no valid `id` or with no `type` is plain text,
//   so the user sees that it is not valid.
// - Attributes (the grammar of markerAttribute.ts), written in this order:
//   - `id`: the clip's short name in its conversation, from the one id
//     sequence that images use too (mediaIds.ts). It never changes.
//   - `type`: the media type, such as `video/mp4`.
//   - `src`: the source that plays now: the stored file (an absolute path
//     in a folder of `MEDIA_FOLDERS`), else the temp copy (an absolute path
//     in `MEDIA_CACHE_FOLDER` of the cache root), else the value of `url`.
//     A clip that has no source any more has no `src`. It can also be a
//     linked file (`isLinkedMediaPath`): a dropped file that Dez linked in
//     place and did not copy (linkedFiles.ts).
//   - `url`: the provider's URL of the clip, when the provider gave one. It
//     never changes, so that a clip can go back to it when its saved file
//     is deleted. It is a signed URL, which is a secret.
//   - `expires`: the ISO time after which the source that is not saved (the
//     URL, or the temp copy) stops working.
//   - `fetch-url`: a link at which a provider gave the file of the clip, but
//     that no player can play from (`fileUrls` of mediaFormats.ts), and
//     that another provider can download (`clipLink`, clipInputs.ts). Dez
//     never plays the clip from it: it only sends the clip by it to a model
//     that takes a clip larger than its data limit by a link. It is a
//     signed URL, which is a secret, as `url`. Only an `https:` link.
//   - `fetch-expires`: the ISO time after which `fetch-url` stops working.
//     A tag has both, or neither:
//
//   <dez:video id="c" type="video/mp4" src="/home/u/.cache/dez/media/c.mp4" expires="2026-11-11T09:30:00.000Z" fetch-url="https://files.example/c.mp4?sig=2" fetch-expires="2026-11-11T09:00:00.000Z"/>
//
//   - Any other attribute is metadata that the tag code does not read, as
//     the marks of the work of a tool (`tool`, `job`, `made-by`, `hidden`,
//     `earlier-reply`), the mark of the model that made the clip (`model`),
//     and the mark of a compaction (`kept`): the constants below. A rewrite
//     (read a tag, change fields, write it) keeps it, after the known
//     attributes and in its order.
// - Tags count in every section, and callers find them in one section at a
//   time. A tag in a user section comes from a paste or a drop of a clip
//   file. A linked `src` counts only where the user put it
//   (`sectionClipSource`, `LinkedPathRule` of images.ts): a model must not
//   choose a file of this computer that Dez then reads.
// - A tag in Markdown code (a fence, an indented block, a code span:
//   codeRanges.ts) is text, as an image reference there is: no player, no
//   clip in a request. Only a user text can hold one: in any other text, a
//   tag line is a line of Dez, which ends code. The id sequence
//   (mediaIds.ts) still reads it, so that its id stays taken.
// - Answer text from a model is escaped (`ModelTextEscaper`, toolBlocks.ts),
//   so a model cannot write a tag.
// - A provider gets only the request form (`mediaTagRequestText`): of a
//   user section through `mediaTagsForRequest`, and of an agent section
//   through `agentTextForRequest` (toolBlocks.ts). A tag in code goes in
//   its request form too: it is text, but its whole text holds the signed
//   URLs and the path of the clip. The tag of a clip that a Dez tool made
//   does not go at all when a result of that tool names the clip
//   (`roundRequestText`, streams/messages.ts). The links go to a provider
//   only in the media request that sends the clip (`clipLink`).

/** The kinds of clips: the tag of a kind is `dez:<kind>`. */
export const MEDIA_TAG_KINDS = ['audio', 'video'] as const

export type MediaTagKind = typeof MEDIA_TAG_KINDS[number]

/** The names of the media tags, for the escape of model text. */
export const MEDIA_TAG_NAMES: readonly string[] = MEDIA_TAG_KINDS.map((kind) => `dez:${kind}`)

/** The folders of the stored clips, relative to the app folder: the clips
 *  that the user saved of the ones that models and Dez tools made
 *  (`generated`), and the clips that the user pasted or dropped
 *  (`pasted`), as `IMAGE_FOLDERS` (images.ts) for images. The path regexes
 *  below are built from these names, so nothing else spells them. */
export const MEDIA_FOLDERS = {
  generated: { audio: 'assets/generated/audio', video: 'assets/generated/video' },
  pasted: { audio: 'assets/audio', video: 'assets/video' },
} as const satisfies Record<string, Record<MediaTagKind, string>>

// The name of Dez's folder in the OS cache folder (`~/.cache` on Linux):
// the `cache` root of the app-file selectors. `root_dir` in
// src-tauri/src/persistence.rs builds the same folder.
const CACHE_ROOT_NAME = 'dez'

/** The folder of the temp copies of the clips that are not saved, relative
 *  to the cache root. It is outside the app folder, so that clips that the
 *  user did not save do not fill it. */
export const MEDIA_CACHE_FOLDER = 'media'

// A stored file name with any extension. The path scrub must not depend on
// the list of the media types that Dez can save.
const MEDIA_FILE_NAME_SOURCE = String.raw`[A-Za-z0-9_-]+\.[A-Za-z0-9]+`

// The folder names hold only letters and `/`, which a regex takes as they
// are.
const pathEndSource = (folder: string) => String.raw`${folder}\/${MEDIA_FILE_NAME_SOURCE}`

/** Regex source of the end of every stored clip's path, by kind: a media
 *  folder of the kind and a stored file name. No capture groups. */
export const SAVED_MEDIA_PATH_END_SOURCES: Readonly<Record<MediaTagKind, string>> = {
  audio: `(?:${pathEndSource(MEDIA_FOLDERS.generated.audio)}|${pathEndSource(MEDIA_FOLDERS.pasted.audio)})`,
  video: `(?:${pathEndSource(MEDIA_FOLDERS.generated.video)}|${pathEndSource(MEDIA_FOLDERS.pasted.video)})`,
}

/** Regex source of the end of every temp copy's path. No capture groups. */
export const MEDIA_CACHE_PATH_END_SOURCE = pathEndSource(`${CACHE_ROOT_NAME}/${MEDIA_CACHE_FOLDER}`)

// An absolute path, on one line, that ends with `endSource`.
const absolutePath = (endSource: string) => new RegExp(String.raw`^\/(?:[^\r\n]*\/)?(?:${endSource})$`)
const SAVED_MEDIA_PATH = absolutePath(Object.values(SAVED_MEDIA_PATH_END_SOURCES).join('|'))
const PASTED_MEDIA_PATH = absolutePath(Object.values(MEDIA_FOLDERS.pasted).map(pathEndSource).join('|'))
const TEMP_MEDIA_PATH = absolutePath(MEDIA_CACHE_PATH_END_SOURCE)

/** True for the path of a stored clip: an absolute path to a file directly
 *  in a media folder, generated or pasted. A temp copy and a URL are not
 *  one. */
export function isSavedMediaPath(path: string): boolean {
  return SAVED_MEDIA_PATH.test(path)
}

/** True for the path of a clip that the user pasted or dropped: an
 *  absolute path to a file directly in a folder of `MEDIA_FOLDERS.pasted`.
 *  Such a clip has no other source, so its trash removes its tag too. */
export function isPastedMediaPath(path: string): boolean {
  return PASTED_MEDIA_PATH.test(path)
}

/** True for the path of a temp copy: an absolute path to a file directly in
 *  the media folder of a cache root. */
export function isTempMediaPath(path: string): boolean {
  return TEMP_MEDIA_PATH.test(path)
}

// An absolute path on one line, with no control char and no sentinel
// (content.ts), which would break the editor's line and section scan.
const LINKED_MEDIA_PATH = /^\/[^\u0000-\u001F\u007F\uE000-\uE003]*$/

/** True for the path of a linked clip: an absolute path that is not a
 *  stored clip or a temp copy. Dez reads such a file in place, and never
 *  moves or deletes it. */
export function isLinkedMediaPath(path: string): boolean {
  return LINKED_MEDIA_PATH.test(path) && !isSavedMediaPath(path) && !isTempMediaPath(path)
}

/** The `src` of a clip's tag as a source that Dez reads, for a tag in a
 *  text whose linked paths count by `rule`: null for a linked path that
 *  does not count there (see the top of this file). */
export function sectionClipSource(src: string | null, rule: LinkedPathRule): string | null {
  return src !== null && isLinkedMediaPath(src) && !linkedPathCounts(src, rule) ? null : src
}

/** One attribute of a tag that Dez does not know here. */
export interface MediaTagAttribute {
  name: string
  value: string
}

/** One clip, as a tag holds it. A field that is null has no attribute. */
export interface MediaTagData {
  kind: MediaTagKind
  id: string
  type: string
  src: string | null
  url: string | null
  expires: string | null
  /** Both null, or both set: an `https:` link and its ISO end. */
  fetchUrl: string | null
  fetchExpires: string | null
  /** The other attributes, in text order. A name must fit the attribute
   *  grammar (markerAttribute.ts); one with the name of a field above is
   *  not written. */
  other: readonly MediaTagAttribute[]
}

/** The attribute of a clip that a Dez tool made, as in
 *  `<dez:audio id="c" type="audio/wav" src="…" tool="audio"/>`; its value
 *  is the name of the tool. It is in an agent section, but it is no part of
 *  what the model wrote, as `IMAGE_TOOL_KEY` (images.ts) for an image. */
export const MEDIA_TOOL_ATTRIBUTE = 'tool'

/** The attribute of a clip that a model made, as in
 *  `<dez:audio id="c" type="audio/wav" src="…" model="openai/gpt-audio"/>`
 *  for a clip of a reply, as `IMAGE_MODEL_KEY` (images.ts) for an image;
 *  its value is the `modelRefKey` of that model (assetModels.ts). A request
 *  leaves it out, as every attribute of a tag other than `id`, `type`, and
 *  the mark of an earlier reply (`mediaTagRequestText`). */
export const MEDIA_MODEL_ATTRIBUTE = 'model'

/** The attribute of a clip that a provider made as a job, as in
 *  `<dez:video id="b" type="video/mp4" src="…" job="q-1"/>`; its value is
 *  the provider's id of the job. The provider took the money for the job,
 *  and with the id the user can ask it for the clip again. */
export const MEDIA_JOB_ATTRIBUTE = 'job'

/** The attribute of a clip that a call made as a part of its work, as in
 *  `<dez:audio id="c" type="audio/wav" src="…" tool="model_invoke" made-by="j-k3x9" hidden="j-k3x9"/>`;
 *  its value is the id of the Dez job that made the clip, as
 *  `IMAGE_HIDDEN_KEY` (images.ts) for an image. `job` is taken: it is the
 *  provider's id of its own job. */
export const MEDIA_HIDDEN_ATTRIBUTE = 'hidden'

/** The attribute of a clip that a Dez job made, hidden or not, as
 *  `IMAGE_MADE_BY_KEY` (images.ts) for an image: its value is the id of
 *  the Dez job. A request leaves it out, as every attribute of a tag other
 *  than `id`, `type`, and the mark of an earlier reply
 *  (`mediaTagRequestText`). */
export const MEDIA_MADE_BY_ATTRIBUTE = 'made-by'

/** The attribute of a clip that a Dez job of an earlier reply made, as
 *  `IMAGE_EARLIER_REPLY_KEY` (images.ts) for an image; its value is
 *  `EARLIER_REPLY_MARK_VALUE`. Dez writes it with the tag, never later, as
 *  the request form keeps it (`mediaTagRequestText`). */
export const MEDIA_EARLIER_REPLY_ATTRIBUTE = 'earlier-reply'

/** The attribute of a clip that a compaction kept as one line of its
 *  notes, as `IMAGE_KEPT_KEY` (images.ts) for an image; its value is
 *  `KEPT_MARK_VALUE`. In the section of the carried assets of the user,
 *  the editor shows the clip in the panel of the assets chip of the
 *  compaction, and not at the place of its tag (hiddenAssets.ts). */
export const MEDIA_KEPT_ATTRIBUTE = 'kept'

/** One tag in a text. */
export interface MediaTag extends MediaTagData {
  /** Offset of the `<`. */
  from: number
  /** Offset after the `>`. */
  to: number
}

/** A run of a text: plain text, or one media tag. */
export type MediaTextPiece = LineTagPiece<'media', MediaTag>

const TAG_PREFIX = '<dez:'
// Tested on one line only, so the `\s` of the attribute rule cannot cross a
// line break. The second group holds the attributes.
const TAG_LINE = new RegExp(String.raw`^<dez:(${MEDIA_TAG_KINDS.join('|')})(${MARKER_ATTRIBUTES})\/>$`)
const MEDIA_ID = new RegExp(`^${IMAGE_ID_SOURCE}$`)
// The attributes of the fields, in the order of a written tag.
const FIELD_ATTRIBUTES = ['id', 'type', 'src', 'url', 'expires', 'fetch-url', 'fetch-expires'] as const

const FIELD_OF_ATTRIBUTE: Readonly<Record<typeof FIELD_ATTRIBUTES[number], keyof MediaTagData>> = {
  id: 'id',
  type: 'type',
  src: 'src',
  url: 'url',
  expires: 'expires',
  'fetch-url': 'fetchUrl',
  'fetch-expires': 'fetchExpires',
}

// The text of a tag of `kind` with these attributes, in this order, with
// live sentinels removed from every value (`lineTagText`).
function tagText(kind: MediaTagKind, attributes: Iterable<readonly [string, string]>): string {
  return lineTagText(`${TAG_PREFIX}${kind}`, attributes)
}

/** The text of a tag: one line, with live sentinels removed from every
 *  value. */
export function mediaTagText(tag: MediaTagData): string {
  // A Map keeps the first position of a name, and the fields come first.
  // The fetch link goes only with its end.
  const fetched = tag.fetchUrl !== null && tag.fetchExpires !== null
  const attributes = new Map<string, string>()
  for (const name of FIELD_ATTRIBUTES) {
    const value = tag[FIELD_OF_ATTRIBUTE[name]]
    if (typeof value === 'string' && (fetched || !name.startsWith('fetch-'))) attributes.set(name, value)
  }
  for (const { name, value } of tag.other) {
    if (!FIELD_ATTRIBUTES.some((field) => field === name)) attributes.set(name, value)
  }
  return tagText(tag.kind, attributes)
}

/** Whether `tag` has the kept mark (`MEDIA_KEPT_ATTRIBUTE`). */
export function isKeptClip(tag: Pick<MediaTagData, 'other'>): boolean {
  return tag.other.some((attribute) => attribute.name === MEDIA_KEPT_ATTRIBUTE)
}

/** `other`, the other attributes of a clip's or a font's tag, with the kept
 *  mark (`kept`), or with none. The rest stay, in their order. */
export function attributesWithKeptMark(other: readonly MediaTagAttribute[], kept: boolean): MediaTagAttribute[] {
  const others = other.filter((attribute) => attribute.name !== MEDIA_KEPT_ATTRIBUTE)
  return kept ? [...others, { name: MEDIA_KEPT_ATTRIBUTE, value: KEPT_MARK_VALUE }] : others
}

/** The text of `tag` with the kept mark (`kept`), or with none. Its other
 *  attributes stay, in their order. */
export function mediaTagTextWithKeptMark(tag: MediaTagData, kept: boolean): string {
  return mediaTagText({ ...tag, other: attributesWithKeptMark(tag.other, kept) })
}

/** A tag as a provider gets it: only its `id` and `type`, and the mark of
 *  an earlier reply when the tag has it (`MEDIA_EARLIER_REPLY_ATTRIBUTE`).
 *
 *    <dez:video id="b" type="video/mp4"/>
 *    <dez:video id="b" type="video/mp4" earlier-reply="yes"/>
 *
 *  So a model reads the id and can name the clip, and it reads that a job
 *  of an earlier reply made the clip, not its own reply. The form has no
 *  `src`, `url`, `expires`, or other attribute: no local path and no signed
 *  URL goes to a provider, and a save, a delete, or an expiry of the clip
 *  never changes the bytes of an earlier message (prompt cache). Dez writes
 *  the mark only with the tag, so it never changes them either. */
export function mediaTagRequestText(tag: Pick<MediaTagData, 'kind' | 'id' | 'type' | 'other'>): string {
  const earlier = tag.other.some(({ name, value }) => name === MEDIA_EARLIER_REPLY_ATTRIBUTE && value === EARLIER_REPLY_MARK_VALUE)
  return tagText(tag.kind, earlier
    ? [['id', tag.id], ['type', tag.type], [MEDIA_EARLIER_REPLY_ATTRIBUTE, EARLIER_REPLY_MARK_VALUE]]
    : [['id', tag.id], ['type', tag.type]])
}

// `expires` tells the end of the source that is not saved. Both functions
// below keep it only with a `url`: it is then the end of that URL, which
// the clip needs again when its saved file is deleted. The end of a temp
// copy means nothing once the copy is a saved file. The fetch link and its
// end stay as they are: they are no source.

/** The tag of a clip after its file was saved at `path` (Save): the saved
 *  file is the source that plays. */
export function savedMediaTag<T extends MediaTagData>(tag: T, path: string): T {
  return { ...tag, src: path, expires: tag.url === null ? null : tag.expires }
}

/** The tag of a saved clip after its file was deleted: the clip plays from
 *  its `url` again, and a clip with no `url` has no source any more. */
export function unsavedMediaTag<T extends MediaTagData>(tag: T): T {
  return { ...tag, src: tag.url, expires: tag.url === null ? null : tag.expires }
}

// The fetch link of a tag's attributes: an `https:` link with no space, and
// a valid end. Else none: a link that Dez cannot send is no link.
function fetchLink(url: string | undefined, expires: string | undefined): Pick<MediaTagData, 'fetchUrl' | 'fetchExpires'> {
  if (url === undefined || !/^https:\/\/\S+$/i.test(url) || expires === undefined || Number.isNaN(Date.parse(expires))) return { fetchUrl: null, fetchExpires: null }
  return { fetchUrl: url, fetchExpires: expires }
}

// The tag that is the whole of `line`; null when the line is not a tag. An
// attribute with an empty value reads as one that is not there.
function readTag(line: string): MediaTagData | null {
  const match = TAG_LINE.exec(line)
  if (!match) return null
  const attributes = markerAttributes(match[2])
  const id = attributes.get('id')
  const type = attributes.get('type')
  if (id === undefined || !MEDIA_ID.test(id) || type === undefined || type.trim() === '') return null
  const other: MediaTagAttribute[] = []
  for (const [name, value] of attributes) {
    if (!FIELD_ATTRIBUTES.some((field) => field === name)) other.push({ name, value })
  }
  return {
    kind: match[1] as MediaTagKind,
    id,
    type,
    src: attributes.get('src') || null,
    url: attributes.get('url') || null,
    expires: attributes.get('expires') || null,
    ...fetchLink(attributes.get('fetch-url'), attributes.get('fetch-expires')),
    other,
  }
}

/** The media tags in a text whose linked paths count by `rule`, in order.
 *  A tag in code is text, so it is not here, unless `options.inCode` is
 *  set (see the top of this file). */
export function findMediaTags(text: string, rule: LinkedPathRule, options: { inCode?: boolean } = {}): MediaTag[] {
  return findLineTags(text, TAG_PREFIX, readTag, rule, options)
}

/** A text as its plain-text and media tag pieces, in order, with the tags
 *  of `findMediaTags`. Empty text pieces are left out; whitespace is
 *  kept. */
export function splitMediaTags(text: string, rule: LinkedPathRule, options: { inCode?: boolean } = {}): MediaTextPiece[] {
  return splitLineTags(text, 'media', findMediaTags(text, rule, options))
}

/** A text as a provider gets it: each media tag in its request form
 *  (`mediaTagRequestText`), also a tag in code (see the top of this file),
 *  and the rest as it is. Give it the whole text of a section: a tag
 *  counts only at a line start of that text. */
export function mediaTagsForRequest(text: string): string {
  return splitMediaTags(text, 'user', { inCode: true }).map((piece) => (piece.kind === 'text' ? piece.text : mediaTagRequestText(piece.tag))).join('')
}

/** The text that stands for a clip of each kind in history previews and
 *  Markdown text. The notes of a compaction for people add the id
 *  (`ASSET_ID_LABELS`, compactionNotes.ts). */
export const MEDIA_TAG_LABELS: Readonly<Record<MediaTagKind, string>> = {
  audio: '[audio]',
  video: '[video]',
}

/** A text whose linked paths count by `rule`, with each media tag replaced
 *  by the text that `label` gives for its kind and its id: the label of its
 *  kind when there is none. A tag in code stays as its text. */
export function labelMediaTags(text: string, rule: LinkedPathRule, label: (kind: MediaTagKind, id: string) => string = (kind) => MEDIA_TAG_LABELS[kind]): string {
  return splitMediaTags(text, rule).map((piece) => (piece.kind === 'text' ? piece.text : label(piece.tag.kind, piece.tag.id))).join('')
}

// `target` as the destination of a Markdown link. CommonMark takes a plain
// destination only with no space, control char, `<`, or unbalanced paren;
// any other one goes in `<…>`, where `\` escapes `<`, `>`, and `\`. No
// destination can hold a line break: null for such a target.
function linkDestination(target: string): string | null {
  if (/[\r\n]/.test(target)) return null
  if (/^[^\s()<>\\\p{Cc}]+$/u.test(target)) return target
  return `<${target.replace(/[\\<>]/g, '\\$&')}>`
}

/** A text for people to read (Copy Markdown, Save As Markdown), with each
 *  media tag as a Markdown link, `[video](<target>)`: to the saved file or
 *  the linked file when the clip has one, else to the provider's URL when
 *  it has one. A clip with neither gives only its label: a temp copy is
 *  not a lasting target. A tag in code stays as its text. */
export function mediaTagsAsLinks(text: string, rule: LinkedPathRule): string {
  return splitMediaTags(text, rule).map((piece) => {
    if (piece.kind === 'text') return piece.text
    const { kind, src, url } = piece.tag
    const target = src !== null && (isSavedMediaPath(src) || isLinkedMediaPath(src)) ? src : url
    const destination = target === null ? null : linkDestination(target)
    return destination === null ? MEDIA_TAG_LABELS[kind] : `${MEDIA_TAG_LABELS[kind]}(${destination})`
  }).join('')
}
