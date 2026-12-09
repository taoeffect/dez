import sbp from '@sbp/sbp'
import { STORED_FONT_FOLDER, fontExtension, storedFontFile, type FontType, type StoredFontFacts } from '../model/chat/fontTags'
import { newStoredFilePath } from '../model/chat/storedFilePaths'
import { ExplainedError, errorText, rawErrorText } from '../utils/errorText'
import { deleteFontPreview } from './fontPreviews'
import type { FileTree } from './nativeTypes'

// The stored fonts (src/model/chat/fontTags.ts): the copies of the font
// files that the user pastes or drops, in `STORED_FONT_FOLDER` of the app
// folder. Dez copies each font, and links none, so a font tag names a file
// of this folder or no font at all (`storedFontFile`).

export default sbp('sbp/selectors/register', {
  // Stores the bytes of a font file that the user pasted or dropped under a
  // new random name in the font folder, and returns the absolute path for
  // the `src` of its tag (`fontTagText`). The caller checked the bytes and
  // gives their type (`fontTypeOfBytes`, fileSignatures.ts), which names
  // the extension. The name of the user's file is never used: a request
  // must not hold it. A failure is logged, shows an error toast, and
  // rejects, so the caller inserts no tag.
  async 'dez.controller/fonts/save' (bytes: Uint8Array, type: FontType): Promise<string> {
    try {
      const file = `${STORED_FONT_FOLDER}/${crypto.randomUUID()}.${fontExtension(type)}`
      const path = newStoredFilePath(await sbp('dez.native/getAppDir') as string, file, 'font')
      await sbp('dez.native/saveAppFile', file, bytes)
      return path
    } catch (error) {
      console.error('Failed to save the font:', error)
      sbp('dez.ui/toast', 'app-global', {
        title: 'Could not add the font',
        message: error instanceof ExplainedError
          ? error.message
          : errorText('The system did not let Dez write the copy of the font file. The details tell why (for example, the disk is full). Fix that, and try again.', rawErrorText(error)),
        variant: 'error',
      })
      throw error
    }
  },

  // Deletes the file of a font tag's `src`, and its preview
  // (`deleteFontPreview`). Only a stored font of this Dez folder is deleted
  // (`storedFontFile`); any other path (a tag copied from another home, a
  // hand edit) deletes no file, as the file of that name here belongs to
  // another font. A missing file is not an error. A failure of the font
  // delete is logged, shows an error toast, and rejects, so the caller
  // keeps the tag.
  async 'dez.controller/fonts/delete' (src: string): Promise<void> {
    let file: string | null
    try {
      file = storedFontFile(src, await sbp('dez.native/getAppDir') as string)
      if (file) await sbp('dez.native/deleteAppFile', file)
    } catch (error) {
      console.error(`Failed to delete the font ${src}:`, error)
      sbp('dez.ui/toast', 'app-global', {
        title: 'Could not delete the font',
        message: errorText('The system did not let Dez delete the font file. The details tell why (for example, Dez has no permission to change the folder). Fix that, and try again.', rawErrorText(error)),
        variant: 'error',
      })
      throw error
    }
    if (file) await deleteFontPreview(file)
  },

  // What the card of a font shows of the stored file of a font tag's `src`
  // (`StoredFontFacts`). Null for a missing font: `src` is no stored font of
  // this Dez folder (`storedFontFile`), or no regular file is at its path.
  // The listing follows no link, so a link in place of the file is a
  // missing font too. Rejects when the system does not let Dez read the
  // folder; the caller logs it.
  async 'dez.controller/fonts/facts' (src: string): Promise<StoredFontFacts | null> {
    const file = storedFontFile(src, await sbp('dez.native/getAppDir') as string)
    if (file === null) return null
    const tree = await sbp('dez.native/listFileTree', file, 0) as FileTree
    return tree.kind === 'file' ? { bytes: tree.size } : null
  },
})
