import { nextTick, shallowRef } from 'vue'
import { giveFocusBack } from '../focusBack'
import type { JobDetailsTexts } from './jobsLabel'

// The state of the details dialog of a job (`JobDetailsDialog.vue`): the
// request of a `model_invoke` job, or the call text of a job that runs code
// or a program. The details button of a row of the jobs popup opens it
// (`JobsButton.vue`). It is a layer over the whole window, as the confirm
// prompt is (view/panels.ts).

/** The details that the dialog shows; `null` while it is closed. */
export const shownJobDetails = shallowRef<JobDetailsTexts | null>(null)

// The element that gets the focus back when the dialog closes.
let opener: HTMLElement | null = null

/** Shows the details `texts` in the dialog. `openerElement` gets the focus
 *  back when the dialog closes. */
export function showJobDetails(texts: JobDetailsTexts, openerElement: HTMLElement | null): void {
  opener = openerElement
  shownJobDetails.value = texts
}

/** Closes the dialog (its Close button, a click outside it, Escape and
 *  Close Tab through `dez.ui/closeTopPanel`), and gives the focus back to
 *  its opener. Does nothing when it is closed. */
export function closeJobDetails(): void {
  if (!shownJobDetails.value) return
  const element = opener
  opener = null
  shownJobDetails.value = null
  // `giveFocusBack` runs after the dialog left the DOM.
  void nextTick(() => giveFocusBack(element))
}
