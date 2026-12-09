import { ExplainedError } from '../../utils/errorText'
import { STORED_FONT_PATH_END_SOURCE, storedFontFile } from './fontTags'
import { IMAGE_DESTINATION_SOURCE, IMAGE_METADATA_SOURCE, IMAGE_PATH_END_SOURCE, LINKED_IMAGE_PATH_SOURCE, UNCLOSED_IMAGE_REFERENCE_SOURCE, imageMetadataForRequest, isImagePath } from './images'
import { MEDIA_CACHE_PATH_END_SOURCE, MEDIA_TAG_KINDS, SAVED_MEDIA_PATH_END_SOURCES, isSavedMediaPath, type MediaTagKind } from './mediaTags'
import { SHOWN_PICTURE_PATH_END_SOURCE } from './shownPictures'

// The paths of the files that Dez stores, in the text of a conversation.
//
// A provider must never get the path of a file that Dez stores or links:
// it holds the user's name and folders. The stored files are the images
// (images.ts), the saved clips, the temp copies of clips (mediaTags.ts), the
// fonts (fontTags.ts), and the copies of the pictures that tools showed
// (shownPictures.ts); the linked files are the dropped files that Dez reads
// in place (linkedFiles.ts). Every request text goes through
// `withoutStoredFilePaths`.
// It also takes the model mark out of an image reference: the name of a
// model that made an image is for the view only (assetModels.ts).

// The start of the end of every path in the app folder, on any machine and
// in any home: `$HOME/.config/dez/` (`base_dir()` in persistence.rs). Many
// web projects have an `assets/images` folder too (Angular, Rails, Hugo);
// the scrub leaves their paths as they are, so code and commands go to the
// model as the user wrote them.
const APP_FOLDER_SOURCE = String.raw`\/\.config\/dez\/`

// The end of every path that Dez writes into a conversation, and the word
// that stands for such a path in a text for a provider. The temp copies are
// in the OS cache folder, whose place is not known here, so their end is
// only their own folders. A new folder of stored files that no entry covers
// gets one here, or its paths go to providers; the cleanup needs it too
// (`STORED_FILE_FOLDERS` and `storedFilePath`, unusedFiles.ts).
//
// The last entry is the folder of the apps (model/tools/appsTool.ts). Dez
// writes no such path into a conversation: a tool names a file of an app
// by its virtual path (`/apps/<app>/main.ts`). But the code of an app knows
// the real path of its folder and can write it into a file of the app,
// which `apps read` then shows. The entry ends at the folder itself, so the
// rest of the path stays and reads as the virtual path. Its look-ahead is
// no group, and it keeps a folder next to it (`apps-old`) as it is.
const STORED_FILE_PATH_ENDS: readonly { source: string, standIn: string }[] = [
  { source: `${APP_FOLDER_SOURCE}${IMAGE_PATH_END_SOURCE}`, standIn: 'image' },
  { source: `${APP_FOLDER_SOURCE}${SHOWN_PICTURE_PATH_END_SOURCE}`, standIn: 'image' },
  { source: `${APP_FOLDER_SOURCE}${SAVED_MEDIA_PATH_END_SOURCES.audio}`, standIn: 'audio' },
  { source: `${APP_FOLDER_SOURCE}${SAVED_MEDIA_PATH_END_SOURCES.video}`, standIn: 'video' },
  { source: String.raw`\/${MEDIA_CACHE_PATH_END_SOURCE}`, standIn: 'media' },
  { source: `${APP_FOLDER_SOURCE}${STORED_FONT_PATH_END_SOURCE}`, standIn: 'font' },
  { source: `${APP_FOLDER_SOURCE}apps(?![A-Za-z0-9._-])`, standIn: '/apps' },
]
// One capture group for each entry, in order, so a match tells its entry.
// The sources have no groups of their own.
const STORED_FILE_PATH_END_SOURCE = STORED_FILE_PATH_ENDS.map(({ source }) => `(${source})`).join('|')
// A text holds a stored file path exactly when it holds one of these ends.
// Global for `matchAll` only, which copies the regex and keeps no state in it.
const STORED_FILE_PATH_END = new RegExp(STORED_FILE_PATH_END_SOURCE, 'g')
// Not global, so `test` keeps no `lastIndex` state between calls.
const ANY_STORED_FILE_PATH_END = new RegExp(STORED_FILE_PATH_END_SOURCE)
// A run of text with no bracket or line break, the chars that no image path
// holds.
const BRACKET_FREE_RUN = /[^\[\]\r\n]+/g

// The destination path of an image reference with a linked or a stored
// path, bare or in `<…>`, from its `](`: also of a reference that is not
// valid (the Backspace rule's `![id=a](/…/x.png`, the next Backspace's
// `![id=a](</…/x y.png`, the Delete rule's `[id=a](/…/x.png)`, bad
// metadata), of one in an agent section, where it is plain text, and of a
// markdown link to such a path. Group 1 is the `![` of a reference whose
// metadata (group 2, absent when empty) is valid: its model mark goes too.
const IMAGE_DESTINATION_PATH = new RegExp(String.raw`(?:(!\[)(${IMAGE_METADATA_SOURCE})?)?\]\(${IMAGE_DESTINATION_SOURCE}`, 'g')
// What is left of the path of a reference whose source Backspace deletes
// from its end, once the path has lost a char of its extension
// (`![id=a](/…/x.pn`). It needs the `!` and the metadata, so a markdown
// link (`[docs](/api "Title")`) and code (`f[0](/a b/)`) stay as they are.
// A reference that lost its `!` too (Delete before it, then Backspace into
// its path) goes as it is, as `(/…/x.png)` does after more Deletes: its
// shape is gone, and the scrub leaves a path in the user's own text.
const UNCLOSED_IMAGE_REFERENCE = new RegExp(UNCLOSED_IMAGE_REFERENCE_SOURCE, 'g')
// A linked or a stored image path right before `](`: the place of the path
// in the old form of a reference (`![<path>](id=a)`), which Dez reads no
// more, and the text of a markdown link. Its path must not go to a
// provider either.
const IMAGE_ALT_TEXT_PATH = new RegExp(String.raw`\[${LINKED_IMAGE_PATH_SOURCE}\]\(`, 'g')
// A media tag or a font tag, valid or not, from its name to the end of its
// line: a valid tag goes as its request form, with no `src`
// (`mediaTagsForRequest`, `fontTagsForRequest`), but a tag that the user
// broke goes as plain text. Group 1 is the word that stands for its `src`
// path: the kind of a clip, or `font`.
const SRC_TAG_LINE = new RegExp(String.raw`<dez:(${[...MEDIA_TAG_KINDS, 'font'].join('|')})\b[^\r\n]*`, 'g')
// An absolute path as a `src` value in a tag line: a linked clip, or a
// stored clip or font.
const TAG_SRC_PATH = /(\ssrc\s*=\s*")\/[^"]*"/g

/** True when a text holds the path of a file that Dez stores, in an image
 *  reference, in a media tag or a font tag, or in any other text. Linked
 *  paths do not count: Dez writes them only into image references and
 *  media tags. */
export function holdsStoredFilePath(text: string): boolean {
  return ANY_STORED_FILE_PATH_END.test(text)
}

/** A text for a provider, with each path of a file that Dez stores or
 *  links replaced by one word. The `src` path of a media tag line becomes
 *  the tag's kind (`audio` or `video`), also for a temp copy, and that of
 *  a font tag line `font`; any other such path becomes `image`, `audio`,
 *  `video`, `font`, or `media` (a temp copy).
 *  So an image reference goes as `![id=a](image)`, with its metadata as it
 *  is in the text less the model mark (`imageMetadataForRequest`), and a
 *  reference that is not valid (the Backspace rule's `![id=a](/…/x.png`,
 *  also after more Backspaces, as `![id=a](/…/x.p`, which loses its model
 *  mark too; bad metadata), a `src` path of a media tag line or a font
 *  tag line that is not valid, and, for a stored file, a bare path and a
 *  path in a metadata value lose their paths too. A text with no such
 *  path comes back as it is, so text-only request bodies keep their bytes
 *  (prompt cache), and so do the references that Dez wrote before the
 *  model mark.
 *
 *  A linked path is found only where Dez writes it, or wrote it: in the
 *  destination of an image reference (`](/…/x.png`, `](</…/x.png>`), in
 *  the alt text of the old form (`[/…/x.png](`), and as the `src` of a
 *  media tag. So the path of an image in a markdown link goes too, but a
 *  path that the user types in prose stays: it is the user's own text.
 *
 *  A stored path's start in prose is not known (a home folder can hold
 *  spaces), so each run with no bracket or line break loses all from its
 *  first `/` to the end of its last stored file path, whose word stands for
 *  it all: some prose, a URL, or another path before that path can go too,
 *  but never a part of a path. That is what a global regex for a whole path
 *  would replace, in linear time: such a regex rescans the rest of the run
 *  from each `/`, which took 0.5 s on a 200 KB base64 line. */
export function withoutStoredFilePaths(text: string): string {
  const unlinked = text
    .replace(IMAGE_DESTINATION_PATH, (_reference, bang: string | undefined, metadata: string | undefined) =>
      bang === undefined ? '](image' : `![${imageMetadataForRequest(metadata ?? '')}](image`)
    // Group 1 is `![<metadata>](`.
    .replace(UNCLOSED_IMAGE_REFERENCE, (_reference, start: string) => `![${imageMetadataForRequest(start.slice(2, -2))}](image`)
    .replace(IMAGE_ALT_TEXT_PATH, '[image](')
    .replace(SRC_TAG_LINE, (line, standIn: string) => line.replace(TAG_SRC_PATH, `$1${standIn}"`))
  if (!holdsStoredFilePath(unlinked)) return unlinked
  return unlinked.replace(BRACKET_FREE_RUN, (run) => {
    let last: RegExpExecArray | undefined
    for (const match of run.matchAll(STORED_FILE_PATH_END)) last = match
    if (!last) return run
    // Group `n` is the group of entry `n - 1`; only one group has a match.
    const { standIn } = STORED_FILE_PATH_ENDS[last.findIndex((group, index) => index > 0 && group !== undefined) - 1]
    return `${run.slice(0, run.indexOf('/'))}${standIn}${run.slice(last.index + last[0].length)}`
  })
}

/** The absolute path of a new file that Dez stores at `file`, a path in the
 *  app folder `appDir`, for the image reference, the media tag, or the font
 *  tag that names it. Every code that stores an image, a clip, or a font in
 *  the app folder gets its path here, before it writes the file. The
 *  recognizers take only an absolute path on one line, with no bracket,
 *  `<`, or `>` for an image (so not `./.config/dez` when $HOME is not set):
 *  a reference or a media tag with another path would show as plain text
 *  and never reach a model, and a font tag would name a missing font
 *  (`storedFontFile`). For such a path, this throws an `ExplainedError`
 *  that tells the user the fix. */
export function newStoredFilePath(appDir: string, file: string, kind: 'image' | MediaTagKind | 'font'): string {
  const path = `${appDir}/${file}`
  const recognized = kind === 'image' ? isImagePath(path) : kind === 'font' ? storedFontFile(path, appDir) !== null : isSavedMediaPath(path)
  if (recognized) return path
  const [files, refusedChars] = kind === 'image' ? ['images', '"[", "]", "<", ">", or a line break'] : [kind === 'font' ? 'fonts' : 'clips', 'a line break']
  throw new ExplainedError(`Dez cannot store ${files} in the Dez folder ${appDir}. The path of this folder must start with "/" and must not hold ${refusedChars}. Start Dez with a HOME environment variable that gives such a path.`)
}
