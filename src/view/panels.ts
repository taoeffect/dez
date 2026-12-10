import sbp from '@sbp/sbp'
import { answerConfirm, confirmRequest } from './confirm/request'
import { closeImageZoom, isImageZoomOpen, isZoomOverPanel } from './editor/imageZoom'
import { closeJobRequest, shownJobRequest } from './thread/jobRequestDialog'

// The layers of Dez that cover the window: the confirm prompt, the request
// dialog of a job (thread/JobRequestDialog.vue), and the panels Settings,
// History, and Help; and the image zoom, which covers the conversation view
// under them, or the Help panel when a font card of Help opens it. Escape
// closes the top one of them before anything under it, from each place
// that gets the key: Dez's own page (composables/useKeyboardShortcuts.ts),
// and the page of an app that has the keyboard under a panel
// (apps/appFrameHost.ts). Close Tab, from its key and its menu item, does
// the same (`dez.controller/closeTab`).

/** Whether the confirm prompt, the request dialog of a job, Settings,
 *  History, or Help is open: the layers over the whole window, the bottom
 *  bar too. The image zoom covers only the conversation view or Help, under
 *  the popups of the bottom bar (composables/useTabPopup.ts). */
export function isWindowCovered(): boolean {
  return (
    confirmRequest.value !== null ||
    shownJobRequest.value !== null ||
    (sbp('dez.model/settings/isOpen') as boolean) ||
    (sbp('dez.model/settings/isHistoryOpen') as boolean) ||
    (sbp('dez.model/settings/isHelpOpen') as boolean)
  )
}

/** Whether the confirm prompt, the request dialog of a job, Settings,
 *  History, Help, or the image zoom is open. */
export function isPanelOpen(): boolean {
  return isWindowCovered() || isImageZoomOpen()
}

export default sbp('sbp/selectors/register', {
  /** Escape for the top one of them: closes the confirm prompt with no
   *  answer (`null`, not the answer of its cancel button; the prompt can be
   *  over the request dialog, Settings, or History; a prompt with only an
   *  OK button closes too), or the request dialog of a job (over the jobs
   *  popup, which stays open), or the zoom over Help (`isZoomOverPanel`),
   *  or Settings, History, or Help (only one of them is open at a time), or
   *  else the image zoom of the conversation, which is under them. Returns
   *  whether one was open. */
  'dez.ui/closeTopPanel' (): boolean {
    if (confirmRequest.value) answerConfirm(null)
    else if (shownJobRequest.value) closeJobRequest()
    else if (isZoomOverPanel()) closeImageZoom()
    else if (sbp('dez.model/settings/isOpen') as boolean) sbp('dez.model/settings/close')
    else if (sbp('dez.model/settings/isHistoryOpen') as boolean) sbp('dez.model/settings/historyClose')
    else if (sbp('dez.model/settings/isHelpOpen') as boolean) sbp('dez.model/settings/helpClose')
    else return closeImageZoom()
    return true
  },
})
