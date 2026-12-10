import { onMounted, onUnmounted, watch, type Ref } from 'vue'
import sbp from '@sbp/sbp'
import { useModelState } from '../modelState'
import { isWindowCovered } from '../panels'

export interface TabPopupParts {
  /** The element that holds the popup and the button that opens it: a
   *  press in it is no press outside. */
  area: Readonly<Ref<HTMLElement | null>>
  /** The tab that was active when the popup opened; null while it is
   *  closed. */
  tabId: Readonly<Ref<string | null>>
  /** Closes the popup. `byEscape`: the user pressed Escape to close it and
   *  do nothing more; else a press outside or a switch of the active tab
   *  closed it. */
  close: (byEscape: boolean) => void
  /** Whether a press on `target`, out of `area`, is still for the popup:
   *  in a layer of the popup that is not in its area (the preview box of a
   *  chip of the jobs popup). */
  keeps?: (target: EventTarget | null) => boolean
}

/** The close rules of a popup of the bottom bar that works on the tab that
 *  was active when it opened (the money limit, the jobs). A press outside,
 *  Escape, and a switch of the active tab close it.
 *
 *  A layer over the whole window (`isWindowCovered`: the confirm prompt,
 *  the request dialog of a job, Settings, History, Help) gets the presses
 *  and Escape first: the popup stays open under it, as the user cannot see
 *  it. The image zoom of the conversation is under the popup, so the popup
 *  gets Escape before it.
 *
 *  Escape gives the keyboard to the editor when it was in the area: the
 *  close removes the focused element of the popup. */
export function useTabPopup({ area, tabId, close, keeps }: TabPopupParts): void {
  const { activeTabId } = useModelState()

  function onMousedown(event: MouseEvent): void {
    if (!tabId.value || isWindowCovered() || area.value?.contains(event.target as Node) || keeps?.(event.target)) return
    close(false)
  }

  // On `document` in the capture phase, as the popups of ModelSelector.vue:
  // the open popup takes Escape before the editor and the global shortcut
  // handler, which would else close find or stop the stream.
  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !tabId.value || isWindowCovered()) return
    event.stopPropagation()
    const hadFocus = area.value?.contains(document.activeElement) ?? false
    close(true)
    if (hadFocus) sbp('dez.editor/focus')
  }

  watch(activeTabId, () => {
    if (tabId.value) close(false)
  })

  onMounted(() => {
    document.addEventListener('mousedown', onMousedown)
    document.addEventListener('keydown', onKeydown, true)
  })

  onUnmounted(() => {
    document.removeEventListener('mousedown', onMousedown)
    document.removeEventListener('keydown', onKeydown, true)
  })
}
