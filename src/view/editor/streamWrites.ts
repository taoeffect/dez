// The stream writes of the visible tab: the text and the thinking that the
// stream controller gives the editor right after it put them into the store
// (`writeStreamText`, `updateStreamThinking`, `replaceToolRun`,
// src/controller/stream.ts).
//
// Two rules keep the cost of a token small:
// - One editor update a frame (`StreamBatch`). A fast model sends more than
//   100 tokens a second, and each view update runs every state field and a
//   layout. So the tokens and the thinking wait, and one view update puts
//   them into the view before the next paint. The store has each token at
//   once, as before.
// - No write-back for a stream write (`storeHoldsChanges`). The editor
//   writes its whole doc back to the store after a doc change
//   (`syncDocToStore`, ThreadEditor.vue). For a stream write that work
//   gives the store what it has: it would cost a copy of the whole doc and
//   of every section. So a stream write has a mark, and the update listener
//   of the editor asks `storeHoldsChanges` whether it can leave the
//   write-back out.
import { Annotation, Transaction, type EditorState } from '@codemirror/state'
import { SENTINEL_CHAR } from '../../model/chat/content'
import type { SectionThinking } from '../../model/chat/types'
import { sectionsField, setSectionThinkingEffect, toggleSectionRoleEffect } from '../thread/cmEditor'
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

/** What a batch needs of the editor view that it writes into. A unit test
 *  gives it a fake one: it has no DOM. */
export interface StreamBatchView {
  readonly state: EditorState
  dispatch(transactions: readonly Transaction[]): void
}

/**
 * The stream writes of one view that wait for its next frame: the text for
 * the doc end, and the newest thinking of each section. The store has them
 * already, so only the doc of the view is behind: by one frame at most
 * while the window draws. A hidden window runs no frame; its writes then
 * wait for the next `flush`, or for the first frame after it shows again.
 *
 * `requestFrame` gets a call for the first write that waits. It must run
 * its argument once, before the next paint.
 *
 * `flush` and `clear` are for the code that cannot wait for the frame; the
 * rules of their callers are at `flushStreamWrites` and `dropStreamWrites`
 * (selectors.ts). `replaceTail` is the one stream write that does not wait.
 */
export class StreamBatch {
  private text = ''
  // By section id. A value is the store's own thinking object of the
  // section (it grows in place with each thinking token), or undefined for
  // "no thinking". So one entry for a section is its newest thinking.
  private readonly thinking = new Map<string, SectionThinking | undefined>()
  private frameRequested = false

  constructor(
    private readonly view: StreamBatchView,
    private readonly requestFrame: (flush: () => void) => void,
  ) {}

  /** `text` waits for the frame, after the text that waits already. */
  addText(text: string): void {
    if (text === '') return
    this.text += text
    this.waitForFrame()
  }

  /** The thinking of the section `sectionId` waits for the frame, in place
   *  of the one that waits for that section; none removes the thinking of
   *  the section. */
  setThinking(sectionId: string, thinking?: SectionThinking): void {
    this.thinking.set(sectionId, thinking)
    this.waitForFrame()
  }

  // One frame request serves every write before its frame. A `flush` or a
  // `clear` before the frame leaves the request: the frame then takes the
  // writes that came after it, or finds nothing.
  private waitForFrame(): void {
    if (this.frameRequested) return
    this.frameRequested = true
    this.requestFrame(() => {
      this.frameRequested = false
      this.flush()
    })
  }

  /**
   * Puts what waits into the view now, as one view update, and returns
   * whether something waited. The update has a transaction for each kind,
   * with the rules that each write had as a view update of its own:
   * - the text goes to the doc end, is in the undo history, and has the
   *   mark of a stream write when the joined text can have it
   *   (`streamWriteMarks`);
   * - the thinking is no undo step: an undo must not remove thinking that
   *   the stream still writes. One transaction for both would take the
   *   text out of the undo history too.
   */
  flush(): boolean {
    const transactions = this.takeWaiting()
    if (transactions.length === 0) return false
    this.view.dispatch(transactions)
    return true
  }

  /**
   * Puts `text` in place of the last copy of `tail` in the doc now, and
   * returns whether the doc held `tail`. The stream replaced the same tool
   * blocks in the store first (`replaceToolRun`, src/controller/stream.ts),
   * and the blocks can be in the text that waits. So what waits goes into
   * the view too, as `flush` puts it, before the replace.
   *
   * All of it is one view update. After an update that the store does not
   * hold (`storeHoldsChanges`), such as waiting text with a carriage
   * return, the editor writes its doc back to the store. A flush in an
   * update of its own would write back the doc with the old blocks, over
   * the new blocks of the store, and the marked replace after it would get
   * no write-back: the store would keep the old blocks.
   */
  replaceTail(tail: string, text: string): boolean {
    const transactions = this.takeWaiting()
    const state = transactions.at(-1)?.state ?? this.view.state
    // The streaming section is the doc's last section, so most of the time
    // the blocks are the doc end: only a doc that ends with other text (the
    // user typed after the blocks) is copied and searched as a whole.
    const doc = state.doc
    const endFrom = doc.length - tail.length
    const atEnd = endFrom >= 0 && doc.sliceString(endFrom) === tail
    const from = atEnd ? endFrom : doc.toString().lastIndexOf(tail)
    if (from >= 0) {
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
      transactions.push(state.update({
        changes: { from: from + start, to: from + tail.length - end, insert: text.slice(start, text.length - end) },
        // At the doc end, the store replaced the same copy: the end of its
        // streaming section. After text of the user, the last copy in the
        // doc can be another one than the last copy in the text nodes of
        // the store's section (a prompt pill is no text node), so that
        // write has no mark, and the editor writes its doc back.
        annotations: atEnd ? streamWriteMarks(tail, text) : [],
      }))
    }
    if (transactions.length > 0) this.view.dispatch(transactions)
    return from >= 0
  }

  // What waits, as the transactions of one view update from the state of
  // the view. The batch is empty before the caller dispatches them: an
  // update listener of the view can flush again (`syncDocToStore`,
  // ThreadEditor.vue).
  private takeWaiting(): Transaction[] {
    const text = this.text
    const thinking = [...this.thinking]
    this.clear()
    const transactions: Transaction[] = []
    let state = this.view.state
    if (text !== '') {
      transactions.push(state.update({ changes: { from: state.doc.length, insert: text }, annotations: streamWriteMarks(text) }))
      state = transactions[0].state
    }
    if (thinking.length > 0) {
      transactions.push(state.update({
        effects: thinking.map(([sectionId, value]) => setSectionThinkingEffect.of({ sectionId, ...(value && { thinking: value }) })),
        annotations: Transaction.addToHistory.of(false),
      }))
    }
    return transactions
  }

  /** Drops what waits. The store has it. */
  clear(): void {
    this.text = ''
    this.thinking.clear()
  }
}
