import { undo } from '@codemirror/commands'
import type { EditorState, Transaction } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Role } from '../../model/chat/types'
import { SECTION_SEP, sectionsField, setSectionThinkingEffect, toggleSectionRoleEffect } from '../thread/cmEditor'
import { setStreamingSectionEffect } from '../thread/modelChip'
import { storeHoldsChanges, streamWriteMarks } from './streamWrites'
import { createState, joinSections } from './testing'

// A message of the user and the reply that streams: section `s1`, the last
// one. `streamingId` is what the editor knows of the stream.
function replying(texts = ['ask', 'reply'], roles: Role[] = ['user', 'agent'], streamingId: string | null = 's1'): EditorState {
  return createState(texts, roles).update({ effects: setStreamingSectionEffect.of(streamingId) }).state
}

// What `dez.editor/appendTokenIfVisible` dispatches for `token`.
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
