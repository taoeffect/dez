import { nextTick, shallowRef } from 'vue'
import { giveFocusBack } from '../focusBack'
import type { JobRequestTexts } from './jobsLabel'

// The state of the request dialog of a `model_invoke` job
// (`JobRequestDialog.vue`), which the details button of a row of the jobs
// popup opens (`JobsButton.vue`). It is a layer over the whole window, as
// the confirm prompt is (view/panels.ts).

/** The request that the dialog shows; `null` while it is closed. */
export const shownJobRequest = shallowRef<JobRequestTexts | null>(null)

// The element that gets the focus back when the dialog closes.
let opener: HTMLElement | null = null

/** Shows the request `texts` in the dialog. `openerElement` gets the focus
 *  back when the dialog closes. */
export function showJobRequest(texts: JobRequestTexts, openerElement: HTMLElement | null): void {
  opener = openerElement
  shownJobRequest.value = texts
}

/** Closes the dialog (its Close button, a click outside it, Escape and
 *  Close Tab through `dez.ui/closeTopPanel`), and gives the focus back to
 *  its opener. Does nothing when it is closed. */
export function closeJobRequest(): void {
  if (!shownJobRequest.value) return
  const element = opener
  opener = null
  shownJobRequest.value = null
  // `giveFocusBack` runs after the dialog left the DOM.
  void nextTick(() => giveFocusBack(element))
}
