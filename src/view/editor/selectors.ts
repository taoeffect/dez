import sbp from '@sbp/sbp'
import { EditorSelection } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import type { SectionThinking } from '../../model/chat/types'
import { AT_BOTTOM_PX, SCROLLER_PADDING_PX, serializeSelectionAsMarkdown } from '../thread/cmEditor'
import {
  createFindQuery,
  findMatchAt,
  findNextMatch,
  findPrefillText,
  findPreviousMatch,
  findQueryField,
  replaceAllMatchesTransaction,
  replaceMatchTransaction,
  selectMatchSpec,
  setFindQueryEffect,
} from './find'
import { findHistory } from './findHistory'
import { findState } from './findState'
import { showAppDeleted } from './apps'
import { focusKeepingScroll } from './focus'
import { postToAppFrame } from '../apps/appFrame'
import { focusedAppFrame } from '../apps/appFrameHost'
import { dropFilePaths } from './imageInsert'
import { StreamBatch, streamWriteMarks } from './streamWrites'
import { isModalOpen } from '../composables/useKeyboardShortcuts'
import { findShortcut, keyEventInit, type Shortcut, type ShortcutIdOfScope } from '../../model/shortcuts'

/** A scroll down that ends this close to the bottom starts the follow
 *  again: the last line then shows in full. Ctrl+End stops in this zone,
 *  because CodeMirror scrolls the caret into view with a 5 px margin,
 *  which is less than the scroller's bottom padding. */
const RESUME_FOLLOW_PX = SCROLLER_PADDING_PX

let activeView: EditorView | null = null
let activeViewTabId: string | null = null
let activeScrollHandler: (() => void) | null = null
/** The tab whose registered view follows the text that its stream adds. */
let followingStreamTabId: string | null = null
/** The scrollTop of the registered view at its last scroll event. */
let lastScrollTop = 0
let followFrameRequested = false
/** The stream writes of the registered view that wait for their frame
 *  (`StreamBatch`, streamWrites.ts); null while no view is registered. */
let waitingWrites: StreamBatch | null = null

// Scrolls the registered view to its bottom if it follows its stream now:
// a scroll up of the user before this call wins.
function followToBottom(): void {
  if (!activeView || followingStreamTabId === null || followingStreamTabId !== activeViewTabId) return
  activeView.scrollDOM.scrollTop = activeView.scrollDOM.scrollHeight
}

// In the next frame, after the browser laid out the changes, scroll the
// registered view to its bottom if it still follows its stream then. One
// frame serves all changes before it.
function followToBottomNextFrame(): void {
  if (followFrameRequested) return
  followFrameRequested = true
  requestAnimationFrame(() => {
    followFrameRequested = false
    followToBottom()
  })
}

// The frame of the stream writes that wait (`StreamBatch`): they go into
// the doc, and a view that follows its stream scrolls to the new bottom in
// the same frame, so that one paint shows the new text at the bottom. With
// `followToBottomNextFrame`, the text would show one frame before the view
// moves. The scroll does not ask whether `flush` wrote: a flush point can
// have put the writes into the doc before their frame.
function requestStreamFrame(flush: () => void): void {
  requestAnimationFrame(() => {
    flush()
    followToBottom()
  })
}

/**
 * Puts the stream writes of the registered view that wait for their frame
 * into its doc now, and returns whether there was one. For code that reads
 * the doc for the store, or that writes into the doc at a place that the
 * waiting text moves: the doc must hold every token that the store holds.
 * The update listener of the editor sees this update as it sees the one of
 * a frame.
 *
 * Never before the view takes a new doc from the store: see
 * `dropStreamWrites`.
 */
export function flushStreamWrites(): boolean {
  return waitingWrites?.flush() ?? false
}

/**
 * Drops the stream writes of the registered view that wait for their
 * frame. For code that gives the view a new doc from the store, which has
 * every token: the waiting text is for the old doc. A flush there would be
 * wrong, not only useless: a doc change can make the editor write the old
 * doc into the store, over the sections that the new doc comes from (a
 * compaction, the end of a stream).
 */
export function dropStreamWrites(): void {
  waitingWrites?.clear()
}

// A scroll up by the user stops the follow, and a scroll down to the bottom
// starts it again. Only the user moves a view up while it is not at its
// bottom: new text, the follow scroll, and CodeMirror's scroll anchoring
// (it keeps the top line in place when the doc grows below it) never do.
// So this one rule covers the wheel, the scrollbar, keys, find jumps, and
// mention jumps (assetJump.ts).
// The distance from the bottom alone cannot tell a user scroll from new
// text, because a scroll event can come after more text arrived.
// So code that runs without a user action must not scroll a view up, or
// scroll a view that does not follow: that looks like a user scroll, and
// stops or starts the follow.
// A tab change sets the place of the new tab's view (its saved place, or
// the top) between `unregisterActiveView` and `registerActiveView`, which
// both clear the follow (`resetViewToActiveTab` in `ThreadEditor.vue`).
// `tests/e2e/stream-follow.e2e.ts` covers the rules.
function handleVisibleScroll(tabId: string): void {
  if (!activeView || activeViewTabId !== tabId) return
  const scroll = activeView.scrollDOM
  const previousScrollTop = lastScrollTop
  lastScrollTop = scroll.scrollTop
  const fromBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight
  if (followingStreamTabId === tabId) {
    // A shorter doc also moves a view up, but leaves it at its bottom.
    if (scroll.scrollTop < previousScrollTop && fromBottom > AT_BOTTOM_PX) followingStreamTabId = null
  } else if (scroll.scrollTop > previousScrollTop && fromBottom <= RESUME_FOLLOW_PX) {
    followingStreamTabId = tabId
  }
}

function isTextField(element: Element | null): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
}

/** What `dez.editor/runKeyBinding` does while a native text field (an
 *  `<input>` or `<textarea>`, such as the find field) or the frame of an
 *  app has focus: run the binding in the editor anyway, do nothing, or run
 *  this `document.execCommand` edit command in the field, or in the page
 *  of the app. */
export type TextFieldAction = 'editor' | 'none' | 'insertLineBreak' | 'undo' | 'redo' | 'selectAll'

export default sbp('sbp/selectors/register', {
  /** A view that becomes visible does not follow a stream until the user
   *  scrolls it to the bottom. Its stream writes wait in a new batch: what
   *  still waits in the batch before is for another doc, and the frame of
   *  that batch is still to come. */
  'dez.editor/registerActiveView' (tabId: string, view: EditorView): void {
    dropStreamWrites()
    if (activeView && activeScrollHandler) {
      activeView.scrollDOM.removeEventListener('scroll', activeScrollHandler)
    }
    activeViewTabId = tabId
    activeView = view
    activeScrollHandler = () => handleVisibleScroll(tabId)
    view.scrollDOM.addEventListener('scroll', activeScrollHandler, { passive: true })
    followingStreamTabId = null
    lastScrollTop = view.scrollDOM.scrollTop
    waitingWrites = new StreamBatch(view, requestStreamFrame)
  },

  /** The view of `tabId` leaves its tab. Its doc first gets the stream
   *  writes that wait: no frame of this tab comes for them. */
  'dez.editor/unregisterActiveView' (tabId: string): void {
    if (activeViewTabId !== tabId) return
    flushStreamWrites()
    waitingWrites = null
    if (activeView && activeScrollHandler) {
      activeView.scrollDOM.removeEventListener('scroll', activeScrollHandler)
    }
    activeViewTabId = null
    activeView = null
    activeScrollHandler = null
    followingStreamTabId = null
  },

  /** Puts the caret in the active editor, so the user can type at once.
   *  Does nothing while a modal covers the editor (`isModalOpen`: the
   *  confirm prompt, a panel, the image zoom, the expanded view of an
   *  app). With `keepTextFieldFocus`, it also does nothing
   *  while a native text field outside the editor has the focus, such as
   *  the find field, so the user can go on typing in it. A field inside the
   *  editor (the textarea of a thinking panel or a tool result) does not
   *  count. Returns whether it focused the editor.
   *
   *  Right after a tab switch the view still shows the old tab: the
   *  `activeTabId` watcher in `ThreadEditor.vue` swaps its state a tick
   *  later. That is fine, because CodeMirror's `setState` gives the focus
   *  back to a view that had it. */
  'dez.editor/focus' ({ keepTextFieldFocus = false }: { keepTextFieldFocus?: boolean } = {}): boolean {
    const view = activeView
    if (!view || isModalOpen()) return false
    const focused = document.activeElement
    if (keepTextFieldFocus && isTextField(focused) && !view.dom.contains(focused)) return false
    if (!view.hasFocus) focusKeepingScroll(view)
    return true
  },

  /** A drop from Tauri's native file drop (Linux only,
   *  `dez.controller/images/watchFileDrops`) at `point`, in CSS pixels of
   *  the page. As with HTML5 drops, the editor takes only a drop on its
   *  text, and puts the image, clip, and data files at the drop point
   *  (`dropFilePaths`). Returns whether it took the drop. */
  'dez.editor/dropFiles' (paths: readonly string[], point: { x: number, y: number }): boolean {
    const view = activeView
    const target = document.elementFromPoint(point.x, point.y)
    if (!view || !target || !view.contentDOM.contains(target)) return false
    dropFilePaths(view, paths, point)
    return true
  },

  /** When a reply starts in the visible tab, its view follows the reply,
   *  wherever the user had scrolled to: the next frame scrolls it to the
   *  bottom. Returns whether the tab is visible. */
  'dez.editor/startStreamingFollowIfVisible' (tabId: string): boolean {
    if (!activeView || activeViewTabId !== tabId) return false
    followingStreamTabId = tabId
    followToBottomNextFrame()
    return true
  },

  /** Gives a streamed token to the registered view of `tabId`: the token
   *  waits with the other stream writes of its frame, and one view update
   *  puts them into the view (`StreamBatch`, streamWrites.ts). Does nothing
   *  and returns false when another tab is visible; the store already has
   *  the token. The text goes at the doc end, so `sectionId` is not used:
   *  at stream start the streaming agent section is the last section
   *  (`dez.model/tabs/startReply`). The write has the mark of a stream
   *  write, so the editor does not write its doc back to the store while
   *  that section is the last one. */
  'dez.editor/appendTokenIfVisible' (tabId: string, _sectionId: string, token: string): boolean {
    if (!waitingWrites || activeViewTabId !== tabId) return false
    waitingWrites.addText(token)
    return true
  },

  /** Replaces the tool blocks that a stream appended to the registered
   *  view of `tabId` with their new text: a call of the group ended, or
   *  the group ended. The stream writes that wait for their frame go into
   *  the doc first: the blocks can be among them. The streaming section is
   *  the doc's last section, so the blocks are the last copy of `tail` in
   *  the doc: the doc end, unless the user typed after them. `sectionId`
   *  is not used, as in `appendTokenIfVisible`. Does nothing and returns
   *  false when another tab is visible, or when the doc no longer holds
   *  `tail`; the store has its own copy. */
  'dez.editor/replaceStreamTailIfVisible' (tabId: string, _sectionId: string, tail: string, text: string): boolean {
    if (!activeView || activeViewTabId !== tabId) return false
    flushStreamWrites()
    // Most of the time the blocks are the doc end: only a doc that ends
    // with other text is copied and searched as a whole.
    const doc = activeView.state.doc
    const endFrom = doc.length - tail.length
    const atEnd = endFrom >= 0 && doc.sliceString(endFrom) === tail
    const from = atEnd ? endFrom : doc.toString().lastIndexOf(tail)
    if (from < 0) return false
    // The change leaves out the start and the end that `tail` and `text`
    // share. When one call of a group ends, the stream writes the whole
    // group again, and CM can draw each chip in a changed range again:
    // the chip of a call that still runs would restart its spinner and
    // lose the focus (liveTimes.ts tells the same of a live time).
    const shorter = Math.min(tail.length, text.length)
    let start = 0
    while (start < shorter && tail[start] === text[start]) start++
    let end = 0
    while (end < shorter - start && tail[tail.length - 1 - end] === text[text.length - 1 - end]) end++
    activeView.dispatch({
      changes: { from: from + start, to: from + tail.length - end, insert: text.slice(start, text.length - end) },
      // At the doc end, the store replaced the same copy: the end of its
      // streaming section. After text of the user, the last copy in the
      // doc can be another one than the last copy in the text nodes of the
      // store's section (a prompt pill is no text node), so that write has
      // no mark, and the editor writes its doc back.
      annotations: atEnd ? streamWriteMarks(tail, text) : [],
    })
    // The change can make the doc taller. A view that follows the stream
    // then scrolls to the new bottom; any other view stays where it is.
    if (followingStreamTabId === tabId) followToBottomNextFrame()
    return true
  },

  /** Gives the new thinking of a streaming section to the registered view
   *  of `tabId`, or no thinking when `thinking` is absent: it waits with
   *  the other stream writes of its frame, and only the newest thinking of
   *  a section goes into the view (`StreamBatch`, streamWrites.ts). Does
   *  nothing and returns false when another tab is visible. The store
   *  holds thinking separately: this changes no doc text, so the editor
   *  does not write its sections back to the store. Not an undo step: an
   *  undo must not remove thinking that the stream still writes. */
  'dez.editor/setSectionThinkingIfVisible' (tabId: string, sectionId: string, thinking?: SectionThinking): boolean {
    if (!waitingWrites || activeViewTabId !== tabId) return false
    waitingWrites.setThinking(sectionId, thinking)
    return true
  },

  /** Ends the follow of the stream of `tabId`, and lets the editor of a
   *  visible tab rebuild its state from the store. The event tells the
   *  editor whether the view still followed the stream: only then does the
   *  rebuild scroll to the bottom, else it keeps the user's scroll
   *  position.
   *
   *  The stream writes that wait for their frame stay as they are: the
   *  store has ended the section of the reply by now, so they must not
   *  start a write of the doc into the store here. The rebuild drops them
   *  (`dropStreamWrites`), and code that needs the doc before the rebuild
   *  takes them itself (`syncDocToStore`, ThreadEditor.vue). */
  'dez.editor/reconcileAfterStreamFinish' (tabId: string): void {
    const following = followingStreamTabId === tabId
    if (following) followingStreamTabId = null
    if (activeViewTabId !== tabId) return
    sbp('okTurtles.events/emit', 'dez.editor.stream-finished', tabId, following)
  },

  /** Lets the editor of a visible tab rebuild its state from the store
   *  while the stream of `tabId` goes on: a compaction put new sections in
   *  the place of the tab's sections (`dez.model/tabs/compact`). The
   *  editor rebuilds before this selector returns. A later rebuild would
   *  be too late: the view would hold the old doc with the new sections of
   *  the store, and its next write-back (a user edit, a blur, a tab
   *  switch) would put the old text back.
   *
   *  The follow of the stream stays as it is, and the event tells it to
   *  the editor, as at the end of a stream. The stream writes that wait
   *  for their frame are dropped: they are for the old doc, and the new
   *  one comes from the store. Returns whether the tab is visible. */
  'dez.editor/rebuildIfVisible' (tabId: string): boolean {
    if (activeViewTabId !== tabId) return false
    dropStreamWrites()
    sbp('okTurtles.events/emit', 'dez.editor.rebuild', tabId, followingStreamTabId === tabId)
    return true
  },

  /** Dez deleted the app `name` (`dez.controller/apps/delete`: the trash of
   *  a card or of Settings › Apps; Delete Unreferenced Apps; and an `apps
   *  rm` or `apps mv` of the whole app): the cards of the app tell that it
   *  is gone, and its runs end (`showAppDeleted`). The cleanup deletes only
   *  an app that no conversation names, but a paste can bring a tag of it
   *  in while the delete runs. */
  'dez.editor/appDeleted' (name: string): void {
    showAppDeleted(activeView, name)
  },

  /** Cmd/Ctrl+F: open the find dropdown (or refocus it), prefilled from the
   *  editor selection when `findPrefillText` allows it. Does nothing while
   *  a modal covers the editor (`isModalOpen`). Returns whether it opened. */
  'dez.editor/openFind' (): boolean {
    const view = activeView
    if (!view || isModalOpen()) return false
    const { state } = view
    const prefill = findPrefillText(state, findState.regexp)
    findState.origin = state.selection.main.from
    if (prefill !== null) findState.search = prefill
    findState.open = true
    findState.focusRequest++
    // ArrowUp in the field starts a new browse from the shown text.
    findHistory.resetBrowse()
    return true
  },

  /** Close the dropdown, add the search to the history, clear the match
   *  marks, and return focus to the editor. A selected match collapses to a
   *  cursor at its end, so no highlighted text is left behind. */
  'dez.editor/closeFind' (): void {
    if (!findState.open) return
    findHistory.commit(findState.search)
    findState.open = false
    findState.status = null
    const view = activeView
    if (!view) return
    const { state } = view
    const query = state.field(findQueryField, false)
    const { main } = state.selection
    const selectedMatch = query ? findMatchAt(state, query, main.from, main.to) : null
    view.dispatch({
      effects: setFindQueryEffect.of(null),
      ...(selectedMatch && {
        selection: state.selection.replaceRange(EditorSelection.cursor(main.to)),
        userEvent: 'select',
      }),
    })
    focusKeepingScroll(view)
  },

  /** Next/previous match from the main selection, wrapping around the doc.
   *  The match becomes the new origin for typing in the search field. The
   *  search goes into the history even without a match. Does nothing while
   *  find is closed or a modal covers the editor (`isModalOpen`). Returns
   *  whether it searched. */
  'dez.editor/selectFindMatch' (direction: 'next' | 'previous'): boolean {
    const view = activeView
    if (!view || !findState.open || isModalOpen()) return false
    findHistory.commit(findState.search)
    const { state } = view
    const query = state.field(findQueryField, false)
    if (!query) return true
    const { main } = state.selection
    const match = direction === 'next'
      ? findNextMatch(state, query, main.to)
      : findPreviousMatch(state, query, main.from)
    if (!match) return true
    findState.origin = match.from
    view.dispatch(selectMatchSpec(match))
    return true
  },

  /** "Replace" ('current') or "Replace all" ('all') with the replace field
   *  text; see `replaceMatchTransaction` / `replaceAllMatchesTransaction`.
   *  Each call is one transaction, so one undo step and one store sync.
   *  The search goes into the history. */
  'dez.editor/replaceFindMatches' (scope: 'current' | 'all'): void {
    const view = activeView
    if (!view || !findState.open) return
    findHistory.commit(findState.search)
    const query = createFindQuery(findState, findState.replace)
    if (scope === 'all') {
      const spec = replaceAllMatchesTransaction(view.state, query)
      if (spec) view.dispatch(spec)
    } else {
      const spec = replaceMatchTransaction(view.state, query)
      if (!spec?.selection) return
      // The spec's selection is already in post-change positions, which is
      // what effects in the same spec refer to.
      view.dispatch({ ...spec, effects: EditorView.scrollIntoView(spec.selection.main) })
    }
    // Typing in the search field next searches from the replaced spot.
    findState.origin = view.state.selection.main.from
  },

  /** Run an editor shortcut (`src/model/shortcuts.ts`) through its current
   *  key without a key press, for the native menu and the Submit button.
   *  The editor keymap stays the only definition of these actions, with all
   *  their checks (an open prompt autocomplete, several cursors, section
   *  splits). On Linux a menu accelerator takes the key before the page
   *  sees it, so the menu item must do what the key would do where focus
   *  is; see `TextFieldAction`. An app whose frame has the focus gets the
   *  edit command as a message (`postToAppFrame`): the key was for the app,
   *  so the editor must not change, and the focus stays in the frame.
   *  Without a focused text field or app, every action except `'editor'`
   *  focuses the editor before the binding runs. While a modal covers the
   *  editor (`isModalOpen`), the binding runs only if the editor still has
   *  focus, as a key press would. Returns whether anything ran. */
  'dez.editor/runKeyBinding' (id: ShortcutIdOfScope<'editor'>, inTextField: TextFieldAction = 'editor'): boolean {
    const focused = document.activeElement
    if (inTextField !== 'editor' && isTextField(focused)) {
      // execCommand is deprecated, but it is the only way for a script to
      // run the field's own edit commands (its undo stack, a line break).
      return inTextField !== 'none' && document.execCommand(inTextField)
    }
    const view = activeView
    const appFrame = view ? focusedAppFrame(view) : null
    if (inTextField !== 'editor' && appFrame) {
      if (inTextField === 'none') return false
      postToAppFrame(appFrame, { dez: 'edit', command: inTextField })
      return true
    }
    if (!view || (isModalOpen() && !view.hasFocus)) return false
    const { key } = findShortcut(sbp('dez.model/settings/shortcuts') as readonly Shortcut[], id)
    if (inTextField !== 'editor' && !view.hasFocus) focusKeepingScroll(view)
    return runScopeHandlers(view, new KeyboardEvent('keydown', { ...keyEventInit(key), cancelable: true }), 'editor')
  },

  /** Copy Markdown (Cmd/Ctrl+Shift+C): copy the editor selection as the
   *  Markdown of Save As Markdown (`serializeSelectionAsMarkdown`). On Linux
   *  the menu accelerator takes this key from every field, so a focused text
   *  field (the find field, a thinking panel) copies its own selected text as
   *  is. A password field gives nothing, as it does to a normal copy. Focus
   *  decides, not an open modal: with focus anywhere else, nothing is
   *  copied. Returns whether it copied. */
  'dez.editor/copyMarkdown' (): boolean {
    const focused = document.activeElement
    let text = ''
    if (isTextField(focused)) {
      const { selectionStart, selectionEnd } = focused
      if (focused.type !== 'password' && selectionStart !== null && selectionEnd !== null) {
        text = focused.value.slice(selectionStart, selectionEnd)
      }
    } else if (activeView?.hasFocus) {
      text = serializeSelectionAsMarkdown(activeView.state)
    }
    if (text === '') return false
    sbp('dez.ui/copyText', text).catch((error: unknown) => console.error('Copy Markdown failed:', error))
    return true
  },
})
