import { redo, undo, undoSelection } from '@codemirror/commands'
import { StateEffect, type EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { mergeSectionEffect, sectionsField, toggleSectionRoleEffect } from '../thread/cmEditor'
import { replyLock, replyLocked, selectionStep, setReplyLock } from './replyLock'
import { createState, joinSections, runCommand } from './testing'

// A message of the user and the reply that runs.
const TEXTS = ['ask', 'reply']
const ASK_END = TEXTS[0].length

/** The conversation after the user typed `!` at the end of the message (an
 *  undo step), then the lock `locked`, as the watch of the editor sets it. */
function conversation(locked: boolean): EditorState {
  const start = createState(TEXTS, ['user', 'agent'], [ASK_END]).update({ effects: StateEffect.appendConfig.of(replyLock(false)) }).state
  const typed = start.update({ changes: { from: ASK_END, insert: '!' }, selection: { anchor: ASK_END + 1 }, userEvent: 'input.type' }).state
  return lockedAs(typed, locked)
}

function lockedAs(state: EditorState, locked: boolean): EditorState {
  return runCommand(state, (view: EditorView) => {
    setReplyLock(view, locked)
    return true
  }).state
}

const TYPED_DOC = joinSections(['ask!', 'reply'])

// Each change of the conversation that the user can ask for.
const USER_CHANGES: Array<[string, TransactionSpec]> = [
  ['typing', { changes: { from: 0, insert: 'x' }, userEvent: 'input.type' }],
  ['a Delete Line', { changes: { from: 0, to: ASK_END + 1 }, userEvent: 'delete.line' }],
  // A section merge is a doc change with an effect: the two go together.
  ['a merge of the reply into the message', {
    changes: { from: ASK_END + 1, to: TYPED_DOC.length - TEXTS[1].length },
    effects: mergeSectionEffect.of({ removeIndex: 1 }),
    userEvent: 'delete.backward',
  }],
  ['a role toggle', { effects: toggleSectionRoleEffect.of({ id: 's1' }), userEvent: 'input.role' }],
]

function roles(state: EditorState): string[] {
  return state.field(sectionsField).map((section) => section.role)
}

describe('replyLock', () => {
  it('drops each change that the user asks for while the reply runs, as a whole', () => {
    for (const [name, spec] of USER_CHANGES) {
      const changed = conversation(false).update(spec).state
      expect(changed.doc.toString() !== TYPED_DOC || roles(changed).join() !== 'user,agent', `${name} changes the conversation with no lock`).toBe(true)

      const locked = conversation(true).update(spec).state
      expect(locked.doc.toString(), name).toBe(TYPED_DOC)
      expect(roles(locked), name).toStrictEqual(['user', 'agent'])
    }
  })

  it('lets the writes of Dez through, and the moves of the caret', () => {
    const streamed = conversation(true).update({ changes: { from: TYPED_DOC.length, insert: ' more' } }).state
    expect(streamed.doc.toString()).toBe(`${TYPED_DOC} more`)

    const moved = streamed.update({ selection: { anchor: 0 }, userEvent: 'select' }).state
    expect(moved.selection.main.head).toBe(0)
  })

  it('refuses Undo and Redo, and lets the selection undo take back only the selection', () => {
    const locked = conversation(true)
    expect(runCommand(locked, undo).handled).toBe(false)
    expect(runCommand(locked, redo).handled).toBe(false)

    // CodeMirror's selection undo takes the typed `!` back when no
    // selection change came after it.
    expect(runCommand(conversation(false), selectionStep(undoSelection)).state.doc.toString()).toBe(joinSections(TEXTS))
    expect(runCommand(locked, selectionStep(undoSelection)).state.doc.toString()).toBe(TYPED_DOC)

    const moved = locked.update({ selection: { anchor: 0 }, userEvent: 'select' }).state
    const back = runCommand(moved, selectionStep(undoSelection)).state
    expect(back.selection.main.head).toBe(ASK_END + 1)
    expect(back.doc.toString()).toBe(TYPED_DOC)
  })

  it('unlocks when the reply ends, and dispatches nothing for a lock that does not change', () => {
    const locked = conversation(true)
    expect(replyLocked(locked)).toBe(true)
    expect(locked.readOnly).toBe(true)
    expect(lockedAs(locked, true)).toBe(locked)

    const unlocked = lockedAs(locked, false)
    expect(replyLocked(unlocked)).toBe(false)
    expect(unlocked.readOnly).toBe(false)
    expect(unlocked.update(USER_CHANGES[0][1]).state.doc.toString()).toBe(`x${TYPED_DOC}`)
    expect(runCommand(unlocked, undo).state.doc.toString()).toBe(joinSections(TEXTS))
  })
})
