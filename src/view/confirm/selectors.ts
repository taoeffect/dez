import sbp from '@sbp/sbp'
import { answerConfirm, confirmRequest, type ConfirmButton } from './request'

export interface ConfirmOptions {
  message: string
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
   *  `true` for the confirm button, and `false` for the cancel button, Esc,
   *  or a click outside the dialog. A new prompt while one is open answers
   *  the open one `false` and takes its place. */
  'dez.ui/confirm' ({ message, confirmLabel = 'Yes', cancelLabel = 'No', defaultButton = 'confirm' }: ConfirmOptions): Promise<boolean> {
    answerConfirm(false)
    return new Promise((resolve) => {
      confirmRequest.value = { message, confirmLabel, cancelLabel, defaultButton, resolve }
    })
  },
})
