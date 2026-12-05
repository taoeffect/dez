import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { EditorSelection, EditorState, type Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { compactionBlockText } from '../../model/chat/compaction'
import { promptNode, sectionPlainText, textNode } from '../../model/chat/content'
import type { Section, SectionThinking, TextNode } from '../../model/chat/types'
import { endStreamSection } from '../../model/streams/sections'
import { reply, user } from '../../model/streams/testing'
import { SECTION_SEP, editorContent, initialSectionModels, mergeSectionEffect, pillsField, promptPillRanges, sectionModelsEqual, sectionsField, sectionsToDoc, setSectionsEffect } from '../thread/cmEditor'
import { setStreamingSectionEffect, streamingSectionField } from '../thread/modelChip'
import { editsAgentText } from './agentTextEdits'
import { sectionSpans, type SectionKey } from './sectionSpans'
import { historyAnew, streamEndTransactions, textDifference } from './streamEnd'
import { streamWriteMarks } from './streamWrites'
import { CHIP, createState, drawnDecorations, longConversation, placeOf, runCommand, stateOfSections } from './testing'
import { openToolCallEffects, openToolCalls } from './toolCalls'

// The state after `transactions`, which are in the order of their
// dispatch.
function stateAfter(transactions: readonly Transaction[]): EditorState {
  return transactions[transactions.length - 1].state
}

describe('historyAnew', () => {
  // A conversation with one undo step, one redo step, and the open panel
  // of a tool call.
  function edited(): EditorState {
    const typed = (state: EditorState, text: string): EditorState =>
      state.update({ changes: { from: 0, insert: text }, userEvent: 'input.type', annotations: isolateHistory.of('full') }).state
    const state = runCommand(typed(typed(createState(['ask', `reply\n${CHIP}`, 'next'], ['user', 'agent', 'user']), 'x'), 'y'), undo).state
    return state.update({ effects: openToolCallEffects(state, 'a') }).state
  }

  it('empties the history: no Undo and no Redo changes the state', () => {
    const state = edited()
    expect([undoDepth(state), redoDepth(state)]).toEqual([1, 1])

    const end = stateAfter(historyAnew(state))

    expect([undoDepth(end), redoDepth(end)]).toEqual([0, 0])
    expect(runCommand(end, undo).state).toBe(end)
    expect(runCommand(end, redo).state).toBe(end)
  })

  // The same value objects: no reader of a field has new work, and the
  // view draws nothing again.
  it('keeps the value of each other field', () => {
    const state = edited()

    const end = stateAfter(historyAnew(state))

    expect(end.doc).toBe(state.doc)
    expect(end.selection.eq(state.selection)).toBe(true)
    expect(end.field(sectionsField)).toBe(state.field(sectionsField))
    expect(end.field(pillsField)).toBe(state.field(pillsField))
    expect(openToolCalls(end)).toBe(openToolCalls(state))
    expect(openToolCalls(end).has('a')).toBe(true)
    // The same spans, so each section has the key that it had.
    expect(sectionSpans(end)).toBe(sectionSpans(state))
    expect(end.facet(EditorView.decorations)).toBe(state.facet(EditorView.decorations))
  })

  it('leaves a history that takes the next edit, and one Undo takes it back', () => {
    const start = stateAfter(historyAnew(edited()))

    const typed = start.update({ changes: { from: 0, insert: 'z' }, userEvent: 'input.type' }).state
    expect(undoDepth(typed)).toBe(1)
    const undone = runCommand(typed, undo).state

    expect(undone.doc.toString()).toBe(start.doc.toString())
    expect([undoDepth(undone), redoDepth(undone)]).toEqual([0, 1])
  })

  // Section models are no doc text: the history keeps the model of each
  // separator that a change deletes (`sectionsField`).
  it('leaves a history that puts the model of a merged section back', () => {
    const start = stateAfter(historyAnew(edited()))
    const separator = placeOf(start, SECTION_SEP)

    const merged = start.update({
      changes: { from: separator - 1, to: separator + 2 },
      effects: mergeSectionEffect.of({ removeIndex: 1 }),
      userEvent: 'delete.backward',
    }).state
    expect(merged.field(sectionsField).map(({ id }) => id)).toEqual(['s0', 's2'])
    const undone = runCommand(merged, undo).state

    expect(undone.doc.toString()).toBe(start.doc.toString())
    expect(undone.field(sectionsField)).toStrictEqual(start.field(sectionsField))
  })
})

describe('textDifference', () => {
  it('is null for equal texts', () => {
    expect(textDifference('', '')).toBeNull()
    expect(textDifference('abc', 'abc')).toBeNull()
  })

  it('is the one replace between the common start and the common end', () => {
    const cases: Array<[name: string, have: string, want: string, replace: { from: number, to: number, insert: string }]> = [
      ['an insert at the end', 'abc', 'abcde', { from: 3, to: 3, insert: 'de' }],
      ['a delete at the end', 'abcde', 'abc', { from: 3, to: 5, insert: '' }],
      ['a replace at the end', 'abcde', 'abcxyz', { from: 3, to: 5, insert: 'xyz' }],
      ['an insert in the middle', 'abef', 'abcdef', { from: 2, to: 2, insert: 'cd' }],
      ['a delete in the middle', 'abcdef', 'abef', { from: 2, to: 4, insert: '' }],
      ['a replace in the middle', 'abcdef', 'abXef', { from: 2, to: 4, insert: 'X' }],
      ['an insert at the start', 'def', 'abcdef', { from: 0, to: 0, insert: 'abc' }],
      ['a delete at the start', 'abcdef', 'def', { from: 0, to: 3, insert: '' }],
      ['a replace at the start', 'abcdef', 'xydef', { from: 0, to: 3, insert: 'xy' }],
      ['a text for no text', '', 'abc', { from: 0, to: 0, insert: 'abc' }],
      ['no text for a text', 'abc', '', { from: 0, to: 3, insert: '' }],
      ['texts with no common part', 'abc', 'xyz', { from: 0, to: 3, insert: 'xyz' }],
    ]
    for (const [name, have, want, replace] of cases) {
      expect(textDifference(have, want), name).toEqual(replace)
      expect(have.slice(0, replace.from) + replace.insert + have.slice(replace.to), name).toBe(want)
    }
  })

  // The common end must not take a char that the common start took.
  it('counts no char in the common start and in the common end', () => {
    expect(textDifference('ab', 'aab')).toEqual({ from: 1, to: 1, insert: 'a' })
    expect(textDifference('aab', 'ab')).toEqual({ from: 1, to: 2, insert: '' })
    expect(textDifference('aa', 'a')).toEqual({ from: 1, to: 2, insert: '' })
    expect(textDifference('a', 'aa')).toEqual({ from: 1, to: 1, insert: 'a' })
    expect(textDifference('abab', 'ab')).toEqual({ from: 2, to: 4, insert: '' })
  })
})

describe('editorContent', () => {
  // CodeMirror makes each `\r\n` and each `\r` of a text one line break,
  // and the store keeps them: a compare with the raw text would find a
  // difference at the end of each such reply.
  it('has the text of the store as a doc holds it, with no carriage return', () => {
    const sections = [user('ask', 'one\r\ntwo\rthree\n\rfour'), reply('reply', 'a\r\n\r\nb\r')]
    const raw = sectionsToDoc(sections)
    const doc = EditorState.create({ doc: raw }).doc.toString()
    expect(raw).toContain('\r')

    expect(editorContent(sections).doc).toBe(doc)
    expect(textDifference(doc, editorContent(sections).doc)).toBeNull()
    expect(textDifference(doc, raw)).not.toBeNull()
  })

  it('has one model for each section of the doc, and the metadata of each prompt pill', () => {
    const pill = promptNode({ id: 'p1', promptId: 'saved', name: 'Review', body: 'Review this.' })
    const sections: Section[] = [
      { id: 'ask', role: 'user', content: [textNode('Use '), pill] },
      // A model wrote a separator char: the doc has a section more.
      { ...reply('reply', `one\n${SECTION_SEP}\ntwo`), durationMs: 900 },
    ]

    const content = editorContent(sections)

    expect(content.models).toHaveLength(3)
    expect(content.models.slice(0, 2)).toStrictEqual(initialSectionModels(sections))
    expect(content.models[2]).toMatchObject({ role: 'user', generated: true })
    expect([...content.pills.keys()]).toEqual(['p1'])
  })
})

describe('streamEndTransactions', () => {
  const THINKING: SectionThinking = { text: 'Plan the answer.' }
  const BLOCK = compactionBlockText({ count: 1, lastId: null, pictures: [] }, '## Summary\nA fox.')
  // Two sections that no end of a reply changes, then the message that
  // the reply answers.
  const earlier = (): Section[] => [user('first', 'A first message.'), { ...reply('answer', `A first answer.\n${CHIP}`), durationMs: 700 }, user('ask', 'A question.')]

  // A tab whose reply runs: the sections of the store, which are
  // `before` and then the section of the reply with the text `text`, and
  // the state of the editor that shows them.
  function replying(text: string, before: Section[] = earlier(), thinking?: SectionThinking): { sections: Section[], running: Section, state: EditorState } {
    const running: Section = { ...reply('reply', text), ...(thinking && { thinking }) }
    const sections = [...before, running]
    return { sections, running, state: stateOfSections(sections, running.id) }
  }

  // One token of a reply, as the store takes it.
  function storeToken(section: Section, token: string): void {
    const last = section.content[section.content.length - 1] as TextNode
    last.text += token
  }

  // One token of a reply at the doc end, as a flush of the stream writes
  // of the editor dispatches it (`StreamBatch`, streamWrites.ts).
  function editorToken(state: EditorState, token: string): EditorState {
    return state.update({ changes: { from: state.doc.length, insert: token }, annotations: streamWriteMarks(token) }).state
  }

  // What the two watchers of ThreadEditor.vue give the state when the
  // store changed the sections and ended the stream: the models of the
  // store, with a separator at the doc end for each new section
  // (`syncViewStructureToStoreSections`, which leaves a store with fewer
  // sections to the end of the reply), and no streaming section. They
  // run before the end of a reply, but only when their value changed.
  function afterWatchers(state: EditorState, sections: Section[]): EditorState {
    const models = initialSectionModels(sections)
    const current = state.field(sectionsField)
    const added = models.length - current.length
    const synced = sectionModelsEqual(current, models) || added < 0
      ? state
      : state.update({ ...(added > 0 && { changes: { from: state.doc.length, insert: `\n${SECTION_SEP}\n`.repeat(added) } }), effects: setSectionsEffect.of(models) }).state
    return synced.update({ effects: setStreamingSectionEffect.of(null) }).state
  }

  // The key of each section of `state`, by the id of the section.
  function keysOf(state: EditorState): Map<string, SectionKey> {
    const spans = sectionSpans(state)
    return new Map(state.field(sectionsField).map((model, index) => [model.id, spans[index].key]))
  }

  // The end of the reply of `sections` in `state`. After it, the state
  // has what a new state of `sections` has (the doc, the section models,
  // the prompt pills, and each decoration), the caret is at the doc end,
  // the history is empty, and each section of `kept` has the key object
  // that it had. Returns the transactions.
  function ends(state: EditorState, sections: Section[], kept: string[] = ['first', 'answer']): Transaction[] {
    const transactions = streamEndTransactions(state, sections, null)
    const end = stateAfter(transactions)
    const wanted = editorContent(sections).doc
    expect(end.doc.toString()).toBe(wanted)
    const anew = stateOfSections(sections, null, EditorSelection.single(wanted.length))
    expect(end.field(sectionsField)).toStrictEqual(anew.field(sectionsField))
    expect(end.field(streamingSectionField)).toBeNull()
    expect(promptPillRanges(end)).toStrictEqual(promptPillRanges(anew))
    expect(drawnDecorations(end)).toStrictEqual(drawnDecorations(anew))
    expect(end.selection.eq(anew.selection)).toBe(true)
    expect([undoDepth(end), redoDepth(end)]).toEqual([0, 0])
    expect(runCommand(end, undo).state).toBe(end)
    const before = keysOf(state)
    const after = keysOf(end)
    for (const id of kept) {
      expect(after.get(id), id).toBeDefined()
      expect(after.get(id), id).toBe(before.get(id))
    }
    return transactions
  }

  it('gives a finished reply its time and the section of the next message', () => {
    const { sections, running, state } = replying('The answer')
    storeToken(running, ' ends.')
    const told = editorToken(state, ' ends.')
    endStreamSection(sections, running, 'finished', 1200)

    const end = stateAfter(ends(told, sections))

    expect(end.sliceDoc(told.doc.length)).toBe(`\n${SECTION_SEP}\n`)
    expect(end.field(sectionsField).slice(-2)).toMatchObject([{ id: 'reply', durationMs: 1200 }, { role: 'user' }])
  })

  // The usual case: the text of the store is the doc, and the watchers
  // gave the state the new section and the time before.
  it('changes no text and no section model when the watchers did that work before', () => {
    const { sections, running, state } = replying('The answer')
    storeToken(running, ' ends.')
    endStreamSection(sections, running, 'finished', 1200)
    const told = afterWatchers(editorToken(state, ' ends.'), sections)

    const transactions = ends(told, sections, ['first', 'answer', 'ask', 'reply'])

    expect(transactions.some((tr) => tr.docChanged)).toBe(false)
    expect(stateAfter(transactions).field(sectionsField)).toBe(told.field(sectionsField))
    expect(stateAfter(transactions).field(pillsField)).toBe(told.field(pillsField))
    // The caret, then the two of the history.
    expect(transactions).toHaveLength(3)
  })

  // The streaming section is that of the store, also when its watcher
  // did not run yet: the pill of the reply shows its time, not a live one.
  it('ends the streaming mark of the reply when only the section watcher ran', () => {
    const { sections, running, state } = replying('The answer.')
    endStreamSection(sections, running, 'finished', 1200)
    const told = state.update({ changes: { from: state.doc.length, insert: `\n${SECTION_SEP}\n` }, effects: setSectionsEffect.of(initialSectionModels(sections)) }).state
    expect(told.field(streamingSectionField)).toBe('reply')

    const transactions = ends(told, sections, ['first', 'answer', 'ask', 'reply'])

    expect(transactions.some((tr) => tr.docChanged)).toBe(false)
  })

  it('takes away the section of a reply that the user stopped before its text', () => {
    const { sections, running, state } = replying('', earlier(), THINKING)
    endStreamSection(sections, running, 'cancelled', 300)
    expect(sections.map(({ id }) => id)).toEqual(['first', 'answer', 'ask'])

    // The section watcher leaves a store with fewer sections alone.
    for (const told of [state, afterWatchers(state, sections)]) {
      const end = stateAfter(ends(told, sections))
      expect(end.doc.toString().endsWith('A question.')).toBe(true)
      expect(end.field(sectionsField).map(({ id }) => id)).toEqual(['first', 'answer', 'ask'])
    }
  })

  it('keeps the blank section of a failed reply that has thinking', () => {
    const { sections, running, state } = replying('', earlier(), THINKING)
    endStreamSection(sections, running, 'error', 300)

    for (const told of [state, afterWatchers(state, sections)]) {
      const models = stateAfter(ends(told, sections)).field(sectionsField)
      expect(models).toHaveLength(5)
      expect(models[3]).toMatchObject({ id: 'reply', role: 'agent', thinking: THINKING, durationMs: 300 })
    }
  })

  it('blanks a reply that has only whitespace', () => {
    const { sections, running, state } = replying('')
    storeToken(running, ' \n\n ')
    const told = editorToken(state, ' \n\n ')
    endStreamSection(sections, running, 'finished', 300)
    expect(sectionPlainText(running)).toBe('')

    for (const start of [told, afterWatchers(told, sections)]) {
      const end = stateAfter(ends(start, sections))
      expect(end.doc.toString().endsWith(`A question.\n${SECTION_SEP}\n\n${SECTION_SEP}\n`)).toBe(true)
    }
  })

  // The reply that a compaction ran in is the compaction section: the
  // block, then the reply text. A blank reply text goes, with the line
  // break after the block.
  it('leaves only the block of a compaction section whose reply text is blank', () => {
    for (const status of ['finished', 'cancelled'] as const) {
      const { sections, running, state } = replying(`${BLOCK}\n`, [], THINKING)
      storeToken(running, ' \n')
      const told = editorToken(state, ' \n')
      endStreamSection(sections, running, status, 900)
      expect(sectionPlainText(running)).toBe(BLOCK)

      for (const start of [told, afterWatchers(told, sections)]) {
        const end = stateAfter(ends(start, sections, []))
        expect(end.doc.toString(), status).toBe(`${BLOCK}\n${SECTION_SEP}\n`)
        expect(end.field(sectionsField).map(({ role }) => role), status).toEqual(['agent', 'user'])
      }
    }
  })

  // A stream write goes to the doc end. With a section of the user after
  // the reply, that is the wrong section, and the store has the tokens in
  // the reply.
  it('moves the last tokens from a section of the user after the reply into the reply', () => {
    const next = user('next', 'A next message.')
    const { sections, running } = replying('The answer', earlier())
    sections.push(next)
    const state = stateOfSections(sections, running.id)
    storeToken(running, ' ends.')
    const told = editorToken(state, ' ends.')
    expect(told.doc.toString().endsWith('A next message. ends.')).toBe(true)
    endStreamSection(sections, running, 'finished', 1200)

    for (const start of [told, afterWatchers(told, sections)]) {
      const end = stateAfter(ends(start, sections))
      expect(end.doc.toString().endsWith(`The answer ends.\n${SECTION_SEP}\nA next message.`)).toBe(true)
    }
  })

  // The store has every token at once; the editor gets the tokens of a
  // frame in one update, and the end of the reply drops those that wait.
  it('takes the tokens that the editor did not get from the store', () => {
    const { sections, running, state } = replying('The answer')
    storeToken(running, ' ends.\n\nA last line.')
    endStreamSection(sections, running, 'finished', 1200)

    for (const start of [state, afterWatchers(state, sections)]) {
      const end = stateAfter(ends(start, sections))
      expect(end.doc.toString().endsWith(`The answer ends.\n\nA last line.\n${SECTION_SEP}\n`)).toBe(true)
    }
  })

  it('keeps the prompt pills of the part that it replaces, and draws a pill that only the store has', () => {
    const collapsed = promptNode({ id: 'p1', promptId: 'saved', name: 'Review', body: 'Review this.' })
    const expanded = promptNode({ id: 'p2', promptId: null, name: 'Plan', body: 'Step one.\nStep two.', expanded: true })
    const next: Section = { id: 'next', role: 'user', content: [textNode('Use '), collapsed, textNode(' and '), expanded, textNode(' now.')] }
    const { sections, running } = replying('The answer', earlier())
    sections.push(next)
    const state = stateOfSections(sections, running.id)
    storeToken(running, ' ends.')
    const told = editorToken(state, ' ends.')
    endStreamSection(sections, running, 'finished', 1200)
    // No state of the editor had this pill.
    next.content.push(promptNode({ id: 'p3', promptId: null, name: 'Check', body: 'Check it.' }), textNode(''))

    const end = stateAfter(ends(told, sections))

    expect(promptPillRanges(end).map(({ id }) => id)).toEqual(['p1', 'p2', 'p3'])
    expect(end.field(pillsField).get('p2')).toMatchObject({ name: 'Plan', expanded: true })
    expect(end.field(pillsField).get('p3')).toMatchObject({ name: 'Check', expanded: false })
  })

  // The edited mark of a tab is for a change of a reply by the user
  // (`editsAgentText`): the end of a reply changes its text as a program.
  it('is no edit of a reply by the user', () => {
    const { sections, running, state } = replying('')
    storeToken(running, ' \n')
    const told = editorToken(state, ' \n')
    endStreamSection(sections, running, 'finished', 300)

    const transactions = streamEndTransactions(told, sections, null)

    expect(transactions.some((tr) => tr.docChanged)).toBe(true)
    expect(transactions.some(editsAgentText)).toBe(false)
  })

  // The stream writes are in the history: an Undo after the end would
  // take text out of the reply.
  it('leaves no Undo of the tokens of the reply, and one Undo for the next text of the user', () => {
    const { sections, running, state } = replying('')
    storeToken(running, 'The answer.')
    const told = editorToken(state, 'The answer.')
    expect(undoDepth(told)).toBeGreaterThan(0)
    endStreamSection(sections, running, 'finished', 1200)
    const end = stateAfter(streamEndTransactions(told, sections, null))

    const typed = end.update(end.replaceSelection('Thanks.'), { userEvent: 'input.type' }).state
    expect(typed.doc.toString().endsWith(`The answer.\n${SECTION_SEP}\nThanks.`)).toBe(true)
    const undone = runCommand(typed, undo).state

    expect(undone.doc.toString()).toBe(end.doc.toString())
    expect(runCommand(undone, undo).state).toBe(undone)
  })

  it('gives a long conversation what a new state has, and each earlier section keeps its key', () => {
    for (const compacted of [false, true]) {
      const { texts, roles } = longConversation({ compacted })
      const sections = texts.map((text, index) => roles[index] === 'user' ? user(`s${index}`, text) : reply(`s${index}`, text))
      const running = sections[sections.length - 1]
      const state = stateOfSections(sections, running.id)
      storeToken(running, '\n\nThe last words.')
      const told = editorToken(state, '\n\nThe last words.')
      const earlierIds = sections.slice(0, -1).map(({ id }) => id)
      endStreamSection(sections, running, 'finished', 1200)

      ends(told, sections, earlierIds)
      ends(afterWatchers(told, sections), sections, [...earlierIds, running.id])
    }
  })
})
