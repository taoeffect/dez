import sbp from '@sbp/sbp'
import { errorText, rawErrorText } from '../utils/errorText'
import type { ToastData } from './toast/selectors'

// The id badge of an asset's overlay (an image, a font card, a player) is a
// button that copies the mention of the asset, `@<id>`, for a message. The
// copy is plain text: it makes no record for the mention paste
// (mentionPaste.ts), so a paste of it into another conversation brings no
// asset along. This module registers no selector: the editor modules import
// it, and their unit tests stub selectors (AGENTS.md, testing approach).

/** The group of the toast of a copy: the toast of a new copy takes the
 *  place of the last one, so fast clicks show one toast. */
const ASSET_ID_COPY_GROUP = 'asset-id-copy'

/** How long the toast of a copy that worked shows. */
const COPY_TOAST_MS = 3000

/** Copies `@<id>` to the clipboard, and tells it in a toast at the bottom
 *  left. The clipboard write starts before the first `await`: WebKit lets
 *  a page write to the clipboard only in the event of a user's click. A
 *  copy changes no doc, so it works while the reply of the tab runs. */
export async function copyAssetId(id: string): Promise<void> {
  const mention = `@${id}`
  const copy = sbp('dez.ui/copyText', mention) as Promise<void>
  let toast: ToastData
  try {
    await copy
    toast = { message: `Copied ${mention} to clipboard.`, variant: 'success', duration: COPY_TOAST_MS }
  } catch (error) {
    console.error('Copy of an asset id failed:', error)
    toast = { message: errorText(`Dez could not copy ${mention} to the clipboard. Try again.`, rawErrorText(error)), variant: 'error' }
  }
  sbp('dez.ui/closeToasts', 'app-global', ASSET_ID_COPY_GROUP)
  sbp('dez.ui/toast', 'app-global', { ...toast, position: 'bottom-left', group: ASSET_ID_COPY_GROUP })
}
