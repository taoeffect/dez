import { StateField, type EditorState, type Text, type Transaction } from '@codemirror/state'
import type { Role } from '../../model/chat/types'
import { SECTION_SEP, changesSeparators, sectionsField, type SectionModel } from '../thread/cmEditor'

// The sections of a doc, for the fields that read them (`sectionTexts` in
// lineBlocks.ts): where the text of each section is, and a key that tells
// a reader whether it read that section before. Most doc changes (each key
// press, each token of a stream) change the text of one section. So the
// field reads only that section again, and a reader that keeps its results
// by key (`sectionMemo`) does the same.
//
// Each widget module reads this module, so it imports only cmEditor.ts.

/** What a reader can take from one section alone: its text, its role, and
 *  whether it is the first section of the doc (the compaction section has
 *  rules of its own, `linkedRuleParts`). Compare keys as objects, never by
 *  their values: a section keeps its key object from state to state while
 *  none of the three changes, so a result that is kept for a key stays
 *  true. Two sections with equal values have two keys. */
export interface SectionKey {
  readonly text: string
  readonly role: Role
  readonly first: boolean
}

/** One section of a doc. `from` and `to` are the range of its text: the
 *  text between the line breaks that frame the separators (`sectionsToDoc`
 *  in cmEditor.ts), so `key.text` is the doc text of that range. */
export interface SectionSpan {
  readonly key: SectionKey
  readonly from: number
  readonly to: number
  /** The place right after the separator that starts the section; 0 for
   *  the first section. `from` is this place, or the place after the line
   *  break there. */
  readonly start: number
}

const NO_MODELS: readonly SectionModel[] = []

// A section with no model is a user section, as
// `reconcileSectionModelsToDoc` makes it.
function roleAt(models: readonly SectionModel[], index: number): Role {
  return models[index]?.role ?? 'user'
}

/** The place of each separator char of `doc`, in order. It reads the parts
 *  of the doc in place, with no copy of its text. */
function separatorPlaces(doc: Text): number[] {
  const places: number[] = []
  let offset = 0
  for (const part of doc) {
    for (let at = part.indexOf(SECTION_SEP); at >= 0; at = part.indexOf(SECTION_SEP, at + 1)) places.push(offset + at)
    offset += part.length
  }
  return places
}

/** The span of the section of `doc` that starts at `start` (see
 *  `SectionSpan.start`) and ends at `end`: the place of the next
 *  separator, or the doc end for the last section. One line break after
 *  the separator of the section, and one before the next separator, are
 *  no text of the section. `kept` is the key of the section, when the
 *  caller knows that it stays true; else the section gets a new key. */
function spanOf(doc: Text, start: number, end: number, role: Role, kept?: SectionKey): SectionSpan {
  const from = start > 0 && doc.sliceString(start, start + 1) === '\n' ? start + 1 : start
  // Two separators with only one line break between them: that break is
  // before `from` already, and the text is empty.
  const to = Math.max(from, end > 0 && end < doc.length && doc.sliceString(end - 1, end) === '\n' ? end - 1 : end)
  return { key: kept ?? { text: doc.sliceString(from, to), role, first: start === 0 }, from, to, start }
}

/** The spans of `doc`, one for each of its sections, whose roles are those
 *  of `models`. `keptKey` gives the key that section `index` of `count`
 *  had in the doc before, when its text is the same there; the section
 *  takes it when its role is the same too. */
function buildSpans(doc: Text, models: readonly SectionModel[], keptKey?: (index: number, count: number) => SectionKey | undefined): SectionSpan[] {
  const separators = separatorPlaces(doc)
  const count = separators.length + 1
  const spans: SectionSpan[] = []
  for (let index = 0; index < count; index++) {
    const role = roleAt(models, index)
    const kept = keptKey?.(index, count)
    const start = index === 0 ? 0 : separators[index - 1] + 1
    const end = index < separators.length ? separators[index] : doc.length
    spans.push(spanOf(doc, start, end, role, kept?.role === role ? kept : undefined))
  }
  return spans
}

/** The spans after `tr`, which deletes or inserts a separator: the spans
 *  of the new doc. A section that is before the first change of `tr`, or
 *  after its last change, has the text that it had, so it keeps its key.
 *  The count of the sections changed, so a section after the changes has
 *  another index now: it is found by its place from the doc end. */
function rebuiltSpans(spans: readonly SectionSpan[], tr: Transaction, models: readonly SectionModel[]): SectionSpan[] {
  let firstFrom = Infinity
  let lastTo = 0
  tr.changes.iterChangedRanges((fromA, toA) => {
    firstFrom = Math.min(firstFrom, fromA)
    lastTo = Math.max(lastTo, toA)
  })
  return buildSpans(tr.newDoc, models, (index, count) => {
    // The separator after the section is before the first change.
    if (index + 1 < spans.length && spans[index + 1].start <= firstFrom) return spans[index].key
    // The separator before the section is after the last change. The
    // first section has no separator, and its key tells that it is first.
    const before = index - count + spans.length
    return index > 0 && before > 0 && spans[before].start > lastTo ? spans[before].key : undefined
  })
}

// The index of the section that holds a change at `pos` of the doc of
// `spans`, for a change that deletes and inserts no separator: the last
// section that starts at or before `pos`. Text put in right before a
// separator goes to the section before it.
function sectionAt(spans: readonly SectionSpan[], pos: number): number {
  let low = 0
  let high = spans.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (spans[middle].start <= pos) low = middle
    else high = middle - 1
  }
  return low
}

/** The spans after `tr`, which deletes and inserts no separator: each of
 *  its changes is then in one section. A section with a change is read
 *  again, and gets a new key. Each other section keeps its key, and only
 *  moves with the text before it; a section before the first change keeps
 *  its span object too. */
function movedSpans(spans: readonly SectionSpan[], tr: Transaction, models: readonly SectionModel[]): SectionSpan[] {
  // For each change, in doc order: its section, and how far the text
  // after it moved.
  const changed: number[] = []
  const moves: number[] = []
  tr.changes.iterChanges((fromA, toA, _fromB, toB) => {
    changed.push(sectionAt(spans, fromA))
    moves.push(toB - toA)
  })
  let next = 0
  let move = 0
  return spans.map((span, index) => {
    if (changed[next] !== index) return move === 0 ? span : { key: span.key, from: span.from + move, to: span.to + move, start: span.start + move }
    // The separator of the section moved with the changes before it, and
    // the next separator with the changes of the section too.
    const start = span.start + move
    while (changed[next] === index) move = moves[next++]
    const end = index + 1 < spans.length ? spans[index + 1].start - 1 + move : tr.newDoc.length
    return spanOf(tr.newDoc, start, end, roleAt(models, index))
  })
}

// `spans` with a new key for each section whose role is another one in
// `models`; the same array when no role changed.
function withRoles(spans: readonly SectionSpan[], models: readonly SectionModel[]): readonly SectionSpan[] {
  let next: SectionSpan[] | null = null
  spans.forEach((span, index) => {
    const role = roleAt(models, index)
    if (span.key.role === role) return
    next ??= spans.slice()
    next[index] = { ...span, key: { ...span.key, role } }
  })
  return next ?? spans
}

/** The spans of the sections of the doc, in section order: one for each
 *  section, with the role of its model in `sectionsField`. The value is
 *  the same array while the doc and the roles stay the same (a thinking
 *  token gives `sectionsField` a new array, but no new role). Each
 *  extension whose field reads the sections has this field in its list. */
export const sectionSpansField = StateField.define<readonly SectionSpan[]>({
  create: (state) => buildSpans(state.doc, state.field(sectionsField, false) ?? NO_MODELS),
  update(value, tr) {
    const models = tr.state.field(sectionsField, false) ?? NO_MODELS
    if (tr.docChanged && changesSeparators(tr)) return rebuiltSpans(value, tr, models)
    const spans = tr.docChanged ? movedSpans(value, tr, models) : value
    return models === (tr.startState.field(sectionsField, false) ?? NO_MODELS) ? spans : withRoles(spans, models)
  },
})

/** The spans of the sections of `state` (`sectionSpansField`). A state
 *  with no such field gets them from a read of its whole doc, with new
 *  keys on each call, so nothing is kept for it. */
export function sectionSpans(state: EditorState): readonly SectionSpan[] {
  return state.field(sectionSpansField, false) ?? buildSpans(state.doc, state.field(sectionsField, false) ?? NO_MODELS)
}

// The lines of a doc are the lines of the texts of its sections, with one
// separator line between two texts, as long as each separator has a line
// break on both sides (`sectionsToDoc` in cmEditor.ts writes them). An edit
// can delete such a line break: the first or the last line of a text is
// then on the doc line of a separator. A reader that keeps by key what it
// reads from the lines of a section asks the three functions below, as a
// key tells nothing of the doc lines.

/** Whether the first line of the text of `spans[index]` is on the doc line
 *  of the separator before it. A section with no text can also give true
 *  when its separators have their line breaks. */
export function startsOnSeparatorLine(spans: readonly SectionSpan[], index: number): boolean {
  return index > 0 && spans[index].from === spans[index].start
}

/** Whether the last line of the text of `spans[index]` is on the doc line
 *  of the separator after it. A section with no text can also give true
 *  when its separators have their line breaks. */
export function endsOnSeparatorLine(spans: readonly SectionSpan[], index: number): boolean {
  return index + 1 < spans.length && spans[index].to === spans[index + 1].start - 1
}

/** Whether the text of each section of `spans` is whole lines of its doc,
 *  and each separator is a line of its own. False for some such docs that
 *  have a section with no text: a reader then takes its path for a doc
 *  that is not of this form, which is right for each doc. */
export function sectionsAreWholeLines(spans: readonly SectionSpan[]): boolean {
  return spans.every((_span, index) => !startsOnSeparatorLine(spans, index) && !endsOnSeparatorLine(spans, index))
}

/** `read` with a memory by key: it runs one time for a key, and its value
 *  is kept as long as a state has the key. So `read` must take its value
 *  from the key alone. A value that also needs the model of the section,
 *  its place in the doc, or another section is computed from the kept
 *  values in a pass over the sections. */
export function sectionMemo<Value>(read: (key: SectionKey) => Value): (key: SectionKey) => Value {
  const values = new WeakMap<SectionKey, Value>()
  return (key) => {
    const kept = values.get(key)
    if (kept !== undefined || values.has(key)) return kept as Value
    const value = read(key)
    values.set(key, value)
    return value
  }
}
