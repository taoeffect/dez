import sbp from '@sbp/sbp'
import { invertedEffects } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type KeyBinding, type ViewUpdate } from '@codemirror/view'
import { ChangeSet, EditorSelection, EditorState, MapMode, StateEffect, StateField, findClusterBreak, type Extension, type Range, type Text, type Transaction, type TransactionSpec } from '@codemirror/state'
import { tags as t } from '@lezer/highlight'
import { Autolink, type MarkdownConfig } from '@lezer/markdown'
import type { ContentNode, ModelRef, Role, Section, SectionThinking } from '../../model/chat/types'
import { contentCompactionBlock, firstSectionRole } from '../../model/chat/compaction'
import { compactionTextForPeople } from '../../model/chat/compactionNotes'
import { durationField } from '../../model/chat/duration'
import { modelRefField, sameModelRef } from '../../model/chat/modelRef'
import { PILL_MARKER, parsePillMarkerMatch, pillMarkerText } from '../../model/chat/pillMarker'
import { cleanPromptName } from '../../model/chat/promptNames'
import { sameThinking, thinkingField } from '../../model/chat/thinking'
import { messagesAsMarkdown, sectionTextAsMarkdown, type MarkdownMessage } from '../../model/chat/markdown'
import { holdsLinkedFile } from '../../model/chat/linkedFiles'
import { SENTINEL_CHAR, normalizeContent, stripLiveSentinels, textNode } from '../../model/chat/content'
import { isToolBlockClosingLine, isToolBlockOpeningLine } from '../../model/chat/toolBlocks'
import { EDITOR_FONT_SIZE_DEFAULT, EDITOR_FONT_SIZE_PROPERTY } from '../../model/editorFontSize'
import { escapeMarkerAttribute, unescapeMarkerAttribute } from '../../utils/markerAttribute'
import { ASSET_FLASH_MS } from '../editor/drawnAssets'
import { ZOOM_FONT_NAME_GAP_PX, ZOOM_FONT_NAME_LINE_PX, ZOOM_PAPER_PADDING_PX } from '../editor/imageZoom'
import { addModelToPill, modelDisplayNamesField, sameModelChip, sectionModelChips, streamingSectionField, type ModelChip } from './modelChip'
import { renderPillTime } from './pillDuration'
import { liveTimes, readLiveTimes, replyTime, type ShownTime } from '../editor/liveTimes'
import type { LiveTimes } from '../../model/streams/types'
import {
  hasThinking,
  isThinkingPanelEvent,
  renderPillThinking,
  sameThinkingView,
  sectionThinkingView,
  thinkingExpandedField,
  toggleThinkingExpandedEffect,
  type PillThinkingView,
} from './thinkingPill'

/** ASCII Record Separator; never typeable, never on-disk, used in-buffer to
 *  encode a section boundary. The char sits alone on its own line and the
 *  whole line is replaced with a block widget (the role separator pill). */
export const SECTION_SEP = '\u001E'

// The attribute of the editor content while the first section is a
// compaction section (an agent section): the value is the section's role.
const FIRST_SECTION_ATTRIBUTE = 'data-first-role'

/** Private-use codepoints that bracket a prompt pill in the buffer:
 *  `PILL_OPEN<id>PILL_BODY<body>PILL_CLOSE`. The whole marker sequence is
 *  replaced with a single atomic widget (collapsed pill in STEP-4).
 *
 *  `PILL_NL` is an in-doc newline escape used inside the body slot. CM's
 *  inline `Decoration.replace` does NOT collapse lines when the replaced
 *  range spans a line break — the widget renders on the first line and the
 *  remaining lines leak through as empty `cm-line`s where the caret gets
 *  stuck. By escaping `\n` → `\u{E003}` inside the body the marker sequence
 *  always stays on a single line, so the atomic replace behaves correctly.
 *  Newlines are restored in `decodeSectionContent` when we sync back to the
 *  store. Only collapsed pills escape newlines: the body of an expanded pill
 *  holds real newlines, so the user edits it as normal lines. */
export const PILL_OPEN = '\u{E000}'
export const PILL_BODY = '\u{E001}'
export const PILL_CLOSE = '\u{E002}'
export const PILL_NL = '\u{E003}'
// `SENTINEL_CHAR` and `stripLiveSentinels` in `src/model/chat/content.ts`
// match these code points and `SECTION_SEP`; change them together.
// All of them live only in the editor doc. Files, clipboard text and titles
// must never hold them: `docToSections`, the clipboard serializers and
// `stripLiveSentinels` keep them out.

/** Lightweight mirror of a Section kept in the CM state. The CM doc is the
 *  source of truth for text; this field just tracks per-section identity
 *  (id), role, the AI model that wrote the section (`model`, absent when
 *  unknown), its thinking (`thinking`, never doc text), and its reply
 *  duration (`durationMs`). The editor writes this field back to the store
 *  on every doc change that the store does not hold yet (`syncDocToStore`;
 *  a stream write is the exception, view/editor/streamWrites.ts), so a
 *  section field missing here is lost there. A new per-section field must
 *  also go in `initialSectionModels`, `docToSections`, `sectionModelsEqual`
 *  and `dez.model/thread/sectionsIdentity`, or the store loses it on the
 *  first edit of the user. */
export interface SectionModel {
  id: string
  role: Role
  model?: ModelRef
  thinking?: SectionThinking
  durationMs?: number
  /** The editor made this model for a separator that came with no model.
   *  The next write-back to the store drops the mark (`sectionModelsForStore`). */
  generated?: boolean
}

/** Metadata for a prompt pill, keyed by the in-doc pill id. The doc carries
 *  only the pill id + body text; name / promptId / expanded live here. */
export interface PillMetadata {
  promptId: string | null
  name: string
  expanded: boolean
}

export function physicalLineBoundarySelection(state: EditorState, end: boolean): EditorSelection {
  return EditorSelection.create(
    state.selection.ranges.map((range) => {
      const line = state.doc.lineAt(range.head)
      return EditorSelection.cursor(end ? line.to : line.from, end ? -1 : 1, range.bidiLevel ?? undefined)
    }),
    state.selection.mainIndex,
  )
}

export function cursorPhysicalLineStart(view: EditorView): boolean {
  const selection = physicalLineBoundarySelection(view.state, false)
  if (!selection.eq(view.state.selection, true)) {
    view.dispatch({ selection, scrollIntoView: true, userEvent: 'select' })
  }
  return true
}

export function cursorPhysicalLineEnd(view: EditorView): boolean {
  const selection = physicalLineBoundarySelection(view.state, true)
  if (!selection.eq(view.state.selection, true)) {
    view.dispatch({ selection, scrollIntoView: true, userEvent: 'select' })
  }
  return true
}

export function strictMultiCursorBackspace(view: EditorView): boolean {
  const { state } = view
  const selection = state.selection
  if (selection.ranges.length <= 1) return false
  if (selection.ranges.some((range) => !range.empty)) return false
  const doc = state.doc.toString()
  const pills = scanPills(doc)
  const targets = new Map(selection.ranges.map((range) => {
    const line = state.doc.lineAt(range.head)
    if (range.head <= line.from || line.text === SECTION_SEP) return [range, null] as const
    const target = findClusterBreak(line.text, range.head - line.from, false, true) + line.from
    if (target === range.head) return [range, null] as const
    const deleted = doc.slice(target, range.head)
    const touchesSentinel = deleted.includes(SECTION_SEP) ||
      deleted.includes(PILL_OPEN) ||
      deleted.includes(PILL_BODY) ||
      deleted.includes(PILL_CLOSE) ||
      deleted.includes(PILL_NL)
    const touchesPill = pills.some((pill) => target < pill.to && range.head > pill.from)
    return [range, touchesSentinel || touchesPill ? null : target] as const
  }))
  if (selection.ranges.some((range) => targets.get(range) === null)) return false
  const changes = state.changeByRange((range) => {
    const target = targets.get(range)
    if (target === undefined || target === null) return { range }
    return { changes: { from: target, to: range.head }, range: EditorSelection.cursor(target, -1) }
  })
  if (changes.changes.empty) return false
  view.dispatch(state.update(changes, {
    scrollIntoView: true,
    userEvent: 'delete.backward',
  }))
  return true
}

export function linuxLineNavigationKeymap(): KeyBinding[] {
  return [
    {
      linux: 'Ctrl-a',
      preventDefault: true,
      run: cursorPhysicalLineStart,
    },
    {
      linux: 'Ctrl-e',
      preventDefault: true,
      run: cursorPhysicalLineEnd,
    },
  ]
}

export function keymapHasPlatformBinding(
  bindings: readonly KeyBinding[],
  platform: 'linux' | 'mac' | 'win',
  key: string,
): boolean {
  return bindings.some((binding) => binding[platform] === key)
}

/** The role of the first section follows the doc: `agent` when its first
 *  line is a compaction tag, else `user` (`firstSectionRole`,
 *  src/model/chat/compaction.ts). It has no separator line in the doc, so
 *  no pill of it could toggle its role. As a user section, its fixed User
 *  pill is the editor's `::before`; as a compaction section, its pill is
 *  in place of the tag line (`buildSeparatorDecorations`). */
function normalizeSectionModels(models: SectionModel[], firstRole: Role): SectionModel[] {
  if (models.length === 0) return [{ id: crypto.randomUUID(), role: firstRole }]
  if (models[0].role === firstRole) return models
  const copy = models.slice()
  copy[0] = { ...copy[0], role: firstRole }
  return copy
}

/** Produce `{ id, role, model?, thinking?, durationMs? }` for each section
 *  to seed `sectionsField`. The first section gets the role that its doc
 *  text gives it (`contentCompactionBlock` reads the content as
 *  `firstSectionRole` reads the first doc line). */
export function initialSectionModels(sections: Section[]): SectionModel[] {
  if (sections.length === 0) return [{ id: crypto.randomUUID(), role: 'user' }]
  return normalizeSectionModels(sections.map((s) => ({
    id: s.id,
    role: s.role,
    ...modelRefField(s.model),
    ...thinkingField(s.thinking),
    ...durationField(s.durationMs),
  })), contentCompactionBlock(sections[0].content) ? 'agent' : 'user')
}

/** Whether `left` and `right` are equal in every `SectionModel` field
 *  that the store also holds, so a store-side change on an existing
 *  section id (a model stamp at stream start, thinking or a duration
 *  cleared on a reused section, a duration stamped at the stream end)
 *  still reaches `sectionsField`. Thinking is compared by value: the
 *  store and the editor keep separate copies of it. The `generated` mark
 *  is not compared: the store never holds it. */
export function sectionModelsEqual(left: readonly SectionModel[], right: readonly SectionModel[]): boolean {
  return left.length === right.length && left.every((model, i) => {
    const candidate = right[i]
    return model.id === candidate.id &&
      model.role === candidate.role &&
      sameModelRef(model.model, candidate.model) &&
      sameThinking(model.thinking, candidate.thinking) &&
      model.durationMs === candidate.durationMs
  })
}

/** Walk all sections and collect the per-pill metadata map to seed
 *  `pillsField`. */
export function initialPillMetadata(sections: Section[]): Map<string, PillMetadata> {
  const m = new Map<string, PillMetadata>()
  for (const s of sections) {
    for (const n of s.content) {
      if (n.kind === 'prompt') {
        m.set(n.id, { promptId: n.promptId, name: n.name, expanded: n.expanded })
      }
    }
  }
  return m
}

/** Encode a single prompt pill as the `OPEN id BODY body CLOSE` marker
 *  sequence. Newlines in `body` are escaped to `PILL_NL` so the marker
 *  sequence always fits on one line (see `PILL_NL` doc). */
export function encodePrompt(id: string, body: string, escapeNewlines = true): string {
  const encodedBody = escapeNewlines ? body.replace(/\n/g, PILL_NL) : body
  return PILL_OPEN + id + PILL_BODY + encodedBody + PILL_CLOSE
}

/** Encode a section's content nodes as a single string: text nodes verbatim,
 *  prompt nodes as marker sequences. */
export function encodeSection(section: Section): string {
  let out = ''
  for (const n of section.content) {
    if (n.kind === 'text') out += n.text
    else out += encodePrompt(n.id, n.body, !n.expanded)
  }
  return out
}

/** Encode `Section[]` as a single string: encoded sections joined with
 *  `\n\u001E\n`. No trailing separator (streaming appends to the end). */
export function sectionsToDoc(sections: Section[]): string {
  if (sections.length === 0) return ''
  return sections.map(encodeSection).join(`\n${SECTION_SEP}\n`)
}

/** Split a doc string into per-section text fragments by `\u001E`. The
 *  separator is always on its own line so we also strip the leading/trailing
 *  newline that frames it. */
export function splitDocBySeparator(doc: string): string[] {
  const parts = doc.split(SECTION_SEP)
  if (parts.length === 1) return parts
  const out: string[] = []
  for (let i = 0; i < parts.length; i++) {
    let p = parts[i]
    if (i > 0) p = p.replace(/^[\t ]*\n/, '')
    if (i < parts.length - 1) p = p.replace(/\n[\t ]*$/, '')
    out.push(p)
  }
  return out
}

export interface PillLocation {
  id: string
  from: number
  bodyFrom: number
  bodyTo: number
  to: number
}

/** Index of the `PILL_BODY` that ends the pill header (`PILL_OPEN` + id)
 *  starting at `from`, or -1 when there is no header there. An id never
 *  holds a newline, a section separator, or another open/close marker.
 *  `stripLiveSentinels` in `src/model/chat/content.ts` removes broken
 *  headers with the same rule; the two must agree. */
function pillHeaderBodyIndex(doc: string, from: number): number {
  for (let j = from + 1; j < doc.length; j++) {
    const c = doc[j]
    if (c === PILL_BODY) return j
    if (c === PILL_OPEN || c === PILL_CLOSE || c === '\n' || c === SECTION_SEP) return -1
  }
  return -1
}

/** Scan a string for well-formed prompt marker sequences. Malformed
 *  sequences (missing BODY or CLOSE, empty id, or a nested OPEN) are
 *  skipped so CM never crashes on partial edits; `brokenPillMarkerChanges`
 *  removes what is left of them. A pill never spans a section separator:
 *  `docToSections` decodes each section on its own, so a pill that a
 *  separator split is broken there and must be broken here too. */
export function scanPills(doc: string): PillLocation[] {
  const out: PillLocation[] = []
  let i = 0
  while (i < doc.length) {
    if (doc[i] !== PILL_OPEN) { i++; continue }
    const from = i
    const bodyAt = pillHeaderBodyIndex(doc, from)
    if (bodyAt < 0) { i = from + 1; continue }
    let k = bodyAt + 1
    let closeAt = -1
    while (k < doc.length) {
      const c = doc[k]
      if (c === PILL_OPEN || c === SECTION_SEP) break
      if (c === PILL_CLOSE) { closeAt = k; break }
      k++
    }
    if (closeAt < 0) { i = from + 1; continue }
    const id = doc.slice(from + 1, bodyAt)
    if (id.length === 0) { i = from + 1; continue }
    out.push({
      id,
      from,
      bodyFrom: bodyAt + 1,
      bodyTo: closeAt,
      to: closeAt + 1,
    })
    i = closeAt + 1
  }
  return out
}

/** Changes that unwrap every broken prompt pill in `doc`, sorted by
 *  position. A pill breaks when an edit removes or splits one of its
 *  markers (e.g. Backspace over the hidden close marker of an expanded
 *  pill, Shift+Enter in its body, or a pill nested in its body). Every
 *  marker outside a well-formed pill is removed; an open marker that still
 *  starts a header is removed with its id, so the id never becomes visible
 *  text (it was the source of UUID tab titles). `PILL_NL` outside a pill
 *  becomes a real newline. The body text stays as plain text. Removing all
 *  of them at once cannot pair up new pills: only the markers of the
 *  well-formed pills remain. */
export function brokenPillMarkerChanges(doc: string): { from: number; to: number; insert: string }[] {
  const changes: { from: number; to: number; insert: string }[] = []
  const pills = scanPills(doc)
  let pillIndex = 0
  let i = 0
  while (i < doc.length) {
    const pill = pills[pillIndex]
    if (pill && i === pill.from) {
      i = pill.to
      pillIndex++
      continue
    }
    const c = doc[i]
    if (c === PILL_OPEN) {
      const bodyAt = pillHeaderBodyIndex(doc, i)
      const to = bodyAt < 0 ? i + 1 : bodyAt + 1
      changes.push({ from: i, to, insert: '' })
      i = to
      continue
    }
    if (c === PILL_BODY || c === PILL_CLOSE) changes.push({ from: i, to: i + 1, insert: '' })
    else if (c === PILL_NL) changes.push({ from: i, to: i + 1, insert: '\n' })
    i++
  }
  return changes
}

/** Decode a section fragment into interleaved text + prompt content nodes.
 *  Metadata (name / promptId / expanded) is looked up in `pillsMeta` by id;
 *  missing metadata degrades to empty name / null promptId / collapsed.
 *  Markers of broken pills never reach a text node: the editor unwraps
 *  broken pills (`unwrapBrokenPills`), and `stripLiveSentinels` removes any
 *  that are left, with their ids. */
function decodeSectionContent(
  fragment: string,
  pillsMeta: Map<string, PillMetadata>,
): ContentNode[] {
  const pills = scanPills(fragment)
  if (pills.length === 0) return normalizeContent([textNode(stripLiveSentinels(fragment))])
  const out: ContentNode[] = []
  let cursor = 0
  for (const p of pills) {
    out.push(textNode(stripLiveSentinels(fragment.slice(cursor, p.from))))
    const meta = pillsMeta.get(p.id)
    out.push({
      kind: 'prompt',
      id: p.id,
      promptId: meta?.promptId ?? null,
      name: meta?.name ?? '',
      body: fragment.slice(p.bodyFrom, p.bodyTo).replace(/\u{E003}/gu, '\n'),
      expanded: meta?.expanded ?? false,
    })
    cursor = p.to
  }
  out.push(textNode(stripLiveSentinels(fragment.slice(cursor))))
  return normalizeContent(out)
}

/** Reconstruct a `Section[]` for the store given the current doc and the
 *  live `SectionModel[]` (for id + role preservation). When the field got
 *  out of sync (e.g. raw deletion of a separator), we truncate / pad with
 *  default user roles to match the fragment count. */
export function docToSections(
  doc: string,
  models: SectionModel[],
  pillsMeta: Map<string, PillMetadata>,
  fallbackModels: SectionModel[] = [],
): Section[] {
  const fragments = splitDocBySeparator(doc)
  const reconciledModels = reconcileSectionModelsToDoc(models, doc, fallbackModels)
  return fragments.map((text, i) => {
    const sectionModel = reconciledModels[i]
    return {
      id: sectionModel.id,
      role: sectionModel.role,
      ...modelRefField(sectionModel.model),
      ...thinkingField(sectionModel.thinking),
      ...durationField(sectionModel.durationMs),
      content: decodeSectionContent(text, pillsMeta),
    }
  })
}

/** Count `\u001E` occurrences in a doc (used for reconciliation). A `Text`
 *  is read part by part in place, with no copy of the whole doc. */
function countSeparators(doc: string | Text): number {
  let n = 0
  for (const part of typeof doc === 'string' ? [doc] : doc) {
    for (let i = part.indexOf(SECTION_SEP); i >= 0; i = part.indexOf(SECTION_SEP, i + 1)) n++
  }
  return n
}

/** The index of the section that holds `pos`: the count of separators
 *  before it. A separator at `pos` is not counted: it starts the next
 *  section, `index + 1`, which owns its pill. Easy to get off by one. */
function sectionIndexAtOffset(doc: string, pos: number): number {
  let index = 0
  for (let i = 0; i < pos && i < doc.length; i++) {
    if (doc.charCodeAt(i) === 0x1e) index++
  }
  return index
}

/** A separator that a transaction deletes: its position in the start doc,
 *  and the index of the section that it starts there. */
export interface DeletedSeparator {
  pos: number
  index: number
}

export function deletedSeparators(tr: Transaction): DeletedSeparator[] {
  const deleted: DeletedSeparator[] = []
  // Most changes delete no separator: only those read the whole doc.
  let startDoc: string | null = null
  tr.changes.iterChanges((fromA, toA) => {
    const text = tr.startState.sliceDoc(fromA, toA)
    if (!text.includes(SECTION_SEP)) return
    startDoc ??= tr.startState.doc.toString()
    let index = sectionIndexAtOffset(startDoc, fromA)
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 0x1e) deleted.push({ pos: fromA + i, index: ++index })
    }
  })
  return deleted
}

/** Whether `text` holds the char `char` from `from` up to `to`. It reads
 *  the parts of `text` in place, with no copy of the range. */
function holdsChar(text: Text, char: string, from = 0, to = text.length): boolean {
  for (const part of text.iterRange(from, to)) {
    if (part.includes(char)) return true
  }
  return false
}

/** Whether a change of `tr` deletes or inserts a separator. Any other doc
 *  change leaves the count of the sections as it is, and each of its
 *  changes is in one section (sectionSpans.ts). */
export function changesSeparators(tr: Transaction): boolean {
  let changed = false
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changed ||= holdsChar(inserted, SECTION_SEP) || holdsChar(tr.startState.doc, SECTION_SEP, fromA, toA)
  })
  return changed
}

/* ──────────────────────────  Effects  ────────────────────────── */

export const splitSectionEffect = StateEffect.define<{
  afterIndex: number
  newId?: string
  newRole?: Role
}>()
export const mergeSectionEffect = StateEffect.define<{ removeIndex: number }>()
/** Switches the role of the section with `id` between `user` and `agent`
 *  (a Shift+press on its pill). The section keeps its model, thinking, and
 *  reply time in memory, so a switch back to agent shows them again; as a
 *  user section it shows, saves, and sends none of them. So after a save
 *  and a reload, a section switched to user has lost them, and a switch
 *  back gives a pill with no model. The first section and the section that
 *  streams keep their role: stream tokens go to the doc end, whatever the
 *  role. The switch is not in the undo history. */
export const toggleSectionRoleEffect = StateEffect.define<{ id: string }>()
export const setSectionsEffect = StateEffect.define<SectionModel[]>()
/** Sets the thinking of the section with `sectionId`, or removes it when
 *  `thinking` is absent. Thinking is not doc text, so this changes no doc
 *  text and no section structure. */
export const setSectionThinkingEffect = StateEffect.define<{ sectionId: string; thinking?: SectionThinking }>()

export const setPillsEffect = StateEffect.define<Map<string, PillMetadata>>()
export const updatePillMetaEffect = StateEffect.define<{
  id: string
  patch: Partial<PillMetadata>
}>()
export const togglePillExpandedEffect = StateEffect.define<{ id: string }>()

/** A section model that an undo or redo puts back. `pos` is the position
 *  of its separator in the doc after that undo or redo; only the order of
 *  the entries can be trusted (see `restoreSectionModelsEffect`). */
interface RestoredSectionModel {
  pos: number
  model: SectionModel
  /** A later change deleted the character after `pos`. */
  mappedAway?: boolean
}

/** Carried by an undo or redo that puts deleted separators back in the
 *  doc: their models, for `sectionsField` (see its `provide`). While the
 *  effect waits in the undo history, CodeMirror maps it in two ways:
 *  - When it joins two events, it maps the newer effect through the older
 *    event's undo, in the right doc. A mapped-away entry is then a
 *    separator that the older edit inserted: the joined undo does not put
 *    it back.
 *  - Through a doc change that is not in the history (the image trash), it
 *    maps the effect in the coordinates of the current doc, not those of
 *    the doc after the undo (`mapEvent` in `@codemirror/commands`). So
 *    `pos` can be past the end of that change, or move to a wrong place
 *    and be mapped away, but the undo still puts the separator back.
 *  So no entry is dropped here, and mapping keeps the entries' order:
 *  `withRestoredSectionModels` takes the places from the undo's changes. */
const restoreSectionModelsEffect = StateEffect.define<RestoredSectionModel[]>({
  map: (entries, mapping) => entries.map((entry) => {
    // Past the end of the change: move it with the doc end, so that it
    // stays after the entries in range.
    if (entry.pos > mapping.length) return { ...entry, pos: entry.pos - mapping.length + mapping.newLength }
    const tracked = mapping.mapPos(entry.pos, 1, MapMode.TrackAfter)
    if (tracked !== null) return { ...entry, pos: tracked }
    return { ...entry, pos: mapping.mapPos(entry.pos, 1), mappedAway: true }
  }),
})

/* ──────────────────────  sectionsField  ─────────────────────── */

export function reconcileSectionModelsToDoc(
  models: SectionModel[],
  doc: string | Text,
  fallbackModels: SectionModel[] = [],
): SectionModel[] {
  const expected = countSeparators(doc) + 1
  const reconciled: SectionModel[] = []
  for (let i = 0; i < expected; i++) {
    const model = models[i]
    const fallback = fallbackModels[i]
    if (model) {
      reconciled.push(model.generated && fallback && model.id !== fallback.id ? fallback : model)
    } else if (fallback) {
      reconciled.push(fallback)
    } else {
      reconciled.push({ id: crypto.randomUUID(), role: 'user', generated: true })
    }
  }
  return normalizeSectionModels(reconciled, firstSectionRole(typeof doc === 'string' ? doc : doc.line(1).text))
}

/** What the editor holds of the sections of a tab. */
export interface EditorContent {
  /** The doc text, as CodeMirror holds it. */
  doc: string
  /** One model for each section of `doc`, as `sectionsField` needs. A
   *  text of the store can hold a separator char (a model can write
   *  one): the doc then has a section more than the store. */
  models: SectionModel[]
  /** The metadata of the prompt pills of `doc`. */
  pills: Map<string, PillMetadata>
}

/** What the editor holds of `sections`, the sections of a tab in the
 *  store, by the one rule of its two readers: a new state starts with it
 *  (`buildState`, ThreadEditor.vue), and the end of a reply gives it to
 *  the state that stays (view/editor/streamEnd.ts).
 *
 *  CodeMirror makes each `\r\n` and each `\r` of a text one line break,
 *  and a text of the store can hold them. So `doc` has them as line
 *  breaks already: a compare with the doc of a state then finds no
 *  difference that CodeMirror cannot hold, and the first line that the
 *  models read is the first line of the doc. */
export function editorContent(sections: Section[]): EditorContent {
  const text = sectionsToDoc(sections)
  const doc = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
  return { doc, models: reconcileSectionModelsToDoc(initialSectionModels(sections), doc), pills: initialPillMetadata(sections) }
}

/** The models of `doc` for its write-back into the store (`syncDocToStore`,
 *  ThreadEditor.vue). Only a model that the editor made itself (`generated`)
 *  can take the store's model at its place, so `storeModels` runs only for a
 *  doc with such a model: it copies the whole tab, and the write-back runs
 *  for each key of the user. After the write-back the store holds each
 *  result, so no result keeps the mark. A kept mark would read the store
 *  again at each key, and after a delete of a section before it, would give
 *  the section the model of the deleted one. Null when `storeModels` gives
 *  null (the tab is gone). */
export function sectionModelsForStore(
  models: SectionModel[],
  doc: string,
  storeModels: () => SectionModel[] | null,
): SectionModel[] | null {
  const reconciled = reconcileSectionModelsToDoc(models, doc)
  if (!reconciled.some((model) => model.generated)) return reconciled
  const fallbackModels = storeModels()
  if (!fallbackModels) return null
  return reconcileSectionModelsToDoc(models, doc, fallbackModels).map((model) => {
    if (!model.generated) return model
    const { generated: _generated, ...known } = model
    return known
  })
}

/** `models` with the models that the undo or redo `tr` puts back, each at
 *  the index of the section that its separator starts in the new doc.
 *  `models` already holds, in order, the models of the new doc's other
 *  separators, so inserting in doc order puts each one at its final index.
 *  The places are those of the separators that `tr`'s changes insert,
 *  which the history maps right; the entries give only the order. */
function withRestoredSectionModels(models: SectionModel[], tr: Transaction): SectionModel[] {
  const restored = tr.effects
    .flatMap((effect) => (effect.is(restoreSectionModelsEffect) ? effect.value : []))
    .sort((a, b) => a.pos - b.pos)
  if (restored.length === 0) return models
  const inserted: number[] = []
  tr.changes.iterChanges((_fromA, _toA, fromB, _toB, text) => {
    const str = text.toString()
    for (let i = str.indexOf(SECTION_SEP); i >= 0; i = str.indexOf(SECTION_SEP, i + 1)) inserted.push(fromB + i)
  })
  // After a doc change that is not in the history, every entry has its
  // separator; after a join, only those not mapped away do (see
  // `restoreSectionModelsEffect`). With both, the entries cannot be paired
  // with the separators: put back none.
  const kept = restored.filter((entry) => !entry.mappedAway)
  const matched = [restored, kept].find((entries) => entries.length === inserted.length)
  if (!matched) return models
  const doc = tr.newDoc.toString()
  const copy = models.slice()
  matched.forEach(({ model }, i) => copy.splice(sectionIndexAtOffset(doc, inserted[i]) + 1, 0, model))
  return copy
}

export const sectionsField = StateField.define<SectionModel[]>({
  // One model for each section of the doc, as `update` keeps it.
  create: (state) => reconcileSectionModelsToDoc([], state.doc),
  update(value, tr: Transaction) {
    let next = value
    let sectionModelsManagedByEffect = false
    for (const e of tr.effects) {
      if (e.is(setSectionsEffect)) {
        next = e.value.slice()
        sectionModelsManagedByEffect = true
      } else if (e.is(splitSectionEffect)) {
        const { afterIndex, newId, newRole } = e.value
        const insertAt = Math.max(0, Math.min(afterIndex + 1, next.length))
        const copy = next.slice()
        copy.splice(insertAt, 0, {
          id: newId ?? crypto.randomUUID(),
          role: newRole ?? 'user',
        })
        next = copy
        sectionModelsManagedByEffect = true
      } else if (e.is(mergeSectionEffect)) {
        const { removeIndex } = e.value
        if (removeIndex > 0 && removeIndex < next.length) {
          const copy = next.slice()
          copy.splice(removeIndex, 1)
          next = copy
        }
        sectionModelsManagedByEffect = true
      } else if (e.is(setSectionThinkingEffect)) {
        const index = next.findIndex((model) => model.id === e.value.sectionId)
        if (index >= 0) {
          const { thinking: _replaced, ...section } = next[index]
          const copy = next.slice()
          // The value is the store's object, a reactive proxy. Keep a plain
          // copy: `structuredClone` refuses proxies.
          copy[index] = { ...section, ...thinkingField(e.value.thinking) }
          next = copy
        }
      } else if (e.is(toggleSectionRoleEffect)) {
        const index = next.findIndex((model) => model.id === e.value.id)
        if (index > 0 && e.value.id !== tr.startState.field(streamingSectionField, false)) {
          const copy = next.slice()
          const old = copy[index]
          copy[index] = { ...old, role: old.role === 'user' ? 'agent' : 'user' }
          next = copy
        }
      }
    }
    // Most doc changes delete and insert no separator (each key press, each
    // token of a stream): the sections stay the same ones, so the models
    // need no work and no read of the doc text, and the value stays the
    // same object for its readers. For this, the value must have one model
    // for each section of the doc from the start: `create` gives that, and
    // an `init` must give it too.
    if (tr.docChanged && (sectionModelsManagedByEffect || changesSeparators(tr))) {
      if (!sectionModelsManagedByEffect) {
        const removed = deletedSeparators(tr).map((separator) => separator.index).sort((a, b) => b - a)
        if (removed.length > 0) {
          const copy = next.slice()
          for (const index of removed) {
            if (index > 0 && index < copy.length) copy.splice(index, 1)
          }
          next = copy
        }
        next = withRestoredSectionModels(next, tr)
      }
      next = reconcileSectionModelsToDoc(next, tr.newDoc)
    }
    return normalizeSectionModels(next, firstSectionRole(tr.newDoc.line(1).text))
  },
  // Section models are not doc text, so the undo history alone puts back
  // only the separator of a deleted section: `reconcileSectionModelsToDoc`
  // then pads a new User model at the end of the list (an Agent section
  // came back as User, and the sections after it got the wrong models).
  // So the history keeps the model of each separator that a change deletes
  // (Delete, Backspace merges, cut, paste over sections, an undo of a paste
  // or a split), and the undo or redo that puts the separator back puts the
  // model back. This runs inside the history's update: only `tr.startState`
  // holds the deleted models.
  provide: (field) => invertedEffects.of((tr) => {
    const separators = deletedSeparators(tr)
    if (separators.length === 0) return []
    const models = tr.startState.field(field)
    const restored = separators.flatMap(({ pos, index }) => (models[index] ? [{ pos, model: models[index] }] : []))
    return restored.length > 0 ? [restoreSectionModelsEffect.of(restored)] : []
  }),
})

/* ──────────────────────────  pillsField  ───────────────────── */

/** Pill metadata by in-doc pill id. Entries stay after their pill leaves
 *  the doc, so an undo that brings a pill back also brings back its name
 *  and expanded state (an expanded body holds real newlines, and drawing it
 *  as a collapsed pill breaks the single-line pill decoration). The view
 *  state, and with it this map, is rebuilt from the tab on tab switch. The
 *  end of a reply that changes the doc text gives the map of the store
 *  (view/editor/streamEnd.ts): the undo history starts anew there. */
export const pillsField = StateField.define<Map<string, PillMetadata>>({
  create: () => new Map(),
  update(value, tr) {
    let next = value
    for (const e of tr.effects) {
      if (e.is(setPillsEffect)) {
        next = new Map(e.value)
      } else if (e.is(updatePillMetaEffect)) {
        const cur = next.get(e.value.id)
        if (cur) {
          const copy = new Map(next)
          copy.set(e.value.id, { ...cur, ...e.value.patch })
          next = copy
        }
      } else if (e.is(togglePillExpandedEffect)) {
        const cur = next.get(e.value.id)
        if (cur) {
          const copy = new Map(next)
          copy.set(e.value.id, { ...cur, expanded: !cur.expanded })
          next = copy
        }
      }
    }
    return next
  },
})

/** Unwraps the prompt pills that a transaction broke, in that same
 *  transaction, so one undo step restores the pill. Every edit path can
 *  break a pill (Backspace/Delete over a hidden marker, typing over a
 *  selection, paste, Shift+Enter, default keymap commands), so the repair
 *  is a filter and not a check in each key handler. A pill only breaks
 *  when a sentinel is deleted or inserted, so other edits (typing,
 *  streamed tokens) skip the full-doc scan.
 *
 *  A change that starts at the end of a pill's body and deletes past the
 *  pill keeps the pill: it removes the hidden close marker, but no body
 *  text. A selection from the end of an expanded body to after the pill
 *  gives such a change (Delete, cut, typing over it), because CodeMirror
 *  only moves a selection end that is strictly inside an atomic range,
 *  and the close marker's range starts at the body end. The filter puts
 *  the marker back at the change start, before any inserted text (which
 *  can hold separators or pills that would break the pill again), so the
 *  caret stays at the body end. A change that deletes only the close
 *  marker (Backspace after it) still unwraps the pill. */
export const unwrapBrokenPills = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr
  let touchesSentinel = false
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    touchesSentinel ||= SENTINEL_CHAR.test(tr.startState.sliceDoc(fromA, toA)) || SENTINEL_CHAR.test(inserted.toString())
  })
  if (!touchesSentinel) return tr
  const startPills = scanPills(tr.startState.doc.toString())
  const keptCloseMarkers: { from: number; insert: string }[] = []
  tr.changes.iterChanges((fromA, toA, fromB) => {
    if (startPills.some((pill) => pill.bodyTo === fromA && toA > pill.to)) keptCloseMarkers.push({ from: fromB, insert: PILL_CLOSE })
  })
  const keep = ChangeSet.of(keptCloseMarkers, tr.newDoc.length)
  const unwrap = brokenPillMarkerChanges(keep.apply(tr.newDoc).toString())
  const specs: TransactionSpec[] = [tr]
  if (!keep.empty) specs.push({ changes: keep, sequential: true })
  if (unwrap.length > 0) specs.push({ changes: unwrap, sequential: true })
  return specs
})

/* ──────────────────────  Role separator widget  ─────────────── */

class RoleSeparatorWidget extends WidgetType {
  constructor(
    readonly index: number,
    readonly role: Role,
    readonly chip: ModelChip | null,
    /** The reply time of an agent section, or null for none. A live time
     *  is not part of the widget: see `liveTimes.ts`. */
    readonly durationMs: number | null,
  ) {
    super()
  }
  // Thinking and the live time are left out on purpose: see
  // `pillThinkingUpdater` and `liveTimes.ts`. Every other part that `toDOM`
  // draws must be compared here, or CodeMirror keeps stale pill DOM.
  eq(other: WidgetType): boolean {
    return (
      other instanceof RoleSeparatorWidget &&
      other.index === this.index &&
      other.role === this.role &&
      sameModelChip(other.chip, this.chip) &&
      other.durationMs === this.durationMs
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span')
    el.className = 'dez-role-separator'
    el.setAttribute('data-section-index', String(this.index))
    el.setAttribute('data-role', this.role)
    const label = document.createElement('span')
    label.className = 'dez-role-separator__label'
    label.textContent = this.role === 'user' ? 'User' : 'Agent'
    el.appendChild(label)
    if (this.chip) addModelToPill(label, this.chip)
    if (this.role === 'agent') renderPillTime(label, pillTime(view.state, this.index, this.durationMs, () => readLiveTimes(view.state), Date.now()))
    renderPillThinking(el, label, pillThinkingAt(view.state, this.index), view)
    return el
  }
  ignoreEvent(event: Event): boolean {
    // Events in the thinking panel belong to its text field. CodeMirror and
    // `roleSeparatorMouseHandler` leave them alone, so mouse selection,
    // select all and copy work there natively. All other events reach the
    // view, so a mousedown on the pill runs `roleSeparatorMouseHandler`.
    return isThinkingPanelEvent(event)
  }
}

/** The thinking parts of the pill of section `index` in `state`. */
function pillThinkingAt(state: EditorState, index: number): PillThinkingView | null {
  return sectionThinkingView(state.field(sectionsField)[index], state.field(thinkingExpandedField), state.field(streamingSectionField))
}

/** The time of the agent pill of section `index`: the time that its reply
 *  took (`durationMs`), or the live time of the reply that streams into
 *  it, from `readTimes` (called only for a pill with no final time). */
function pillTime(state: EditorState, index: number, durationMs: number | null, readTimes: () => LiveTimes | null, now: number): ShownTime | null {
  if (durationMs !== null) return { ms: durationMs, live: false }
  const id = state.field(sectionsField)[index]?.id
  return id === undefined ? null : replyTime(readTimes(), id, now)
}

// The live time of the drawn pill of the reply that runs, at each tick of
// `liveTimes.ts`; and a pill that still shows a live time after its reply
// ended loses it. The other pills keep their DOM.
function renderLivePillTimes(view: EditorView, times: LiveTimes | null, now: number): void {
  const models = view.state.field(sectionsField)
  for (const separator of view.contentDOM.querySelectorAll<HTMLElement>('.dez-role-separator[data-role="agent"]')) {
    const index = Number(separator.dataset.sectionIndex)
    const label = separator.firstElementChild
    if (!(label instanceof HTMLElement)) continue
    if (models[index]?.id !== times?.sectionId && !label.querySelector(':scope > .dez-role-separator__duration--live')) continue
    renderPillTime(label, pillTime(view.state, index, models[index]?.durationMs ?? null, () => times, now))
  }
}

// Changes the thinking parts of the drawn pills in place (a thinking token,
// the panel opened or closed, the spinner turned into the triangle).
// CodeMirror draws a changed widget into a new line element, even when the
// widget's `updateDOM` keeps its DOM. That move takes the focus from the
// thinking text field, drops its selection, scrolls the panel back to the
// top, and restarts the pill's busy animations, at every thinking token.
// So `RoleSeparatorWidget.eq` ignores thinking, CodeMirror leaves the pill
// alone, and this plugin changes it. `toDOM` reads the thinking from the
// state, so a pill that CodeMirror draws again is up to date. A change of
// the pill's height in place must call `measureLineHeights`
// (`editorMeasure.ts`), as `renderPillThinking` does.
const pillThinkingUpdater = ViewPlugin.define(() => ({
  update({ startState, state, view }: ViewUpdate) {
    if (
      startState.field(sectionsField) === state.field(sectionsField) &&
      startState.field(thinkingExpandedField) === state.field(thinkingExpandedField) &&
      startState.field(streamingSectionField) === state.field(streamingSectionField)
    ) return
    for (const separator of view.contentDOM.querySelectorAll<HTMLElement>('.dez-role-separator')) {
      const index = Number(separator.dataset.sectionIndex)
      const thinking = pillThinkingAt(state, index)
      if (sameThinkingView(pillThinkingAt(startState, index), thinking)) continue
      const label = separator.firstElementChild
      if (label instanceof HTMLElement) renderPillThinking(separator, label, thinking, view)
    }
  },
}))

/** The role pills of a doc. */
interface RoleSeparators {
  /** One replace range for each pill, with its widget. The same set is
   *  the atomic ranges of the pills. */
  decorations: DecorationSet
  /** The first line of the doc is the tag line of a compaction section,
   *  with the pill of that section in its place. */
  tagPill: boolean
}

/** Build the role pills of `state`. Each `\u001E` line is replaced with a
 *  block separator widget whose role/index come from the sectionsField
 *  and whose model part comes from the model chips (by section index).
 *  Separator n (counting from 1) starts section n, so the index of a pill
 *  is the section after it. A separator that is not alone on its line
 *  still starts a section, but shows no pill. Section 0 has no separator:
 *  as a compaction section, its pill is in place of its tag line, the
 *  first line of the doc, which is no text for people. Only agent pills
 *  show a reply time: a user section can still hold one in memory after a
 *  role toggle. It reads the doc line by line, with no copy of its text. */
function buildSeparatorDecorations(state: EditorState): RoleSeparators {
  const models = state.field(sectionsField)
  const chips = sectionModelChips(models, state.field(modelDisplayNamesField), state.field(streamingSectionField))
  const pill = (index: number, role: Role, durationMs: number | null, from: number, to: number): Range<Decoration> =>
    Decoration.replace({ widget: new RoleSeparatorWidget(index, role, chips[index] ?? null, durationMs), inclusive: false }).range(from, to)
  const ranges: Range<Decoration>[] = []
  const tagLine = state.doc.line(1)
  const tagPill = firstSectionRole(tagLine.text) === 'agent'
  if (tagPill) ranges.push(pill(0, 'agent', models[0]?.durationMs ?? null, 0, tagLine.length))
  let sectionIndex = 0
  let lineStart = 0
  for (const line of state.doc.iterLines()) {
    let at = line.indexOf(SECTION_SEP)
    if (at >= 0) {
      const alone = line.trim() === SECTION_SEP
      for (; at >= 0; at = line.indexOf(SECTION_SEP, at + 1)) {
        sectionIndex += 1
        if (!alone) continue
        const nextSection = models[sectionIndex]
        const nextRole = nextSection?.role ?? 'user'
        const durationMs = nextRole === 'agent' ? nextSection?.durationMs ?? null : null
        ranges.push(pill(sectionIndex, nextRole, durationMs, lineStart + at, lineStart + at + 1))
      }
    }
    lineStart += line.length + 1
  }
  return { decorations: Decoration.set(ranges, true), tagPill }
}

/** Whether the pills of the sections `a` and `b` show the same parts of
 *  their models. Thinking is not such a part: `pillThinkingUpdater` draws
 *  it, so a thinking token builds no pill again. A new part of a model
 *  that a pill shows must be compared here, or the pill keeps its old
 *  value. */
function samePillParts(a: readonly SectionModel[], b: readonly SectionModel[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((model, index) => {
    const other = b[index]
    return model === other || (
      model.id === other.id &&
      model.role === other.role &&
      model.durationMs === other.durationMs &&
      sameModelRef(model.model, other.model)
    )
  })
}

/** Whether a change of `tr` can make a pill come or go, or move an end of
 *  the pill of a compaction section: a change on a line with a separator
 *  (a pill shows only for a separator alone on its line), or on the tag
 *  line. Only for a `tr` that deletes and inserts no separator: then the
 *  separators of a line that changed are on the first or on the last line
 *  of the changed range of the new doc. */
function changesPillLine(tr: Transaction, tagPill: boolean): boolean {
  const { newDoc } = tr
  const tagLineEnd = tr.startState.doc.line(1).to
  let changed = false
  tr.changes.iterChanges((fromA, _toA, fromB, toB) => {
    if (changed) return
    const first = newDoc.lineAt(fromB)
    changed = (fromA <= tagLineEnd && (tagPill || firstSectionRole(newDoc.line(1).text) === 'agent'))
      || first.text.includes(SECTION_SEP)
      || (toB > first.to && newDoc.lineAt(toB).text.includes(SECTION_SEP))
  })
  return changed
}

// The role pills of the state. Most doc changes (each key press, each
// token of a stream) only move the pills: the set is then mapped through
// the change, with no scan of the doc. It is built again only when a pill
// can show something else, or can come or go.
const roleSeparatorsField = StateField.define<RoleSeparators>({
  create: buildSeparatorDecorations,
  update(value, tr) {
    const { startState, state } = tr
    if (
      !samePillParts(startState.field(sectionsField), state.field(sectionsField)) ||
      startState.field(modelDisplayNamesField) !== state.field(modelDisplayNamesField) ||
      startState.field(streamingSectionField) !== state.field(streamingSectionField)
    ) return buildSeparatorDecorations(state)
    if (!tr.docChanged) return value
    if (changesSeparators(tr) || changesPillLine(tr, value.tagPill)) return buildSeparatorDecorations(state)
    return { decorations: value.decorations.map(tr.changes), tagPill: value.tagPill }
  },
})

// The content attributes of `roleSeparators`: one constant object for
// each case, so that a doc change that keeps the case keeps the facet
// value.
const FIRST_SECTION_AGENT_ATTRIBUTES: Record<string, string> = { [FIRST_SECTION_ATTRIBUTE]: 'agent' }
const NO_CONTENT_ATTRIBUTES: Record<string, string> = {}

/** The role separator pills. The states that use them need
 *  `modelDisplayNamesField`, `streamingSectionField`, and
 *  `thinkingExpandedField`. */
export const roleSeparators: Extension = [
  roleSeparatorsField,
  EditorView.decorations.from(roleSeparatorsField, (value) => value.decorations),
  // A compaction section has its own pill, so the theme takes the fixed
  // User pill of the first section away (`dezTheme`).
  EditorView.contentAttributes.from(roleSeparatorsField, (value) =>
    (value.tagPill ? FIRST_SECTION_AGENT_ATTRIBUTES : NO_CONTENT_ATTRIBUTES)),
  pillThinkingUpdater,
  liveTimes(renderLivePillTimes),
]

/** The role pills as atomic ranges: the set of the pills itself. The
 *  states that use them need `modelDisplayNamesField` and
 *  `streamingSectionField`. */
export const roleSeparatorAtomicRanges: Extension = [
  roleSeparatorsField,
  EditorView.atomicRanges.of((view) => view.state.field(roleSeparatorsField).decorations),
]

/** Switches the role of section `index` (`toggleSectionRoleEffect`), but
 *  keeps a user section that links a file (a dropped image or clip,
 *  src/model/chat/linkedFiles.ts) a user section, and a toast tells why. A
 *  linked path counts only in a user section, so in an agent section its
 *  images and players would show as source text and go to no request. The
 *  role of the first section follows its text (`sectionsField`), so a
 *  press on the pill of a compaction section does nothing. Nor does a
 *  press while a reply runs (src/view/editor/replyLock.ts, which makes the
 *  doc read-only). */
function toggleSectionRole(view: EditorView, index: number): void {
  const section = view.state.field(sectionsField)[index]
  if (!section || index === 0 || view.state.readOnly) return
  if (section.role === 'user' && holdsLinkedFile(splitDocBySeparator(view.state.doc.toString())[index] ?? '')) {
    sbp('dez.ui/toast', 'app-global', {
      title: 'Message not switched to Agent',
      message: 'This message links images or clips that you dropped, which stay where they are on your computer. '
        + 'Only a user message can link files. To make it an agent message, delete those images and clips from it '
        + '(the files stay), switch it, and drop the files again: Dez then keeps copies of them.',
      variant: 'warning',
      duration: 8000,
    })
    return
  }
  view.dispatch({ effects: toggleSectionRoleEffect.of({ id: section.id }), userEvent: 'input.role' })
}

/** Click handler: a Shift+press anywhere on a pill switches the role of the
 *  section after it (`toggleSectionRole`; the pill of a compaction section
 *  is the pill of its own section, which keeps its role). A plain press anywhere on
 *  an agent pill that shows a disclosure triangle, its model part and reply
 *  time too, opens or closes its thinking panel; a plain press on any other
 *  pill does nothing. Every pill takes the mousedown, so a press on a pill
 *  keeps the caret and the focus where they are, and a Shift+press does not
 *  extend the selection. */
export const roleSeparatorMouseHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = event.target as Element | null
    if (!target) return false
    const label = target.closest('.dez-role-separator__label') as HTMLElement | null
    if (!label) return false
    const sep = label.closest('.dez-role-separator') as HTMLElement | null
    if (!sep) return false
    const idxStr = sep.getAttribute('data-section-index')
    if (!idxStr) return false
    const index = Number(idxStr)
    if (!Number.isFinite(index)) return false
    event.preventDefault()
    if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.button === 0) toggleSectionRole(view, index)
      return true
    }
    const sectionId = view.state.field(sectionsField)[index]?.id
    const thinking = pillThinkingAt(view.state, index)
    if (thinking && hasThinking(thinking) && sectionId) {
      view.dispatch({ effects: toggleThinkingExpandedEffect.of(sectionId) })
    }
    return true
  },
})

/* ──────────────────────  Prompt pill widget  ───────────────── */

class HiddenPromptMarkerWidget extends WidgetType {
  eq(other: WidgetType): boolean {
    return other instanceof HiddenPromptMarkerWidget
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'dez-hidden-prompt-marker'
    return el
  }
}

class PromptPillWidget extends WidgetType {
  constructor(
    readonly pillId: string,
    readonly name: string,
    readonly expanded: boolean,
  ) {
    super()
  }
  eq(other: WidgetType): boolean {
    return (
      other instanceof PromptPillWidget &&
      other.pillId === this.pillId &&
      other.name === this.name &&
      other.expanded === this.expanded
    )
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'dez-prompt-pill'
    el.setAttribute('data-pill-id', this.pillId)
    el.setAttribute('data-expanded', this.expanded ? '1' : '0')
    const caret = document.createElement('span')
    caret.className = 'dez-prompt-pill__caret'
    caret.textContent = this.expanded ? '▼' : '▶'
    const label = document.createElement('span')
    label.className = 'dez-prompt-pill__name'
    label.textContent = this.name || '(unnamed)'
    el.appendChild(caret)
    el.appendChild(document.createTextNode(' '))
    el.appendChild(label)
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

const PROMPT_BODY_MARK = Decoration.mark({ class: 'dez-prompt-body' })

/** The prompt pills of a doc (`scanPills`). */
interface PillRanges {
  pills: readonly PillLocation[]
  /** The doc holds an open marker that starts none of `pills` (what is
   *  left of a broken pill, in a doc that `unwrapBrokenPills` did not
   *  repair yet). A change with no marker can then make a pill of it. */
  stray: boolean
}

const NO_PILL_RANGES: PillRanges = { pills: [], stray: false }

/** The prompt pills of `doc`. A doc with no open marker has no pill, and
 *  costs no copy of its text. */
function docPillRanges(doc: Text): PillRanges {
  if (!holdsChar(doc, PILL_OPEN)) return NO_PILL_RANGES
  const text = doc.toString()
  const pills = scanPills(text)
  // Each pill has one open marker (a pill holds no second one).
  let opens = 0
  for (let i = text.indexOf(PILL_OPEN); i >= 0; i = text.indexOf(PILL_OPEN, i + 1)) opens += 1
  return { pills, stray: opens > pills.length }
}

/** The prompt pills of the new doc of `tr`, from those of its start doc
 *  (`ranges`, returned as it is when no pill moved). Most changes (each
 *  key press, each token of a stream) cost no scan of the doc:
 *  - A pill starts with an open marker, so a doc with no pill gets one
 *    only from a change that inserts an open marker.
 *  - A change after the last pill moves no pill.
 *  - A change that touches no pill, or only the body text of a pill (it
 *    inserts no close marker and no separator, which would end or break
 *    the pill), moves the pills: each marker char of a pill is still in
 *    the doc, so the new ranges are the new places of these chars.
 *  Any other change (it inserts an open marker, or it touches the header
 *  or the close marker of a pill), and each change of a doc with a stray
 *  open marker, scans the new doc. */
function pillRangesAfter(ranges: PillRanges, tr: Transaction): PillRanges {
  const { pills } = ranges
  const lastEnd = pills.length > 0 ? pills[pills.length - 1].to : 0
  let scan = ranges.stray
  let moved = false
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (scan) return
    if (holdsChar(inserted, PILL_OPEN)) {
      scan = true
      return
    }
    if (fromA >= lastEnd) return
    moved = true
    scan = pills.some((pill) => {
      // An insert at an end of the pill is outside of it.
      if (toA <= pill.from || fromA >= pill.to) return false
      const inBody = fromA >= pill.bodyFrom && toA <= pill.bodyTo
      return !inBody || holdsChar(inserted, PILL_CLOSE) || holdsChar(inserted, SECTION_SEP)
    })
  })
  if (scan) return docPillRanges(tr.newDoc)
  if (!moved) return ranges
  // The new place of a char that the change did not delete.
  const charAt = (pos: number): number => tr.changes.mapPos(pos, 1)
  return {
    pills: pills.map((pill) => {
      const bodyTo = charAt(pill.bodyTo)
      return { id: pill.id, from: charAt(pill.from), bodyFrom: charAt(pill.bodyFrom - 1) + 1, bodyTo, to: bodyTo + 1 }
    }),
    stray: false,
  }
}

/** The decorations of `pills`, and their atomic ranges. A collapsed pill
 *  is one widget in place of its whole marker sequence. An expanded pill
 *  has its widget in place of its header and a hidden widget in place of
 *  its close marker; its body is text that the user edits, so the body is
 *  marked, and is not atomic. A pill with no entry in `meta` is a
 *  collapsed pill with no name. */
function promptPillSets(pills: readonly PillLocation[], meta: Map<string, PillMetadata>): { decorations: DecorationSet, atomic: DecorationSet } {
  if (pills.length === 0) return { decorations: Decoration.none, atomic: Decoration.none }
  const drawn: Range<Decoration>[] = []
  const atoms: Range<Decoration>[] = []
  for (const p of pills) {
    const m = meta.get(p.id)
    if (!m?.expanded) {
      const whole = Decoration.replace({ widget: new PromptPillWidget(p.id, m?.name ?? '', false), inclusive: false }).range(p.from, p.to)
      drawn.push(whole)
      atoms.push(whole)
      continue
    }
    const header = Decoration.replace({ widget: new PromptPillWidget(p.id, m.name, true), inclusive: false }).range(p.from, p.bodyFrom)
    const close = Decoration.replace({ widget: new HiddenPromptMarkerWidget(), inclusive: false }).range(p.bodyTo, p.to)
    drawn.push(header)
    // CodeMirror refuses an empty mark: an expanded pill whose body the
    // user emptied has none.
    if (p.bodyFrom < p.bodyTo) drawn.push(PROMPT_BODY_MARK.range(p.bodyFrom, p.bodyTo))
    drawn.push(close)
    atoms.push(header, close)
  }
  return { decorations: Decoration.set(drawn, true), atomic: Decoration.set(atoms, true) }
}

/** The prompt pills of a state: their ranges in the doc, their
 *  decorations, and their atomic ranges. */
interface PromptPills extends PillRanges {
  decorations: DecorationSet
  atomic: DecorationSet
}

// The value follows the doc, not `pillsField`: the doc can hold a pill
// that `pillsField` has no entry for, and an entry stays after its pill
// left the doc. The value stays the same object while no pill moves and no
// pill metadata changes.
const promptPillsField = StateField.define<PromptPills>({
  create(state) {
    const ranges = docPillRanges(state.doc)
    return { ...ranges, ...promptPillSets(ranges.pills, state.field(pillsField)) }
  },
  update(value, tr) {
    const meta = tr.state.field(pillsField)
    const ranges = tr.docChanged ? pillRangesAfter(value, tr) : value
    if (ranges === value && meta === tr.startState.field(pillsField)) return value
    return { pills: ranges.pills, stray: ranges.stray, ...promptPillSets(ranges.pills, meta) }
  },
})

/** The prompt pills of the doc of `state`, in doc order: what `scanPills`
 *  gives for its text, with no scan (`promptPillsField`). Only for a
 *  state with `promptPills` or `promptAtomicRanges`. */
export function promptPillRanges(state: EditorState): readonly PillLocation[] {
  return state.field(promptPillsField).pills
}

/** The prompt pill widgets. The states that use them need `pillsField`. */
export const promptPills: Extension = [
  promptPillsField,
  EditorView.decorations.from(promptPillsField, (value) => value.decorations),
]

/** The atomic ranges of the prompt pills. The states that use them need
 *  `pillsField`. */
export const promptAtomicRanges: Extension = [
  promptPillsField,
  EditorView.atomicRanges.of((view) => view.state.field(promptPillsField).atomic),
]

export const promptPillMouseHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = event.target as HTMLElement | null
    if (!target) return false
    const pill = target.closest('.dez-prompt-pill') as HTMLElement | null
    if (!pill) return false
    const id = pill.getAttribute('data-pill-id')
    if (!id) return false
    const loc = promptPillRanges(view.state).find((p) => p.id === id)
    if (!loc) return false
    const meta = view.state.field(pillsField).get(id)
    const body = view.state.sliceDoc(loc.bodyFrom, loc.bodyTo)
    event.preventDefault()
    view.dispatch({
      changes: {
        from: loc.bodyFrom,
        to: loc.bodyTo,
        insert: meta?.expanded ? body.replace(/\n/g, PILL_NL) : body.replace(/\u{E003}/gu, '\n'),
      },
      effects: togglePillExpandedEffect.of({ id }),
    })
    return true
  },
})

function escapePromptClipboardBody(body: string): string {
  return body.replace(/<\/dez:prompt>/g, '<\\/dez:prompt>')
}

function unescapePromptClipboardBody(body: string): string {
  return body.replace(/<\\\/dez:prompt>/g, '</dez:prompt>')
}

// The clipboard marker of the section that starts at the separator at `pos`.
function clipboardSectionMarker(doc: string, models: SectionModel[], pos: number): string {
  const section = models[sectionIndexAtOffset(doc, pos) + 1]
  return pillMarkerText(section ?? { role: 'user' })
}

// Every sentinel in the range is turned into a marker or a newline, or is
// skipped, so the doc text in the result holds no sentinels.
function serializePlainDocFragment(doc: string, from: number, to: number, models: SectionModel[]): string {
  let out = ''
  for (let i = from; i < to; i++) {
    const c = doc[i]
    if (c === SECTION_SEP) {
      const marker = clipboardSectionMarker(doc, models, i)
      if (out.endsWith('\n')) out = out.slice(0, -1)
      if (out.length > 0 && !out.endsWith('\n')) out += '\n'
      out += `${marker}\n`
      if (i + 1 < to && doc[i + 1] === '\n') i++
    } else if (c === PILL_NL) {
      out += '\n'
    } else if (c === PILL_OPEN) {
      // Callers pass ranges outside well-formed pills, so a header here is
      // what is left of a broken pill. Its id is not text: skip it.
      const bodyAt = pillHeaderBodyIndex(doc, i)
      if (bodyAt >= 0 && bodyAt < to) i = bodyAt
    } else if (c !== PILL_BODY && c !== PILL_CLOSE) {
      out += c
    }
  }
  return out
}

/** Clipboard text of one doc range, with `dez:` markers. Live sentinels are
 *  removed piece by piece, from doc text and prompt parts only: a section
 *  marker can be a container that holds thinking text, which must stay
 *  exact (the `field` replay sends it back to the provider). */
export function serializeDocRangeForClipboard(
  doc: string,
  from: number,
  to: number,
  models: SectionModel[],
  pillsMeta: Map<string, PillMetadata>,
): string {
  if (from >= to) return ''
  const pills = scanPills(doc).filter((p) => p.to > from && p.from < to)
  let out = from === 0 ? `${pillMarkerText(models[0] ?? { role: 'user' })}\n` : ''
  let cursor = from
  for (const p of pills) {
    if (cursor < Math.min(p.from, to)) {
      out += serializePlainDocFragment(doc, cursor, Math.min(p.from, to), models)
    }
    const meta = pillsMeta.get(p.id)
    const bodyFrom = Math.max(from, p.bodyFrom)
    const bodyTo = Math.min(to, p.bodyTo)
    if (from <= p.from && to >= p.to) {
      const name = stripLiveSentinels(meta?.name ?? '')
      const body = stripLiveSentinels(doc.slice(p.bodyFrom, p.bodyTo))
      out += `<dez:prompt name="${escapeMarkerAttribute(name)}">\n${escapePromptClipboardBody(body)}`
      if (!out.endsWith('\n')) out += '\n'
      out += '</dez:prompt>\n'
    } else if (bodyFrom < bodyTo) {
      out += stripLiveSentinels(doc.slice(bodyFrom, bodyTo))
    }
    cursor = Math.max(cursor, Math.min(p.to, to))
  }
  if (cursor < to) out += serializePlainDocFragment(doc, cursor, to, models)
  return out
}

export function serializeSelectionForClipboard(state: EditorState): string {
  const ranges = state.selection.ranges.filter((range) => !range.empty)
  if (ranges.length === 0) return ''
  const doc = state.doc.toString()
  const models = state.field(sectionsField)
  const pillsMeta = state.field(pillsField)
  return ranges.map((range) => serializeDocRangeForClipboard(
    doc,
    range.from,
    range.to,
    models,
    pillsMeta,
  )).join('\n')
}

/** Copy Markdown text of one doc range: what the model reads, with no `dez:`
 *  markers, no thinking, agent text with no tool blocks, and each clip as a
 *  link (`sectionTextAsMarkdown`). A prompt pill, whole or in part,
 *  gives its body text. A range that holds a role pill gives its section
 *  parts as `messagesAsMarkdown` gives them, so a whole tab copies as Save
 *  As Markdown saves it (without the title): a part gets its role heading only
 *  when its pill is in the range, and an empty part gives nothing. The pill
 *  of a later section is its separator line; the first section's pill is
 *  the editor's `::before`, or the pill in place of a compaction tag, so
 *  it counts as selected when the range starts at doc position 0 (as in
 *  `serializeDocRangeForClipboard`). The block of a compaction section
 *  gives its notes for people (`compactionTextForPeople`). A range inside
 *  one section's text gives that text as is: a copied word gets no
 *  heading and no newline. A pill never spans a separator (`scanPills`),
 *  so the text between pills holds every separator. */
function serializeDocRangeAsMarkdown(doc: string, from: number, to: number, models: SectionModel[]): string {
  const parts = ['']
  const appendDocText = (fragmentFrom: number, fragmentTo: number) => {
    splitDocBySeparator(doc.slice(fragmentFrom, fragmentTo)).forEach((part, index) => {
      if (index > 0) parts.push('')
      parts[parts.length - 1] += stripLiveSentinels(part)
    })
  }
  let cursor = from
  for (const p of scanPills(doc).filter((pill) => pill.to > from && pill.from < to)) {
    if (cursor < p.from) appendDocText(cursor, p.from)
    parts[parts.length - 1] += stripLiveSentinels(doc.slice(Math.max(from, p.bodyFrom), Math.min(to, p.bodyTo)))
    cursor = Math.min(p.to, to)
  }
  if (cursor < to) appendDocText(cursor, to)
  const firstSection = sectionIndexAtOffset(doc, from)
  const texts = parts.map((text, index) => {
    const role = models[firstSection + index]?.role ?? 'user'
    // The first part starts at the start of its section only in a range
    // that starts at the doc start.
    if (from !== 0) return sectionTextAsMarkdown(role, text)
    return compactionTextForPeople(text, firstSection + index, role, (sectionText) => sectionTextAsMarkdown(role, sectionText))
  })
  if (from > 0 && texts.length === 1) return texts[0]
  return messagesAsMarkdown(texts.map((text, index): MarkdownMessage => {
    if (index > 0) return { role: models[firstSection + index]?.role ?? 'user', text }
    return from === 0 ? { role: models[0]?.role ?? 'user', text } : { text }
  }))
}

/** The selection for Copy Markdown (`dez.editor/copyMarkdown`): each range as
 *  `serializeDocRangeAsMarkdown` gives it, joined by newlines. Ranges that
 *  give no text are left out, so an empty result means nothing to copy. */
export function serializeSelectionAsMarkdown(state: EditorState): string {
  const doc = state.doc.toString()
  const models = state.field(sectionsField)
  return state.selection.ranges
    .filter((range) => !range.empty)
    .map((range) => serializeDocRangeAsMarkdown(doc, range.from, range.to, models))
    .filter((text) => text !== '')
    .join('\n')
}

export function cutSelectedRangesTransaction(state: EditorState): TransactionSpec | null {
  const ranges = state.selection.ranges
  if (ranges.every((range) => range.empty)) return null
  const mainNonEmptyIndex = Math.max(0, ranges.slice(0, state.selection.mainIndex + 1).filter((range) => !range.empty).length - 1)
  const changes = state.changeByRange((range) => {
    if (range.empty) return { range: EditorSelection.cursor(range.from) }
    return {
      changes: { from: range.from, to: range.to, insert: '' },
      range: EditorSelection.cursor(range.from),
    }
  })
  if (changes.changes.empty) return null
  const selection = EditorSelection.create(
    ranges.filter((range) => !range.empty).map((range) => {
      return EditorSelection.cursor(changes.changes.mapPos(range.from))
    }),
    mainNonEmptyIndex,
  )
  return {
    ...changes,
    selection,
    scrollIntoView: true,
    userEvent: 'delete.cut',
  }
}

export function plainTextPasteTransaction(state: EditorState, text: string): TransactionSpec {
  const ranges = state.selection.ranges
  const paste = state.toText(text)
  let index = 1
  const changes = paste.lines === ranges.length
    ? state.changeByRange((range) => {
      const line = paste.line(index++)
      return {
        changes: { from: range.from, to: range.to, insert: line.text },
        range: EditorSelection.cursor(range.from + line.length),
      }
    })
    : state.replaceSelection(paste)
  return {
    ...changes,
    scrollIntoView: true,
    userEvent: 'input.paste',
  }
}

export interface ParsedClipboardText {
  text: string
  pills: Map<string, PillMetadata>
  /** One entry per `SECTION_SEP` in `text`, in order. */
  separators: Pick<SectionModel, 'role' | 'model' | 'thinking' | 'durationMs'>[]
}

/** Turn clipboard text (with `dez:` markers) into live-doc text: section
 *  markers become separators, prompt markup becomes collapsed pills, and the
 *  body of an agent container becomes the separator's thinking. With
 *  `plainText`, the result holds no sentinels: prompt bodies are inlined
 *  and section markers (with their thinking) dropped, for a paste inside a
 *  pill body, where a nested pill or a separator would break the pill. A
 *  prompt name loses the characters that break the prompt name rule
 *  (promptNames.ts). A `model` on a user marker, or one that is not a
 *  `provider/model` value, is ignored. A pill marker without a valid `type`
 *  stays text. */
export function parseClipboardText(text: string, plainText = false): ParsedClipboardText {
  const pills = new Map<string, PillMetadata>()
  const separators: ParsedClipboardText['separators'] = []
  const marker = new RegExp(String.raw`(${PILL_MARKER.source})|<dez:prompt\s+name="([^"]*)">([\s\S]*?)<\/dez:prompt>`, 'g')
  let out = ''
  let cursor = 0
  for (let match = marker.exec(text); match; match = marker.exec(text)) {
    const pill = match[1] === undefined ? null : parsePillMarkerMatch(match[1])
    // A pill marker with no valid `type` is not a marker. `cursor` does not
    // move, so a later slice copies it as plain text. The scan goes on just
    // after its `<`, so markers in the body of such a container still count,
    // as they do in conversation files.
    if (match[1] !== undefined && !pill) {
      marker.lastIndex = match.index + 1
      continue
    }
    out += stripLiveSentinels(text.slice(cursor, match.index))
    let nextCursor = match.index + match[0].length
    if (pill) {
      if (out.length > 0 && !out.endsWith('\n')) out += '\n'
      if (!plainText) {
        out += `${SECTION_SEP}\n`
        separators.push({
          role: pill.marker.role,
          ...modelRefField(pill.marker.model ?? undefined),
          ...thinkingField(pill.thinking),
          ...durationField(pill.marker.durationMs ?? undefined),
        })
      }
      if (text[nextCursor] === '\n') nextCursor++
    } else {
      const name = cleanPromptName(unescapeMarkerAttribute(match[2] ?? ''))
      let body = match[3] ?? ''
      if (body.startsWith('\n')) body = body.slice(1)
      if (body.endsWith('\n')) body = body.slice(0, -1)
      body = unescapePromptClipboardBody(stripLiveSentinels(body))
      if (plainText) {
        out += body
      } else {
        const id = crypto.randomUUID()
        out += encodePrompt(id, body, true)
        pills.set(id, { promptId: null, name, expanded: false })
      }
    }
    cursor = nextCursor
  }
  out += stripLiveSentinels(text.slice(cursor))
  return { text: out, pills, separators }
}

/** The transaction for a paste of clipboard text with `dez:` markers. Each
 *  pasted section marker starts a new section with the marker's role,
 *  model, duration, and thinking. Markers at the very start of the paste
 *  are dropped, so the paste joins the section at the caret. In a pill
 *  body, pasted prompts and section markers would nest a pill or split this
 *  one, so the paste is plain text there. */
export function clipboardPasteTransaction(state: EditorState, text: string): TransactionSpec {
  const doc = state.doc.toString()
  const pills = scanPills(doc)
  const insidePillBody = state.selection.ranges.some((range) =>
    pills.some((pill) => pill.bodyFrom <= range.from && range.to <= pill.bodyTo),
  )
  const parsed = parseClipboardText(text, insidePillBody)
  let pasteText = parsed.text
  const separators = parsed.separators.slice()
  const leadingMarker = SECTION_SEP + '\n'
  while (pasteText.startsWith(leadingMarker) && separators.length > 0) {
    pasteText = pasteText.slice(leadingMarker.length)
    separators.shift()
  }
  if (parsed.separators.length === 0 && parsed.pills.size === 0) {
    return plainTextPasteTransaction(state, pasteText)
  }
  const range = state.selection.main
  const meta = new Map(state.field(pillsField))
  for (const [id, pill] of parsed.pills) meta.set(id, pill)
  const effects: StateEffect<unknown>[] = [setPillsEffect.of(meta)]
  if (separators.length > 0 || range.from !== range.to) {
    const oldModels = state.field(sectionsField)
    const inserted: SectionModel[] = separators.map((separator) => ({ id: crypto.randomUUID(), ...separator }))
    effects.push(setSectionsEffect.of([
      ...oldModels.slice(0, sectionIndexAtOffset(doc, range.from) + 1),
      ...inserted,
      ...oldModels.slice(sectionIndexAtOffset(doc, range.to) + 1),
    ]))
  }
  return {
    changes: { from: range.from, to: range.to, insert: pasteText },
    selection: { anchor: range.from + pasteText.length },
    effects,
    scrollIntoView: true,
    userEvent: 'input.paste',
  }
}

/* ───────────────────────  Theme / language  ──────────────────── */

/** The padding above and below the doc inside the editor scroller. */
export const SCROLLER_PADDING_PX = 16

/** Scroll positions can be fractions of a pixel: a view this close to its
 *  bottom is at its bottom. */
export const AT_BOTTOM_PX = 1

// The side gutter of the text column: the scroller's left and right
// padding. The column has no max width (the user wants the window to
// decide how wide the text is), so the gutter grows with the editor width
// instead: today's 16px at the 600px minimum window, 40px at the 900px
// default, and at most 80px from 1400px up, so text on a wide window does
// not run close to its edges. A padding percentage resolves against the
// width of the containing block, which is the editor's width for both the
// scroller and the busy indicator (`ThreadEditor.vue`), so both get the
// same gutter from this one value.
export const TEXT_GUTTER = `clamp(${SCROLLER_PADDING_PX}px, calc(8% - 32px), 80px)`

// Every size in the editor follows the user's editor font size
// (`EDITOR_FONT_SIZE_PROPERTY`, set by `dez.ui/applyEditorFontSize`), so text,
// pills, the thinking panel and tables grow and shrink together.
// `editorSize(px)` is `px` at the default font size and scales with the font
// size. The text and the spacing around it scale; hairline borders and the
// scroller padding (`SCROLLER_PADDING_PX`, `TEXT_GUTTER`) do not.
const EDITOR_FONT_SIZE_VAR = `var(${EDITOR_FONT_SIZE_PROPERTY}, ${EDITOR_FONT_SIZE_DEFAULT}px)`

function editorSize(...px: number[]): string {
  return px.map((value) => `calc(${EDITOR_FONT_SIZE_VAR} * ${value} / ${EDITOR_FONT_SIZE_DEFAULT})`).join(' ')
}

/** `editorSize(px)` as a number, at the editor font size of now, for code
 *  that needs the size in JS. It reads the inline style that
 *  `dez.ui/applyEditorFontSize` puts on `<html>`, so it causes no style
 *  recalculation. With no style yet, it is `px`, like the CSS fallback. */
export function editorSizePx(px: number): number {
  const fontSize = parseFloat(document.documentElement.style.getPropertyValue(EDITOR_FONT_SIZE_PROPERTY)) || EDITOR_FONT_SIZE_DEFAULT
  return px * fontSize / EDITOR_FONT_SIZE_DEFAULT
}

// Each heading level has its own tag (`t.heading1` to `t.heading6`), and a
// highlight style uses only the most specific rule of a tag, so each level
// rule sets the heading color and weight too. Its size is on every span of
// the heading line, hash marks included, so the whole line scales. The
// level 1 size is 1.4 times the body text; level 6 is the body size.
const HEADING_STYLE = { color: 'var(--color-text)', fontWeight: '600' }

// A block node (`Blockquote/...`, `BulletList/...`, `ATXHeading1/...`) adds
// its class to every span inside it, and every rule here has the same CSS
// specificity, so when two rules set the same property the later rule wins.
// The block rules come first so that inline code and links keep their own
// color inside lists, quotes, and headings.
export const dezHighlightStyle = HighlightStyle.define([
  { tag: t.heading1, ...HEADING_STYLE, fontSize: editorSize(21) },
  { tag: t.heading2, ...HEADING_STYLE, fontSize: editorSize(19.5) },
  { tag: t.heading3, ...HEADING_STYLE, fontSize: editorSize(18) },
  { tag: t.heading4, ...HEADING_STYLE, fontSize: editorSize(17) },
  { tag: t.heading5, ...HEADING_STYLE, fontSize: editorSize(16) },
  { tag: t.heading6, ...HEADING_STYLE, fontSize: editorSize(15) },
  { tag: t.quote, color: 'var(--color-muted, #888)', fontStyle: 'italic' },
  { tag: t.list, color: 'var(--color-text)' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.emphasis, fontStyle: 'italic' },
  // Links are in the green of the Dez logo (`--color-brand`), as are the
  // agent pill and the prompt pill; `--color-link` stays blue for the
  // other controls.
  { tag: t.link, color: 'var(--color-brand, #397613)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--color-brand, #397613)' },
  { tag: t.monospace, fontFamily: 'inherit', color: 'var(--color-code, #c792ea)' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.meta, color: 'var(--color-muted, #888)' },
])

// Height of a table's delimiter row in em of the editor font. Thin, as it
// draws no text, but tall enough for a caret that the user can see.
const TABLE_DELIMITER_ROW_EM = 0.6

/** The max height of an image in the editor (`src/view/editor/images.ts`),
 *  in px at the default font size. */
export const IMAGE_MAX_HEIGHT_PX = 320

/** The height of the box of an app card (`src/view/editor/apps.ts`), which
 *  is the height of the frame host of an app that runs, and the space
 *  above and below the box, in px at the default font size. */
export const APP_BOX_HEIGHT_PX = 400
export const APP_CARD_PADDING_PX = 6

/** The height of a font card (`src/view/editor/fonts.ts`) with its
 *  border, and the space above and below the card, in px at the default
 *  font size. */
export const FONT_CARD_HEIGHT_PX = 64
export const FONT_CARD_PADDING_PX = 6

/** The height of the sample line of a font card: the line box of the font,
 *  in px at the default font size. */
const FONT_SAMPLE_HEIGHT_PX = 36

// The fill of an app card and of a font card.
const CARD_FILL = 'color-mix(in srgb, var(--color-text) 5%, var(--color-bg))'

// The text of a font card with no sample, and the name of the font on the
// paper of its zoom. `--color-muted` on the fill of a card gives only about
// 3:1 in the light theme, and small text needs 4.5:1 (WCAG AA). This mix
// gives about 5.2:1 there, and 6.3:1 in the dark theme.
const FONT_MUTED_TEXT = 'color-mix(in srgb, var(--color-text) 65%, var(--color-bg))'

/** The parts of the height of a media player (`src/view/editor/media.ts`)
 *  that do not come from its clip, for the height that the editor takes
 *  for a player that it has not drawn (`fallbackPlayerHeight`). Each is a
 *  number of a CSS rule; keep the two in agreement
 *  (`tests/e2e/many-assets.e2e.ts` compares the heights):
 *  - the min height of the control bar (`.media-player__bar`,
 *    `src/view/media/MediaPlayer.vue`), in px at the default font size;
 *  - the space above and below the player (`.dez-media` in `dezTheme`),
 *    in px at the default font size;
 *  - the border of the card (`.media-player__card`), in px at each font
 *    size. */
export const MEDIA_BAR_HEIGHT_PX = 34
export const MEDIA_PADDING_PX = 6
export const MEDIA_CARD_BORDER_PX = 1

/** The height of a line of body text, in em of the editor font. */
const TEXT_LINE_HEIGHT = 1.6

const UI_FONT_FAMILY = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
const MONO_FONT_FAMILY = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"

// The dark glass of the image toolbar, in both themes, which the X of the
// image zoom has too.
const IMAGE_TOOLBAR_GLASS = {
  border: '1px solid var(--color-image-toolbar-border, rgba(255, 255, 255, 0.18))',
  background: 'var(--color-image-toolbar, rgba(18, 18, 22, 0.72))',
  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.22), 0 6px 18px rgba(0, 0, 0, 0.24)',
  WebkitBackdropFilter: 'blur(14px) saturate(130%)',
  backdropFilter: 'blur(14px) saturate(130%)',
}

// The drop shadow of the zoomed image and of the paper of a font's
// specimen, in layers: a near shadow, and a wide soft one.
const ZOOM_DROP_SHADOW = '0 2px 6px rgba(0, 0, 0, 0.24), 0 14px 36px rgba(0, 0, 0, 0.34), 0 36px 90px rgba(0, 0, 0, 0.42)'

// The surface of the CM tooltips and of the preview box of a mention chip.
const POPUP_SURFACE = {
  border: '1px solid var(--color-border, #333)',
  backgroundColor: 'var(--color-bg, #1e1e1e)',
  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.2)',
}

export const dezTheme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--color-text)',
    backgroundColor: 'transparent',
    fontSize: EDITOR_FONT_SIZE_VAR,
  },
  '.cm-scroller': {
    fontFamily: MONO_FONT_FAMILY,
    lineHeight: String(TEXT_LINE_HEIGHT),
    padding: `${SCROLLER_PADDING_PX}px ${TEXT_GUTTER}`,
  },
  '.cm-content': {
    width: '100%',
    caretColor: 'var(--color-text)',
    // Room for the pill of the first section, which `::before` draws: a
    // first user section has no line in the doc to put a widget on.
    padding: `${editorSize(46)} 0 0`,
    position: 'relative',
  },
  // A first section that is a compaction section has its pill on its first
  // line, with the margins of every separator pill.
  [`.cm-content[${FIRST_SECTION_ATTRIBUTE}="agent"]`]: {
    paddingTop: '0',
  },
  [`.cm-content[${FIRST_SECTION_ATTRIBUTE}="agent"]::before`]: {
    display: 'none',
  },
  '.cm-content::before': {
    content: '"User"',
    position: 'absolute',
    top: editorSize(12),
    left: '0',
    width: 'max-content',
    padding: editorSize(2, 10),
    borderRadius: '999px',
    border: '1px solid var(--color-border, #333)',
    background: 'var(--color-bg-subtle, rgba(127,127,127,0.08))',
    color: 'var(--color-muted, #888)',
    fontFamily: UI_FONT_FAMILY,
    fontSize: editorSize(11),
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    userSelect: 'none',
    pointerEvents: 'none',
  },
  '.cm-line': { padding: '0' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-text)' },
  // Colors are theme variables (App.vue). The focused rule must be as
  // specific as CM's base-theme rule `&light.cm-focused > .cm-scroller >
  // .cm-selectionLayer .cm-selectionBackground`, or that rule's light
  // lavender wins in both app themes: this theme has no `dark` flag, so CM
  // always styles the editor as light. The inactive color shows while focus
  // is elsewhere, e.g. in the find field after Find Next.
  '.cm-selectionBackground': {
    backgroundColor: 'var(--color-selection-inactive, rgba(100, 149, 237, 0.35))',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--color-selection, #d7d4f0)',
  },
  // An image or a player's card that a selection holds (`data-selected`,
  // assetSelection.ts). The selection layer is behind the text, where the
  // opaque image or card hides it, so a tint goes over the asset, under its
  // hover toolbar (which has a z-index). The tint is translucent, so the
  // asset stays clear (the tint colors in App.vue). Not tinted: the "Image
  // not found" box, which has no fill, so the layer already shows through
  // it, and a card that fills the screen. The focused rules repeat the
  // selectors, so they win by one more class.
  '.dez-image[data-selected]:has(> .dez-image__img)::after, .dez-media[data-selected] .media-player__card:not(:fullscreen)::after': {
    content: '""',
    position: 'absolute',
    inset: '0',
    background: 'var(--color-selection-tint-inactive, rgba(100, 149, 237, 0.35))',
    pointerEvents: 'none',
  },
  // The image's own corners; the card clips its tint to its corners.
  '.dez-image[data-selected]:has(> .dez-image__img)::after': {
    borderRadius: editorSize(6),
  },
  '&.cm-focused .dez-image[data-selected]:has(> .dez-image__img)::after, &.cm-focused .dez-media[data-selected] .media-player__card:not(:fullscreen)::after': {
    background: 'var(--color-selection-tint, rgba(184, 178, 234, 0.5))',
  },
  // An app card or a font card that a selection holds. The corner tools of
  // a poster and the toolbar of a font card are over this tint (their
  // z-index).
  '.dez-app[data-selected] .dez-app__box::after, .dez-font[data-selected] .dez-font__card::after': {
    content: '""',
    position: 'absolute',
    inset: '0',
    borderRadius: 'inherit',
    background: 'var(--color-selection-tint-inactive, rgba(100, 149, 237, 0.35))',
    pointerEvents: 'none',
  },
  '&.cm-focused .dez-app[data-selected] .dez-app__box::after, &.cm-focused .dez-font[data-selected] .dez-font__card::after': {
    background: 'var(--color-selection-tint, rgba(184, 178, 234, 0.5))',
  },
  // While its app runs, the frame host (`.dez-app-frame`, z-index 5)
  // covers the box, so the tint goes over the host. Nothing between the
  // box and the scroller makes a stacking context, so the two z-indexes
  // compare in the scroller's. The expanded host has the same z-index and
  // comes later in the scroller, so it covers the tint: an app over the
  // conversation is not tinted. A poster keeps a lower tint, as its
  // tools must stay under the expanded host of another app.
  '.dez-app[data-selected] .dez-app__box[data-app-frame-place]::after': {
    zIndex: '6',
  },
  // The flash of an asset that a mention chip names (`flashDrawnAsset`,
  // drawnAssets.ts): a ring in the mention color. It is an inset shadow on
  // the box of the selection tint above; the two rules set other
  // properties of that box, so both show. Not an outline: WebKit draws it
  // under the positioned parts of a player. Not a ring outside the box:
  // the scroll box of the kept assets list cuts it. The ring is still
  // here; it fades in and out in the reduced-motion block below.
  '.dez-image[data-flash]::after, .dez-media[data-flash] .media-player__card:not(:fullscreen)::after, .dez-font[data-flash] .dez-font__card::after': {
    content: '""',
    position: 'absolute',
    inset: '0',
    boxShadow: `inset 0 0 0 ${editorSize(3)} var(--color-mention-ring, rgb(212, 154, 17))`,
    pointerEvents: 'none',
  },
  '.dez-image[data-flash]::after': {
    borderRadius: editorSize(6),
  },
  // The card of a player clips its children to its corners, which would
  // cut the ring; a font card has the same corners.
  '.dez-media[data-flash] .media-player__card:not(:fullscreen)::after, .dez-font[data-flash] .dez-font__card::after': {
    borderRadius: 'inherit',
  },
  '.cm-gutters': { display: 'none' },
  '.dez-role-separator': {
    display: 'inline-flex',
    alignItems: 'center',
    width: '100%',
    margin: `${editorSize(12)} 0`,
    padding: '0',
    userSelect: 'none',
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(11),
    fontFamily: UI_FONT_FAMILY,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
  },
  '.dez-role-separator__label': {
    padding: editorSize(2, 10),
    borderRadius: '999px',
    border: '1px solid var(--color-border, #333)',
    background: 'var(--color-bg-subtle, rgba(127,127,127,0.08))',
    cursor: 'default',
  },
  // Only a pill with a thinking triangle does something on a click
  // (`roleSeparatorMouseHandler`): the whole pill opens or closes the panel.
  '.dez-role-separator__label:has(> .dez-role-separator__disclosure)': {
    cursor: 'pointer',
  },
  // The agent pill is in the green of the Dez logo (`--color-brand`,
  // App.vue); the User pill stays muted.
  '.dez-role-separator[data-role="agent"] .dez-role-separator__label': {
    color: 'var(--color-brand, #397613)',
    borderColor: 'var(--color-brand, #397613)',
  },
  // Agent pill with a model (`addModelToPill` in modelChip.ts): one pill
  // holds the role word, a thin divider, the model name, and the provider
  // name, in the agent green for every model. The model part has a smaller
  // line height than the role word, so the pill keeps the height and
  // baseline of the other role pills, and a separator does not move when a
  // stream stamps a model on it. The separator row is uppercase and
  // letter-spaced; model names keep their case. Only the model name shrinks
  // (with an ellipsis) and the provider name has a cap, so a long model id
  // never wraps the separator row. `nowrap` keeps the role word whole: the
  // editor's line wrapping (`overflow-wrap: anywhere`) would let the pill
  // break it into letters when it shrinks.
  '.dez-role-separator__label[data-model-key]': {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'baseline',
    minWidth: '0',
    whiteSpace: 'nowrap',
  },
  '.dez-role-separator__model': {
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: editorSize(6),
    minWidth: '0',
    marginLeft: editorSize(8),
    color: 'var(--color-text)',
    fontSize: editorSize(12),
    lineHeight: '1.25',
    letterSpacing: 'normal',
    textTransform: 'none',
  },
  // The thin divider before the model part and before the reply time.
  '.dez-role-separator__model::before, .dez-role-separator__duration::before': {
    content: '""',
    alignSelf: 'center',
    flex: 'none',
    width: '1px',
    height: editorSize(11),
    marginRight: editorSize(2),
    background: 'var(--color-brand, #397613)',
    opacity: '0.45',
  },
  '.dez-role-separator__switch': {
    alignSelf: 'center',
    flex: 'none',
    width: editorSize(12),
    height: editorSize(12),
    color: 'var(--color-brand, #397613)',
  },
  '.dez-role-separator__model-name': {
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: '600',
  },
  '.dez-role-separator__model-provider': {
    flex: 'none',
    maxWidth: '14em',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: editorSize(11),
    opacity: '0.55',
  },
  '.dez-role-separator__model-provider::before': {
    content: '"·"',
    marginRight: editorSize(6),
  },
  // Reply time (`renderPillTime` in pillDuration.ts) at the end of an agent
  // pill: after the model part, or after the role word in a pill with no
  // model. While the reply runs, it counts in place (`--live`,
  // liveTimes.ts). Muted, smaller than the model name, and set off by the
  // same divider, so it reads as secondary. Tabular numerals keep times of
  // the same form the same width. It keeps its own case and spacing in the
  // uppercase row ("4.2s", not "4.2S"). A line height of 1 keeps it inside
  // the role word's line box, so the pill is as tall as one with no time.
  // `flex: none` makes a long model name shrink first.
  '.dez-role-separator__duration': {
    display: 'inline-flex',
    alignItems: 'baseline',
    flex: 'none',
    gap: editorSize(6),
    marginLeft: editorSize(8),
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(11),
    lineHeight: '1',
    letterSpacing: 'normal',
    textTransform: 'none',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  // Left slot of an agent pill (`thinkingPill.ts`): a spinner while the
  // section streams and has no thinking yet, then a disclosure triangle
  // that opens the thinking panel. Both fit in the line box of the role
  // word, so the pill keeps its height. The triangle has padding with a
  // negative margin: a larger target that does not grow the pill. Under
  // reduced motion the spinner does not turn (see the media query below).
  // A running tool call chip (`toolCalls.ts`) has the same spinner.
  '.dez-role-separator__spinner, .dez-tool-call__spinner': {
    display: 'inline-block',
    flex: 'none',
    alignSelf: 'center',
    verticalAlign: 'middle',
    boxSizing: 'border-box',
    width: editorSize(9),
    height: editorSize(9),
    marginRight: editorSize(6),
    border: '1.5px solid currentColor',
    borderRightColor: 'transparent',
    borderRadius: '50%',
  },
  '.dez-role-separator__disclosure': {
    display: 'inline-block',
    flex: 'none',
    alignSelf: 'center',
    verticalAlign: 'middle',
    padding: editorSize(2, 4),
    margin: editorSize(-2, 2, -2, -4),
    fontSize: editorSize(9),
    lineHeight: '1',
    letterSpacing: 'normal',
  },
  '.dez-role-separator__disclosure[aria-expanded="true"]': {
    transform: 'rotate(90deg)',
  },
  // The thinking panel (`renderPillThinking` in thinkingPill.ts) takes its
  // own row below the pill. Its read-only textarea is as tall as its text,
  // so the panel scrolls past its max height, not the textarea. Where the
  // engine has `field-sizing`, the textarea sizes itself (the `@supports`
  // block below). Elsewhere (WKWebView before Safari 26.2), a hidden mirror
  // of the text and the textarea share one grid cell, so the cell, and with
  // it the textarea, is as tall as the text; both need the same font,
  // padding and wrapping rules for that. The encrypted pill, when there is
  // one, comes after the text. The separator row is uppercase,
  // letter-spaced and not selectable; the panel resets all three. The
  // fields of a tool call panel (`.dez-tool-call__result` and
  // `.dez-tool-call__parameter-value`, further down) share the field rules.
  '.dez-role-separator[data-thinking-open]': {
    flexWrap: 'wrap',
  },
  '.dez-role-separator__thinking': {
    flex: '1 0 100%',
    minWidth: '0',
    maxHeight: '20em',
    marginTop: editorSize(6),
    overflowY: 'auto',
    overflowAnchor: 'none',
    boxSizing: 'border-box',
    border: '1px solid var(--color-border, #333)',
    borderRadius: editorSize(8),
    background: 'var(--color-bg-subtle, rgba(127,127,127,0.08))',
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(13),
    lineHeight: '1.5',
    letterSpacing: 'normal',
    textTransform: 'none',
    cursor: 'auto',
    userSelect: 'text',
  },
  '.dez-role-separator__thinking:focus-within': {
    borderColor: 'var(--color-link, #4a9eff)',
  },
  // The panels and the boxes of the fields are a grid for the mirror path.
  // This rule must come before the `@supports` block below, which makes
  // them blocks: a later rule of the same weight would put the grid back,
  // and the result would get the wrong `field-sizing` height and could not
  // scroll.
  '.dez-role-separator__thinking, .dez-tool-call__result, .dez-tool-call__parameter-value': {
    display: 'grid',
  },
  // CM's `hideNativeSelection` paints the native selection of a focused
  // field in the editor with the OS `Highlight` color, `!important`. In
  // WebKitGTK that is a strong blue, and the muted panel text on it is
  // unreadable, so the panel uses the editor's selection color instead. One
  // more class than CM's `.cm-content :focus::selection` makes this win.
  '.cm-content .dez-role-separator__thinking-text:focus::selection, .cm-content .dez-tool-call__result-text:focus::selection': {
    backgroundColor: 'var(--color-selection, #d7d4f0) !important',
  },
  '.dez-role-separator__thinking-mirror, .dez-role-separator__thinking-text, .dez-tool-call__result-mirror, .dez-tool-call__result-text': {
    gridArea: '1 / 1',
    boxSizing: 'border-box',
    minWidth: '0',
    margin: '0',
    padding: editorSize(8, 12),
    border: 'none',
    font: 'inherit',
    letterSpacing: 'inherit',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    wordBreak: 'normal',
  },
  '.dez-role-separator__thinking-mirror, .dez-tool-call__result-mirror': {
    visibility: 'hidden',
  },
  // A text that ends in a newline shows an empty last line in the textarea,
  // but in the mirror only when something follows the newline.
  '.dez-role-separator__thinking-mirror::after, .dez-tool-call__result-mirror::after': {
    content: '" "',
  },
  '.dez-role-separator__thinking-text, .dez-tool-call__result-text': {
    width: '100%',
    height: '100%',
    minHeight: '0',
    resize: 'none',
    overflow: 'hidden',
    outline: 'none',
    background: 'transparent',
    color: 'inherit',
    cursor: 'text',
  },
  // The encrypted pill stands in for the encrypted lines that the panel
  // leaves out. Small and muted with a rounded border, like the secondary
  // parts of the role pill, and left-aligned with the text. A block with
  // `fit-content` width keeps that shape in a grid or a block panel.
  // WebKitGTK 2.54 reads only the prefixed `user-select`.
  '.dez-role-separator__thinking-encrypted': {
    display: 'block',
    gridRow: '2',
    width: 'fit-content',
    margin: editorSize(0, 12, 8),
    padding: editorSize(1, 8),
    border: '1px solid var(--color-border, #333)',
    borderRadius: '999px',
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(11),
    lineHeight: '1.5',
    cursor: 'default',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  // One text layout where the engine has `field-sizing`: the textarea grows
  // to fit its text and the mirror gets no layout, so a panel open lays out
  // the text once, not twice. The mirror's layout was the slower one, as
  // WebKit wraps a long run with no break points slowly. The panel must be
  // a block: in a grid, `field-sizing` gave the textarea a wrong height
  // (WebKitGTK 2.54). `setPanelText` keeps the mirror's text as the record
  // of the shown text on both paths.
  '@supports (field-sizing: content)': {
    '.dez-role-separator__thinking, .dez-tool-call__result, .dez-tool-call__parameter-value': {
      display: 'block',
    },
    '.dez-role-separator__thinking-mirror, .dez-tool-call__result-mirror': {
      display: 'none',
    },
    '.dez-role-separator__thinking-text, .dez-tool-call__result-text': {
      display: 'block',
      height: 'auto',
      fieldSizing: 'content',
    },
  },
  // Rules that move things on screen are only in this block, so they apply
  // only when the user has not asked for reduced motion. The base rules of
  // the same elements keep what does not move (fades, colors). The theme is
  // one object, which can hold this key only once, so the block also holds
  // the motion of elements styled further down.
  '@media (prefers-reduced-motion: no-preference)': {
    // "Generating" state of the pill whose response is streaming
    // (`data-streaming`): a soft ring around the pill breathes in and out,
    // and a highlight sweeps across the model name, both in the bright
    // agent green (`--color-brand-bright`: in the light theme, the darker
    // text green gives a dull ring and a sweep that hardly shows on black
    // text). The ring is a pseudo-element that animates only its opacity.
    // The name shimmer is a gradient clipped to the text: twice the name's
    // width, so each loop is one sweep plus a pause. Streamed text tokens
    // keep the widget (`eq`), and `pillThinkingUpdater` changes the thinking
    // parts in place, so the animations run without restarts until the
    // stream ends. The left-slot spinner turns here too, and so do the
    // spinner and the name shimmer of the chip of a call that runs; the
    // chip of a call that waits for its turn in its group (`data-phase`,
    // toolCalls.ts) stays still. The chip of a call whose job runs in the
    // background has a spinner that turns, but no shimmer: the reply does
    // not work on it now. The chip shares the green shimmer: during a tool
    // round it runs a few lines under the streaming pill, and one reply
    // that works shows one color.
    '.dez-role-separator__spinner, .dez-tool-call__chip:not([data-phase]) > .dez-tool-call__spinner': {
      animation: 'dez-role-pill-spin 0.9s linear infinite',
    },
    '.dez-role-separator__label[data-streaming]::after': {
      content: '""',
      position: 'absolute',
      top: '-1px',
      right: '-1px',
      bottom: '-1px',
      left: '-1px',
      borderRadius: 'inherit',
      boxShadow: '0 0 0 3px var(--color-brand-bright, #68b030)',
      opacity: '0',
      pointerEvents: 'none',
      animation: 'dez-role-pill-glow 1.8s ease-in-out infinite',
    },
    '.dez-role-separator__label[data-streaming] .dez-role-separator__model-name, .dez-tool-call[data-state="running"] .dez-tool-call__chip:not([data-phase]) .dez-tool-call__name': {
      color: 'transparent',
      backgroundImage:
        'linear-gradient(90deg, var(--color-text) 40%, var(--color-brand-bright, #68b030) 50%, var(--color-text) 60%)',
      backgroundSize: '200% 100%',
      WebkitBackgroundClip: 'text',
      backgroundClip: 'text',
      animation: 'dez-role-pill-shimmer 2.4s linear infinite',
    },
    // The pills of the image toolbar (`.dez-image__overlay` below) drop
    // into place from their top-right corners as they fade in, and the id,
    // the magnifier, and the trash get a little smaller while pressed (the
    // id less: it is wider). A font card has the same toolbar.
    '.dez-image__overlay': {
      transform: `translateY(${editorSize(-4)}) scale(0.97)`,
      transformOrigin: 'top right',
    },
    '.dez-image:hover .dez-image__overlay, .dez-font__card:hover .dez-image__overlay': {
      transform: 'none',
    },
    '.dez-image__zoom:active, .dez-image__trash:active': {
      transform: 'scale(0.92)',
    },
    '.dez-image__id:active': {
      transform: 'scale(0.96)',
    },
    '.dez-image[data-flash]::after, .dez-media[data-flash] .media-player__card:not(:fullscreen)::after, .dez-font[data-flash] .dez-font__card::after': {
      animation: `dez-asset-flash ${ASSET_FLASH_MS}ms ease-in-out forwards`,
    },
    // The bar of a font card that waits for its sample: a light sweeps
    // across it, as across the name of a pill that streams.
    '.dez-font__card[data-state="pending"] .dez-font__sample::before': {
      backgroundImage: 'linear-gradient(90deg, transparent 25%, color-mix(in srgb, var(--color-text) 10%, transparent) 50%, transparent 75%)',
      backgroundSize: '200% 100%',
      animation: 'dez-role-pill-shimmer 1.6s linear infinite',
    },
  },
  '@keyframes dez-role-pill-glow': {
    '0%, 100%': { opacity: '0' },
    '50%': { opacity: '0.3' },
  },
  '@keyframes dez-role-pill-shimmer': {
    '0%': { backgroundPosition: '200% 0' },
    '100%': { backgroundPosition: '0 0' },
  },
  '@keyframes dez-role-pill-spin': {
    to: { transform: 'rotate(360deg)' },
  },
  // Grows in from the edge, holds, then fades out; `forwards` keeps it
  // gone until the timer of `flashDrawnAsset` takes the attribute away.
  '@keyframes dez-asset-flash': {
    '0%': { boxShadow: 'inset 0 0 0 0 transparent' },
    '25%, 60%': { boxShadow: `inset 0 0 0 ${editorSize(4)} var(--color-mention-ring, rgb(212, 154, 17))` },
    '100%': { boxShadow: `inset 0 0 0 ${editorSize(4)} transparent` },
  },
  // The prompt pill is in the green of the Dez logo (`--color-brand`,
  // App.vue), as are the agent pill and the links. Its border and fill
  // stay neutral, so that it does not read as a role pill in the user's
  // text.
  '.dez-prompt-pill': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(4),
    padding: editorSize(1, 8),
    margin: `0 ${editorSize(1)}`,
    borderRadius: '999px',
    border: '1px solid var(--color-border, #333)',
    background: 'var(--color-bg-subtle, rgba(127,127,127,0.08))',
    color: 'var(--color-brand, #397613)',
    cursor: 'pointer',
    userSelect: 'none',
    fontFamily: UI_FONT_FAMILY,
    fontSize: editorSize(12),
    lineHeight: '1.4',
    verticalAlign: 'baseline',
    transition: 'background-color 0.12s ease',
  },
  '.dez-prompt-pill__caret': {
    fontSize: editorSize(9),
    opacity: '0.8',
  },
  // An open pill shows only its caret, then its body as editable text. The
  // body has no fill: it is text of the doc, on the doc's own background.
  // The box of the caret has no fill at rest either.
  '.dez-prompt-pill[data-expanded="1"]': {
    padding: `0 ${editorSize(2)}`,
    margin: '0',
    border: 'none',
    background: 'transparent',
    borderRadius: editorSize(3),
  },
  '.dez-prompt-pill[data-expanded="1"] .dez-prompt-pill__name': {
    display: 'none',
  },
  '.dez-prompt-body': {
    color: 'var(--color-text)',
  },
  // The hover of a pill, open or closed, as the tool chips darken theirs:
  // a translucent tint of the logo green. A gray as strong as the chip's
  // would drop the light pill text under 4.5:1; this tint keeps it above.
  // After the open rule, which it must override.
  '.dez-prompt-pill:hover': {
    background: 'color-mix(in srgb, var(--color-brand-bright, #68b030) 14%, transparent)',
  },
  '.dez-prompt-pill:hover .dez-prompt-pill__caret': {
    opacity: '1',
  },
  // Images (src/view/editor/images.ts). The widget's root is an inline-block
  // as big as its image, so that the overlay can sit over the image. Its
  // `max-width` keeps it inside the line, and as a shrink-to-fit box it is
  // as wide as the image's own width (limited by the max height through the
  // aspect ratio), so the image's `100%` is never wider than the line: a
  // wide image still shrinks to the line, and a tall one keeps its ratio
  // (checked in WebKitGTK 2.54). It is bottom-aligned, and the image in it
  // is a block, so the line is exactly as tall as the image.
  '.dez-image': {
    display: 'inline-block',
    position: 'relative',
    maxWidth: '100%',
    verticalAlign: 'bottom',
  },
  // Once the natural size of an image is known, the widget sets it as
  // `--dez-image-width` / `--dez-image-height`, and the box gets its size
  // from it even before the image loads (a widget drawn again): as wide as
  // the image, the line, or the width that gives the max height, whichever
  // is smallest, at the image's aspect ratio. Before that, the variables are
  // unset, so `width` and `aspect-ratio` are invalid and fall back to
  // `auto`, and the max sizes fit the image.
  '.dez-image__img': {
    display: 'block',
    maxWidth: '100%',
    maxHeight: editorSize(IMAGE_MAX_HEIGHT_PX),
    width: `min(calc(var(--dez-image-width) * 1px), 100%, calc(${editorSize(IMAGE_MAX_HEIGHT_PX)} * var(--dez-image-width) / var(--dez-image-height)))`,
    height: 'auto',
    aspectRatio: 'var(--dez-image-width) / var(--dez-image-height)',
    borderRadius: editorSize(6),
  },
  // The drawn image whose image the zoom shows (`data-zoomed`, imageZoom.ts)
  // keeps its room in the text, empty, so the zoomed image looks as if it
  // came out of it.
  '.dez-image__img[data-zoomed]': {
    opacity: '0',
  },
  '.dez-image-missing': {
    display: 'inline-block',
    padding: editorSize(1, 8),
    borderRadius: editorSize(6),
    border: '1px dashed var(--color-border, #333)',
    color: 'var(--color-muted, #888)',
    fontFamily: UI_FONT_FAMILY,
    fontSize: editorSize(12),
    lineHeight: '1.4',
    userSelect: 'none',
  },
  // The toolbar of an image (`createImage`, images.ts): two small floating
  // pills, the info (the id badge, the facts of the image, the model label)
  // and the actions (the magnifier and the trash), shown only while the
  // pointer is over the image, and never a part of the layout, so a hover
  // changes no size. Their glass surface is dark in both themes, with white
  // text, a hairline border, and a shadow, so it reads on light, dark, and
  // busy images.
  //
  // Over an image, the pills sit in a row along the image's top edge, inset
  // as far from the top as from the sides, and draw over the lines below.
  // The actions are at the right end, so the magnifier is at the image's
  // top-right on any image that is wider than the actions, and the facts
  // never move it. The info is in a slot to their left. When the two do not
  // fit side by side, the row wraps in reverse: the actions stay on top,
  // and the info goes on a line under them.
  //
  // A pill wider than its room (on a small image) starts at the left inset
  // and hangs out on the right: its auto margin becomes 0 (WebKitGTK 2.42
  // has no `safe` alignment keyword). Images are mostly at the start of
  // their line, where a pill that hung out on the left would go out of the
  // editor. Anything that hangs out of the scroller on the right (a small
  // image at a line's end in a narrow window) adds a horizontal scrollbar,
  // even while it is hidden.
  '.dez-image__overlay-row': {
    position: 'absolute',
    top: editorSize(8),
    left: editorSize(8),
    right: editorSize(8),
    zIndex: '2',
    display: 'flex',
    flexWrap: 'wrap-reverse',
    alignItems: 'center',
    gap: editorSize(4),
    pointerEvents: 'none',
  },
  // The slot takes the room of its line that the actions leave, and never
  // more than the row: the pill in it hangs out, not the slot.
  '.dez-image__info-slot': {
    display: 'flex',
    flex: '1 1 auto',
    minWidth: '0',
  },
  '.dez-image__overlay': {
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: editorSize(3),
    padding: editorSize(3),
    borderRadius: editorSize(9),
    ...IMAGE_TOOLBAR_GLASS,
    color: '#fff',
    fontFamily: UI_FONT_FAMILY,
    fontSize: editorSize(12.5),
    lineHeight: '1',
    whiteSpace: 'nowrap',
    userSelect: 'none',
    // Hidden, a pill takes no pointer (`visibility`): over a small image it
    // covers a part of the line below, whose text keeps its clicks and its
    // menu. The pointer can go from the image on to the part that hangs out
    // (below the image, on a small one), as the pill hides only at the end
    // of its fade: a pointer that crosses a gap on the way, or cuts across
    // a corner, comes onto the pill while it can still be seen, and the
    // image is under the pointer again.
    pointerEvents: 'auto',
    visibility: 'hidden',
    cursor: 'default',
    opacity: '0',
    // The entrance: a fade, and a slide in the
    // `prefers-reduced-motion: no-preference` block above. That block comes
    // first in the stylesheet, so a `transition` there would lose to this
    // one. This one names `transform` too, which moves nothing when no
    // transform is set.
    transition: 'opacity 0.14s ease, transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1), visibility 0s linear 0.14s',
  },
  '.dez-image__overlay-row .dez-image__overlay': {
    marginLeft: 'auto',
  },
  // An image with no id and no model label has no info when its file is
  // not found. A shipped font card has no trash, and its magnifier comes
  // only with a ready sample, so it has no actions while its sample is
  // pending, or when the sample fails.
  '.dez-image__info:empty, .dez-image__actions:empty': {
    display: 'none',
  },
  '.dez-image:hover .dez-image__overlay, .dez-font__card:hover .dez-image__overlay': {
    opacity: '1',
    visibility: 'visible',
    transitionDelay: '0s',
  },
  // The info pill of a small image hangs over the line below, where the
  // toolbar of a player is at the same z and later in the doc, so it would
  // take the pointer from the pill. The toolbar of the image (or the font
  // card) under the pointer is on top.
  '.dez-image:hover .dez-image__overlay-row, .dez-font__card:hover .dez-image__overlay-row': {
    zIndex: '3',
  },
  // In the "Image not found" box, the pills follow the text and keep their
  // room while hidden. They are taller than the box's line; their negative
  // margins keep them from making the box taller, so they overlap the
  // box's top and bottom edges.
  '.dez-image-missing > .dez-image__overlay': {
    margin: editorSize(-9, 0, -9, 8),
    verticalAlign: 'middle',
  },
  '.dez-image-missing > .dez-image__info:not(:empty) + .dez-image__actions': {
    marginLeft: editorSize(4),
  },
  // The id reads as a label of the image: an image icon, then the id. It
  // is a button that copies `@<id>` (`idBadge`, assetOverlay.ts). At rest
  // it is a label with no fill; on hover it is a light raised face, with a
  // bevel (a light edge at the top, a dark one at the bottom); pressed, the
  // face sinks in (the bevel turns over). The bevel is an inset shadow, not
  // a border, so no state changes the size. Its corners are those of the
  // magnifier and the trash. The player's badge (`.media-player__id`,
  // MediaPlayer.vue) has the same look: change both.
  '.dez-image__id': {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(5),
    boxSizing: 'border-box',
    height: editorSize(24),
    margin: '0',
    padding: editorSize(0, 8, 0, 7),
    border: 'none',
    borderRadius: editorSize(6),
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    // After `font`, which sets the weight back.
    fontWeight: '600',
    letterSpacing: '0.02em',
    cursor: 'pointer',
    transition: 'background-color 0.12s ease, box-shadow 0.12s ease, transform 0.08s ease',
  },
  '.dez-image__id svg': {
    display: 'block',
    width: editorSize(14),
    height: editorSize(14),
    opacity: '0.72',
    transition: 'opacity 0.12s ease',
  },
  '.dez-image__id:hover': {
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    backgroundImage: 'linear-gradient(rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0))',
    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.2), inset 0 -1px 0 rgba(0, 0, 0, 0.25)',
  },
  '.dez-image__id:hover svg': {
    opacity: '1',
  },
  '.dez-image__id:active': {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    backgroundImage: 'none',
    boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.35), inset 0 -1px 0 rgba(255, 255, 255, 0.08)',
  },
  // The facts (pixels, format, file size) are less strong than the id, with
  // digits of one width.
  '.dez-image__facts': {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    height: editorSize(24),
    padding: editorSize(0, 8),
    color: 'rgba(255, 255, 255, 0.78)',
    fontWeight: '500',
    fontVariantNumeric: 'tabular-nums',
  },
  // The model that made the image (assetModelLabel.ts): a sparkle, then the
  // model name, as quiet as the facts. A long name ends in an ellipsis. The
  // label of an image of a job of an earlier reply (earlierReplyLabel.ts)
  // has the same look.
  '.dez-image__model, .dez-image__earlier': {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(5),
    boxSizing: 'border-box',
    maxWidth: editorSize(160),
    height: editorSize(24),
    padding: editorSize(0, 8, 0, 7),
    color: 'rgba(255, 255, 255, 0.78)',
    fontWeight: '500',
  },
  '.dez-image__model svg, .dez-image__earlier svg': {
    display: 'block',
    flex: 'none',
    width: editorSize(14),
    height: editorSize(14),
    opacity: '0.72',
  },
  // The line height keeps `overflow` from cutting the letters that go
  // below the line.
  '.dez-image__model-name, .dez-image__earlier-name, .dez-image__name-text': {
    minWidth: '0',
    overflow: 'hidden',
    lineHeight: '1.4',
    textOverflow: 'ellipsis',
  },
  // The name of a font (fonts.ts), in the white of the id, which the facts
  // are not. A long name ends in an ellipsis.
  '.dez-image__name': {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    maxWidth: editorSize(200),
    height: editorSize(24),
    padding: editorSize(0, 8),
    fontWeight: '500',
  },
  // The divider in the middle of the gap after each item of the info but
  // its last. The fill of the id under the pointer takes the place of its
  // divider, which would stand right at its edge.
  '.dez-image__info > :not(:last-child)::after': {
    content: '""',
    position: 'absolute',
    top: '25%',
    bottom: '25%',
    right: `calc(${editorSize(-1.5)} - 0.5px)`,
    width: '1px',
    background: 'var(--color-image-toolbar-border, rgba(255, 255, 255, 0.18))',
    transition: 'opacity 0.12s ease',
  },
  '.dez-image__info > .dez-image__id:is(:hover, :active)::after': {
    opacity: '0',
  },
  // The buttons: the magnifier and the trash, with no divider between
  // them. Their corners follow the pill's: its radius minus its padding.
  '.dez-image__zoom, .dez-image__trash': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    width: editorSize(24),
    height: editorSize(24),
    margin: '0',
    padding: '0',
    border: 'none',
    borderRadius: editorSize(6),
    background: 'transparent',
    color: 'rgba(255, 255, 255, 0.92)',
    font: 'inherit',
    cursor: 'pointer',
    transition: 'background-color 0.12s ease, color 0.12s ease, transform 0.08s ease',
  },
  '.dez-image__zoom svg, .dez-image__trash svg': {
    display: 'block',
    width: editorSize(15),
    height: editorSize(15),
  },
  // The magnifier changes nothing, so its hover is a neutral light fill;
  // the trash's is the color of a delete.
  '.dez-image__zoom:hover': {
    background: 'rgba(255, 255, 255, 0.16)',
    color: '#fff',
  },
  '.dez-image__trash:hover': {
    background: 'var(--color-error-fill, #c4302b)',
    color: '#fff',
  },
  // Pressed: the fill a little darker (and the button a little smaller, in
  // the `prefers-reduced-motion: no-preference` block above).
  '.dez-image__zoom:active, .dez-image__trash:active': {
    boxShadow: 'inset 0 0 0 999px rgba(0, 0, 0, 0.16)',
  },
  // The image zoom (src/view/editor/imageZoom.ts): a layer with a fixed
  // place on the conversation view, in the editor's root. Its z-index puts
  // it over the editor and its frame hosts (those compare in the
  // scroller's stacking context, which is under it) and under the model
  // pickers of the bottom bar (z-index 50), which open upward over the
  // editor. Its sizes are in px, not in the editor's font size: it is no
  // part of the text. Its animations are the module's (Web Animations),
  // which check `prefers-reduced-motion` themselves. The layer takes the
  // keyboard at the open and draws no ring for it.
  '.dez-image-zoom': {
    position: 'fixed',
    zIndex: '40',
    overflow: 'hidden',
    outline: 'none',
    fontFamily: UI_FONT_FAMILY,
    WebkitUserSelect: 'none',
    userSelect: 'none',
  },
  // A closed zoom takes no pointer while it animates out.
  '.dez-image-zoom[data-closing]': {
    pointerEvents: 'none',
  },
  // A dark scrim in both themes, so the image stands out, with the
  // conversation blurred under it. A click on it closes the zoom.
  '.dez-image-zoom__backdrop': {
    position: 'absolute',
    inset: '0',
    background: 'rgba(12, 12, 16, 0.62)',
    WebkitBackdropFilter: 'blur(10px) saturate(120%)',
    backdropFilter: 'blur(10px) saturate(120%)',
    cursor: 'zoom-out',
  },
  // The module gives the place and the size of the zoomed image, or of the
  // paper of a font's specimen. The page color behind the image shows a
  // transparent image as it is in the text. The shadow is deep: a hairline
  // edge, then `ZOOM_DROP_SHADOW`. The FLIP of the module scales them from
  // their top-left corner.
  '.dez-image-zoom__img, .dez-image-zoom__paper': {
    position: 'absolute',
    boxSizing: 'border-box',
    borderRadius: '8px',
    background: 'var(--color-bg)',
    boxShadow: `0 0 0 1px rgba(255, 255, 255, 0.08), ${ZOOM_DROP_SHADOW}`,
    transformOrigin: '0 0',
    cursor: 'default',
  },
  '.dez-image-zoom__img': {
    display: 'block',
    objectFit: 'contain',
  },
  // The paper: the name of the font as a small heading, and the specimen
  // under it in the room that the padding and the name leave. The numbers
  // are the module's, which sizes the paper by them (`PAPER_CHROME`). The
  // paper has the color of the page, so in the dark theme its edge is the
  // border color: the faint edge of an image would leave it lost on the
  // dark backdrop.
  '.dez-image-zoom__paper': {
    display: 'flex',
    flexDirection: 'column',
    padding: `${ZOOM_PAPER_PADDING_PX}px`,
    color: 'var(--color-text)',
    boxShadow: `0 0 0 1px var(--color-border, #3a3a3a), ${ZOOM_DROP_SHADOW}`,
  },
  '.dez-image-zoom__font-name': {
    flex: 'none',
    height: `${ZOOM_FONT_NAME_LINE_PX}px`,
    marginBottom: `${ZOOM_FONT_NAME_GAP_PX}px`,
    overflow: 'hidden',
    color: FONT_MUTED_TEXT,
    fontSize: '13px',
    fontWeight: '600',
    lineHeight: `${ZOOM_FONT_NAME_LINE_PX}px`,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // The specimen is a picture of the glyphs of the font, black on nothing,
  // as the sample of a card is (`.dez-font__glyphs`): the mask of a box in
  // the color of the text, so it follows the theme. The module gives the
  // box the aspect ratio of the picture; `contain` keeps the glyphs whole
  // when a rounded px makes the two differ.
  '.dez-image-zoom__specimen': {
    flex: '1 1 auto',
    minHeight: '0',
    backgroundColor: 'var(--color-text)',
    WebkitMaskImage: 'var(--dez-font-specimen)',
    maskImage: 'var(--dez-font-specimen)',
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskPosition: 'left top',
    maskPosition: 'left top',
    WebkitMaskSize: 'contain',
    maskSize: 'contain',
  },
  // The X: a round button of the dark glass of the image toolbar, in the
  // top-right corner, in the room that the module keeps clear of the image
  // (`ZOOM_MARGIN_PX`).
  '.dez-image-zoom__close': {
    position: 'absolute',
    top: '12px',
    right: '12px',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    width: '32px',
    height: '32px',
    margin: '0',
    padding: '0',
    ...IMAGE_TOOLBAR_GLASS,
    borderRadius: '50%',
    color: 'rgba(255, 255, 255, 0.92)',
    cursor: 'pointer',
    outline: 'none',
    transition: 'background-color 0.12s ease, color 0.12s ease, box-shadow 0.12s ease',
  },
  '.dez-image-zoom__close svg': {
    display: 'block',
    width: '14px',
    height: '14px',
  },
  '.dez-image-zoom__close:hover': {
    background: 'rgba(64, 64, 72, 0.86)',
    color: '#fff',
  },
  '.dez-image-zoom__close:active': {
    boxShadow: 'inset 0 0 0 999px rgba(0, 0, 0, 0.16)',
  },
  // The keyboard's ring (Tab keeps the keyboard on the X).
  '.dez-image-zoom__close:focus-visible': {
    boxShadow: '0 0 0 2px var(--color-link, #4a9eff), 0 6px 18px rgba(0, 0, 0, 0.24)',
  },
  // The preview box of a mention chip (src/view/editor/assetPreview.ts): a
  // fixed layer in the editor's root, as the image zoom is, with the image
  // or the player of the asset that the chip names. Its z-index puts it
  // over the editor and its frame hosts, and under the image zoom (40),
  // which can show the image of the box, the find dropdown and the model
  // pickers (50), and the CM tooltips (500): the tooltips of the toolbar of
  // its image draw over it. Its surface is that of the CM tooltips
  // (`POPUP_SURFACE`). It shows only once it has its place (`data-shown`);
  // the module animates its entrance.
  //
  // An image and a player get their width from the line, as a percent,
  // which a box as wide as its content cannot give. So the module gives the
  // box the max sizes of its asset, from the room next to the chip
  // (`--dez-preview-max-width`, `--dez-preview-max-height`), and the rules
  // below size the asset by them alone.
  '.dez-asset-preview': {
    position: 'fixed',
    zIndex: '30',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    boxSizing: 'border-box',
    width: 'max-content',
    padding: editorSize(6),
    ...POPUP_SURFACE,
    borderRadius: editorSize(12),
    visibility: 'hidden',
  },
  '.dez-asset-preview[data-shown]': {
    visibility: 'visible',
  },
  '.dez-asset-preview .dez-image': {
    maxWidth: 'none',
  },
  // An image at its own size, up to the max sizes. A small image is made
  // larger, to a long side of 200 px: at its own size, a tiny image shows
  // nothing. Before its size is known, the width is invalid (`auto`), and
  // the max sizes fit the image.
  '.dez-asset-preview .dez-image__img': {
    maxWidth: 'var(--dez-preview-max-width)',
    maxHeight: 'var(--dez-preview-max-height)',
    width: `min(var(--dez-preview-max-width), calc(var(--dez-preview-max-height) * var(--dez-image-width) / var(--dez-image-height)), max(calc(var(--dez-image-width) * 1px), min(${editorSize(200)}, calc(${editorSize(200)} * var(--dez-image-width) / var(--dez-image-height)))))`,
  },
  // A video is as large as at its place, by the max sizes of the box; an
  // audio card keeps its width, up to the max width.
  '.dez-asset-preview .dez-media': {
    '--dez-media-max-height': 'var(--dez-preview-max-height)',
    width: 'auto',
    padding: '0',
  },
  '.dez-asset-preview .media-player': {
    maxWidth: 'var(--dez-preview-max-width)',
  },
  '.dez-asset-preview .media-player[data-kind="video"]:not([data-unavailable])': {
    width: `min(var(--dez-preview-max-width), max(${editorSize(340)}, calc(var(--dez-preview-max-height) * var(--media-player-ratio))))`,
  },
  // An audio card has no picture to tell which clip it is, so in the box
  // its toolbar (the id, the facts, the model label) shows at all times,
  // in the room next to the card that it keeps while hidden.
  '.dez-asset-preview .media-player[data-kind="audio"] > .media-player__overlay': {
    opacity: '1',
    transform: 'none',
  },
  // A font card is as wide as at its place, up to the max width: its
  // sample is cut with a fade, as in a narrow line. A width from its
  // content would change when the sample comes.
  '.dez-asset-preview .dez-font': {
    width: 'auto',
    padding: '0',
  },
  '.dez-asset-preview .dez-font__card': {
    width: 'var(--dez-preview-max-width)',
  },
  // The box of an asset of a job that no text of the conversation holds
  // (`data-unplaced`, assetPreview.ts): the trash, the zoom, and the Save
  // work on the text of an asset, so they do not show. A clip with no id
  // (`data-no-id`) has no id badge.
  '.dez-asset-preview[data-unplaced] .dez-image__actions, .dez-asset-preview[data-unplaced] .media-player__save, .dez-asset-preview[data-no-id] .media-player__id': {
    display: 'none',
  },
  // Tool call chips (src/view/editor/toolCalls.ts). The widget is the only
  // thing on its line: a column as wide as the line, with the chip, and
  // under it the panel while open. The chip is quiet, as most calls are not
  // read: no border, a faint fill, muted text, and only the tool name in
  // the text color. The widget is not selectable (WebKitGTK 2.54 reads only
  // the prefixed `user-select`), except for the fields of its panel.
  '.dez-tool-call': {
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    boxSizing: 'border-box',
    width: '100%',
    padding: editorSize(5, 0),
    verticalAlign: 'top',
    fontFamily: UI_FONT_FAMILY,
    lineHeight: '1.5',
    letterSpacing: 'normal',
    whiteSpace: 'normal',
    cursor: 'default',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  // The spacing of the chip lines (`ChipSpacing` in toolCalls.ts). A chip
  // next to content gets the height of one blank line as space there. It
  // is padding of the line, not a margin: CodeMirror measures the box of a
  // line, and a margin is outside it.
  '.cm-line.dez-tool-call-line--after-content': {
    paddingTop: `${TEXT_LINE_HEIGHT}em`,
  },
  '.cm-line.dez-tool-call-line--before-content': {
    paddingBottom: `${TEXT_LINE_HEIGHT}em`,
  },
  // A blank line between two chips takes no height, and so does the line
  // of a hidden asset (src/view/editor/hiddenAssets.ts). It stays in the
  // layout (not `display: none`), so CodeMirror can still measure it. The
  // font size is zero too: CodeMirror reads its text size from a short line
  // of plain text, and a line of spaces with a width and no height would be
  // one.
  '.cm-line.dez-tool-call-gap': {
    fontSize: '0',
    lineHeight: '0',
  },
  '.dez-tool-call__chip': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(6),
    boxSizing: 'border-box',
    maxWidth: '100%',
    padding: editorSize(2, 10, 2, 8),
    borderRadius: editorSize(6),
    background: 'color-mix(in srgb, var(--color-text) 5%, transparent)',
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(13),
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    outline: 'none',
    transition: 'background-color 0.12s ease',
  },
  '.dez-tool-call__chip:hover': {
    background: 'color-mix(in srgb, var(--color-text) 9%, transparent)',
  },
  '.dez-tool-call__chip:focus-visible': {
    boxShadow: '0 0 0 2px var(--color-link, #4a9eff)',
  },
  // The compaction chips (src/view/editor/compactionChip.ts) have the tool
  // chip's look. They are two blocks in one block widget, one under the
  // other, and their titles are words, not tool names. A chip with no panel
  // is no button.
  '.dez-tool-call.dez-compaction-chip': {
    display: 'flex',
  },
  '.dez-compaction-chip .dez-tool-call__name': {
    fontFamily: UI_FONT_FAMILY,
  },
  '.dez-tool-call__chip:not([role="button"]), .dez-tool-call__chip:not([role="button"]):hover': {
    background: 'color-mix(in srgb, var(--color-text) 5%, transparent)',
    cursor: 'default',
  },
  // The spinner shares the role pill spinner's rules (above); in the chip,
  // the gap spaces it. The still spinner of a call that waits for its turn
  // in its group is faint.
  '.dez-tool-call__spinner': {
    marginRight: '0',
  },
  '.dez-tool-call__chip[data-phase="waiting"] > .dez-tool-call__spinner': {
    opacity: '0.4',
  },
  '.dez-tool-call__disclosure': {
    flex: 'none',
    width: editorSize(9),
    fontSize: editorSize(9),
    lineHeight: '1',
    textAlign: 'center',
  },
  '.dez-tool-call[data-open] .dez-tool-call__disclosure': {
    transform: 'rotate(90deg)',
  },
  '.dez-tool-call__icon': {
    display: 'inline-flex',
    flex: 'none',
  },
  '.dez-tool-call__icon svg': {
    display: 'block',
    width: editorSize(13),
    height: editorSize(13),
  },
  '.dez-tool-call__name': {
    flex: 'none',
    color: 'var(--color-text)',
    fontFamily: MONO_FONT_FAMILY,
    fontWeight: '600',
  },
  // The summary gives way first when the chip is wider than its line: the
  // label of an intermediate call (below) can shrink too, and the two
  // share the loss by their factors. The factor is this large because any
  // part of a pixel that the label loses cuts it with an ellipsis; with it,
  // the share of the label rounds to nothing while the summary has a width.
  '.dez-tool-call__summary': {
    flexShrink: '1000000',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontFamily: MONO_FONT_FAMILY,
  },
  // Only a failed call, a call that the app stopped while it ran
  // (`interrupted`, which requests send as an error), a call that the
  // round limit of an older Dez stopped (`notRun`), and a call whose own
  // job failed or timed out (`data-job`, `renderJobParts` in toolCalls.ts)
  // have a state word. All but `notRun` show the word, the wrench, and the
  // name in the error color. A call that did not run is no failure: its
  // word has the chip's muted color, in italics, so that it reads as a
  // note and not as a part of the summary.
  '.dez-tool-call__state': {
    flex: 'none',
    color: 'var(--color-error, #d9534f)',
    fontSize: editorSize(11.5),
  },
  '.dez-tool-call[data-state="notRun"] .dez-tool-call__state': {
    color: 'inherit',
    fontStyle: 'italic',
  },
  '.dez-tool-call[data-state="error"] .dez-tool-call__icon, .dez-tool-call[data-state="error"] .dez-tool-call__name, .dez-tool-call[data-state="interrupted"] .dez-tool-call__icon, .dez-tool-call[data-state="interrupted"] .dez-tool-call__name, .dez-tool-call__chip[data-job="failed"] .dez-tool-call__icon, .dez-tool-call__chip[data-job="failed"] .dez-tool-call__name, .dez-tool-call__chip[data-job="timed out"] .dez-tool-call__icon, .dez-tool-call__chip[data-job="timed out"] .dez-tool-call__name': {
    color: 'var(--color-error, #d9534f)',
  },
  // The time of a call (`renderCallTime` in toolCalls.ts) and the
  // intermediate part (`renderIntermediate`) each start with the same thin
  // rule, so the dividers of a chip match.
  '.dez-tool-call__time, .dez-tool-call__intermediate': {
    marginLeft: editorSize(2),
    paddingLeft: editorSize(8),
    borderLeft: '1px solid color-mix(in srgb, var(--color-text) 16%, transparent)',
  },
  // The time of a call: after the state word and before the intermediate
  // part, in the chip's muted color, also on a failed call, so the red
  // state word stands out. Tabular numerals keep a live time of one form at
  // one width. `flex: none`: the summary gives way first in a narrow
  // window. It has the font size and the line height of the label of the
  // intermediate part, so the two rules are as tall.
  '.dez-tool-call__time': {
    flex: 'none',
    fontSize: editorSize(11.5),
    fontVariantNumeric: 'tabular-nums',
  },
  // The intermediate part of a chip: an eye, the type symbols, and a small
  // label, all in the chip's muted color. While the open panel shows what
  // the chip hides (`data-revealed`), the eye is open and has the accent
  // color. The symbols keep their size; only the label gives way in a
  // narrow window.
  '.dez-tool-call__intermediate': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(5),
    minWidth: '0',
  },
  '.dez-tool-call__eye, .dez-tool-call__type': {
    display: 'inline-flex',
    flex: 'none',
  },
  '.dez-tool-call__eye svg, .dez-tool-call__type svg': {
    display: 'block',
    width: editorSize(13),
    height: editorSize(13),
  },
  '.dez-tool-call__intermediate[data-revealed] .dez-tool-call__eye': {
    color: 'var(--color-accent, #4c8dff)',
  },
  '.dez-tool-call__intermediate-label': {
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontSize: editorSize(11.5),
  },
  // The panel hangs from the disclosure triangle by a thin rule: the
  // parameters as name and value rows, then the result in a read-only
  // field. The field scrolls past about 16 lines. The code of a `js_eval`
  // call shows in such a field too. Each value is a read-only field as
  // well, with the look of plain text.
  '.dez-tool-call__panel': {
    display: 'flex',
    flexDirection: 'column',
    alignSelf: 'stretch',
    gap: editorSize(4),
    margin: editorSize(6, 0, 4, 12),
    padding: editorSize(0, 0, 2, 13),
    borderLeft: '1px solid var(--color-border, #333)',
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(13),
  },
  '.dez-tool-call__heading': {
    fontSize: editorSize(11),
    fontWeight: '600',
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
  },
  '.dez-tool-call__heading:not(:first-child)': {
    marginTop: editorSize(6),
  },
  '.dez-tool-call__parameters': {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: editorSize(16),
    rowGap: editorSize(2),
    fontFamily: MONO_FONT_FAMILY,
    fontSize: editorSize(12.5),
  },
  // A value field has the look of plain text in its row: no border, fill,
  // padding, height limit, or scroll of its own, so its first line is on
  // the line of its name and a long value shows whole. The text color is
  // the one of the value; the row gives the mono font.
  '.dez-tool-call__parameter-value': {
    minWidth: '0',
    color: 'var(--color-text)',
    cursor: 'auto',
    userSelect: 'text',
    WebkitUserSelect: 'text',
  },
  '.dez-tool-call__parameter-value > .dez-tool-call__result-mirror, .dez-tool-call__parameter-value > .dez-tool-call__result-text': {
    padding: '0',
  },
  // A value has no border to change, as the result box does when it has
  // the focus, so a thin ring shows the field that has it.
  '.dez-tool-call__parameter-value:focus-within': {
    outline: '1px solid var(--color-link, #4a9eff)',
    outlineOffset: editorSize(2),
    borderRadius: editorSize(2),
  },
  '.dez-tool-call__result': {
    alignSelf: 'stretch',
    minWidth: '0',
    maxHeight: '24em',
    overflowY: 'auto',
    overflowAnchor: 'none',
    boxSizing: 'border-box',
    border: '1px solid var(--color-border, #333)',
    borderRadius: editorSize(8),
    background: 'var(--color-bg-subtle, rgba(127,127,127,0.08))',
    color: 'var(--color-text)',
    fontFamily: MONO_FONT_FAMILY,
    fontSize: editorSize(12.5),
    lineHeight: '1.5',
    cursor: 'auto',
    userSelect: 'text',
    WebkitUserSelect: 'text',
  },
  '.dez-tool-call__result:focus-within': {
    borderColor: 'var(--color-link, #4a9eff)',
  },
  '.dez-tool-call__result[data-error]': {
    borderColor: 'var(--color-error-border, #d9534f)',
    background: 'var(--color-error-bg, rgba(217,83,79,0.08))',
    color: 'var(--color-error, #d9534f)',
  },
  // The tool calls of the code of a `js_eval` call (`createBridgedCalls`
  // in toolCalls.ts), one under the other: the tool and how the call
  // ended, its arguments as parameter rows, and its result in a field. A
  // call that failed has the red word and the red field of a failed chip.
  // The tool has its own class: a name of the chip turns red with the
  // chip (`.dez-tool-call__name`), and a call of code that failed can
  // have passed. The job results of a call (`createJobResult`) have the
  // same look: the id of the job in place of the tool.
  '.dez-tool-call__bridged, .dez-tool-call__jobs': {
    display: 'flex',
    flexDirection: 'column',
    alignSelf: 'stretch',
    gap: editorSize(10),
    minWidth: '0',
  },
  '.dez-tool-call__bridged-call, .dez-tool-call__job': {
    display: 'flex',
    flexDirection: 'column',
    gap: editorSize(4),
    minWidth: '0',
  },
  '.dez-tool-call__bridged-title, .dez-tool-call__job-title': {
    display: 'flex',
    alignItems: 'baseline',
    gap: editorSize(8),
    minWidth: '0',
  },
  '.dez-tool-call__bridged-name, .dez-tool-call__job-id': {
    minWidth: '0',
    overflowWrap: 'anywhere',
    color: 'var(--color-text)',
    fontFamily: MONO_FONT_FAMILY,
    fontSize: editorSize(12.5),
    fontWeight: '600',
  },
  '.dez-tool-call__bridged-state': {
    flex: 'none',
    color: 'var(--color-error, #d9534f)',
    fontSize: editorSize(11.5),
  },
  // A call that the end of the code cut did not fail: as the word of a
  // call that did not run (`[data-state="notRun"]` above).
  '.dez-tool-call__bridged-call[data-status="cut"] .dez-tool-call__bridged-state, .dez-tool-call__bridged-more': {
    color: 'inherit',
    fontStyle: 'italic',
  },
  // The Job result part of a panel (`renderJobResults` in toolCalls.ts)
  // is always in the panel, and empty when the call has no job result.
  // Its heading is its first child, so the part itself has the space
  // above a heading.
  '.dez-tool-call__job-results': {
    display: 'flex',
    flexDirection: 'column',
    alignSelf: 'stretch',
    gap: editorSize(4),
    minWidth: '0',
    marginTop: editorSize(6),
  },
  '.dez-tool-call__job-results:empty': {
    display: 'none',
  },
  // Every job result has a status word, in the panel's muted color; a job
  // that failed or timed out has the red word and the red field of a
  // failed call. The time has the look of the time of a chip.
  '.dez-tool-call__job-state, .dez-tool-call__job-time': {
    flex: 'none',
    fontSize: editorSize(11.5),
  },
  '.dez-tool-call__job[data-status="failed"] .dez-tool-call__job-state, .dez-tool-call__job[data-status="timed out"] .dez-tool-call__job-state': {
    color: 'var(--color-error, #d9534f)',
  },
  '.dez-tool-call__job-time': {
    fontVariantNumeric: 'tabular-nums',
  },
  // The ids of the assets that the reply took from the job, as `@id`
  // words in a row.
  '.dez-tool-call__job-assets': {
    display: 'flex',
    flexWrap: 'wrap',
    gap: editorSize(4, 10),
    minWidth: '0',
    color: 'var(--color-text)',
    fontFamily: MONO_FONT_FAMILY,
    fontSize: editorSize(12.5),
  },
  // The pictures that a call showed its model (`createPictures` in
  // toolCalls.ts): each one under the text that went before it in the
  // requests. A picture is drawn as an image of the text, with its toolbar
  // (`.dez-image`, `createShownPicture` in images.ts); a copy that is gone
  // shows the box of a missing image (`.dez-image-missing`).
  '.dez-tool-call__picture': {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: editorSize(4),
    minWidth: '0',
    padding: editorSize(2, 0),
  },
  '.dez-tool-call__picture-label': {
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontSize: editorSize(12.5),
  },
  // What an intermediate call hides, as the first part of its panel
  // (`renderHiddenPart` in toolCalls.ts): a heading, then its images and
  // players one under the other, each as it shows in the text, or the text
  // of its job in a field. A player has its own space above and below in
  // the text; here the gap of the list spaces it.
  '.dez-tool-call__hidden': {
    display: 'flex',
    flexDirection: 'column',
    alignSelf: 'stretch',
    gap: editorSize(4),
    minWidth: '0',
  },
  '.dez-tool-call__assets': {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: editorSize(8),
    minWidth: '0',
    padding: editorSize(2, 0),
  },
  '.dez-tool-call__assets:empty': {
    display: 'none',
  },
  '.dez-tool-call__assets .dez-media, .dez-tool-call__assets .dez-font': {
    padding: '0',
  },
  // A long list of hidden assets (`AssetList.vue`): a scroll box of its
  // own, as tall as its rows up to most of a window. virtua places each row
  // by its own offset, so the rows space themselves, in place of the gap.
  // `pointer-events`: virtua sets `none` on the rows' box while the list
  // scrolls, and for 150 ms after (see ModelPicker.vue).
  '.dez-asset-list': {
    alignSelf: 'stretch',
    maxHeight: '60vh',
    overflowY: 'auto',
  },
  '.dez-asset-list__row': {
    pointerEvents: 'auto',
  },
  // virtua gives each item `contain: layout`, which makes it a stacking
  // context: the toolbar of an image cannot go over the next item. The
  // toolbar of an image narrower than the toolbar hangs into the next row,
  // so the item under the pointer or with the focus goes over the others.
  '.dez-asset-list__item:is(:hover, :focus-within)': {
    zIndex: '1',
  },
  '.dez-asset-list__row--after': {
    paddingTop: editorSize(8),
  },
  // The filter bar of the kept assets (keptFilterBar.ts), over their list:
  // its controls in one row that wraps, with the look of the controls of
  // History (a drawn select arrow, a thin border).
  '.dez-kept-filter': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    alignSelf: 'stretch',
    gap: editorSize(6, 8),
    marginBottom: editorSize(4),
    color: 'var(--color-text)',
    fontSize: editorSize(12.5),
  },
  '.dez-kept-filter [hidden]': {
    display: 'none',
  },
  '.dez-kept-filter__select, .dez-kept-filter__find, .dez-kept-filter__clear': {
    boxSizing: 'border-box',
    height: editorSize(26),
    margin: '0',
    border: '1px solid var(--color-border, #333)',
    borderRadius: editorSize(6),
    color: 'var(--color-text)',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    outline: 'none',
  },
  '.dez-kept-filter__select:focus-visible, .dez-kept-filter__find:focus, .dez-kept-filter__clear:focus-visible': {
    borderColor: 'var(--color-link, #4a9eff)',
  },
  '.dez-kept-filter__select': {
    maxWidth: editorSize(240),
    padding: editorSize(0, 26, 0, 8),
    background: `var(--color-bg) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E") no-repeat right ${editorSize(9)} center`,
    colorScheme: 'dark light',
    textOverflow: 'ellipsis',
    cursor: 'pointer',
    WebkitAppearance: 'none',
    appearance: 'none',
  },
  '.dez-kept-filter__select option': {
    background: 'var(--color-bg)',
    color: 'var(--color-text)',
  },
  '.dez-kept-filter__find': {
    width: editorSize(170),
    padding: editorSize(0, 8),
    background: 'transparent',
    cursor: 'text',
    userSelect: 'text',
    WebkitUserSelect: 'text',
    WebkitAppearance: 'none',
    appearance: 'none',
  },
  '.dez-kept-filter__clear': {
    padding: editorSize(0, 10),
    background: 'transparent',
    cursor: 'pointer',
  },
  '.dez-kept-filter__clear:hover': {
    background: 'color-mix(in srgb, var(--color-text) 9%, transparent)',
  },
  '.dez-kept-filter__length': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(6),
  },
  '.dez-kept-filter__value': {
    minWidth: '4ch',
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'center',
  },
  '.dez-kept-filter__note': {
    color: 'var(--color-muted, #888)',
  },
  // The length slider: two range inputs over one drawn track. The inputs
  // take no press, only their thumbs, so each thumb moves its own input.
  // The track runs between the centers of the thumbs at its two ends, and
  // its part between the two thumbs is filled (`--from`, `--to`). The
  // track and the thumbs follow the volume slider of Settings: WebKitGTK
  // draws the native track in a gray that does not show on the dark theme.
  '.dez-kept-filter__slider': {
    position: 'relative',
    display: 'inline-block',
    width: editorSize(170),
    height: editorSize(16),
  },
  '.dez-kept-filter__slider::before': {
    content: '""',
    position: 'absolute',
    top: '50%',
    left: editorSize(7),
    right: editorSize(7),
    height: '4px',
    marginTop: '-2px',
    borderRadius: '2px',
    background: 'linear-gradient(to right, var(--color-border) var(--from, 0%), var(--color-accent) var(--from, 0%), var(--color-accent) var(--to, 100%), var(--color-border) var(--to, 100%))',
  },
  '.dez-kept-filter__thumb': {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    margin: '0',
    background: 'transparent',
    outline: 'none',
    pointerEvents: 'none',
    WebkitAppearance: 'none',
    appearance: 'none',
  },
  '.dez-kept-filter__slider[data-min-on-top] .dez-kept-filter__thumb[data-thumb="min"]': {
    zIndex: '1',
  },
  '.dez-kept-filter__thumb::-webkit-slider-runnable-track': {
    height: '4px',
    background: 'transparent',
  },
  '.dez-kept-filter__thumb::-webkit-slider-thumb': {
    width: editorSize(14),
    height: editorSize(14),
    marginTop: `calc(2px - ${editorSize(7)})`,
    borderRadius: '50%',
    background: 'white',
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.35)',
    pointerEvents: 'auto',
    cursor: 'pointer',
    WebkitAppearance: 'none',
    appearance: 'none',
  },
  '.dez-kept-filter__thumb:focus-visible::-webkit-slider-thumb': {
    boxShadow: '0 0 0 2px var(--color-link, #4a9eff)',
  },
  '.dez-kept-filter__thumb:disabled::-webkit-slider-thumb': {
    cursor: 'default',
  },
  // The text at the place of a hidden asset (`HiddenAssetWidget` in
  // hiddenAssets.ts). Its line has no height while no caret is on it
  // (`.dez-tool-call-gap`, font size zero), so every size here is in `em`:
  // an absolute size would give that line a width or a height.
  '.dez-hidden-asset': {
    color: 'var(--color-muted, #888)',
    fontFamily: UI_FONT_FAMILY,
    fontSize: '0.85em',
    fontStyle: 'italic',
    cursor: 'default',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  // The space at the left keeps the caret at the start of the line off
  // the symbol.
  '.dez-hidden-asset svg': {
    display: 'inline-block',
    width: '1.1em',
    height: '1.1em',
    marginLeft: '0.25em',
    marginRight: '0.4em',
    verticalAlign: '-0.2em',
  },
  // Media players (src/view/editor/media.ts). The widget is the only thing
  // on its line, as a tool call chip is. The player inside is a Vue
  // component with its own scoped CSS (src/view/media/MediaPlayer.vue),
  // which does not import this module: these two variables give it the
  // editor font scale, and the max height that an image has too.
  '.dez-media': {
    '--dez-media-unit': editorSize(1),
    '--dez-media-max-height': editorSize(IMAGE_MAX_HEIGHT_PX),
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    boxSizing: 'border-box',
    width: '100%',
    padding: editorSize(MEDIA_PADDING_PX, 0),
    verticalAlign: 'top',
    fontFamily: UI_FONT_FAMILY,
    lineHeight: '1.5',
    letterSpacing: 'normal',
    whiteSpace: 'normal',
    cursor: 'default',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  // Font cards (src/view/editor/fonts.ts). The widget is the only thing on
  // its line, as an app card is: a column as wide as the line, with the
  // card in it. The card has one height, so the editor knows the height of
  // a card that it has not drawn, and the border and the fill of an app
  // card. In it: the font symbol, then a sample line in the font, or a
  // short text when Dez cannot show one. Its toolbar is the one of an
  // image (`.dez-image__overlay` above), in the middle of its height.
  '.dez-font': {
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    boxSizing: 'border-box',
    width: '100%',
    padding: editorSize(FONT_CARD_PADDING_PX, 0),
    verticalAlign: 'top',
    fontFamily: UI_FONT_FAMILY,
    lineHeight: '1.5',
    letterSpacing: 'normal',
    whiteSpace: 'normal',
    cursor: 'default',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  '.dez-font__card': {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: editorSize(12),
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: editorSize(560),
    height: editorSize(FONT_CARD_HEIGHT_PX),
    padding: editorSize(0, 12),
    border: '1px solid var(--color-border, #d0d0d0)',
    borderRadius: editorSize(8),
    background: CARD_FILL,
  },
  '.dez-font__card > .dez-image__overlay-row': {
    top: '50%',
    transform: 'translateY(-50%)',
  },
  // WebKitGTK draws no backdrop blur, so the large glyphs of a sample show
  // through the glass of a pill, under its text. Over a font card, the
  // glass lies on the fill of the card: the pill has the color that it has
  // over an empty part of the card, and hides the glyphs under it.
  '.dez-font__card .dez-image__overlay': {
    background: `linear-gradient(${IMAGE_TOOLBAR_GLASS.background}, ${IMAGE_TOOLBAR_GLASS.background}), ${CARD_FILL}`,
  },
  '.dez-font__icon': {
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: editorSize(40),
    height: editorSize(40),
    borderRadius: editorSize(6),
    background: 'color-mix(in srgb, var(--color-text) 7%, var(--color-bg))',
    color: 'var(--color-muted, #888)',
  },
  '.dez-font__icon svg': {
    display: 'block',
    width: editorSize(20),
    height: editorSize(20),
  },
  '.dez-font__sample': {
    display: 'flex',
    flex: '1 1 auto',
    alignItems: 'center',
    minWidth: '0',
    height: editorSize(FONT_SAMPLE_HEIGHT_PX),
    overflow: 'hidden',
  },
  // A sample wider than the card fades out at its right end.
  '.dez-font__card[data-state="ready"] .dez-font__sample': {
    WebkitMaskImage: `linear-gradient(to right, #000 calc(100% - ${editorSize(32)}), transparent)`,
    maskImage: `linear-gradient(to right, #000 calc(100% - ${editorSize(32)}), transparent)`,
  },
  // The sample is a picture of the glyphs of the font (fonts.ts), black
  // on nothing: it is the mask of a box in the color of the text, so it
  // follows the theme. Its height is that of the sample line, and its width
  // follows from the size of the picture.
  '.dez-font__glyphs': {
    flex: 'none',
    height: '100%',
    width: `calc(${editorSize(FONT_SAMPLE_HEIGHT_PX)} * var(--dez-font-sample-width) / var(--dez-font-sample-height))`,
    backgroundColor: 'var(--color-text)',
    WebkitMaskImage: 'var(--dez-font-sample)',
    maskImage: 'var(--dez-font-sample)',
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskSize: '100% 100%',
    maskSize: '100% 100%',
  },
  // The text of a card with no sample: a font that is not found, or whose
  // sample Dez could not make. It is not an error color: the card works
  // for the rest.
  '.dez-font__note': {
    minWidth: '0',
    overflow: 'hidden',
    color: FONT_MUTED_TEXT,
    fontSize: editorSize(13),
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // The bar in place of the sample while it is made. It moves only in the
  // `prefers-reduced-motion: no-preference` block above.
  '.dez-font__card[data-state="pending"] .dez-font__sample::before': {
    content: '""',
    display: 'block',
    width: '60%',
    height: editorSize(14),
    borderRadius: editorSize(4),
    backgroundColor: 'color-mix(in srgb, var(--color-text) 8%, transparent)',
  },
  // App cards (src/view/editor/apps.ts). The widget is the only thing on
  // its line, as a media player is: a column as wide as the line, with the
  // box of the app in it. The box has one size, for its poster and as the
  // placeholder of a run: a start and a stop move no text, and the editor
  // knows the height of a card that it has not drawn. The box has a border
  // and a faint fill. The fill is opaque, as the card of a player is: in a
  // selection, only the tint shows (see above), and not also the selection
  // layer behind the box.
  '.dez-app': {
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    boxSizing: 'border-box',
    width: '100%',
    padding: editorSize(APP_CARD_PADDING_PX, 0),
    verticalAlign: 'top',
    fontFamily: UI_FONT_FAMILY,
    lineHeight: '1.5',
    letterSpacing: 'normal',
    whiteSpace: 'normal',
    cursor: 'default',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  // The box is also the frame of reference of the corner tools, and of the
  // tint of a selection.
  '.dez-app__box': {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    width: '100%',
    height: editorSize(APP_BOX_HEIGHT_PX),
    border: '1px solid var(--color-border, #d0d0d0)',
    borderRadius: editorSize(8),
    background: CARD_FILL,
    overflow: 'hidden',
  },
  // The placeholder of a run draws nothing: the frame host is over it, and
  // an edge of the box must not show next to an edge of the host.
  '.dez-app__box[data-app-frame-place]': {
    borderColor: 'transparent',
    background: 'none',
  },
  '.dez-app__poster': {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: editorSize(10),
    boxSizing: 'border-box',
    maxWidth: `min(100%, ${editorSize(440)})`,
    padding: editorSize(16),
    textAlign: 'center',
  },
  '.dez-app__title': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(8),
    maxWidth: '100%',
    color: 'var(--color-text)',
    fontSize: editorSize(15),
  },
  '.dez-app__icon': {
    display: 'inline-flex',
    flex: 'none',
    color: 'var(--color-muted, #888)',
  },
  '.dez-app__icon svg': {
    display: 'block',
    width: editorSize(17),
    height: editorSize(17),
  },
  // A long name gives way with an ellipsis.
  '.dez-app__name': {
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontFamily: MONO_FONT_FAMILY,
    fontWeight: '600',
  },
  '.dez-app__description, .dez-app__note': {
    maxWidth: '100%',
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(13),
    overflowWrap: 'anywhere',
  },
  // The description is the text of a model: at most three lines of it.
  '.dez-app__description': {
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '3',
    overflow: 'hidden',
  },
  // Run, and the Stop of the frame host: the look of the buttons of the
  // bottom bar.
  '.dez-app__run, .dez-app-frame__stop': {
    display: 'inline-flex',
    alignItems: 'center',
    flex: 'none',
    border: '1px solid var(--color-border, #d0d0d0)',
    background: 'var(--color-bg)',
    color: 'var(--color-text)',
    fontFamily: 'inherit',
    lineHeight: '1',
    cursor: 'pointer',
  },
  '.dez-app__run:hover, .dez-app-frame__stop:hover': {
    borderColor: 'var(--color-muted, #888)',
  },
  '.dez-app__run': {
    gap: editorSize(6),
    marginTop: editorSize(4),
    padding: editorSize(7, 16, 7, 12),
    borderRadius: editorSize(6),
    fontSize: editorSize(13),
    fontWeight: '600',
  },
  '.dez-app__run svg': {
    display: 'block',
    width: editorSize(12),
    height: editorSize(12),
  },
  // The corner of a poster: the size of the folder of the app, and the
  // trash. It always shows, as a card has room for it. It is over the tint
  // of a selection, and under a frame host (z-index 5 and 6).
  '.dez-app__tools': {
    position: 'absolute',
    top: editorSize(6),
    right: editorSize(6),
    zIndex: '1',
    display: 'inline-flex',
    alignItems: 'center',
    gap: editorSize(6),
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(12),
  },
  '.dez-app__size, .dez-app-frame__size': {
    flex: 'none',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
  },
  // The buttons with an icon only: the trash of a poster, and Expand,
  // Fullscreen, and the trash of the bar of an app that runs.
  '.dez-app__trash, .dez-app-frame__button': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    boxSizing: 'border-box',
    width: editorSize(22),
    height: editorSize(22),
    margin: '0',
    padding: '0',
    border: 'none',
    borderRadius: editorSize(4),
    background: 'transparent',
    color: 'var(--color-muted, #888)',
    cursor: 'pointer',
  },
  '.dez-app__trash svg, .dez-app-frame__button svg': {
    display: 'block',
    width: editorSize(15),
    height: editorSize(15),
  },
  '.dez-app-frame__button:hover': {
    background: 'color-mix(in srgb, var(--color-text) 10%, transparent)',
    color: 'var(--color-text)',
  },
  // A trash is red under the pointer, as the trash of an image is.
  '.dez-app__trash:hover, .dez-app-frame__button[data-action="delete"]:hover': {
    background: 'var(--color-error-fill, #c4302b)',
    color: '#fff',
  },
  // The frame host of an app that runs (src/view/apps/appFrameHost.ts): a
  // child of the scroller, over the box of the card, with the place and the
  // size of that box as inline styles. The scroller is a stacking context
  // (CM gives it `z-index: 0`), and the host is above the text and the
  // layers of the editor in it.
  '.dez-app-frame': {
    position: 'absolute',
    zIndex: '5',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    border: '1px solid var(--color-border, #d0d0d0)',
    borderRadius: editorSize(8),
    background: 'var(--color-bg)',
    overflow: 'hidden',
    fontFamily: UI_FONT_FAMILY,
    lineHeight: '1.5',
    letterSpacing: 'normal',
  },
  // The app has the keyboard: the keys do not go to the editor.
  '.dez-app-frame:focus-within': {
    borderColor: 'var(--color-accent, #4c8dff)',
    boxShadow: '0 0 0 1px var(--color-accent, #4c8dff)',
  },
  // The expanded view: the host covers the conversation view. Its place is
  // the box of the scroller in the window (inline styles), so it is over
  // the text, and it does not scroll. No edge shows around it. The panels
  // and the prompt of Dez are outside the scroller, and show over it.
  '.dez-app-frame[data-expanded]': {
    position: 'fixed',
    zIndex: '6',
    border: '0',
    borderRadius: '0',
    boxShadow: 'none',
  },
  // The scroller draws its scrollbar over all that is in it, so also over
  // an app that covers it, and a drag of the scrollbar would move text
  // that the user cannot see. So the conversation has no scrollbar while
  // an app covers it. An older WebKit knows only the second rule.
  '.cm-scroller:has(> .dez-app-frame[data-expanded])': {
    scrollbarWidth: 'none',
  },
  '.cm-scroller:has(> .dez-app-frame[data-expanded])::-webkit-scrollbar': {
    display: 'none',
  },
  // Fullscreen: the browser gives the host the place and the size of the
  // screen, with rules that are stronger than its inline place.
  '.dez-app-frame:fullscreen': {
    border: '0',
    borderRadius: '0',
    boxShadow: 'none',
  },
  '.dez-app-frame__bar': {
    display: 'flex',
    alignItems: 'center',
    flex: 'none',
    gap: editorSize(8),
    padding: editorSize(4, 6, 4, 10),
    borderBottom: '1px solid var(--color-border, #d0d0d0)',
    background: 'color-mix(in srgb, var(--color-text) 5%, transparent)',
    color: 'var(--color-muted, #888)',
    fontSize: editorSize(12),
    cursor: 'default',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  '.dez-app-frame__icon': {
    display: 'inline-flex',
    flex: 'none',
  },
  '.dez-app-frame__icon svg': {
    display: 'block',
    width: editorSize(14),
    height: editorSize(14),
  },
  '.dez-app-frame__name': {
    flex: '1 1 0',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'var(--color-text)',
    fontFamily: MONO_FONT_FAMILY,
    fontWeight: '600',
  },
  '.dez-app-frame__stop': {
    padding: editorSize(4, 10),
    borderRadius: editorSize(4),
    fontSize: editorSize(12),
  },
  // The page of the app. A page that sets no background is drawn on white,
  // as in a browser: the frame is see-through for such a page, and the dark
  // theme of Dez must not show under its black text.
  '.dez-app-frame__page': {
    display: 'block',
    flex: '1 1 0',
    width: '100%',
    minHeight: '0',
    border: '0',
    background: '#fff',
  },
  // Rendered links (src/view/editor/links.ts): only the link text shows, in
  // the link green of `dezHighlightStyle`. The address of an autolink or of
  // a bare URL has the `t.url` style there, which has no underline, so the
  // underline is set here too.
  '.dez-link': {
    color: 'var(--color-brand, #397613)',
    textDecoration: 'underline',
    cursor: 'pointer',
  },
  // An `@id` mention that names an image or a clip (src/view/editor/
  // mentions.ts): a chip. The chip changes no layout, so that text does not
  // move when a chip comes or goes: the fill hangs out of the text by its
  // side padding, which an equal negative margin takes back, and the
  // vertical padding of an inline box takes no line height. The side padding
  // is small, so that the fill stays off a bracket or a comma next to the
  // mention. The fill is translucent, so a selection shows through it.
  '.dez-mention': {
    margin: editorSize(0, -2),
    padding: editorSize(1, 2),
    borderRadius: editorSize(4),
    backgroundColor: 'var(--color-mention-bg, rgba(212, 154, 17, 0.2))',
    color: 'var(--color-mention, #6b4700)',
    // A click shows the asset that the chip names (mentions.ts).
    cursor: 'pointer',
  },
  // The syntax highlight spans and a link's span are inside the chip's span.
  // The highlight colors (code, a heading, a quote) give way to the mention
  // color. A link's text keeps the link color, as a click on it opens the
  // link.
  '.dez-mention span:not(.dez-link)': {
    color: 'inherit',
  },
  // The span of a find match is outside the chip's span (find.ts gives its
  // marks the lowest precedence), so a match that covers a part of a mention
  // cuts the chip into pieces. Inside a match, a mention has no chip: the
  // amber of the match is its box, and its text has the plain text color
  // (the mention color has too little contrast on the amber). The part
  // outside the match keeps the chip. No margin and no padding take the same
  // room as the chip's, so no text moves.
  '.dez-find-match .dez-mention': {
    margin: '0',
    padding: '0',
    borderRadius: '0',
    backgroundColor: 'transparent',
    color: 'var(--color-text)',
  },
  // CodeMirror tooltips (the link URL tooltip of links.ts and the image
  // overlay tooltips of images.ts), with the text style they share. CM's
  // base theme gives them light colors only, as Dez does not use CM's dark
  // theme flag.
  '.cm-tooltip': {
    ...POPUP_SURFACE,
    borderRadius: editorSize(6),
    color: 'var(--color-text)',
    fontFamily: UI_FONT_FAMILY,
    fontSize: editorSize(12),
    lineHeight: '1.4',
  },
  // A long URL wraps at any char, as most URLs have no spaces.
  '.dez-link-tooltip': {
    maxWidth: `min(${editorSize(480)}, calc(100vw - 32px))`,
    padding: editorSize(3, 8),
    overflowWrap: 'anywhere',
  },
  // The tooltip of an image overlay item (images.ts): its name, then what it
  // is for. The pointer goes through it, so it never takes the hover from
  // its item.
  '.dez-image-tooltip': {
    maxWidth: `min(${editorSize(280)}, calc(100vw - 32px))`,
    padding: editorSize(6, 10, 7),
    pointerEvents: 'none',
  },
  '.dez-image-tooltip__title': {
    fontWeight: '600',
  },
  '.dez-image-tooltip__text': {
    marginTop: editorSize(2),
    opacity: '0.8',
  },
  // A line of the model label's tooltip (the model, the provider, the key):
  // a model id or a key has no spaces, so it breaks at any char.
  '.dez-image-tooltip__line': {
    display: 'block',
    overflowWrap: 'anywhere',
  },
  // A mention (`image @a`) stays on one line: a break after its kind would
  // leave `@a` alone at the start of the next line. Ids are short.
  '.dez-image-tooltip code': {
    padding: editorSize(0, 3),
    borderRadius: editorSize(3),
    background: 'rgba(127, 127, 127, 0.18)',
    fontFamily: MONO_FONT_FAMILY,
    fontSize: '0.95em',
    whiteSpace: 'nowrap',
  },
  // Find highlights (src/view/editor/find.ts). Amber, so they differ from the
  // blue selection. They are text backgrounds, so they draw over the
  // selection layer, and their translucent colors mix with it: a selected
  // match still looks selected. The current match is always the main
  // selection; its stronger color and outline set it apart from the other
  // matches that a selection covers.
  '.dez-find-match': {
    backgroundColor: 'var(--color-find-match, rgba(255, 190, 60, 0.35))',
    borderRadius: '2px',
  },
  '.dez-find-match.dez-find-match--current': {
    backgroundColor: 'var(--color-find-match-current, rgba(255, 150, 0, 0.6))',
    outline: '1px solid var(--color-find-match-outline, rgba(230, 120, 0, 0.95))',
  },
  // GFM tables (src/view/editor/tables.ts): the source text laid out as a
  // table. CM's height map counts only the space inside the wrapper's border
  // box above the first row and below the last one, so the space around the
  // table is wrapper padding (not margin) and rows touch: no border-spacing,
  // no border-collapse overlap, no row margins. Otherwise clicks and
  // scrolling drift. Space inside a row is cell padding, which CM measures
  // as part of the line. Cells draw the grid: right + bottom borders, plus
  // top on the header row and left on the first cell of each row; the
  // corner cells round the table's corners like the thinking panel. The
  // horizontal cell padding, the hanging indent, and the column widths are
  // inline styles from `tables.ts`, as they depend on each cell's source.
  '.dez-table': {
    display: 'table',
    borderCollapse: 'separate',
    borderSpacing: '0',
    padding: `${editorSize(6)} 0`,
  },
  '.cm-line.dez-table-row': {
    display: 'table-row',
  },
  // `pre-wrap`, not CM's `break-spaces`: the space at the end of a wrapped
  // line hangs, as the hidden padding at the end of the last line does, so
  // every line of a right-aligned or centered cell lines up.
  '.dez-table-cell': {
    display: 'table-cell',
    verticalAlign: 'top',
    paddingTop: editorSize(4),
    paddingBottom: editorSize(4),
    borderRight: '1px solid var(--color-border, #333)',
    borderBottom: '1px solid var(--color-border, #333)',
    whiteSpace: 'pre-wrap',
  },
  // A cell's padding spaces take no room. The editor font is monospace, so
  // `-1ch` cancels each char's advance; the chars keep their font size, so
  // the caret in them keeps its height (`font-size: 0` gives a 0px caret).
  '.dez-table-pad': {
    letterSpacing: '-1ch',
  },
  '.dez-table-cell--first': {
    borderLeft: '1px solid var(--color-border, #333)',
  },
  '.dez-table-cell--center': { textAlign: 'center' },
  '.dez-table-cell--right': { textAlign: 'right' },
  '.dez-table-row--header .dez-table-cell--first': { borderTopLeftRadius: editorSize(8) },
  '.dez-table-row--header .dez-table-cell--last': { borderTopRightRadius: editorSize(8) },
  '.dez-table-row--last .dez-table-cell--first': { borderBottomLeftRadius: editorSize(8) },
  '.dez-table-row--last .dez-table-cell--last': { borderBottomRightRadius: editorSize(8) },
  // The header row and the delimiter row under it are one band on the
  // header background. The header's top padding equals the delimiter row's
  // height, so the header text sits in the middle of the band, not on top
  // of an empty strip.
  '.dez-table-row--header .dez-table-cell': {
    paddingTop: `${TABLE_DELIMITER_ROW_EM}em`,
    paddingBottom: '0',
    borderTop: '1px solid var(--color-border, #333)',
    borderBottom: 'none',
    background: 'var(--color-bg-subtle, rgba(127,127,127,0.08))',
    fontWeight: '600',
  },
  // The delimiter row stays a real, editable line, so its dashes keep their
  // caret positions, but the text is invisible (the user asked for no
  // dashes under the header). The thin row on the header's background, with
  // its bottom border, reads as the rule under the header. The caret and
  // the selection are drawn in their own layers, so they still show in it.
  // Its height is `TABLE_DELIMITER_ROW_EM` of the editor font: the font
  // size at line height 1. Its dashes, colons, and spaces take no room (as
  // `.dez-table-pad`), so they never widen a column or wrap, and the row
  // stays one thin line; its pipes keep their width. The `*` covers syntax
  // and find marks nested inside a cell.
  '.dez-table-row--delimiter .dez-table-cell': {
    paddingTop: '0',
    paddingBottom: '0',
    background: 'var(--color-bg-subtle, rgba(127,127,127,0.08))',
    fontSize: `${TABLE_DELIMITER_ROW_EM}em`,
    lineHeight: '1',
    letterSpacing: '-1ch',
  },
  '.dez-table-row--delimiter .dez-table-pipe': {
    letterSpacing: 'normal',
  },
  '.dez-table-row--delimiter .dez-table-cell, .dez-table-row--delimiter .dez-table-cell *': {
    color: 'transparent',
  },
  // Splitting pipes keep their width (they hang into the cells' insets) but
  // are invisible. The `*` covers syntax highlight spans nested inside a
  // pipe mark.
  '.dez-table-pipe, .dez-table-pipe *': {
    color: 'transparent',
  },
})

// The editor parses all sections as one markdown text, but each section is
// its own markdown text. Without this extension an open paragraph runs on
// through a separator line into the next sections (lezer's lazy paragraph
// continuation), and so does the quote or list item that holds it: a reply
// that ends in `> quote` shows the next user message as a quote. A
// separator line ends the open paragraph (`endLeaf`); the quotes and lists
// around it then close, as the line has none of their markup. The line
// itself becomes a `SectionSeparator` block, so the next section's first
// line never joins it (a `---` there is a rule, not a setext underline).
// The tag line of a compaction section is such a block too: it is the
// place of that section's pill, and the first line of the section's text
// must not join it.
// `findMarkdownTables` (`tables.ts`) splits sections the same way.
// An unclosed code fence or HTML block still runs into the next sections:
// lezer reads their lines in its own loop, which stops only at their end
// or at the end of a quote or list around them, never at `endLeaf`.
const sectionSeparatorMarkdown: MarkdownConfig = {
  defineNodes: [{ name: 'SectionSeparator', block: true }],
  parseBlock: [{
    name: 'SectionSeparator',
    before: 'LinkReference',
    parse(cx, line) {
      if (line.text !== SECTION_SEP && !(cx.lineStart === 0 && firstSectionRole(line.text) === 'agent')) return false
      cx.addElement(cx.elt('SectionSeparator', cx.lineStart, cx.lineStart + line.text.length))
      cx.nextLine()
      return true
    },
    endLeaf: (_cx, line) => line.text === SECTION_SEP,
  }],
}

// A tool block (toolBlocks.ts) is one node with no markdown inside. lezer
// takes `dez:tool` for no HTML tag (the `:`), and Dez writes no blank line
// around a block (`ChipSpacing`, toolCalls.ts). So without this extension
// the opening line, the result, the closing line, and the reply text after
// it are one paragraph, and a `*` or a backtick of a result pairs with one
// of the reply or of a later result: the reply shows in italics or in the
// code color. The opening line ends an open paragraph (`endLeaf`), and the
// line after the closing line starts a new block. The node stops before a
// separator line, so an opening line with no closing line (a hand edit)
// takes no other section.
// A block inside an open code fence or HTML block of the reply stays a part
// of it, and so does the text after it, for the reason that the comment of
// `sectionSeparatorMarkdown` tells.
const toolBlockMarkdown: MarkdownConfig = {
  defineNodes: [{ name: 'ToolBlock', block: true }],
  parseBlock: [{
    name: 'ToolBlock',
    before: 'LinkReference',
    parse(cx, line) {
      if (!isToolBlockOpeningLine(line.text)) return false
      const from = cx.lineStart
      let to = from + line.text.length
      while (cx.nextLine() && line.text !== SECTION_SEP) {
        to = cx.lineStart + line.text.length
        if (isToolBlockClosingLine(line.text)) {
          cx.nextLine()
          break
        }
      }
      cx.addElement(cx.elt('ToolBlock', from, to))
      return true
    },
    endLeaf: (_cx, line) => isToolBlockOpeningLine(line.text),
  }],
}

// The starts of a bare URL that the editor shows as a link. Sticky: it is
// tested at each char of the inline text, and fails at its first char there
// for almost all of them.
const BARE_URL_START = /https?:\/\/|www\.|mailto:/y
// The start of a Dez tag line (a clip, an app, a tool block).
const DEZ_TAG_LINE_START = '<dez:'
// GFM's autolink parser (`@lezer/markdown`), whose end rules (trailing
// punctuation, unmatched parens) a bare URL follows.
const [gfmAutolink] = Autolink.parseInline ?? []

// A bare URL (`https://…`, `http://…`, `www.…`, `mailto:…`) is a `URL` node,
// which `t.url` colors and `links.ts` shows and opens as a link. Not every
// GFM autolink:
// - no bare email address: GFM's rule also takes a package version
//   (`react@18.2.0`) or a file name (`icon@2x.png`), which models often
//   write;
// - no `xmpp:`, which Dez does not open (`OPENABLE_URL`, links.ts);
// - none on a Dez tag line: lezer takes `<dez:video …/>` for no HTML tag
//   (the `:`), so the `src="https://…"` of a clip shown as a player would be
//   a link under it.
const bareUrlMarkdown: MarkdownConfig = {
  parseInline: [{
    name: 'BareUrl',
    parse(cx, next, pos) {
      const at = pos - cx.offset
      BARE_URL_START.lastIndex = at
      if (!BARE_URL_START.test(cx.text)) return -1
      if (cx.text.startsWith(DEZ_TAG_LINE_START, cx.text.lastIndexOf('\n', at - 1) + 1)) return -1
      return gfmAutolink.parse(cx, next, pos)
    },
  }],
}

export function dezLanguageSupport(): Extension {
  return [markdown({ extensions: [sectionSeparatorMarkdown, toolBlockMarkdown, bareUrlMarkdown] }), syntaxHighlighting(dezHighlightStyle)]
}
