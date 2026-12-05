// The stream writes of the visible tab: the text that the stream controller
// puts into the editor right after it put the same text into the store
// (`writeStreamText`, `replaceToolRun`, src/controller/stream.ts).
//
// The editor writes its whole doc back to the store after a doc change
// (`syncDocToStore`, ThreadEditor.vue). For a stream write that work gives
// the store what it has: each token would cost a copy of the whole doc and
// of every section. So a stream write has a mark, and the update listener
// of the editor asks `storeHoldsChanges` whether it can leave the
// write-back out.
import { Annotation, type Transaction } from '@codemirror/state'
import { SENTINEL_CHAR } from '../../model/chat/content'
import { sectionsField, toggleSectionRoleEffect } from '../thread/cmEditor'
import { streamingSectionField } from '../thread/modelChip'

// Marks a transaction whose doc change the store got first, as the same
// text. Only `streamWriteMarks` makes it.
const streamWrite = Annotation.define<boolean>()

/**
 * The annotations of the stream write that puts `texts` into the doc (the
 * new text, and the text that it replaces): the mark, or none when the doc
 * does not hold one of the texts as the store holds it:
 * - a sentinel char: the doc reads it as a section separator or as a part
 *   of a prompt pill, and `unwrapBrokenPills` (cmEditor.ts) can change the
 *   doc after it, while the store holds the raw text;
 * - a carriage return: CodeMirror makes each `\r\n` and each `\r` one `\n`.
 *
 * A write with no mark is written back to the store, which then holds the
 * text as the doc reads it.
 */
export function streamWriteMarks(...texts: string[]): Annotation<boolean>[] {
  return texts.some((text) => SENTINEL_CHAR.test(text) || text.includes('\r')) ? [] : [streamWrite.of(true)]
}

/**
 * Whether the store already holds what `transactions` (those of one view
 * update) changed, so that the editor does not have to write its doc back.
 *
 * That is so when each transaction that changes the doc is a stream write
 * into the last section, and no transaction toggles a role. The stream
 * writes at the doc end, and the store writes into the streaming section:
 * the two are the same change only while the streaming section is the last
 * section. After the user adds a section after the reply (New Message), the
 * doc end is in that section, and the write-back makes the doc the truth,
 * as it does for every other change:
 * - a user edit, an undo, and a redo have no mark, so the store is equal to
 *   the doc again before the next token;
 * - a role toggle changes no doc text, but the store needs the new role;
 * - the first tokens of a reply can come before the editor knows which
 *   section streams (`streamingSectionField` follows the store a tick
 *   later).
 *
 * Only the start state of a transaction is read: a marked change holds no
 * separator (`streamWriteMarks`), so the last section is the same section
 * after it.
 */
export function storeHoldsChanges(transactions: readonly Transaction[]): boolean {
  return transactions.every((tr) => {
    if (tr.effects.some((effect) => effect.is(toggleSectionRoleEffect))) return false
    if (!tr.docChanged) return true
    if (!tr.annotation(streamWrite)) return false
    const streamingId = tr.startState.field(streamingSectionField, false)
    return streamingId != null && tr.startState.field(sectionsField, false)?.at(-1)?.id === streamingId
  })
}
