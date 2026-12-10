import { shallowRef, type Ref } from 'vue'

// The state of the confirm prompt. It is in its own module, apart from the
// `dez.ui/confirm` selector (selectors.ts), so that code that only reads or
// answers the open prompt (the Escape rule of view/panels.ts, and the
// preview box of a mention chip, editor/assetPreview.ts, which the editor
// modules import) does not register the selector: a unit test of an
// editor module registers its own `dez.ui/confirm`.

/** A button of the prompt. */
export type ConfirmButton = 'confirm' | 'cancel'

/** A checkbox of the prompt, between its message and its buttons: its
 *  label, and its state, which the prompt sets when the user toggles the
 *  box. The caller reads `checked` after the answer. */
export interface ConfirmCheckbox {
  label: string
  checked: Ref<boolean>
}

export interface ConfirmRequest {
  /** The text of the prompt. A function gives a text that follows the
   *  state that it reads (the `checked` of the checkbox): the prompt
   *  draws it again when that state changes. */
  message: string | (() => string)
  /** `null`: the prompt has no checkbox. */
  checkbox: ConfirmCheckbox | null
  confirmLabel: string
  /** `null`: the prompt has no cancel button. */
  cancelLabel: string | null
  /** The button that has the focus when the prompt opens, and that Enter
   *  outside a button picks (`answerDefault`). */
  defaultButton: ConfirmButton
  /** `true` for the confirm button, `false` for the cancel button, and
   *  `null` for a close with no button (`answerConfirm`). */
  resolve: (answer: boolean | null) => void
}

/** The text of the prompt `request` now (`ConfirmRequest.message`). */
export function confirmMessage(request: ConfirmRequest): string {
  return typeof request.message === 'function' ? request.message() : request.message
}

/** The open prompt, drawn by `ConfirmDialog.vue`; `null` while none is
 *  open. */
export const confirmRequest = shallowRef<ConfirmRequest | null>(null)

/** Closes the open prompt with `answer`: `true` or `false` for the button
 *  that the user picked, or `null` when it closes with no button (Esc,
 *  Close Tab, a click outside the dialog, or a new prompt that takes its
 *  place). Does nothing when no prompt is open. */
export function answerConfirm(answer: boolean | null): void {
  const request = confirmRequest.value
  if (!request) return
  confirmRequest.value = null
  request.resolve(answer)
}

/** Closes the open prompt with the answer of its default button: the
 *  answer of Enter outside a button. Does nothing when no prompt is open. */
export function answerDefault(): void {
  const request = confirmRequest.value
  if (request) answerConfirm(request.defaultButton === 'confirm')
}
