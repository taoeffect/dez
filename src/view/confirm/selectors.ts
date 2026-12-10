import sbp from '@sbp/sbp'
import { answerConfirm, confirmRequest, type ConfirmButton, type ConfirmCheckbox } from './request'

export interface ConfirmOptions {
  /** The text of the prompt; a function for a text that follows the
   *  `checkbox` (`ConfirmRequest.message`). */
  message: string | (() => string)
  /** A checkbox between the message and the buttons; none by default. */
  checkbox?: ConfirmCheckbox
  confirmLabel?: string
  /** `null` gives a prompt with only the confirm button: a notice that the
   *  user can only take note of (an "OK"). */
  cancelLabel?: string | null
  /** The button that has the focus when the prompt opens, so that Enter
   *  and Space pick it; default `'confirm'`. Give `'cancel'` to a question
   *  whose yes cannot be undone and that can open while the user types:
   *  the next key of the user then picks the safe answer. Only for a
   *  prompt with a cancel button. */
  defaultButton?: ConfirmButton
}

export default sbp('sbp/selectors/register', {
  /** Asks the user a yes-or-no question in the app's own dialog, or shows
   *  a notice with only its confirm button (`cancelLabel: null`). Resolves
   *  `true` for the confirm button, `false` for the cancel button, and
   *  `null` when the prompt closes with no button: Esc, Close Tab, a click
   *  outside the dialog, or a new prompt, which takes the place of the open
   *  one. A caller that acts only on a yes reads `null` as a no; a caller
   *  that remembers a no tells the two apart, as the user picked nothing
   *  (`dez.controller/jobs/checkGone`). */
  'dez.ui/confirm' ({ message, checkbox, confirmLabel = 'Yes', cancelLabel = 'No', defaultButton = 'confirm' }: ConfirmOptions): Promise<boolean | null> {
    answerConfirm(null)
    return new Promise((resolve) => {
      confirmRequest.value = { message, checkbox: checkbox ?? null, confirmLabel, cancelLabel, defaultButton, resolve }
    })
  },
})
