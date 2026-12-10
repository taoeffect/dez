import sbp from '@sbp/sbp'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { plainLiveText } from '../../model/chat/content'
import { mentionedAssets, mentionPastePlan, type MentionedAsset, type MentionPastePlan } from '../../model/chat/mentionPaste'
import { clipboardPasteTransaction, promptPillRanges } from '../thread/cmEditor'
import { syncDomSelection } from './focus'
import { lineBlockRanges, sectionTexts } from './lineBlocks'
import { shownMentions } from './mentions'
import { addPendingRange, pendingRange, removePendingRange, type DocRange } from './pendingRanges'
import { replyLocked, showReplyLockToast } from './replyLock'

// A paste of `@id` mentions that were copied in another conversation
// (src/model/chat/mentionPaste.ts has the rules). The clipboard holds only
// text, so a copy or a cut in the editor records here the assets that its
// mentions name, with the text and the conversation of the copy. A paste of
// that same text into another conversation asks the user whether to bring
// those assets along: Yes pastes the text with the copies of the missing
// assets and with the changed mentions, in one transaction, so one undo
// takes it all back; No pastes the text as it is. Any other paste is the
// plain paste. The record is in memory only: after a restart, or for a
// text changed in another app, a paste is the plain paste.

interface CopyRecord {
  text: string
  conversationId: string
  /** The asset that each copied mention names, by id. */
  assets: ReadonlyMap<string, MentionedAsset>
}

let lastCopy: CopyRecord | null = null

/** Records the copy or the cut of the selection of `state` as the
 *  clipboard text `text`, in the conversation `conversationId`: the assets
 *  that the mentions of the selection name (the mentions with a chip, as
 *  the user sees them). Each copy replaces the record of the one before. */
export function recordCopy(state: EditorState, text: string, conversationId: string | null): void {
  lastCopy = null
  if (conversationId === null) return
  const ranges = state.selection.ranges.filter((range) => !range.empty)
  const mentions = shownMentions(state).filter((mention) => ranges.some((range) => range.from <= mention.from && mention.to <= range.to))
  if (mentions.length === 0) return
  const texts = sectionTexts(state)
  // The sections as `shownMentions` reads them: as a request does.
  const sections = texts.map(({ section, text }) => ({ role: section.role, text: plainLiveText(text).text }))
  const copied = mentions.map(({ from, id }) => ({ section: texts.findLastIndex((text) => text.from <= from), id }))
  const assets = mentionedAssets(sections, copied)
  if (assets.size > 0) lastCopy = { text, conversationId, assets }
}

/** Where the copies of the assets of a paste go. */
interface CopiesPlace {
  /** The offset in the doc: the start of a line, at or before the paste. */
  at: number
  /** Whether a prompt pill holds the paste or the start of its line. The
   *  copies are then before that prompt, and the question says so. */
  beforePrompt: boolean
}

/** The place of the copies for a paste at the selection of `state`: the
 *  start of the line where the paste starts. A place inside a prompt pill
 *  (a later line of an expanded pill, whose body has real line breaks)
 *  moves to the start of the line where that pill starts: a copy in the
 *  body would change the text of the prompt, and a collapsed pill hides
 *  its body. So a paste in the body of an expanded pill brings its assets
 *  too, on the lines before the pill. Null when the paste cannot bring the
 *  assets of its mentions: more than one selection range, or a place
 *  inside a block of many lines (a tool call chip, the compaction block),
 *  which the copies would split. */
function copiesPlace(state: EditorState): CopiesPlace | null {
  if (state.selection.ranges.length !== 1) return null
  const { doc } = state
  const { from } = state.selection.main
  let at = doc.lineAt(from).from
  let beforePrompt = false
  // From the last pill to the first: two expanded pills can share a line,
  // and the place that the later one gives is then inside the earlier one.
  const pills = promptPillRanges(state)
  for (let index = pills.length - 1; index >= 0; index--) {
    const pill = pills[index]
    if (pill.from < at && at < pill.to) {
      at = doc.lineAt(pill.from).from
      beforePrompt = true
    } else if (pill.from < from && from < pill.to) {
      beforePrompt = true
    }
  }
  return lineBlockRanges(state).some((block) => block.from < at && at <= block.to) ? null : { at, beforePrompt }
}

/** A paste as `planPaste` reads it. */
interface PlannedPaste {
  /** The plain paste. */
  paste: TransactionSpec
  /** What the mentions of the paste change after it; null when the plain
   *  paste is all. */
  plan: MentionPastePlan | null
  /** `CopiesPlace.beforePrompt` of the copies of `plan`. */
  beforePrompt: boolean
}

/** The plain paste of `text` at the selection of `state`, and the plan of
 *  its mentions for the assets of `record`. The plan reads the doc of the
 *  plain paste with no transaction filter: the `pastedMediaIds` filter
 *  (imageInsert.ts) must not give the pasted assets their new ids before
 *  the plan reads them. */
function planPaste(state: EditorState, text: string, record: CopyRecord): PlannedPaste {
  const paste = clipboardPasteTransaction(state, text)
  const plainPaste = { paste, plan: null, beforePrompt: false }
  const place = copiesPlace(state)
  if (place === null) return plainPaste
  const pasted = state.update(paste, { filter: false })
  const ranges: DocRange[] = []
  pasted.changes.iterChangedRanges((_fromA, _toA, from, to) => {
    ranges.push({ from, to })
  })
  if (ranges.length !== 1) return plainPaste
  const sections = sectionTexts(pasted.state).map(({ section, from, text }) => ({ role: section.role, from, text }))
  // The place of the copies is before the paste, so it is the same offset
  // in the doc of the plain paste.
  const plan = mentionPastePlan({ doc: pasted.newDoc.toString(), sections, pasted: ranges[0], copiesAt: place.at }, record.assets)
  return { paste, plan, beforePrompt: place.beforePrompt }
}

/** The question of the prompt for `plan`. With `beforePrompt`, the copies
 *  go before a prompt pill (`CopiesPlace.beforePrompt`). */
function promptMessage({ copies, idChanges }: MentionPastePlan, beforePrompt: boolean): string {
  const asNo = 'Choose No to paste the text as it is.'
  if (copies.length === 0) {
    return `This conversation has the assets that the pasted text names, under other ids. Change the names in the text to these ids? ${asNo}`
  }
  const one = copies.length === 1
  const what = one ? 'an asset' : `${copies.length} assets`
  const ids = idChanges.size > 0 ? ', and change the names in the text to fit this conversation' : ''
  const where = beforePrompt ? 'before the prompt' : 'at the top of the paste'
  return `The pasted text names ${what} of another conversation. Add ${one ? 'it' : 'them'} ${where}${ids}? ${asNo}`
}

function showNotPastedToast(): void {
  sbp('dez.ui/toast', 'app-global', {
    title: 'Text not pasted',
    message: 'The conversation changed while the prompt was open, so Dez did not paste the text. Paste it again.',
    variant: 'warning',
    duration: 8000,
  })
}

/** The paste of `text` (the clipboard text of a paste) in the conversation
 *  `conversationId`, when it is the text of the last copy in another
 *  conversation and its mentions name assets that need a copy or another id
 *  here (see the top of this file). Then it asks the user, pastes when the
 *  prompt closes, and returns true; else it does nothing and returns false,
 *  for the plain paste. While the prompt is open, the paste place follows
 *  the edits (`addPendingRange`). When the view no longer shows the doc of
 *  the paste (another tab, a rebuilt state), or when a reply started
 *  (`replyLocked`), it pastes nothing, and a toast says so. */
export function pasteMentions(view: EditorView, text: string, conversationId: string | null): boolean {
  const record = lastCopy
  if (record === null || record.text !== text || conversationId === null || record.conversationId === conversationId) return false
  const { plan, beforePrompt } = planPaste(view.state, text, record)
  if (plan === null) return false
  const { from, to } = view.state.selection.main
  const replacedText = view.state.sliceDoc(from, to)
  const rangeId = addPendingRange(view, { from, to })
  void (async () => {
    const confirmed = await sbp('dez.ui/confirm', { message: promptMessage(plan, beforePrompt) }) as boolean | null
    const pending = pendingRange(view.state, rangeId)
    if (!pending) {
      showNotPastedToast()
      return
    }
    if (replyLocked(view.state)) {
      view.dispatch({ effects: removePendingRange(rangeId) })
      showReplyLockToast(view.dom, 'Text not pasted')
      return
    }
    // As in `insertFiles` (imageInsert.ts): an edit while the prompt was
    // open that replaced the selection keeps its text, and the paste goes
    // after it.
    const target = view.state.sliceDoc(pending.from, pending.to) === replacedText ? pending : { from: pending.to, to: pending.to }
    // The doc can have changed while the prompt was open: the plan is read
    // again at the target.
    const targetState = view.state.update({ selection: { anchor: target.from, head: target.to }, filter: false }).state
    const { paste, plan: finalPlan } = planPaste(targetState, text, record)
    const done = { effects: removePendingRange(rangeId) }
    if (confirmed && finalPlan !== null) {
      // Every change of the plan is at or after `copiesAt`, so the copies go
      // in at `copiesAt` of the doc after the changes.
      view.dispatch(
        paste,
        { changes: finalPlan.changes, sequential: true },
        { changes: { from: finalPlan.copiesAt, insert: finalPlan.copiesText }, sequential: true },
        done,
      )
    } else {
      view.dispatch(paste, done)
    }
    // The prompt gave the focus back a few ms ago (`syncDomSelection`).
    syncDomSelection(view)
  })()
  return true
}
