import { history, isolateHistory, redo, undo } from '@codemirror/commands'
import { EditorState, type Text, type TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { compactionTagText } from '../../model/chat/compaction'
import { SECTION_SEP, mergeSectionEffect, sectionsField, setSectionThinkingEffect, splitSectionEffect, toggleSectionRoleEffect, type SectionModel } from '../thread/cmEditor'
import { agentSectionTexts, sectionTexts } from './lineBlocks'
import { sectionMemo, sectionSpans, sectionSpansField, type SectionSpan } from './sectionSpans'
import { runCommand } from './testing'

const SEPARATOR = `\n${SECTION_SEP}\n`
const DOC = ['Ask this now', 'An answer\nof two lines', 'More', 'The last answer'].join(SEPARATOR)
const MODELS: SectionModel[] = [
  { id: 'u1', role: 'user' },
  { id: 'a1', role: 'agent' },
  { id: 'u2', role: 'user' },
  { id: 'a2', role: 'agent' },
]

function spansState(doc: string | Text = DOC, models: SectionModel[] = MODELS, withField = true): EditorState {
  return EditorState.create({ doc, extensions: [sectionsField.init(() => models), withField ? sectionSpansField : [], history()] })
}

function spansOf(state: EditorState): readonly SectionSpan[] {
  return state.field(sectionSpansField)
}

/** The range and the text of each section of `doc`, by a search for each
 *  separator in the whole text: the rule that the field must follow. */
function sectionsOfText(doc: string): Array<{ from: number, to: number, text: string }> {
  const sections: Array<{ from: number, to: number, text: string }> = []
  let from = 0
  for (;;) {
    const separator = doc.indexOf(SECTION_SEP, from)
    const end = separator < 0 ? doc.length : doc[separator - 1] === '\n' ? separator - 1 : separator
    const to = Math.max(from, end)
    sections.push({ from, to, text: doc.slice(from, to) })
    if (separator < 0) return sections
    from = doc[separator + 1] === '\n' ? separator + 2 : separator + 1
  }
}

/** The spans of `state` are those of a new state of its doc and its
 *  section models, and the ranges and the texts that the doc text gives. */
function expectTrueSpans(state: EditorState, name: string): void {
  const spans = spansOf(state)
  expect(spans.map(({ from, to, key }) => ({ from, to, text: key.text })), name).toStrictEqual(sectionsOfText(state.doc.toString()))
  expect(spans.map(({ key }) => key.role), name).toStrictEqual(state.field(sectionsField).map(({ role }) => role))
  expect(spans, name).toStrictEqual(spansOf(spansState(state.doc, state.field(sectionsField))))
}

function find(state: EditorState, text: string): number {
  const index = state.doc.toString().indexOf(text)
  expect(index, `"${text}" in the doc`).toBeGreaterThanOrEqual(0)
  return index
}

type Edit = [name: string, apply: (state: EditorState) => EditorState]

function change(name: string, spec: (state: EditorState) => TransactionSpec): Edit {
  return [name, (state) => state.update(spec(state)).state]
}

/** Applies `edits` one after the other; after each, the spans are true. */
function applyEdits(start: EditorState, edits: Edit[]): EditorState {
  let state = start
  expectTrueSpans(state, 'the start')
  for (const [name, apply] of edits) {
    state = apply(state)
    expectTrueSpans(state, name)
  }
  return state
}

/** For each section after a change: the index of the section before the
 *  change whose key object it has, or null for a new key. */
function keptKeys(before: EditorState, after: EditorState): Array<number | null> {
  const keys = spansOf(before).map(({ key }) => key)
  return spansOf(after).map(({ key }) => {
    const index = keys.indexOf(key)
    return index < 0 ? null : index
  })
}

describe('the spans of the sections of a state', () => {
  it('gives each section its range, its text, its role, and whether it is the first', () => {
    const spans = spansOf(spansState())

    expect(spans.map(({ key }) => key)).toStrictEqual([
      { text: 'Ask this now', role: 'user', first: true },
      { text: 'An answer\nof two lines', role: 'agent', first: false },
      { text: 'More', role: 'user', first: false },
      { text: 'The last answer', role: 'agent', first: false },
    ])
    expect(spans.map(({ from, to, start }) => [start, from, to])).toStrictEqual([[0, 0, 12], [14, 15, 37], [39, 40, 44], [46, 47, 62]])
  })

  it('has the spans of a new state of the same doc after each change', () => {
    const end = applyEdits(spansState(), [
      change('a token at the doc end', (state) => ({ changes: { from: state.doc.length, insert: ' and a token' } })),
      change('a key in the middle', (state) => ({ changes: { from: find(state, 'of two'), insert: 'x' } })),
      change('a key at the doc start', () => ({ changes: { from: 0, insert: 'x' } })),
      change('a delete in a section', (state) => ({ changes: { from: find(state, 'More'), to: find(state, 'More') + 2 } })),
      change('two changes in one section', (state) => ({
        changes: [{ from: find(state, 'An'), insert: 'Not ' }, { from: find(state, 'lines'), to: find(state, 'lines') + 5, insert: 'words' }],
      })),
      change('two changes in two sections', (state) => ({
        changes: [{ from: find(state, 'Ask'), insert: 'We ' }, { from: find(state, 'last'), to: find(state, 'last') + 4, insert: 'final' }],
      })),
      change('a split', (state) => ({
        changes: { from: find(state, 'of two'), insert: SEPARATOR },
        effects: splitSectionEffect.of({ afterIndex: 1, newId: 'u3' }),
      })),
      change('a merge', (state) => ({
        changes: { from: find(state, 'of two') - SEPARATOR.length, to: find(state, 'of two') },
        effects: mergeSectionEffect.of({ removeIndex: 2 }),
        annotations: isolateHistory.of('full'),
      })),
      ['an undo of the merge', (state) => runCommand(state, undo).state],
      ['a redo of the merge', (state) => runCommand(state, redo).state],
      change('a paste with two separators', (state) => ({ changes: { from: find(state, 'now'), insert: `one${SEPARATOR}two${SEPARATOR}three ` } })),
      change('a delete over a separator', (state) => ({ changes: { from: find(state, 'words'), to: find(state, 'words') + 'words'.length + SEPARATOR.length + 1 } })),
      change('a separator in place of a separator', (state) => ({ changes: { from: find(state, SECTION_SEP), to: find(state, SECTION_SEP) + 1, insert: `x${SECTION_SEP}y` } })),
      change('a role toggle', () => ({ effects: toggleSectionRoleEffect.of({ id: 'a2' }) })),
      change('a key after the role toggle', (state) => ({ changes: { from: state.doc.length, insert: '!' } })),
    ])

    expect(spansOf(end)).toHaveLength(5)
  })

  it('follows the line breaks that frame a separator', () => {
    const first = (state: EditorState): number => find(state, SECTION_SEP)

    applyEdits(spansState(), [
      change('no line break after a separator', (state) => ({ changes: { from: first(state) + 1, to: first(state) + 2 } })),
      change('that line break again', (state) => ({ changes: { from: first(state) + 1, insert: '\n' } })),
      change('text between a separator and its line break', (state) => ({ changes: { from: first(state) + 1, insert: 'x' } })),
      change('that text deleted', (state) => ({ changes: { from: first(state) + 1, to: first(state) + 2 } })),
      change('text right before a separator', (state) => ({ changes: { from: first(state), insert: 'x' } })),
      change('that text deleted', (state) => ({ changes: { from: first(state) - 1, to: first(state) } })),
      change('no line break before a separator', (state) => ({ changes: { from: first(state) - 1, to: first(state) } })),
      change('that line break again', (state) => ({ changes: { from: first(state), insert: '\n' } })),
      change('a second line break before a separator', (state) => ({ changes: { from: first(state), insert: '\n' } })),
      change('a second line break after a separator', (state) => ({ changes: { from: first(state) + 1, insert: '\n' } })),
      change('a separator right after a separator', (state) => ({ changes: { from: first(state) + 1, insert: SECTION_SEP } })),
      change('a line break between the two', (state) => ({ changes: { from: first(state) + 1, insert: '\n' } })),
      change('a separator at the doc start', () => ({ changes: { from: 0, insert: SECTION_SEP } })),
      change('a separator at the doc end', (state) => ({ changes: { from: state.doc.length, insert: SECTION_SEP } })),
      change('a key after the last separator', (state) => ({ changes: { from: state.doc.length, insert: 'x' } })),
      change('a key before the first separator', () => ({ changes: { from: 0, insert: 'x' } })),
      change('an empty doc', (state) => ({ changes: { from: 0, to: state.doc.length } })),
      change('a key in an empty doc', () => ({ changes: { from: 0, insert: 'x' } })),
    ])
  })

  it.each([
    ['an empty doc', ''],
    ['two separators with one line break between them', `${SECTION_SEP}\n${SECTION_SEP}`],
    ['a doc that starts with a separator', `${SECTION_SEP}\nb`],
    ['a doc that ends with a separator', `a\n${SECTION_SEP}`],
    ['a separator that is not alone on its line', `a ${SECTION_SEP} b${SEPARATOR}c`],
    ['only line breaks around the separators', `\n\n${SECTION_SEP}\n\n${SECTION_SEP}\n\n`],
  ])('reads %s as the doc text gives it', (name, doc) => {
    const state = spansState(doc, sectionsOfText(doc).map((_, index) => ({ id: `s${index}`, role: index % 2 ? 'agent' : 'user' })))

    applyEdits(state, [
      change(`a key at the end of ${name}`, () => ({ changes: { from: doc.length, insert: 'x' } })),
      change(`a key at the start of ${name}`, () => ({ changes: { from: 0, insert: 'x' } })),
    ])
  })

  it('follows the role of the first section, which the first doc line gives', () => {
    const tag = compactionTagText({ count: 2, lastId: 'c', pictures: [] })
    const start = spansState(['Notes', 'ask'].join(SEPARATOR), [{ id: 'c', role: 'user' }, { id: 'u', role: 'user' }])

    const tagged = applyEdits(start, [change('a tag line before the text', () => ({ changes: { from: 0, insert: `${tag}\n` } }))])
    const broken = applyEdits(tagged, [change('text at the end of the tag line', () => ({ changes: { from: tag.length, insert: 'x' }, annotations: isolateHistory.of('full') }))])
    const undone = applyEdits(broken, [['an undo', (state) => runCommand(state, undo).state]])

    expect([start, tagged, broken, undone].map((state) => spansOf(state)[0].key.role)).toStrictEqual(['user', 'agent', 'user', 'agent'])
    expect(keptKeys(start, undone)).toStrictEqual([null, 1])
  })

  it('stays true through changes at chosen-by-chance places', () => {
    // A fixed sequence of numbers, so that each run makes the same edits.
    let seed = 20261204
    const next = (below: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * below)
    }
    const pieces = ['a', 'bc', '\n', '\n', SECTION_SEP, SEPARATOR, '']
    const edit = (length: number): { from: number, to: number, insert: string } => {
      const from = next(length + 1)
      return { from, to: Math.min(length, from + (next(3) === 0 ? next(6) : 0)), insert: pieces[next(pieces.length)] + pieces[next(pieces.length)] }
    }
    let state = spansState()

    for (let step = 0; step < 400; step++) {
      const { length } = state.doc
      const one = edit(length)
      const two = edit(length)
      // Two changes of one transaction must not overlap.
      const changes = next(4) === 0 && (two.from > one.to || two.to < one.from) ? [one, two] : [one]
      const sections = state.field(sectionsField)
      const effects = next(8) === 0 ? [toggleSectionRoleEffect.of({ id: sections[next(sections.length)].id })] : []
      state = state.update({ changes, effects }).state
      expectTrueSpans(state, `step ${step}: ${JSON.stringify(changes)}`)
    }
  })
})

describe('the keys of the sections after a change', () => {
  it('gives a new key only to the section that a change is in', () => {
    const start = spansState()

    const middle = start.update({ changes: { from: find(start, 'of two'), insert: 'x' } }).state
    const end = start.update({ changes: { from: start.doc.length, insert: ' token' } }).state
    const two = start.update({ changes: [{ from: 0, insert: 'x' }, { from: start.doc.length, insert: 'x' }] }).state

    expect(keptKeys(start, middle)).toStrictEqual([0, null, 2, 3])
    expect(keptKeys(start, end)).toStrictEqual([0, 1, 2, null])
    expect(keptKeys(start, two)).toStrictEqual([null, 1, 2, null])
  })

  it('keeps the span object of each section before the first change', () => {
    const start = spansState()

    const end = start.update({ changes: { from: start.doc.length, insert: ' token' } }).state

    expect(spansOf(end).map((span, index) => span === spansOf(start)[index])).toStrictEqual([true, true, true, false])
  })

  it('gives the text next to a separator to the section that it is in', () => {
    const start = spansState()
    const separator = find(start, SECTION_SEP)

    const before = start.update({ changes: { from: separator, insert: 'x' } }).state
    const after = start.update({ changes: { from: separator + 1, insert: 'x' } }).state

    expect(keptKeys(start, before)).toStrictEqual([null, 1, 2, 3])
    expect(keptKeys(start, after)).toStrictEqual([0, null, 2, 3])
  })

  it('keeps the keys of the sections before and after a split or a merge', () => {
    const start = spansState()

    const split = start.update({
      changes: { from: find(start, 'of two'), insert: SEPARATOR },
      effects: splitSectionEffect.of({ afterIndex: 1, newId: 'u3' }),
    }).state
    const merged = start.update({
      changes: { from: find(start, 'More') - SEPARATOR.length, to: find(start, 'More') },
      effects: mergeSectionEffect.of({ removeIndex: 2 }),
    }).state
    const pasted = start.update({
      changes: { from: find(start, 'More'), insert: `one${SEPARATOR}two${SEPARATOR}` },
      effects: [splitSectionEffect.of({ afterIndex: 2, newId: 'n1' }), splitSectionEffect.of({ afterIndex: 3, newId: 'n2' })],
    }).state

    expect(keptKeys(start, split)).toStrictEqual([0, null, null, 2, 3])
    expect(keptKeys(start, merged)).toStrictEqual([0, null, 3])
    expect(keptKeys(start, pasted)).toStrictEqual([0, 1, null, null, null, 3])
  })

  it('gives a new key to a section after a split that has another role there', () => {
    const start = spansState()

    // A separator with no effect for its model: the new model goes to the
    // end of the list, so each section after the separator gets the model
    // of the section before it.
    const pasted = start.update({ changes: { from: find(start, 'of two'), insert: SEPARATOR } }).state

    expect(spansOf(pasted).map(({ key }) => [key.text, key.role])).toStrictEqual([
      ['Ask this now', 'user'],
      ['An answer\n', 'agent'],
      ['of two lines', 'user'],
      ['More', 'agent'],
      ['The last answer', 'user'],
    ])
    expect(keptKeys(start, pasted)).toStrictEqual([0, null, null, null, null])
  })

  it('gives a new key to the section whose role changes, and to no other', () => {
    const start = spansState()

    const toggled = start.update({ effects: toggleSectionRoleEffect.of({ id: 'u2' }) }).state

    expect(keptKeys(start, toggled)).toStrictEqual([0, 1, null, 3])
    expect(spansOf(toggled)[2].key).toStrictEqual({ text: 'More', role: 'agent', first: false })
    expect(spansOf(toggled).map((span, index) => span === spansOf(start)[index])).toStrictEqual([true, true, false, true])
  })

  it('keeps the same spans while the doc and the roles stay the same', () => {
    const start = spansState()

    const thought = start.update({ effects: setSectionThinkingEffect.of({ sectionId: 'a2', thinking: { text: 'plan the answer' } }) }).state
    const selected = thought.update({ selection: { anchor: 3 } }).state

    // The thinking gives the section models a new array.
    expect(thought.field(sectionsField)).not.toBe(start.field(sectionsField))
    expect(spansOf(thought)).toBe(spansOf(start))
    expect(spansOf(selected)).toBe(spansOf(start))
  })

  it('gives every section a new key in a new state', () => {
    const start = spansState()

    expect(keptKeys(start, spansState(start.doc, start.field(sectionsField)))).toStrictEqual([null, null, null, null])
  })
})

describe('the sections of a state for their readers', () => {
  it('gives each section its model, its key, its range, and its text', () => {
    const state = spansState()
    const spans = spansOf(state)

    expect(sectionTexts(state)).toStrictEqual(spans.map(({ key, from, to }, index) => ({ section: MODELS[index], key, from, to, text: state.sliceDoc(from, to) })))
    expect(sectionTexts(state).map(({ key }, index) => key === spans[index].key)).toStrictEqual([true, true, true, true])
    expect(agentSectionTexts(state).map(({ section }) => section.id)).toStrictEqual(['a1', 'a2'])
  })

  it('reads the whole doc of a state with no spans field, with new keys on each call', () => {
    const state = spansState(DOC, MODELS, false)
    const edited = state.update({ changes: { from: find(state, 'More'), insert: `x${SEPARATOR}` } }).state

    expect(state.field(sectionSpansField, false)).toBeUndefined()
    expect(sectionSpans(state)).toStrictEqual(spansOf(spansState()))
    expect(sectionSpans(edited)).toStrictEqual(spansOf(spansState(edited.doc, edited.field(sectionsField))))
    expect(sectionSpans(state)[0].key).not.toBe(sectionSpans(state)[0].key)
    expect(sectionTexts(state).map(({ text }) => text)).toStrictEqual(['Ask this now', 'An answer\nof two lines', 'More', 'The last answer'])
  })

  it('has no sections in a state with no section models', () => {
    const state = EditorState.create({ doc: DOC })

    expect(sectionTexts(state)).toStrictEqual([])
    expect(sectionSpans(state).map(({ key }) => key.role)).toStrictEqual(['user', 'user', 'user', 'user'])
  })
})

describe('a read that is kept by key', () => {
  it('runs one time for a key, and again for the new key of a changed section', () => {
    const read: string[] = []
    const lengthOf = sectionMemo((key) => {
      read.push(key.text)
      return key.text.length
    })
    const lengths = (state: EditorState): number[] => spansOf(state).map(({ key }) => lengthOf(key))
    const start = spansState()

    const first = lengths(start)
    const again = lengths(start)
    const edited = lengths(start.update({ changes: { from: find(start, 'More'), insert: 'x' } }).state)

    expect(first).toStrictEqual([12, 22, 4, 15])
    expect(again).toStrictEqual(first)
    expect(edited).toStrictEqual([12, 22, 5, 15])
    expect(read).toStrictEqual(['Ask this now', 'An answer\nof two lines', 'More', 'The last answer', 'xMore'])
  })

  it('keeps a value that is undefined too', () => {
    let runs = 0
    const nothing = sectionMemo(() => {
      runs++
      return undefined
    })
    const [{ key }] = spansOf(spansState())

    expect([nothing(key), nothing(key)]).toStrictEqual([undefined, undefined])
    expect(runs).toBe(1)
  })
})
