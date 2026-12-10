import { Prec, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'

/** The click rule of a clickable mark of the editor (a rendered link, a
 *  mention chip). A plain primary-button press on an element of `selector`
 *  whose item `find` gives runs `act` when the button goes up on the same
 *  item (`same`). The handler takes the press, so the caret and the focus
 *  stay where they are. A press with a modifier key (Ctrl/Cmd adds a
 *  selection range, Shift extends the selection) or with another button,
 *  or one that `takes` refuses, goes to CodeMirror. The button can go up
 *  outside the editor, so the window watches the release.
 *
 *  High precedence: the press must run before
 *  `focusKeepingScrollOnMouseDown` (focus.ts), which focuses an editor that
 *  does not have the focus. */
export function pressClicks<T>(
  selector: string,
  find: (state: EditorState, pos: number, side: -1 | 1) => T | null,
  same: (pressed: T, released: T) => boolean,
  act: (view: EditorView, released: T) => void,
  takes: (view: EditorView, event: MouseEvent, pressed: T) => boolean = () => true,
): Extension {
  // The item whose mark holds `target`, the mark or an element in it.
  const itemAt = (view: EditorView, target: EventTarget | null): T | null => {
    const mark = target instanceof Element ? target.closest(selector) : null
    if (!mark || !view.contentDOM.contains(mark)) return null
    return find(view.state, view.posAtDOM(mark), 1)
  }
  return Prec.high(EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!isPlainPress(event)) return false
      const pressed = itemAt(view, event.target)
      if (pressed === null || !takes(view, event, pressed)) return false
      watchRelease(view, pressed, itemAt, same, act)
      return true
    },
  }))
}

/** The click rule of `pressClicks` for a clickable element in a widget
 *  that takes its own events (`WidgetType.ignoreEvent`), such as an `@id`
 *  of a tool call panel: `find` gives the item of the element that holds
 *  an event's target, or null. CodeMirror's handlers see no event of such
 *  a widget, so the content element of the editor watches the press
 *  itself. The widget's own press rule keeps the caret and the focus
 *  (`cancelChipPress`, toolCalls.ts). */
export function widgetPressClicks<T>(
  find: (view: EditorView, target: EventTarget | null) => T | null,
  same: (pressed: T, released: T) => boolean,
  act: (view: EditorView, released: T) => void,
): Extension {
  return ViewPlugin.define((view) => {
    const onMouseDown = (event: MouseEvent): void => {
      const pressed = isPlainPress(event) ? find(view, event.target) : null
      if (pressed !== null) watchRelease(view, pressed, find, same, act)
    }
    view.contentDOM.addEventListener('mousedown', onMouseDown)
    return { destroy: () => view.contentDOM.removeEventListener('mousedown', onMouseDown) }
  })
}

// A press of the primary button with no modifier key.
function isPlainPress(event: MouseEvent): boolean {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
}

// Runs `act` when the primary button goes up on an item that is the same as
// `pressed`. The button can go up outside the editor, so the window
// watches the release.
function watchRelease<T>(
  view: EditorView,
  pressed: T,
  itemAt: (view: EditorView, target: EventTarget | null) => T | null,
  same: (pressed: T, released: T) => boolean,
  act: (view: EditorView, released: T) => void,
): void {
  const onMouseUp = (release: MouseEvent) => {
    if (release.button !== 0) return
    window.removeEventListener('mouseup', onMouseUp, true)
    const released = itemAt(view, release.target)
    if (released !== null && same(pressed, released)) act(view, released)
  }
  window.addEventListener('mouseup', onMouseUp, true)
}
