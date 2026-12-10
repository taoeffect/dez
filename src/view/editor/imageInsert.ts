import sbp from '@sbp/sbp'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, dropCursor } from '@codemirror/view'
import { SENTINEL_CHAR } from '../../model/chat/content'
import { DATA_FILE_EXTENSIONS, MAX_DATA_FILE_BYTES, dataFileExtension, type DataFileExtension } from '../../model/chat/dataFiles'
import { fontTypeOfBytes } from '../../model/chat/fileSignatures'
import { fontNameFacts } from '../../model/chat/fontNames'
import { FONT_FILE_EXTENSIONS, FONT_TAG_NAME, MAX_FONT_FILE_BYTES, fontTagText, isFontFileName, type FontType } from '../../model/chat/fontTags'
import { wholeImageDrawing, type DrawnImage } from '../../model/chat/imageDrawing'
import { requestParts } from '../../model/chat/incognito'
import { imageMarkdown, isImageMediaType, isLinkedImagePath, type ImageMediaType } from '../../model/chat/images'
import { CLIP_FILE_EXTENSIONS, FileTooLargeError, MAX_SAVED_CLIP_BYTES, storableClip } from '../../model/chat/mediaFiles'
import { newMediaIds, pastedMediaIdChanges } from '../../model/chat/mediaIds'
import { MEDIA_TAG_NAMES, isLinkedMediaPath, mediaTagText, type MediaTagKind } from '../../model/chat/mediaTags'
import type { SavedAppFile } from '../../model/tools/appBridge'
import { byteSizeText } from '../../utils/byteSize'
import { errorText, rawErrorText } from '../../utils/errorText'
import { fileNameOf } from '../../utils/fileName'
import { seriesText } from '../../utils/seriesText'
import { SECTION_SEP, sectionsField } from '../thread/cmEditor'
import { focusKeepingScroll } from './focus'
import { addPendingRange, pendingRange, pendingRanges, removePendingRange, type DocRange } from './pendingRanges'
import { replyLocked, showReplyLockToast } from './replyLock'

interface StorableImage {
  bytes: Uint8Array
  mediaType: ImageMediaType
}

/** The kind and the media type of a clip file (`storableClip`). */
interface StorableClip {
  kind: MediaTagKind
  type: string
}

/** A pasted or dropped file that Dez added: the absolute path of a stored
 *  or linked image or clip (with the kind and media type of a clip), the
 *  absolute path of a stored font (with its type and its name:
 *  `dez.controller/fonts/save`), or the text of the copy of a data file in
 *  the work folder of the conversation (`/work/data-1.csv`,
 *  `dez.controller/dataFiles/save`). */
type AddedFile =
  | { kind: 'image', path: string }
  | { kind: 'clip', path: string, clip: StorableClip }
  | { kind: 'font', path: string, type: FontType, name: string | null }
  | { kind: 'data', path: string }

/** What a pasted or dropped file is to Dez. */
type FileKind = AddedFile['kind']

/** What Dez adds a pasted or dropped file as (`filePlan`, `pathPlan`). */
type AddPlan =
  | { kind: 'image' }
  | { kind: 'clip', clip: StorableClip }
  | { kind: 'font' }
  | { kind: 'data', extension: DataFileExtension }

/** The name of each kind of file in the texts for the user. */
const KIND_NAMES: Readonly<Record<FileKind, string>> = { image: 'image', clip: 'clip', font: 'font', data: 'data file' }

const CLIP_EXTENSIONS_TEXT = seriesText(CLIP_FILE_EXTENSIONS, 'or')
const FONT_EXTENSIONS_TEXT = seriesText(FONT_FILE_EXTENSIONS, 'or')
const DATA_EXTENSIONS_TEXT = seriesText(DATA_FILE_EXTENSIONS, 'or')

/** The dropped files, by path, that are read as images. A dropped file can
 *  be large, so a file that is no image, no clip (`storableClip`), no font
 *  (`isFontFileName`), and no data file (`dataFileExtension`) is left out
 *  without being read. */
const IMAGE_FILE_PATH = /\.(?:png|jpe?g|jfif|gif|webp|bmp|tiff?|avif|svg|ico|heic|heif|jxl)$/i

/** The start of every text that has an id of the one id sequence: an image
 *  reference, a media tag of each kind, and a font tag. */
const ASSET_STARTS: readonly string[] = ['![', ...[...MEDIA_TAG_NAMES, FONT_TAG_NAME].map((name) => `<${name}`)]

/** Gives each image reference, media tag, and font tag that a paste or a
 *  drop brings into the doc an id of its own (`pastedMediaIdChanges`), in
 *  the same transaction, so one undo removes the paste and its ids. This
 *  covers every paste and drop path: the Dez clipboard paste and the
 *  plain-text paste (ThreadEditor.vue), which bring the ids of the tab that
 *  the text was copied in, and CodeMirror's own paste and text drop. The
 *  files that `insertFiles` puts in have new ids already, so they keep
 *  them. A text drag inside the doc is a `move.drop`: its assets keep their
 *  ids. */
const pastedMediaIds = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop'))) return tr
  const pasted: DocRange[] = []
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    if (toB > fromB) pasted.push({ from: fromB, to: toB })
  })
  // Only a paste with an image reference, a media tag, or a font tag needs
  // the whole-doc scan.
  const holdsAsset = pasted.some(({ from, to }) => {
    const text = tr.newDoc.sliceString(from, to)
    return ASSET_STARTS.some((start) => text.includes(start))
  })
  if (!holdsAsset) return tr
  const changes = pastedMediaIdChanges(tr.newDoc.toString(), pasted)
  return changes.length === 0 ? tr : [tr, { changes, sequential: true }]
})

function hasFiles(data: DataTransfer | null): data is DataTransfer {
  return data?.types.includes('Files') ?? false
}

/** The files of a paste or a drop. Some clipboards list an image only in
 *  `items`, not in `files`. */
function transferredFiles(data: DataTransfer): File[] {
  if (data.files.length > 0) return Array.from(data.files)
  return Array.from(data.items).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null
    return file ? [file] : []
  })
}

function showNotAddedToast(kind: FileKind, message: string): void {
  const name = KIND_NAMES[kind]
  sbp('dez.ui/toast', 'app-global', { title: `${name[0].toUpperCase()}${name.slice(1)} not added`, message, variant: 'warning', duration: 8000 })
}

/** The kinds of pasted or dropped files that Dez takes only up to a size. */
type CappedKind = Exclude<FileKind, 'image'>

/** The size limit of each capped kind: the largest file that Dez takes,
 *  the text of the limit in the toast (before "of up to <size>"), and what
 *  the user can do with a larger file. A clip has the limit of the clips
 *  that Dez stores (`MAX_SAVED_CLIP_BYTES`, the limit of Save too). */
const SIZE_LIMITS: Readonly<Record<CappedKind, { maxBytes: number, limitText: string, advice: string }>> = {
  clip: {
    maxBytes: MAX_SAVED_CLIP_BYTES,
    limitText: 'Dez stores clips',
    advice: 'Make the clip smaller with another app (shorter, or at a lower quality), and add it again.',
  },
  font: {
    maxBytes: MAX_FONT_FILE_BYTES,
    limitText: 'Dez adds font files',
    advice: 'Use a smaller font file (one face, with fewer scripts), and add it again.',
  },
  data: {
    maxBytes: MAX_DATA_FILE_BYTES,
    limitText: 'Dez adds data files',
    advice: 'Leave out the rows or the fields that the model does not need, or split the file, and add it again.',
  },
}

/** The warning for a file of `kind` that is larger than Dez takes
 *  (`SIZE_LIMITS`). */
function showTooLargeToast(kind: CappedKind, name: string, size: number): void {
  const { maxBytes, limitText, advice } = SIZE_LIMITS[kind]
  showNotAddedToast(kind, `Dez cannot add ${name || `the ${KIND_NAMES[kind]}`}: the file is ${byteSizeText(size)}, and ${limitText} of up to ${byteSizeText(maxBytes)}. ${advice}`)
}

/** The warning for a font file whose bytes are no font that Dez can use
 *  (`fontTypeOfBytes`). */
function showNotAFontToast(name: string): void {
  showNotAddedToast('font', `Dez cannot add ${name || 'the font file'}: the file is no TrueType or OpenType font. `
    + `Dez takes one font in a ${FONT_EXTENSIONS_TEXT} file, not a font collection (ttc) or a web font (woff, woff2). `
    + `Save the font as a ${FONT_EXTENSIONS_TEXT} file with a font app, and add it again.`)
}

/** The file that `source` gives (null: its read showed a toast) and its
 *  bytes, for a pasted or dropped clip, font, or data file. A file that is
 *  larger than Dez takes for `kind` (`SIZE_LIMITS`) is not read. Null,
 *  after a warning toast, when the file is too large or cannot be read. */
async function cappedFileBytes(source: File | Promise<File | null>, kind: CappedKind): Promise<{ file: File, bytes: Uint8Array } | null> {
  const file = await source
  if (!file) return null
  if (file.size > SIZE_LIMITS[kind].maxBytes) {
    showTooLargeToast(kind, file.name, file.size)
    return null
  }
  try {
    return { file, bytes: new Uint8Array(await file.arrayBuffer()) }
  } catch (error) {
    console.error(`Failed to read the ${KIND_NAMES[kind]}:`, error)
    showNotAddedToast(kind, errorText(
      `Dez cannot read ${file.name || `the ${KIND_NAMES[kind]}`}: the file was moved or deleted, or Dez has no permission to read it. Check the file, and add it again.`,
      rawErrorText(error),
    ))
    return null
  }
}

/** The bytes to store for an image file: the file as it is for a type that
 *  Dez stores (`isImageMediaType`, SVG too), else a PNG of any other image
 *  that the webview can decode (BMP, TIFF, AVIF, …), whole and at its own
 *  size. Null, after a warning toast, when the file cannot be read or
 *  decoded. */
async function storableImage(file: File): Promise<StorableImage | null> {
  try {
    if (isImageMediaType(file.type)) return { bytes: new Uint8Array(await file.arrayBuffer()), mediaType: file.type }
    // Never null: the plan gives a drawing for every size.
    const png = await sbp('dez.controller/images/redraw', file, wholeImageDrawing, 'image/png') as DrawnImage
    return { bytes: png.bytes, mediaType: png.mediaType }
  } catch (error) {
    console.error('Failed to read the image:', error)
    showNotAddedToast('image', errorText(
      `Dez cannot read ${file.name || 'the image'} (${file.type}). The file can be damaged, or of a type that Dez cannot read. Save it as a PNG or JPEG file, and add it again.`,
      rawErrorText(error),
    ))
    return null
  }
}

/** Stores one image file, or the file that `source` gives. Null when it was
 *  not stored; the user has seen a toast. */
async function storeImage(source: File | Promise<File | null>): Promise<AddedFile | null> {
  const file = await source
  if (!file) return null
  const image = await storableImage(file)
  if (!image) return null
  try {
    return { kind: 'image', path: await sbp('dez.controller/images/save', image.bytes, image.mediaType) as string }
  } catch {
    // The save selector has logged the error and shown a toast.
    return null
  }
}

/** Stores one clip file, or the file that `source` gives, as a clip of
 *  `clip` in the pasted clip folder of its kind. A file that is larger than
 *  the clips that Dez stores is not read. Null when it was not stored; the
 *  user has seen a toast. */
async function storeClip(source: File | Promise<File | null>, clip: StorableClip): Promise<AddedFile | null> {
  const bytes = (await cappedFileBytes(source, 'clip'))?.bytes
  if (!bytes) return null
  try {
    const path = await sbp('dez.controller/media/save', { kind: clip.kind, type: clip.type, src: null, url: null }, { bytes }) as string
    return { kind: 'clip', path, clip }
  } catch {
    // The save selector has logged the error and shown a toast.
    return null
  }
}

/** Stores one font file, or the file that `source` gives, in the font
 *  folder (`dez.controller/fonts/save`), with the type of its bytes and the
 *  name from its own tables (`fontNameFacts`), never the name of the file.
 *  A file that is larger than `MAX_FONT_FILE_BYTES` is not read, and one
 *  whose bytes are no single font (`fontTypeOfBytes`) is not stored: no
 *  tool and no card could use it, and a model cannot read a font file to
 *  see that it is broken. Null when it was not stored; the user has seen a
 *  toast. */
async function storeFont(source: File | Promise<File | null>): Promise<AddedFile | null> {
  const read = await cappedFileBytes(source, 'font')
  if (!read) return null
  const { file, bytes } = read
  const type = fontTypeOfBytes(bytes)
  if (type === null) {
    showNotAFontToast(file.name)
    return null
  }
  const { name } = fontNameFacts(bytes)
  try {
    return { kind: 'font', path: await sbp('dez.controller/fonts/save', bytes, type) as string, type, name }
  } catch {
    // The save selector has logged the error and shown a toast.
    return null
  }
}

/** Copies one data file, or the file that `source` gives, into the work
 *  folder of the conversation of the tab `tabId`
 *  (`dez.controller/dataFiles/save`). A file that is larger than
 *  `MAX_DATA_FILE_BYTES` is not read. Null when it was not copied; the user
 *  has seen a toast. */
async function storeData(source: File | Promise<File | null>, extension: DataFileExtension, tabId: string): Promise<AddedFile | null> {
  const bytes = (await cappedFileBytes(source, 'data'))?.bytes
  if (!bytes) return null
  try {
    return { kind: 'data', path: await sbp('dez.controller/dataFiles/save', tabId, bytes, extension) as string }
  } catch {
    // The save selector has logged the error and shown a toast.
    return null
  }
}

/** What Dez adds a pasted file or a file of an HTML5 drop as: an image
 *  (any `image/` type), a clip (`storableClip`), a font (`isFontFileName`),
 *  or a data file (`dataFileExtension`). Null for any other file, which Dez
 *  leaves out. */
function filePlan(file: File): AddPlan | null {
  if (file.type.startsWith('image/')) return { kind: 'image' }
  return nonImagePlan(file.type, file.name)
}

/** What Dez adds a file of a native drop as, by its path: an image by its
 *  extension (`IMAGE_FILE_PATH`), or a clip, a font, or a data file, as
 *  `filePlan`. */
function pathPlan(path: string): AddPlan | null {
  if (IMAGE_FILE_PATH.test(path)) return { kind: 'image' }
  return nonImagePlan('', path)
}

// What Dez adds a file that is no image as, by its media type `type` (empty
// when not known) and its name `name`: a clip, a font, or a data file.
function nonImagePlan(type: string, name: string): AddPlan | null {
  const clip = storableClip(type, name)
  if (clip) return { kind: 'clip', clip }
  if (isFontFileName(name)) return { kind: 'font' }
  const extension = dataFileExtension(name)
  return extension && { kind: 'data', extension }
}

/** Starts to store a pasted file as `plan` tells; a data file goes into
 *  the work folder of the conversation of the tab `tabId`. */
function storeFile(file: File, plan: AddPlan, tabId: string): Promise<AddedFile | null> {
  if (plan.kind === 'image') return storeImage(file)
  if (plan.kind === 'clip') return storeClip(file, plan.clip)
  if (plan.kind === 'font') return storeFont(file)
  return storeData(file, plan.extension, tabId)
}

/** Gives the dropped file at `path` (or at the path that `path` gives;
 *  null: not known, or the drop must copy) as a linked file
 *  (src/model/chat/linkedFiles.ts), the image or the clip `clip` (null: an
 *  image), when its path has the linked form and it is not in a temp folder
 *  or a folder of Dez (`dez.controller/images/linkPath`); an image of a
 *  type that Dez converts to PNG has no linked form. The form test comes
 *  first, so a path that can never be linked makes no native call. Else
 *  gives the store that `store` starts, and Dez copies the file. A clip
 *  larger than the clips that Dez stores is not linked either: null, after
 *  a toast. `clipSize` is the size of the clip when the drop knows it;
 *  else Dez asks it. */
async function linkOrStore(path: string | null | Promise<string | null>, clip: StorableClip | null, store: () => Promise<AddedFile | null>, clipSize?: number): Promise<AddedFile | null> {
  const dropped = await path
  if (dropped === null || !(clip === null ? isLinkedImagePath(dropped) : isLinkedMediaPath(dropped))) return await store()
  if (await sbp('dez.controller/images/linkPath', dropped) === null) return await store()
  if (clip !== null) {
    let size: number | null
    try {
      size = clipSize ?? await sbp('dez.controller/images/fileSize', dropped) as number | null
    } catch (error) {
      // The copy reads the file, and tells the user why it cannot.
      console.error('Failed to read the size of a dropped clip:', error)
      return await store()
    }
    if (size !== null && size > MAX_SAVED_CLIP_BYTES) {
      showTooLargeToast('clip', fileNameOf(dropped), size)
      return null
    }
  }
  return clip === null ? { kind: 'image', path: dropped } : { kind: 'clip', path: dropped, clip }
}

/** Starts to add a file of an HTML5 drop (macOS), as `storeFile` does,
 *  but links an image or a clip when `pathOf` gives its path
 *  (`linkOrStore`). A clip's size is `file.size`: `pairDroppedFiles` gave
 *  only a path with that size. A font and a data file are always copied: a
 *  font tag names only a stored font (fontTags.ts), and the tools and the
 *  code of a model read a data file in the work folder only. */
function dropFile(file: File, plan: AddPlan, tabId: string, pathOf: () => Promise<string | null>): Promise<AddedFile | null> {
  if (plan.kind === 'image') return linkOrStore(pathOf(), null, () => storeImage(file))
  if (plan.kind === 'font') return storeFont(file)
  if (plan.kind === 'data') return storeData(file, plan.extension, tabId)
  const { clip } = plan
  return linkOrStore(pathOf(), clip, () => storeClip(file, clip), file.size)
}

/** Whether a drop at `pos` may link its files: only when `pos` is in a user
 *  section. A linked path counts only in a user section (linkedFiles.ts),
 *  so a file dropped into an agent section is copied, or it would show as
 *  its source text and go to no request. The section of `pos` is the count
 *  of the separators before it; a drop on a separator line goes into that
 *  section too (`insertionText`). With no `sectionsField`, a drop copies. */
function dropMayLink(state: EditorState, pos: number): boolean {
  const index = state.sliceDoc(0, pos).split(SECTION_SEP).length - 1
  return state.field(sectionsField, false)?.[index]?.role === 'user'
}

/** Reads a dropped file by its path; a clip, a font, or a data file only
 *  when it is not larger than Dez takes (`SIZE_LIMITS`). Null, after a
 *  warning toast, when it cannot be read or is too large. */
async function readDroppedFile(path: string, kind: FileKind): Promise<File | null> {
  try {
    return await sbp('dez.controller/images/readFile', path, kind === 'image' ? {} : { maxBytes: SIZE_LIMITS[kind].maxBytes }) as File
  } catch (error) {
    console.error(`Failed to read the dropped ${KIND_NAMES[kind]}:`, error)
    if (error instanceof FileTooLargeError && kind !== 'image') {
      showTooLargeToast(kind, fileNameOf(path), error.size)
    } else {
      showNotAddedToast(kind, errorText(
        `Dez cannot read ${fileNameOf(path)}: the file was moved or deleted, or Dez has no permission to read it. Check the file, and drop it again.`,
        rawErrorText(error),
      ))
    }
    return null
  }
}

/** Starts to add a dropped file by its path, as `plan` tells: an image or
 *  a clip linked (when `mayLink`) or stored (`linkOrStore`), a font stored,
 *  or a data file copied into the work folder of the conversation of the
 *  tab `tabId`. */
function dropPath(path: string, plan: AddPlan, tabId: string, mayLink: boolean): Promise<AddedFile | null> {
  const linkPath = mayLink ? path : null
  if (plan.kind === 'image') return linkOrStore(linkPath, null, () => storeImage(readDroppedFile(path, 'image')))
  if (plan.kind === 'font') return storeFont(readDroppedFile(path, 'font'))
  if (plan.kind === 'data') return storeData(readDroppedFile(path, 'data'), plan.extension, tabId)
  const { clip } = plan
  return linkOrStore(linkPath, clip, () => storeClip(readDroppedFile(path, 'clip'), clip))
}

/** The text of an added image, clip, or font in the doc, with the id `id`:
 *  an image reference, a media tag, or a font tag. */
function assetText(file: Exclude<AddedFile, { kind: 'data' }>, id: string): string {
  if (file.kind === 'image') return imageMarkdown(file.path, [{ key: 'id', value: id }])
  if (file.kind === 'font') return fontTagText({ id, type: file.type, src: file.path, name: file.name, other: [] })
  const { clip, path } = file
  return mediaTagText({ kind: clip.kind, id, type: clip.type, src: path, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
}

/** The text that puts `text` (image references, media tags, font tags, and
 *  the paths of data files, or dropped links) in place of `from`..`to`, and
 *  the caret offset in it. With `ownLines` (a text that holds a media tag
 *  or a font tag, which is a tag only as a whole line: mediaTags.ts,
 *  fontTags.ts; or the path of a data file, which the text around it must
 *  not lengthen), the text gets lines of its own. So does it on a line with
 *  a sentinel (a section separator, a prompt pill), which shows no image
 *  (`findRenderedImages` in images.ts). This also keeps a drop on a role
 *  pill out of the separator line, which must hold only the separator. */
function insertionText(state: EditorState, { from, to }: DocRange, text: string, ownLines = false): { insert: string, caret: number } {
  const before = state.sliceDoc(state.doc.lineAt(from).from, from)
  const after = state.sliceDoc(to, state.doc.lineAt(to).to)
  if (!ownLines && !SENTINEL_CHAR.test(before + after)) return { insert: text, caret: text.length }
  const prefix = before ? '\n' : ''
  const suffix = after ? '\n' : ''
  return { insert: prefix + text + suffix, caret: prefix.length + text.length }
}

// The kinds of files counted in a text, as a list in a sentence: `images`,
// `images and clip`, `image, clips, font, and data file`.
function kindsText(files: readonly AddedFile[]): string {
  const words = (['image', 'clip', 'font', 'data'] as const).flatMap((kind) => {
    const count = files.filter((file) => file.kind === kind).length
    return count === 0 ? [] : [count === 1 ? KIND_NAMES[kind] : `${KIND_NAMES[kind]}s`]
  })
  return seriesText(words, 'and')
}

/** The title of a toast about added files that a paste or a drop did not
 *  insert, worded for the kinds of the files. */
function notInsertedTitle(stored: readonly AddedFile[]): string {
  const what = kindsText(stored)
  return `${what[0].toUpperCase()}${what.slice(1)} not inserted`
}

/** The warning for added files that a paste or a drop did not insert,
 *  worded for the kinds of the files. */
function showNotInsertedToast(stored: readonly AddedFile[], userEvent: 'input.paste' | 'input.drop'): void {
  const what = kindsText(stored)
  const one = stored.length === 1
  sbp('dez.ui/toast', 'app-global', {
    title: notInsertedTitle(stored),
    message: `The conversation changed while the ${what} ${one ? 'was' : 'were'} being added, so Dez did not insert ${one ? 'it' : 'them'}. `
      + `${userEvent === 'input.paste' ? 'Paste' : 'Drop'} ${one ? 'it' : 'them'} again.`,
    variant: 'warning',
    duration: 8000,
  })
}

/** Waits for the stores and links of the files of a paste or a drop
 *  (`storeFile`, `dropFile`, `dropPath`), then puts the image references,
 *  the media tags, the font tags, and the data file paths of the added
 *  files (one per line, in file order) in place of `range` in one
 *  transaction, with the caret after them. The stores are async: the range
 *  follows the edits made meanwhile (`addPendingRange`), and when its text
 *  changed, the files go after it and the new text stays. When the view no
 *  longer shows the doc of the paste or drop (another tab, or a rebuilt
 *  state), or when a reply started meanwhile (`replyLocked`), the stored
 *  files stay stored (and linked files where they are) but are not
 *  inserted, and a toast says so. Each image, clip, and font
 *  gets its id at the dispatch (`newMediaIds`, from the doc as it is then),
 *  as a tag with no id is no tag; so two inserts in flight never take the
 *  same id. */
async function insertFiles(view: EditorView, stores: ReadonlyArray<Promise<AddedFile | null>>, range: DocRange, userEvent: 'input.paste' | 'input.drop'): Promise<void> {
  const replacedText = view.state.sliceDoc(range.from, range.to)
  const id = addPendingRange(view, range)
  const stored = (await Promise.all(stores)).filter((file) => file !== null)
  const pending = pendingRange(view.state, id)
  if (!pending) {
    if (stored.length > 0) showNotInsertedToast(stored, userEvent)
    return
  }
  if (stored.length === 0 || replyLocked(view.state)) {
    view.dispatch({ effects: removePendingRange(id) })
    if (stored.length > 0) showReplyLockToast(view.dom, notInsertedTitle(stored))
    return
  }
  // An edit during the save that replaced the selection (typing, a text
  // paste, another file paste) maps the range onto its own new text
  // (ChangeDesc.mapPos): keep that text, and put the files after it.
  const target = view.state.sliceDoc(pending.from, pending.to) === replacedText ? pending : { from: pending.to, to: pending.to }
  // A data file takes no id: it is no asset.
  const ids = newMediaIds([view.state.doc.toString()], stored.filter((file) => file.kind !== 'data').length)
  let assetIndex = 0
  const text = stored.map((file) => (file.kind === 'data' ? file.path : assetText(file, ids[assetIndex++]))).join('\n')
  const { insert, caret } = insertionText(view.state, target, text, stored.some((file) => file.kind !== 'image'))
  view.dispatch({
    changes: { from: target.from, to: target.to, insert },
    selection: { anchor: target.from + caret },
    effects: removePendingRange(id),
    scrollIntoView: true,
    userEvent,
  })
}

/** Puts a file that the page of a shown app saved
 *  (`dez.controller/apps/saveAsset`) at the end of the conversation, as a
 *  paste of the user does, and gives its new id. The file gets lines of
 *  its own, after the text of the message that the user writes. The page
 *  of the app can save at any time, so the caret follows the file only
 *  when it was at the end of the text, and the view does not scroll: the
 *  user can read or write at another place. */
export function insertSavedFile(view: EditorView, { path, kind, type }: SavedAppFile): string {
  const end = view.state.doc.length
  const [id] = newMediaIds([view.state.doc.toString()], 1)
  const text = assetText(kind === 'image' ? { kind, path } : { kind: 'clip', path, clip: { kind, type } }, id)
  const { insert, caret } = insertionText(view.state, { from: end, to: end }, text, true)
  const { main } = view.state.selection
  view.dispatch({
    changes: { from: end, insert },
    ...(main.empty && main.head === end && { selection: { anchor: end + caret } }),
    userEvent: 'input.paste',
  })
  return id
}

/** The files of one paste or drop that Dez adds (`items`, each with what
 *  `planOf` tells Dez to add it as), the tab of the event, and whether an
 *  item is of no kind that Dez adds. The data files go into the work folder
 *  of the conversation of the tab of the event: the active tab, whose doc
 *  the view shows (as `addPendingRange`). An incognito tab takes none, as
 *  its requests offer no Dez tools that could read them (`requestParts`):
 *  they are left out unread, after one toast, and `refused` tells it. */
function filesToAdd<T>(items: readonly T[], planOf: (item: T) => AddPlan | null): {
  adds: Array<{ item: T, index: number, plan: AddPlan }>
  tabId: string
  unsupported: boolean
  refused: boolean
} {
  const tabId = sbp('dez.model/tabs/activeId') as string
  const plans = items.map(planOf)
  const refused = plans.some((plan) => plan?.kind === 'data')
    && !requestParts({ incognito: sbp('dez.model/tabs/incognito', tabId) as boolean }).dezTools
  if (refused) {
    showNotAddedToast('data', 'An incognito tab sends no Dez tools, so no model can read a data file in it. Add the file in a tab that is not incognito.')
  }
  const adds = plans.flatMap((plan, index) => (plan === null || (refused && plan.kind === 'data') ? [] : [{ item: items[index], index, plan }]))
  return { adds, tabId, unsupported: plans.includes(null), refused }
}

/** A paste with no plain text and with image, clip, font, or data files
 *  puts them in place of the main selection; other files are left out.
 *  Plain text wins, so that an app that copies text and a picture of it (an
 *  office app) pastes text: the text paste (ThreadEditor.vue, or
 *  CodeMirror's own) takes it. Other paste data is left to CodeMirror. With
 *  many selections only the main one gets the files. */
export function pasteFiles(event: ClipboardEvent, view: EditorView): boolean {
  // CodeMirror's own paste takes it, and does nothing.
  if (replyLocked(view.state)) return false
  const data = event.clipboardData
  if (!data || data.getData('text/plain')) return false
  const { adds, tabId, refused } = filesToAdd(transferredFiles(data), filePlan)
  if (adds.length === 0) return refused
  const { from, to } = view.state.selection.main
  void insertFiles(view, adds.map(({ item, plan }) => storeFile(item, plan, tabId)), { from, to }, 'input.paste')
  return true
}

function showUnsupportedDropToast(): void {
  sbp('dez.ui/toast', 'app-global', {
    message: 'Only images, audio and video clips, fonts, and data files can be dropped into a conversation. '
      + `Clips must be ${CLIP_EXTENSIONS_TEXT} files, fonts ${FONT_EXTENSIONS_TEXT} files, and data files ${DATA_EXTENSIONS_TEXT} files.`,
    duration: 8000,
  })
}

/** A drop of files puts the image, clip, font, and data files at the drop
 *  point, and leaves out every other file with a toast. CodeMirror's own
 *  drop would insert each file as text, so a file drop never reaches it. A
 *  drag with no files (text dragged in the editor) is CodeMirror's. The
 *  drop event gives no paths, so they are read once per drop, and only
 *  when the drop has an image or a clip and may link it (`dropMayLink`,
 *  `dez.controller/images/droppedFilePaths`). While a reply runs, the
 *  window refuses a file drag (`dragover` of `filePasteAndDrop`). */
export function dropFiles(event: DragEvent, view: EditorView): boolean {
  // CodeMirror's own drop takes it, and does nothing.
  if (replyLocked(view.state)) return false
  const data = event.dataTransfer
  if (!hasFiles(data)) return false
  const files = transferredFiles(data)
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
  const mayLink = dropMayLink(view.state, pos)
  let paths: Promise<(string | null)[]> | undefined
  const { adds, tabId, unsupported } = filesToAdd(files, filePlan)
  const stores = adds.map(({ item, index, plan }) => dropFile(item, plan, tabId, async () => {
    if (!mayLink) return null
    paths ??= sbp('dez.controller/images/droppedFilePaths', files) as Promise<(string | null)[]>
    return (await paths)[index]
  }))
  if (files.length === 0 || unsupported) showUnsupportedDropToast()
  if (stores.length > 0) {
    focusKeepingScroll(view)
    void insertFiles(view, stores, { from: pos, to: pos }, 'input.drop')
  }
  return true
}

/** A drop from Tauri's native file drop (Linux only: tauri.linux.conf.json,
 *  see run() in src-tauri/src/lib.rs), at `point` in the page. As in
 *  `dropFiles`, the image, clip, font, and data files go to the drop point
 *  and every other file is left out with a toast; the images and clips are
 *  linked (in a user section only: `dropMayLink`), or read by path
 *  (`dropPath`). wry passes a URI that is not a `file://` URI as it is: a
 *  drop with no local path (a link dragged from a browser) goes in as
 *  text, as WebKit's own drop does. While a reply runs, a drop does
 *  nothing, as a drop on a read-only doc. */
export function dropFilePaths(view: EditorView, paths: readonly string[], point: { x: number, y: number }): void {
  if (paths.length === 0 || replyLocked(view.state)) return
  const pos = view.posAtCoords(point, false)
  focusKeepingScroll(view)
  const localPaths = paths.filter((path) => path.startsWith('/'))
  if (localPaths.length === 0) {
    const { insert, caret } = insertionText(view.state, { from: pos, to: pos }, paths.join('\n'))
    view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + caret }, scrollIntoView: true, userEvent: 'input.drop' })
    return
  }
  const mayLink = dropMayLink(view.state, pos)
  const { adds, tabId, unsupported } = filesToAdd(localPaths, pathPlan)
  const stores = adds.map(({ item, plan }) => dropPath(item, plan, tabId, mayLink))
  if (unsupported || localPaths.length < paths.length) showUnsupportedDropToast()
  if (stores.length > 0) void insertFiles(view, stores, { from: pos, to: pos }, 'input.drop')
}

/** Paste and drop of images, clips, fonts, and data files for the thread
 *  editor (`buildState()` in `ThreadEditor.vue`), and the ids of the
 *  images, clips, and fonts that a paste or a drop brings in. The window
 *  refuses file drops outside the editor (AppLayout.vue). */
export function filePasteAndDrop(): Extension {
  return [
    pendingRanges(),
    pastedMediaIds,
    dropCursor(),
    EditorView.domEventHandlers({
      paste: pasteFiles,
      // Accepts a file drag over the text. The window refuses the ones that
      // no handler accepts, and so the drags of a conversation whose reply
      // runs.
      dragover(event, view) {
        if (replyLocked(view.state) || !hasFiles(event.dataTransfer)) return false
        event.dataTransfer.dropEffect = 'copy'
        return true
      },
      drop: dropFiles,
    }),
  ]
}
