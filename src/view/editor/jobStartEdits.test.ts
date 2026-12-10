import type { EditorState, TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { compactionNotesText } from '../../model/chat/compactionNotes'
import { bridgedInvoke, compactionBlock, evalBlock, invokeBlock, notesData } from '../../model/chat/testing'
import type { Role } from '../../model/chat/types'
import { jobInfo } from '../../model/tools/testing'
import { toggleSectionRoleEffect } from '../thread/cmEditor'
import { goneJobStarts } from './jobStartEdits'
import { createState, placeOf } from './testing'

// A reply that started `j-aaaa` with a call, and `j-bbbb` with the code of
// a `js_eval` call.
const START_A = invokeBlock('j-aaaa')
const START_B = evalBlock([bridgedInvoke('j-bbbb', 2)])
const TEXTS = ['Make a cat.', ['The reply.', START_A, START_B, 'Done.'].join('\n')]
const ROLES: Role[] = ['user', 'agent']

function gone(spec: (state: EditorState) => TransactionSpec, texts = TEXTS, roles = ROLES): string[] {
  const state = createState(texts, roles)
  const tr = state.update(spec(state))
  return goneJobStarts({ startState: tr.startState, state: tr.state, transactions: [tr] })
}

// The delete of `text`, with its line break, as the user deletes a chip;
// with `userEvent` null, as a write of the program.
const deleted = (text: string, userEvent: string | null = 'delete.selection') => (state: EditorState): TransactionSpec => {
  const from = placeOf(state, text)
  return { changes: { from, to: from + text.length + 1 }, ...(userEvent !== null && { userEvent }) }
}

describe('goneJobStarts', () => {
  it('gives the job of a call block that the user deleted, and of each call of the code of a js_eval block', () => {
    expect(gone(deleted(START_A))).toStrictEqual(['j-aaaa'])
    expect(gone(deleted(START_B))).toStrictEqual(['j-bbbb'])
  })

  // The stream, the tools, and the syncs from the store.
  it('gives nothing for a change that the user did not make', () => {
    expect(gone(deleted(START_A, null))).toStrictEqual([])
  })

  it('gives nothing for an edit that leaves each start in place', () => {
    expect(gone((state) => ({ changes: { from: placeOf(state, 'Done.'), insert: 'All ' }, userEvent: 'input.type' }))).toStrictEqual([])
  })

  it('gives each start of a reply that the user made a message', () => {
    expect(gone(() => ({ effects: toggleSectionRoleEffect.of({ id: 's1' }), userEvent: 'input.role' }))).toStrictEqual(['j-aaaa', 'j-bbbb'])
  })

  // A paste of the block elsewhere keeps the job's start in the doc.
  it('gives nothing for a start that the edit moved to another reply', () => {
    const texts = [...TEXTS, 'Next.', 'Another reply.']
    const roles: Role[] = [...ROLES, 'user', 'agent']
    expect(gone((state) => {
      const from = placeOf(state, START_A)
      return { changes: [{ from, to: from + START_A.length + 1 }, { from: placeOf(state, 'Another reply.'), insert: `${START_A}\n` }], userEvent: 'move.drop' }
    }, texts, roles)).toStrictEqual([])
  })

  it('gives the jobs of the notes of a compaction block that Select All and a delete took out', () => {
    const notes = compactionNotesText(notesData({ jobs: [jobInfo({ id: 'j-cccc', call: { number: 3, label: 'A dog' } })] }))
    const texts = [`${compactionBlock(notes)}\nThe reply goes on.\n${START_A}`, 'Next.']

    expect(gone((state) => ({ changes: { from: 0, to: state.doc.length }, userEvent: 'delete.selection' }), texts, ['agent', 'user'])).toStrictEqual(['j-cccc', 'j-aaaa'])
  })
})
