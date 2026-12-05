import { undo } from '@codemirror/commands'
import { Transaction, type EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Role, SectionThinking } from '../../model/chat/types'
import { SECTION_SEP, sectionsField, setSectionThinkingEffect, toggleSectionRoleEffect } from '../thread/cmEditor'
import { setStreamingSectionEffect } from '../thread/modelChip'
import { StreamBatch, storeHoldsChanges, streamWriteMarks } from './streamWrites'
import { createState, joinSections } from './testing'

// A message of the user and the reply that streams: section `s1`, the last
// one. `streamingId` is what the editor knows of the stream.
function replying(texts = ['ask', 'reply'], roles: Role[] = ['user', 'agent'], streamingId: string | null = 's1'): EditorState {
  return createState(texts, roles).update({ effects: setStreamingSectionEffect.of(streamingId) }).state
}

// What a flush of the stream writes dispatches for the text `token`.
function append(state: EditorState, token: string): Transaction {
  return state.update({ changes: { from: state.doc.length, insert: token }, annotations: streamWriteMarks(token) })
}

function typed(state: EditorState, pos: number): Transaction {
  return state.update({ changes: { from: pos, insert: '!' }, userEvent: 'input.type' })
}

describe('streamWriteMarks', () => {
  it('marks a text that the doc holds as the store holds it', () => {
    expect(streamWriteMarks('token')).toHaveLength(1)
    expect(streamWriteMarks('one\ntwo', '')).toHaveLength(1)
  })

  // The doc reads a sentinel char as a separator or a part of a pill, and
  // CodeMirror makes a carriage return a line break: the store holds the
  // raw text, so the write-back must run.
  it('does not mark a text with a sentinel char or a carriage return', () => {
    for (const text of [`a\n${SECTION_SEP}\nb`, 'a\u{E000}b', 'a\u{E001}b', 'a\u{E002}b', 'a\u{E003}b', 'a\r\nb', 'a\r']) {
      expect(streamWriteMarks(text), JSON.stringify(text)).toEqual([])
      expect(streamWriteMarks('tail', text), JSON.stringify(text)).toEqual([])
    }
  })
})

describe('storeHoldsChanges', () => {
  it('is true for stream writes into the last section', () => {
    const state = replying()
    const first = append(state, ' more')
    expect(storeHoldsChanges([first])).toBe(true)
    expect(storeHoldsChanges([first, append(first.state, ' text')])).toBe(true)

    // The new text of a group of tool blocks, in place of the old one.
    const from = state.doc.length - 'reply'.length
    const replaced = state.update({ changes: { from, to: state.doc.length, insert: 'answer' }, annotations: streamWriteMarks('reply', 'answer') })
    expect(replaced.state.doc.toString()).toBe(joinSections(['ask', 'answer']))
    expect(storeHoldsChanges([replaced])).toBe(true)
  })

  // The streaming section is the compaction section, the only one.
  it('is true for a stream write into a first section that is the last one', () => {
    const state = createState(['reply'], ['user']).update({ effects: setStreamingSectionEffect.of('s0') }).state
    expect(storeHoldsChanges([append(state, ' more')])).toBe(true)
  })

  // The doc end is then in the section of the user, and the store writes
  // into the reply: the write-back makes the doc the truth.
  it('is false for a stream write after the user added a section after the reply', () => {
    expect(storeHoldsChanges([append(replying(['ask', 'reply', 'next'], ['user', 'agent', 'user']), ' more')])).toBe(false)
  })

  it('is false when a user edit and a stream write are in one update', () => {
    const state = replying()
    const edit = typed(state, 1)
    expect(storeHoldsChanges([edit])).toBe(false)
    expect(storeHoldsChanges([edit, append(edit.state, ' more')])).toBe(false)
    const write = append(state, ' more')
    expect(storeHoldsChanges([write, typed(write.state, 1)])).toBe(false)
  })

  it('is false for a role toggle, with and without a stream write', () => {
    const state = replying(['ask', 'reply', 'old', 'reply 2'], ['user', 'agent', 'user', 'agent'], 's3')
    const toggle = state.update({ effects: toggleSectionRoleEffect.of({ id: 's2' }) })
    expect(toggle.state.field(sectionsField)[2].role).toBe('agent')
    expect(storeHoldsChanges([toggle])).toBe(false)
    expect(storeHoldsChanges([toggle, append(toggle.state, ' more')])).toBe(false)
    expect(storeHoldsChanges([append(state, ' more')])).toBe(true)
  })

  // The first tokens of a reply can come before the editor knows which
  // section streams.
  it('is false while the editor knows no streaming section, or another one', () => {
    expect(storeHoldsChanges([append(replying(undefined, undefined, null), ' more')])).toBe(false)
    expect(storeHoldsChanges([append(replying(undefined, undefined, 's0'), ' more')])).toBe(false)
    expect(storeHoldsChanges([append(replying(undefined, undefined, 'gone'), ' more')])).toBe(false)
  })

  it('is false for a stream write that has no mark', () => {
    const state = replying()
    const separator = append(state, `\n${SECTION_SEP}\nnext`)
    expect(separator.state.field(sectionsField)).toHaveLength(3)
    expect(storeHoldsChanges([separator])).toBe(false)
    expect(storeHoldsChanges([append(state, 'one\r\ntwo')])).toBe(false)
    // A program write of another kind: a tag that a clip Save rewrites.
    expect(storeHoldsChanges([state.update({ changes: { from: state.doc.length, insert: ' more' } })])).toBe(false)
  })

  it('is false for an undo of a stream write', () => {
    const written = append(replying(), ' more').state
    let undone: Transaction | undefined
    expect(undo({ state: written, dispatch: (tr) => { undone = tr } })).toBe(true)

    expect((undone as Transaction).state.doc.toString()).toBe(joinSections(['ask', 'reply']))
    expect(storeHoldsChanges([undone as Transaction])).toBe(false)
  })

  // The thinking of a reply changes no doc text: the store has its own copy.
  it('does not count a transaction that changes no doc text', () => {
    const state = replying()
    const thinking = state.update({ effects: setSectionThinkingEffect.of({ sectionId: 's1', thinking: { text: 'hm' } }) })
    expect(storeHoldsChanges([thinking])).toBe(true)
    expect(storeHoldsChanges([append(state, ' more'), append(state, ' more').state.update({ effects: setSectionThinkingEffect.of({ sectionId: 's1' }) })])).toBe(true)
    expect(storeHoldsChanges([thinking, typed(thinking.state, 1)])).toBe(false)
  })
})

// A batch on a view with no DOM. `updates` has the transactions of each
// view update, and `frames` the frame requests that did not run yet.
// `inUpdate`, when set, runs in each view update, as an update listener.
function waitingWrites(start = replying()) {
  let state = start
  const updates: Transaction[][] = []
  const frames: Array<() => void> = []
  const hooks: { inUpdate?: () => void } = {}
  const batch = new StreamBatch({
    get state() { return state },
    dispatch(transactions) {
      updates.push([...transactions])
      state = transactions[transactions.length - 1].state
      hooks.inUpdate?.()
    },
  }, (flush) => { frames.push(flush) })
  return {
    batch,
    updates,
    frames,
    hooks,
    state: () => state,
    doc: () => state.doc.toString(),
    thinkingOf: (index: number) => state.field(sectionsField)[index].thinking,
    runFrame: () => { frames.shift()?.() },
  }
}

describe('StreamBatch', () => {
  it('puts the tokens of one frame into the doc as one view update', () => {
    const { batch, updates, frames, doc, runFrame } = waitingWrites()
    for (const token of [' one', '', ' two', ' three']) batch.addText(token)

    expect(frames).toHaveLength(1)
    expect(updates).toHaveLength(0)
    expect(doc()).toBe(joinSections(['ask', 'reply']))

    runFrame()
    expect(updates).toHaveLength(1)
    expect(updates[0]).toHaveLength(1)
    expect(doc()).toBe(joinSections(['ask', 'reply one two three']))
    expect(storeHoldsChanges(updates[0])).toBe(true)
  })

  it('asks for no frame for an empty token', () => {
    const { batch, frames } = waitingWrites()
    batch.addText('')
    expect(frames).toHaveLength(0)
    expect(batch.flush()).toBe(false)
  })

  // The store's thinking object of a section grows in place with each
  // thinking token. The view gets its state at the frame, as a copy.
  it('gives each section its newest thinking, in one view update', () => {
    const { batch, updates, frames, thinkingOf, runFrame } = waitingWrites(replying(['ask', 'reply', 'old', 'reply 2'], ['user', 'agent', 'user', 'agent'], 's3'))
    const growing: SectionThinking = { text: 'a' }
    batch.setThinking('s3', growing)
    growing.text += 'b'
    batch.setThinking('s3', growing)
    batch.setThinking('s1', { text: 'first' })
    batch.setThinking('s1', { text: 'second' })

    expect(frames).toHaveLength(1)
    runFrame()
    growing.text += 'c'
    expect(updates).toHaveLength(1)
    expect(updates[0]).toHaveLength(1)
    expect(updates[0][0].docChanged).toBe(false)
    expect(thinkingOf(1)).toEqual({ text: 'second' })
    expect(thinkingOf(3)).toEqual({ text: 'ab' })
  })

  it('removes the thinking of a section whose newest thinking is none', () => {
    const { batch, thinkingOf, runFrame } = waitingWrites()
    batch.setThinking('s1', { text: 'hm' })
    runFrame()
    expect(thinkingOf(1)).toEqual({ text: 'hm' })

    batch.setThinking('s1', { text: 'hm, more' })
    batch.setThinking('s1')
    runFrame()
    expect(thinkingOf(1)).toBeUndefined()
  })

  // The thinking is no undo step, and the text is one: so one view update
  // has a transaction for each.
  it('puts text and thinking into one view update, and only the text into the undo history', () => {
    const { batch, updates, state, thinkingOf, runFrame } = waitingWrites()
    batch.setThinking('s1', { text: 'hm' })
    batch.addText(' more')
    runFrame()

    expect(updates).toHaveLength(1)
    const [text, thinking] = updates[0]
    expect(text.state.doc.toString()).toBe(joinSections(['ask', 'reply more']))
    expect(thinking.startState).toBe(text.state)
    expect(thinking.docChanged).toBe(false)
    expect(thinking.annotation(Transaction.addToHistory)).toBe(false)
    expect(thinkingOf(1)).toEqual({ text: 'hm' })
    expect(storeHoldsChanges(updates[0])).toBe(true)

    let undone: Transaction | undefined
    expect(undo({ state: state(), dispatch: (tr) => { undone = tr } })).toBe(true)
    expect((undone as Transaction).state.doc.toString()).toBe(joinSections(['ask', 'reply']))
    expect((undone as Transaction).state.field(sectionsField)[1].thinking).toEqual({ text: 'hm' })
  })

  it('writes at once on a flush, and its frame then finds nothing', () => {
    const { batch, updates, frames, doc, runFrame } = waitingWrites()
    expect(batch.flush()).toBe(false)
    expect(updates).toHaveLength(0)

    batch.addText(' one')
    expect(batch.flush()).toBe(true)
    expect(doc()).toBe(joinSections(['ask', 'reply one']))
    expect(batch.flush()).toBe(false)

    runFrame()
    expect(updates).toHaveLength(1)
    expect(frames).toHaveLength(0)
  })

  // The frame of a flushed write is still to come: it serves the writes
  // after the flush. A write after that frame needs a new one.
  it('asks for one frame at a time', () => {
    const { batch, updates, frames, doc, runFrame } = waitingWrites()
    batch.addText(' one')
    batch.flush()
    batch.addText(' two')
    batch.setThinking('s1', { text: 'hm' })
    expect(frames).toHaveLength(1)

    runFrame()
    expect(doc()).toBe(joinSections(['ask', 'reply one two']))
    expect(updates).toHaveLength(2)

    batch.addText(' three')
    expect(frames).toHaveLength(1)
    runFrame()
    expect(doc()).toBe(joinSections(['ask', 'reply one two three']))
  })

  it('drops what waits on a clear', () => {
    const { batch, updates, doc, thinkingOf, runFrame } = waitingWrites()
    batch.addText(' gone')
    batch.setThinking('s1', { text: 'gone' })
    batch.clear()

    expect(batch.flush()).toBe(false)
    runFrame()
    expect(updates).toHaveLength(0)

    batch.addText(' kept')
    runFrame()
    expect(doc()).toBe(joinSections(['ask', 'reply kept']))
    expect(thinkingOf(1)).toBeUndefined()
  })

  // One token that the doc holds in another form takes the mark from the
  // whole text of its frame: the write-back then runs for all of it.
  it('gives the text of a frame no mark when one of its tokens can have none', () => {
    const { batch, updates, doc, runFrame } = waitingWrites()
    batch.addText(' one')
    batch.addText('\r\ntwo')
    runFrame()

    expect(doc()).toBe(joinSections(['ask', 'reply one\ntwo']))
    expect(storeHoldsChanges(updates[0])).toBe(false)
  })

  // An update listener of the editor can flush again (`syncDocToStore`).
  it('finds nothing to write on a flush from inside its own view update', () => {
    const { batch, updates, hooks, doc, runFrame } = waitingWrites()
    const flushed: boolean[] = []
    hooks.inUpdate = () => { flushed.push(batch.flush()) }
    batch.addText(' one')
    runFrame()

    expect(flushed).toEqual([false])
    expect(updates).toHaveLength(1)
    expect(doc()).toBe(joinSections(['ask', 'reply one']))
  })

  // The store has the new blocks already. Waiting text with a carriage
  // return has no mark, so the editor writes its doc back after the
  // update: that doc must hold the new blocks, not the old ones.
  it('replaces the blocks in the view update of the text that waits', () => {
    const { batch, updates, hooks, doc } = waitingWrites()
    const writtenBack: string[] = []
    hooks.inUpdate = () => {
      if (!storeHoldsChanges(updates[updates.length - 1])) writtenBack.push(doc())
    }
    batch.addText(' one\r\ntwo')
    batch.addText('\n\n[call: runs]')
    expect(batch.replaceTail('\n\n[call: runs]', '\n\n[call: done]')).toBe(true)

    expect(doc()).toBe(joinSections(['ask', 'reply one\ntwo\n\n[call: done]']))
    expect(writtenBack).toEqual([doc()])
    expect(updates).toHaveLength(1)
  })

  it('needs no write-back for marked text and a replace at the doc end', () => {
    const { batch, updates, doc } = waitingWrites()
    batch.setThinking('s1', { text: 'hm' })
    batch.addText(' [one: runs] [two: runs]')
    expect(batch.replaceTail(' [one: runs] [two: runs]', ' [one: done] [two: runs]')).toBe(true)

    expect(updates).toHaveLength(1)
    expect(doc()).toBe(joinSections(['ask', 'reply [one: done] [two: runs]']))
    expect(storeHoldsChanges(updates[0])).toBe(true)
  })

  it('still puts the text that waits into the view when the doc holds no tail', () => {
    const { batch, updates, frames, doc, runFrame } = waitingWrites()
    batch.addText(' more')
    expect(batch.replaceTail('[call: runs]', '[call: done]')).toBe(false)

    expect(updates).toHaveLength(1)
    expect(doc()).toBe(joinSections(['ask', 'reply more']))
    runFrame()
    expect(updates).toHaveLength(1)
    expect(frames).toHaveLength(0)
  })
})
