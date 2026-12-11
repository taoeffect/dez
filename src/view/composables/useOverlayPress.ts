/** The handlers of an overlay that calls `close` on a press outside its
 *  dialog or panel. A drag that starts in the dialog (a text selection) and
 *  ends outside it also gives the overlay a click; only a press that
 *  started on the overlay itself closes. */
export function useOverlayPress(close: () => void) {
  let pressOnOverlay = false
  return {
    onOverlayMouseDown(event: MouseEvent) {
      pressOnOverlay = event.target === event.currentTarget
    },
    onOverlayClick(event: MouseEvent) {
      if (pressOnOverlay && event.target === event.currentTarget) close()
      pressOnOverlay = false
    },
  }
}
