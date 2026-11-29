import sbp from '@sbp/sbp'
import { inAppFrameHost } from './apps/appFrameHost'

/** Gives the focus back to `element`, which had it before a layer of Dez
 *  took it (the confirm prompt, the History panel), so that the user can
 *  go on typing when the layer closes. Call it after the layer left the
 *  DOM. Does nothing when the element is gone, or when another element has
 *  the focus now: a close that gave the focus to another place (the editor
 *  of the conversation that History opened) keeps it there. */
export function giveFocusBack(element: Element | null): void {
  if (!(element instanceof HTMLElement) || !element.isConnected) return
  const focused = document.activeElement
  if (focused && focused !== document.body) return
  // `dez.editor/focus` puts back the editor's scroll, which WebKit can move
  // when the editor gets the focus again (focus.ts). An app that runs in
  // the editor (its frame, a control of its bar) is not the editor: the
  // keyboard goes back to the app, also while it covers the conversation.
  if (element.closest('.cm-editor') && !inAppFrameHost(element)) sbp('dez.editor/focus')
  else element.focus({ preventScroll: true })
}
