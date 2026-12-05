// The end of a reply in the tab that the editor shows (finished, failed,
// or stopped). The state of the view stays: one view update gives it what
// the store holds now, so each part of the doc that did not change keeps
// its DOM, and a clip that plays goes on. A new state (`view.setState`)
// would make every widget again.
//
// The store is the truth at the end of a reply. It changed the sections
// with no word to the editor (`endStreamSection`,
// src/model/streams/sections.ts): it removed or blanked the section of an
// empty reply, stamped the reply time, and added a section for the next
// message. So the update takes the text and the section models of the
// store, and writes nothing back.
//
// The undo history starts anew, as it does in a new state: an Undo right
// after a reply would else take tokens out of the reply (the stream
// writes are in the history), and the editor would write that into the
// store.
//
// This module makes the transactions; ThreadEditor.vue dispatches them.
import { history } from '@codemirror/commands'
import { Compartment, EditorSelection, Transaction, type EditorState, type Extension, type StateEffect, type TransactionSpec } from '@codemirror/state'
import type { Section } from '../../model/chat/types'
import { editorContent, sectionModelsEqual, sectionsField, setPillsEffect, setSectionsEffect, type SectionModel } from '../thread/cmEditor'
import { setStreamingSectionEffect, streamingSectionField } from '../thread/modelChip'

// One history extension for every state, in a compartment. CodeMirror has
// no call that empties the history, but it makes a field anew when the
// field leaves the configuration and comes back (`historyAnew`). The
// extension is one constant, so that it comes back as the same objects:
// the view then keeps the plugin of the history, and each other field
// keeps its value.
const undoHistory = history()
const historyHolder = new Compartment()

/** The undo history of the editor, which `historyAnew` can start anew. */
export function editorHistory(): Extension {
  return historyHolder.of(undoHistory)
}

/** The transactions that start the undo history of `state` anew, in the
 *  order of their dispatch (one `view.dispatch` takes them as one view
 *  update): after them, no Undo and no Redo changes the state. The state
 *  must have `editorHistory()`. Each other field keeps its value.
 *
 *  A reset takes two transactions: one transaction gives a compartment
 *  one content only, and a field that is in the configuration before and
 *  after a transaction keeps its value. */
export function historyAnew(state: EditorState): Transaction[] {
  return transactionsOf(state, [
    { effects: historyHolder.reconfigure([]) },
    { effects: historyHolder.reconfigure(undoHistory) },
  ])
}

// The transactions of `specs`, each from the state of the one before it.
function transactionsOf(state: EditorState, specs: readonly TransactionSpec[]): Transaction[] {
  let last = state
  return specs.map((spec) => {
    const transaction = last.update(spec)
    last = transaction.state
    return transaction
  })
}

/** The one replace that makes the text `have` the text `want`: the part
 *  between their common start and their common end. Null for equal
 *  texts. */
export function textDifference(have: string, want: string): { from: number, to: number, insert: string } | null {
  if (have === want) return null
  const shorter = Math.min(have.length, want.length)
  let start = 0
  while (start < shorter && have.charCodeAt(start) === want.charCodeAt(start)) start++
  // The common end stops where the common start ended in the shorter
  // text: a char cannot be in both (`ab` and `aab` share `a` at the start
  // and `b` at the end, not `ab` twice).
  let end = 0
  while (end < shorter - start && have.charCodeAt(have.length - 1 - end) === want.charCodeAt(want.length - 1 - end)) end++
  return { from: start, to: have.length - end, insert: want.slice(start, want.length - end) }
}

// `sectionModelsEqual`, and the same `generated` marks: a model that the
// editor made for a separator of the doc is not one that the store gave.
function sameModels(have: readonly SectionModel[], want: readonly SectionModel[]): boolean {
  return sectionModelsEqual(have, want) && have.every((model, index) => !model.generated === !want[index].generated)
}

/** The transactions of the end of a reply for `state`, which shows the
 *  tab of `sections` (the sections of the store, after the store ended
 *  the reply), in the order of their dispatch (one `view.dispatch` takes
 *  them as one view update). `streamingSectionId` is the section that a
 *  stream of the tab writes into now, as the store tells it: null at the
 *  end of a reply. After them, the doc, the section models, and the
 *  prompt pills that the doc holds are those of a new state of
 *  `sections`; the caret is at the doc end; and the undo history is
 *  empty. The caller must not write the doc back to the store for them.
 *
 *  1. The content, only when the state does not hold it yet. In the usual
 *     case the text is equal, and the watchers of ThreadEditor.vue gave
 *     the state the new section and the reply time before. The text
 *     differs when the store removed or blanked the section of the reply,
 *     or when the last tokens went to the doc end and the reply is not
 *     the last section. It has no `userEvent`: it is no edit of the user
 *     (`editsAgentText`). It runs no transaction filter, as a new state
 *     runs none: `unwrapBrokenPills` would change a text with a sentinel
 *     char.
 *  2. The caret at the doc end, as a move of the user, by the rules of
 *     the filters (`keepCaretOffBlock`, compaction.ts).
 *  3. The history reset (`historyAnew`), last: the history then holds no
 *     change and no selection of the two before it. */
export function streamEndTransactions(state: EditorState, sections: Section[], streamingSectionId: string | null): Transaction[] {
  const content = editorContent(sections)
  const replace = textDifference(state.doc.toString(), content.doc)
  const effects: StateEffect<unknown>[] = []
  // With a doc change, `sectionsField` fits the models to the new doc:
  // a change of the separators needs them in the same transaction.
  if (replace || !sameModels(state.field(sectionsField), content.models)) effects.push(setSectionsEffect.of(content.models))
  // The pills of the new text are in no map of the state when the store
  // alone made them. With the same text, the state holds each pill of
  // the doc already.
  if (replace) effects.push(setPillsEffect.of(content.pills))
  // The watcher of ThreadEditor.vue did this before, when it ran.
  if (state.field(streamingSectionField) !== streamingSectionId) effects.push(setStreamingSectionEffect.of(streamingSectionId))
  const specs: TransactionSpec[] = []
  if (replace || effects.length > 0) {
    specs.push({ ...(replace && { changes: replace }), effects, annotations: Transaction.addToHistory.of(false), filter: false })
  }
  // After the content, the doc is the text of the store.
  specs.push({ selection: EditorSelection.cursor(content.doc.length), userEvent: 'select' })
  const shown = transactionsOf(state, specs)
  return [...shown, ...historyAnew(shown[shown.length - 1].state)]
}
