// The lock of the conversation while the reply of its tab runs: from the
// submit to the end of the reply (the chat rounds, the tool runs, the job
// waits, and a media reply that can run for minutes). The user cannot
// change the conversation then. The stream writes at the end of the doc and
// the reply reads the sections of the store, so an edit of the user would
// race with both.
//
// - The doc is read-only for CodeMirror: typing, a paste, a drop, a cut
//   (it copies only), Undo, and Redo do nothing.
// - `dropUserChanges` drops every other change that the user asks for: a
//   command of Dez (New Message, Delete Line, Replace, a role toggle).
// - The selection undo and redo (`selectionStep`) take back no doc change.
// - The paths that change a file first, then the doc (a trash, a file
//   paste or drop, an app save), check `replyLocked` before the file
//   change, and a toast tells the user (`showReplyLockToast`).
//
// The writes of Dez have no `userEvent` and go through: the stream, the end
// of the reply, the Save of a clip. So does a click that opens or closes a
// prompt pill (`promptPillMouseHandler`, cmEditor.ts). It changes the doc
// text of the pill body (each line break to `PILL_NL`, or back, so no text
// moves), but not the conversation: the body of the store, of the file, and
// of a request stays the same, and Dez does not save `expanded`. With a
// `userEvent`, `editsAgentText` would take the click for an edit of a
// reply. The user can still select, copy, find, open the chips and the
// prompt pills, and stop the reply.
import sbp from '@sbp/sbp'
import { Compartment, EditorState, Facet, Prec, Transaction, type Extension, type StateCommand } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { leaveFullscreen } from '../fullscreen'
import { toggleSectionRoleEffect } from '../thread/cmEditor'

// Its own facet, as against `EditorState.readOnly`: a view that is
// read-only for good (the shipped font cards of Help) has no reply.
const replyRuns = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) })

const lock = new Compartment()

function lockExtensions(locked: boolean): Extension {
  return [replyRuns.of(locked), EditorState.readOnly.of(locked)]
}

/** Whether the reply of the tab of `state` runs, so that the user cannot
 *  change its conversation. */
export function replyLocked(state: EditorState): boolean {
  return state.facet(replyRuns)
}

// A change that the user asks for (a `userEvent`) is dropped as a whole,
// with its effects: a section merge or split with no doc change would break
// the section models. A role toggle changes no doc text, but it changes the
// conversation.
//
// CodeMirror runs the transaction filters from the last to the first, so
// with the lowest precedence this filter runs first: it sees the
// transaction before another filter adds a change to it.
const dropUserChanges = Prec.lowest(EditorState.transactionFilter.of((tr) => {
  if (!replyLocked(tr.startState) || tr.annotation(Transaction.userEvent) === undefined) return tr
  return tr.docChanged || tr.effects.some((effect) => effect.is(toggleSectionRoleEffect)) ? [] : tr
}))

/** The lock for the state of a tab (`buildState()` in `ThreadEditor.vue`);
 *  `locked` while the reply of the tab runs. */
export function replyLock(locked: boolean): Extension {
  return [lock.of(lockExtensions(locked)), dropUserChanges]
}

/** Locks or unlocks `view` when its reply starts or ends: a write of Dez,
 *  with no `userEvent`. */
export function setReplyLock(view: EditorView, locked: boolean): void {
  if (replyLocked(view.state) !== locked) view.dispatch({ effects: lock.reconfigure(lockExtensions(locked)) })
}

/** `step` (`undoSelection` or `redoSelection` of CodeMirror), which goes
 *  back or on through the history of the selection. When no selection
 *  change came after a doc change, the step takes the doc change back, and
 *  with no filter: `readOnly` and `dropUserChanges` do not stop it. So
 *  while a reply runs, such a step does nothing. */
export function selectionStep(step: StateCommand): StateCommand {
  return ({ state, dispatch }) => step({
    state,
    dispatch: (tr) => {
      if (!tr.docChanged || !replyLocked(state)) dispatch(tr)
    },
  })
}

/** Tells the user that Dez did not do what `title` names (for example
 *  "Image not deleted"), because a reply runs. A toast is not seen over a
 *  fullscreen `root`, so it leaves fullscreen first. */
export function showReplyLockToast(root: Element, title: string): void {
  void leaveFullscreen(root)
  sbp('dez.ui/toast', 'app-global', {
    title,
    message: 'A reply runs in this conversation, and the conversation cannot change until the reply ends. Try again after the reply ends, or stop the reply.',
    variant: 'warning',
    duration: 8000,
  })
}
