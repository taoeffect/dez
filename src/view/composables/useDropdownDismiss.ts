import { onBeforeUnmount, type Ref } from 'vue'

export interface DropdownParts {
  open: Ref<boolean>
  button: Readonly<Ref<HTMLElement | null>>
  // The element of the open dropdown; null while it is closed.
  panel: Readonly<Ref<HTMLElement | null>>
}

/** The open and close rules of a button and the dropdown that it opens (the
 *  output filter of the model picker, the search list of a model parameter).
 *  While the dropdown is open, Escape, a press outside the button and the
 *  dropdown, and a focus move out of them close it. The caller puts
 *  `onFocusout` on an element that holds the dropdown, and focuses in it
 *  after `show` as it needs. The dropdown closes when the component
 *  unmounts. */
export function useDropdownDismiss({ open, button, panel }: DropdownParts) {
  function show() {
    if (open.value) return
    open.value = true
    window.addEventListener('keydown', onWindowKeydown, true)
    document.addEventListener('mousedown', onDocumentMousedown, true)
  }

  // Gives the focus back to the button when it was in the dropdown, which
  // the close removes.
  function close() {
    if (!open.value) return
    const hadFocus = panel.value?.contains(document.activeElement) ?? false
    open.value = false
    window.removeEventListener('keydown', onWindowKeydown, true)
    document.removeEventListener('mousedown', onDocumentMousedown, true)
    if (hadFocus) button.value?.focus()
  }

  // While the dropdown is open, this listener gets each keydown first: the
  // window capture phase runs before ModelSelector's document capture Esc
  // handler, the Esc handler of the picker's search field, and the window
  // shortcut handler (which closes Settings on Esc). It stops Esc, so Esc
  // closes only the dropdown, not the picker, the settings popup, or
  // Settings.
  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing) return
    e.preventDefault()
    e.stopImmediatePropagation()
    close()
  }

  function isInside(target: EventTarget | null): boolean {
    return target instanceof Node && (button.value?.contains(target) === true || panel.value?.contains(target) === true)
  }

  function onDocumentMousedown(e: MouseEvent) {
    if (!isInside(e.target)) close()
  }

  // Tab out of the button and the dropdown closes it. A focus loss with no
  // new focused element (the window loses the focus) does not.
  function onFocusout(e: FocusEvent) {
    if (e.relatedTarget instanceof Node && !isInside(e.relatedTarget)) close()
  }

  onBeforeUnmount(close)

  return { show, close, onFocusout }
}
