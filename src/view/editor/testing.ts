// Unit tests only: the helpers that several editor tests share.
import { isolateHistory, redo, undo } from '@codemirror/commands'
import { EditorSelection, EditorState, type Extension, type Transaction, type TransactionSpec } from '@codemirror/state'
import { EditorView, type WidgetType } from '@codemirror/view'
import { expect, vi } from 'vitest'
import { appTagText } from '../../model/chat/appTags'
import { CARRIED_USER_ASSETS_LABEL, compactionBlockText } from '../../model/chat/compaction'
import { nextMediaId } from '../../model/chat/mediaIds'
import { fontTagText, fontTagTextWithKeptMark } from '../../model/chat/fontTags'
import { mediaTagText, mediaTagTextWithKeptMark } from '../../model/chat/mediaTags'
import { HIDDEN_CLIP_PATH, HIDDEN_IMAGE_PATH, hiddenClip, hiddenImage, idImage, invokeBlock, waitBlock } from '../../model/chat/testing'
import { toolBlockText } from '../../model/chat/toolBlocks'
import type { ModelRef, Role, Section } from '../../model/chat/types'
import { displayNames } from '../../model/providers/testing'
import type { ModelDisplayNames } from '../../model/providers/types'
import { jobsWaitText, type JobResult } from '../../model/tools/jobs'
import { EDITOR_FONT_SIZE_PROPERTY } from '../../model/editorFontSize'
import type { ModelFacts } from '../modelLabel'
import { SECTION_SEP, editorContent, mergeSectionEffect, pillsField, promptAtomicRanges, promptPills, roleSeparators, sectionsField, setSectionsEffect, splitSectionEffect, toggleSectionRoleEffect, unwrapBrokenPills, type PillMetadata, type SectionModel } from '../thread/cmEditor'
import { modelDisplayNamesField, setModelDisplayNamesEffect, setStreamingSectionEffect, streamingSectionField } from '../thread/modelChip'
import { thinkingExpandedField } from '../thread/thinkingPill'
import { markdownApps } from './apps'
import { compactionBlockRules } from './compaction'
import { compactionChip } from './compactionChip'
import { markdownFonts } from './fonts'
import { markdownImages } from './images'
import { markdownMedia } from './media'
import { mentionChips } from './mentions'
import { sectionSpans } from './sectionSpans'
import { editorHistory } from './streamEnd'
import { markdownTables } from './tables'
import { markdownToolCalls } from './toolCalls'

/** A tool call block: a chip in an agent section, text in a user section. */
export const CHIP = toolBlockText({ id: 'a', name: 'model_list', status: 'success', arguments: { filter: 'gemini' }, result: 'ok' })

/** A video tag: a player in a section of either role. */
export const PLAYER = mediaTagText({ kind: 'video', id: 'a', type: 'video/webm', src: 'https://cdn.example/v.webm', url: 'https://cdn.example/v.webm', expires: null, fetchUrl: null, fetchExpires: null, other: [] })

/** An app tag: a card in a section of either role. */
export const APP_CARD = appTagText('notes')

/** An image that a mention names as `@a`. */
export const RED = idImage('/home/u/.config/dez/assets/images/red.png', 'a')

/** An audio clip from a URL that a mention names as `@b`. */
export const SONG = mediaTagText({ kind: 'audio', id: 'b', type: 'audio/mpeg', src: null, url: 'https://cdn.example/s.mp3', expires: null, fetchUrl: null, fetchExpires: null, other: [] })

/** The reference of an image that a compaction keeps out of view, with the
 *  model mark of `model` when given. */
export function keptImage(id = 'b', model?: ModelRef): string {
  return idImage(HIDDEN_IMAGE_PATH, id, true, model)
}

/** The tag of a clip (a saved one, unless `src` is given) that a
 *  compaction keeps out of view. */
export function keptClip(id = 'c', src = HIDDEN_CLIP_PATH): string {
  return mediaTagTextWithKeptMark({ kind: 'audio', id, type: 'audio/wav', src, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }, true)
}

/** The `src` of a stored TrueType font. */
export const FONT_SRC = '/home/u/.config/dez/assets/fonts/k3x9.ttf'

/** The tag of the TrueType font "Foco Bold" with the id `id`: a card in a
 *  section of either role, stored at `src`. */
export function fontTag(id: string, src: string | null = FONT_SRC): string {
  return fontTagText({ id, type: 'font/ttf', src, name: 'Foco Bold', other: [] })
}

/** The tag of a font that a compaction keeps out of view. */
export function keptFont(id: string): string {
  return fontTagTextWithKeptMark({ id, type: 'font/ttf', src: FONT_SRC, name: 'Foco Bold', other: [] }, true)
}

/** The doc of `texts`, one section each. */
export function joinSections(texts: string[]): string {
  return texts.join(`\n${SECTION_SEP}\n`)
}

/** The options of `longConversation`. */
export interface LongConversationOptions {
  /** How many messages of the user there are, each with its reply; 6
   *  unless given. */
  turns?: number
  /** How many jobs each reply starts; 1 unless given. */
  jobs?: number
  /** The length of the result of the `model_list` call of each reply; 40
   *  unless given. */
  resultChars?: number
  /** Whether the conversation starts with the sections of a compaction;
   *  false unless given. */
  compacted?: boolean
}

/** A long conversation with each part that the fields of the sections
 *  read, as the texts and the roles of its sections (for `createState`).
 *  Each reply starts with a group of calls: one intermediate
 *  `model_invoke` call for each of its jobs, and a `model_list` call. The
 *  replies then come in three forms, in turn:
 *  1. the reply waits for its jobs (`jobs_wait`), and has the hidden image
 *     and the hidden clip of each job, and text after them;
 *  2. the reply stops after its first group, so its jobs stay open;
 *  3. the reply takes over the jobs of the reply before it: its
 *     `jobs_wait` call gives the results of those jobs and of its own, and
 *     it has the hidden assets of them all.
 *  The job ids start again after each third reply, as two replies with no
 *  shared job can have the same ids.
 *
 *  Each reply ends with the parts that show in place (`shownParts`). Each
 *  message of the user has a linked picture, and names the picture of the
 *  reply before it.
 *
 *  With `compacted`, three sections come first, in the oldest layout: the
 *  compaction section (a block whose notes hold a kept image and a kept
 *  clip, then a reply of form 1), a message of the user, and the section
 *  of the carried assets of the user, with one kept image. */
export function longConversation({ turns = 6, jobs = 1, resultChars = 40, compacted = false }: LongConversationOptions = {}): { texts: string[], roles: Role[] } {
  let lastId: string | null = null
  const newId = (): string => (lastId = nextMediaId(lastId))
  let lastPicture: string | null = null
  let linkedPicture: string | null = null
  // The lines of reply `index` that show in place: a picture, a player,
  // an app card, and a table. A second picture is on a row line of the
  // table, where it stays text. A fence holds the picture, the player,
  // the card, a table, and a mention again: all text there. The last line
  // names the picture and the clip, the picture of the reply before, the
  // linked picture of the message of the user, and no asset (`@zz`, an
  // e-mail address).
  const shownParts = (index: number): string[] => {
    const name = `reply ${index + 1}`
    const before = lastPicture
    const picture = lastPicture = newId()
    const pictureText = idImage(`/home/u/.config/dez/assets/generated/images/shown-${index + 1}.png`, picture)
    const clip = newId()
    const clipText = mediaTagText({ kind: 'video', id: clip, type: 'video/webm', src: null, url: `https://cdn.example/shown-${index + 1}.webm`, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
    const inTable = idImage(`/home/u/.config/dez/assets/generated/images/cell-${index + 1}.png`, newId())
    return [
      '',
      `The picture of ${name}:`,
      pictureText,
      `The clip of ${name}:`,
      clipText,
      APP_CARD,
      '',
      `| The table of ${name} | Picture |`,
      '| --- | :-: |',
      `| A cell of ${name} with @${picture} | ${inTable} |`,
      '',
      '```',
      pictureText,
      clipText,
      APP_CARD,
      '| Code | of a table |',
      '| --- | --- |',
      `@${picture} in code`,
      '```',
      `See @${picture} and @${clip}${before === null ? '' : `, made from @${before}`}${linkedPicture === null ? '' : ` for @${linkedPicture}`}, not @zz. Mail ann@${picture}.example.`,
    ]
  }
  // A message of the user: it names the picture of the reply before it,
  // and has a linked picture, which is a picture only while its section is
  // a message of the user.
  const userMessage = (turn: number): string => {
    const named = lastPicture === null ? '' : ` Change @${lastPicture}.`
    linkedPicture = newId()
    return [`Message ${turn + 1} of the user.${named}`, idImage(`/home/u/Pictures/linked-${turn + 1}.png`, linkedPicture)].join('\n')
  }
  // The jobs of one reply: the blocks of their calls, their results, and
  // the hidden assets that they made.
  const replyJobs = (reply: number, form: number) => Array.from({ length: jobs }, (_, job) => {
    const number = form * jobs + job + 1
    const id = `j-${number.toString(36).padStart(4, '0')}`
    const prompt = `Picture ${job + 1} of reply ${reply + 1}`
    const result: JobResult = { id, tool: 'model_invoke', status: 'finished', text: 'Done.', call: { number, label: prompt } }
    return { block: invokeBlock(id, { number, id: `call_${reply}_${job}`, prompt }), result, assets: [hiddenImage(id, newId()), hiddenClip(id, newId())] }
  })
  const reply = (index: number, form: number, open: ReturnType<typeof replyJobs>): { text: string, open: ReturnType<typeof replyJobs> } => {
    const own = replyJobs(index, form)
    const list = toolBlockText({ id: `call_${index}_list`, name: 'model_list', status: 'success', arguments: { filter: `reply ${index + 1}` }, result: 'x'.repeat(resultChars) })
    const start = [`Reply ${index + 1} starts its jobs.`, ...own.map(({ block }) => block), list]
    if (form === 1) return { text: [...start, ...shownParts(index)].join('\n'), open: own }
    const waited = [...open, ...own]
    const wait = waitBlock(jobsWaitText(waited.map(({ result }) => result), 0), `call_${index}_wait`)
    return { text: [...start, '', wait, ...waited.flatMap(({ assets }) => assets).flatMap((asset) => ['', asset]), '', `Reply ${index + 1} ends.`, ...shownParts(index)].join('\n'), open: [] }
  }
  const texts: string[] = []
  const roles: Role[] = []
  if (compacted) {
    const notes = ['Notes of the compaction.', keptImage(newId()), keptClip(newId())].join('\n')
    const block = compactionBlockText({ count: 1, lastId, pictures: [] }, notes)
    texts.push(`${block}\n${reply(-1, 0, []).text}`, 'A kept message of the user.', [CARRIED_USER_ASSETS_LABEL, keptImage(newId())].join('\n'))
    roles.push('agent', 'user', 'user')
  }
  let open: ReturnType<typeof replyJobs> = []
  for (let turn = 0; turn < turns; turn++) {
    const message = userMessage(turn)
    const next = reply(turn, turn % 3, open)
    open = next.open
    texts.push(message, next.text)
    roles.push('user', 'agent')
  }
  return { texts, roles }
}

/** The selection of `ranges`: a number is a caret, a pair is an anchor and
 *  a head. */
export function selectionOf(ranges: ReadonlyArray<number | [number, number]>): EditorSelection {
  return EditorSelection.create(ranges.map((range) =>
    typeof range === 'number' ? EditorSelection.cursor(range) : EditorSelection.range(range[0], range[1])))
}

/** A state with every kind of line block (chips, players, app cards, the
 *  compaction block), images, tables, prompt pills, mention chips, and the
 *  compaction chips, whose doc is `texts`, one section each, with the
 *  roles of `roles`, the selection `ranges` (a number is a caret, a pair
 *  is an anchor and a head; no range puts the caret at the doc start), and
 *  the prompt pill metadata `pills`. The first section is `user`, or
 *  `agent` when its text starts with a compaction tag
 *  (`normalizeSectionModels` in cmEditor.ts). The sections have no model,
 *  and the models no name (`withSectionModels`, `setModelDisplayNamesEffect`). */
export function createState(texts: string[], roles: Role[], ranges: Array<number | [number, number]> = [], pills: Record<string, PillMetadata> = {}): EditorState {
  return threadState({
    doc: joinSections(texts),
    selection: ranges.length ? selectionOf(ranges) : undefined,
    sections: roles.map((role, index) => ({ id: `s${index}`, role })),
    streaming: null,
    pills: new Map(Object.entries(pills)),
  })
}

/** A state that shows `sections`, the sections of a tab of the store, as
 *  a new state of the editor shows them (`editorContent`, cmEditor.ts),
 *  with the streaming section `streaming` and the selection `selection`
 *  (the caret at the doc start unless given). It has the extensions of
 *  `createState`, and also draws the role pills and the prompt pills, so
 *  `stateAnew` gives no equal state for it: compare it with another state
 *  of this function. */
export function stateOfSections(sections: Section[], streaming: string | null = null, selection?: EditorSelection): EditorState {
  const { doc, models, pills } = editorContent(sections)
  return threadState({ doc, selection, sections: models, streaming, pills, more: [thinkingExpandedField, roleSeparators, promptPills] })
}

/** What a state of `threadState` starts with. */
interface ThreadContent {
  doc: string
  selection: EditorSelection | undefined
  sections: SectionModel[]
  streaming: string | null
  /** The names of the models; none unless given. */
  names?: ModelDisplayNames
  pills: Map<string, PillMetadata>
  /** More extensions; none unless given. */
  more?: Extension
}

// A new state with the extensions of `createState`.
function threadState({ doc, selection, sections, streaming, names, pills, more = [] }: ThreadContent): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      sectionsField.init(() => sections),
      streamingSectionField.init(() => streaming),
      names ? modelDisplayNamesField.init(() => names) : modelDisplayNamesField,
      pillsField.init(() => pills),
      unwrapBrokenPills,
      promptAtomicRanges,
      markdownToolCalls(),
      markdownMedia(),
      markdownFonts(),
      markdownApps(),
      compactionBlockRules(),
      compactionChip(),
      markdownImages(),
      markdownTables(),
      mentionChips(),
      editorHistory(),
      EditorState.allowMultipleSelections.of(true),
      more,
    ],
  })
}

/** A state of `createState` that no change made, with what `state` has
 *  now: its doc, its selection, its section models, its streaming
 *  section, the names of its models, and its prompt pills. Each field of
 *  the new state reads the whole doc: the doc goes in as a string, so the
 *  new state has a `Text` object of its own, which no cache by doc
 *  (a `WeakMap<Text, …>`, such as the tables of `tables.ts`) holds. */
export function stateAnew(state: EditorState): EditorState {
  return threadState({
    doc: state.doc.toString(),
    selection: state.selection,
    sections: state.field(sectionsField),
    streaming: state.field(streamingSectionField),
    names: state.field(modelDisplayNamesField),
    pills: state.field(pillsField),
  })
}

/** Where the first `text` at or after `from` starts in the doc of `state`,
 *  which must have it. */
export function placeOf(state: EditorState, text: string, from = 0): number {
  const index = state.doc.toString().indexOf(text, from)
  expect(index, `"${text}" in the doc, from ${from}`).toBeGreaterThanOrEqual(0)
  return index
}

/** One edit of a list of edits: its name, and the state after it. */
export type StateEdit = [name: string, apply: (state: EditorState) => EditorState]

/** The edit `name` that makes the transaction of `spec`. */
export function change(name: string, spec: (state: EditorState) => TransactionSpec): StateEdit {
  return [name, (state) => state.update(spec(state)).state]
}

/** Applies `edits` one after the other. `check` gets the start state, then
 *  the state after each edit with the name of the edit. Returns the last
 *  state. */
export function applyEdits(start: EditorState, edits: readonly StateEdit[], check: (state: EditorState, name: string) => void): EditorState {
  let state = start
  check(state, 'the start')
  for (const [name, apply] of edits) {
    state = apply(state)
    check(state, name)
  }
  return state
}

/** A check for `applyEdits`: what `read` gives of the state is what it
 *  gives of a new state with the same content (`stateAnew`). So a field
 *  that keeps parts of its value over a change must end with the value of
 *  a field that read the whole doc. */
export function sameAsNewState(read: (state: EditorState) => unknown): (state: EditorState, name: string) => void {
  return (state, name) => expect(read(state), name).toStrictEqual(read(stateAnew(state)))
}

/** The edits of a state of `longConversation` (6 turns or more; with its
 *  `compacted`, when `compacted`) that a field which reads the sections
 *  must follow: each kind of change that can give a section a new text, a
 *  new role, a new place, or a new neighbor. An edit finds its place by
 *  the text of the conversation, so the order of the list counts. */
export function conversationEdits(compacted = false): StateEdit[] {
  const sectionOf = (state: EditorState, text: string): number => {
    const pos = placeOf(state, text)
    return sectionSpans(state).findIndex(({ from, to }) => pos >= from && pos <= to)
  }
  const toggle = (name: string, text: string): StateEdit => change(name, (state) => ({ effects: toggleSectionRoleEffect.of({ id: state.field(sectionsField)[sectionOf(state, text)].id }) }))
  // The start of the block of the call `callId`, and the end of its last
  // line.
  const blockStart = (state: EditorState, callId: string): number => state.doc.lineAt(placeOf(state, `id="${callId}"`)).from
  const blockEnd = (state: EditorState, callId: string): number => state.doc.lineAt(placeOf(state, '</dez:tool>', blockStart(state, callId))).to
  // The first line after `text` that starts with `start`, with the line
  // break before it.
  const lineAfter = (state: EditorState, text: string, start: string): { from: number, to: number } => {
    const from = placeOf(state, `\n${start}`, placeOf(state, text))
    return { from, to: state.doc.lineAt(from + 1).to }
  }
  const imageLineAfter = (state: EditorState, text: string): { from: number, to: number } => lineAfter(state, text, '![')
  // The first mention of the last line of the shown parts after `text`.
  const mentionAfter = (state: EditorState, text: string): string => {
    const at = placeOf(state, 'See @', placeOf(state, text)) + 'See '.length
    return /^@[a-z]+/.exec(state.sliceDoc(at, at + 8))?.[0] ?? ''
  }
  // The place of the first separator after `text`.
  const separatorAfter = (state: EditorState, text: string): number => placeOf(state, SECTION_SEP, placeOf(state, text))
  // Its own undo step, so that an undo takes back this change alone.
  const alone = isolateHistory.of('full')
  const undone: StateEdit = ['an undo of it', (state) => runCommand(state, undo).state]
  const redone: StateEdit = ['a redo of it', (state) => runCommand(state, redo).state]

  const edits: StateEdit[] = [
    change('a token at the doc end', (state) => ({ changes: { from: state.doc.length, insert: ' and a token' } })),
    change('a key in a reply with hidden assets', (state) => ({ changes: { from: placeOf(state, 'Reply 1 ends'), insert: 'x' } })),
    change('a key in a later message of the user', (state) => ({ changes: { from: placeOf(state, 'Message 5'), insert: 'x' } })),
    change('a key at the start of the second line', (state) => ({ changes: { from: state.doc.line(2).from, insert: 'x' } })),
    change('a blank line above the first chip of a reply', (state) => ({ changes: { from: blockStart(state, 'call_3_0'), insert: '\n' } })),
    change('text between two chips of a group', (state) => ({ changes: { from: blockStart(state, 'call_3_list'), insert: 'Between.\n' } })),
    // Reply 3 took over the jobs of reply 2: the chips of reply 2 show
    // what reply 3 holds.
    change('a delete of a hidden asset of a job of an earlier reply', (state) => ({ changes: imageLineAfter(state, 'id="call_2_wait"'), annotations: alone })),
    undone,
    redone,
    change('a delete of the results of the jobs of an earlier reply', (state) => ({ changes: { from: blockStart(state, 'call_2_wait'), to: blockEnd(state, 'call_2_wait') }, annotations: alone })),
    undone,
    toggle('the reply that started those jobs turns to a message of the user', 'Reply 2 starts'),
    toggle('and back to a reply', 'Reply 2 starts'),
    change('a split of a reply before its results', (state) => ({
      changes: { from: blockStart(state, 'call_0_wait'), insert: `${SECTION_SEP}\n` },
      effects: splitSectionEffect.of({ afterIndex: sectionOf(state, 'Reply 1 starts'), newId: 'split' }),
      annotations: alone,
    })),
    change('the new section turns to a reply', () => ({ effects: toggleSectionRoleEffect.of({ id: 'split' }) })),
    undone,
    redone,
    change('a merge of the two', (state) => ({
      changes: { from: blockStart(state, 'call_0_wait') - `${SECTION_SEP}\n`.length, to: blockStart(state, 'call_0_wait') },
      effects: mergeSectionEffect.of({ removeIndex: sectionOf(state, 'id="call_0_wait"') }),
    })),
    change('a stream in the last section', (state) => ({ effects: setStreamingSectionEffect.of(state.field(sectionsField).at(-1)?.id ?? null) })),
    change('a call that runs in the stream', (state) => ({
      changes: { from: state.doc.length, insert: `\n${toolBlockText({ id: 'call_runs', name: 'model_list', status: 'running', arguments: { filter: 'new' }, result: '' })}` },
    })),
    change('the end of the stream', () => ({ effects: setStreamingSectionEffect.of(null) })),
    change('a model for the assets of a reply', (state) => ({
      effects: setSectionsEffect.of(state.field(sectionsField).map((section, index) => index === sectionOf(state, 'Reply 1 starts') ? { ...section, model: { providerId: 'studio', modelId: 'paint' } } : section)),
    })),
    change('a name for that model', () => ({ effects: setModelDisplayNamesEffect.of(displayNames({ 'studio/paint': 'Paint Pro' })) })),
    change('no line break before a separator', (state) => ({ changes: { from: separatorAfter(state, 'Reply 1 ends') - 1, to: separatorAfter(state, 'Reply 1 ends') } })),
    change('no line break after it', (state) => ({ changes: { from: separatorAfter(state, 'Reply 1 ends') + 1, to: separatorAfter(state, 'Reply 1 ends') + 2 } })),
    change('the two line breaks again', (state) => {
      const separator = separatorAfter(state, 'Reply 1 ends')
      return { changes: [{ from: separator, insert: '\n' }, { from: separator + 1, insert: '\n' }] }
    }),
    // The paste has the text of reply 1, so two sections have the same
    // text and the same job ids.
    change('a paste of a message and of a copy of a reply at the doc end', (state) => {
      const reply = sectionSpans(state)[sectionOf(state, 'Reply 1 starts')]
      return { changes: { from: state.doc.length, insert: `\n${SECTION_SEP}\nA pasted message.\n${SECTION_SEP}\n${state.sliceDoc(reply.from, reply.to)}` } }
    }),
    change('the copy turns to a reply', (state) => ({ effects: toggleSectionRoleEffect.of({ id: state.field(sectionsField).at(-1)?.id ?? '' }) })),
    change('a delete of a whole reply', (state) => {
      const index = sectionOf(state, 'Reply 4 starts')
      const spans = sectionSpans(state)
      return { changes: { from: spans[index - 1].to, to: spans[index].to }, effects: mergeSectionEffect.of({ removeIndex: index }), annotations: alone }
    }),
    undone,
    // Reply 1, the message after it, and reply 2 name this picture. The
    // copy of reply 1 at the doc end still has it, which gives no chip to
    // a section before it.
    change('a delete of a picture that later sections name', (state) => ({ changes: lineAfter(state, 'The picture of reply 1:', '!['), annotations: alone })),
    undone,
    change('a key in a cell of a table', (state) => ({ changes: { from: placeOf(state, 'A cell of reply 2'), insert: 'x' } })),
    // The lines are no table now: the picture of the row line shows.
    change('a delete of the delimiter row of a table', (state) => ({ changes: lineAfter(state, 'The table of reply 2', '| ---'), annotations: alone })),
    undone,
    // The fence ends at the start of the fence of the reply: the parts
    // above that line are code now, the parts of the old code show, and
    // the old end of the fence starts code to the end of the reply.
    change('a code fence above the shown parts of a reply', (state) => ({ changes: { from: placeOf(state, 'The picture of reply 3:'), insert: '```\n' }, annotations: alone })),
    undone,
    toggle('a message of the user with a linked picture turns to a reply', 'Message 3'),
    toggle('and back to a message', 'Message 3'),
    change('a mention of an earlier asset, typed in a message of the user', (state) => ({ changes: { from: placeOf(state, 'Message 6'), insert: `${mentionAfter(state, 'Reply 2 starts')} ` } })),
    change('a mention at the doc end', (state) => ({ changes: { from: state.doc.length, insert: ` Also ${mentionAfter(state, 'Reply 4 starts')}.` } })),
    // No table decoration can move with this change: two sections have a
    // new text, and the row of the table has one more pipe.
    change('a key in a reply and a new pipe in a table of another reply, at once', (state) => ({
      changes: [{ from: placeOf(state, 'Reply 2 starts'), insert: 'x' }, { from: placeOf(state, 'A cell of reply 5'), insert: 'new | ' }],
    })),
    // The message and its linked picture are body rows now.
    change('a table at the start of a message of the user', (state) => ({ changes: { from: placeOf(state, 'Message 4'), insert: '| a | b |\n| --- | --- |\n' } })),
    change('a key in a row of that table', (state) => ({ changes: { from: placeOf(state, 'Message 4'), insert: 'x' } })),
  ]
  if (!compacted) return edits
  return [
    ...edits,
    change('a key in the notes of the compaction', (state) => ({ changes: { from: placeOf(state, 'Notes of the compaction'), insert: 'x' } })),
    change('a delete of a kept asset of the notes', (state) => ({ changes: imageLineAfter(state, 'Notes of the compaction') })),
    change('a delete of a kept asset of the user', (state) => ({ changes: imageLineAfter(state, CARRIED_USER_ASSETS_LABEL) })),
    toggle('the reply after the kept assets turns to a message of the user', 'Reply 1 starts'),
    // The first line is no tag now, so the doc has no compaction block.
    change('text before the tag of the compaction block', () => ({ changes: { from: 0, insert: 'x' }, annotations: alone })),
    undone,
  ]
}

/** `state` with `models[i]` as the model of section `i`; a section with no
 *  entry keeps its model. */
export function withSectionModels(state: EditorState, models: ReadonlyArray<ModelRef | undefined>): EditorState {
  const sections = state.field(sectionsField).map((section, index) => {
    const model = models[index]
    return model ? { ...section, model } : section
  })
  return state.update({ effects: setSectionsEffect.of(sections) }).state
}

/** Each decoration of `state` that no view plugin draws, as its range and
 *  its spec (its widget, its class): the inner ones, then the outer ones
 *  (the cells of the tables). */
export function drawnDecorations(state: EditorState): Array<{ from: number, to: number, spec: Readonly<Record<string, unknown>> }> {
  const drawn: Array<{ from: number, to: number, spec: Readonly<Record<string, unknown>> }> = []
  for (const source of [...state.facet(EditorView.decorations), ...state.facet(EditorView.outerDecorations)]) {
    if (typeof source === 'function') continue
    for (const cursor = source.iter(); cursor.value; cursor.next()) drawn.push({ from: cursor.from, to: cursor.to, spec: cursor.value.spec })
  }
  return drawn
}

/** The range of each block wrapper of `state` that no view plugin draws
 *  (the box of a table). */
export function drawnWrappers(state: EditorState): Array<{ from: number, to: number }> {
  const drawn: Array<{ from: number, to: number }> = []
  for (const source of state.facet(EditorView.blockWrappers)) {
    if (typeof source === 'function') continue
    for (const cursor = source.iter(); cursor.value; cursor.next()) drawn.push({ from: cursor.from, to: cursor.to })
  }
  return drawn
}

/** The widgets of the decorations of `state` that no view plugin draws. */
export function drawnWidgets(state: EditorState): WidgetType[] {
  return drawnDecorations(state).flatMap(({ spec }) => spec.widget ? [spec.widget as WidgetType] : [])
}

/** The parts of an image or player widget (`ImageWidget`, `MediaWidget`)
 *  that the tests read: a widget with no `model` is no asset. */
type DrawnAssetWidget = WidgetType & Partial<{ id: string | null, tag: { id: string | null }, model: ModelFacts | null }>

/** The id of each image or player that `state` draws in place of its text
 *  (the widgets with a `model`), with what `read` gives of its widget. */
function drawnAssetWidgets<T>(state: EditorState, read: (widget: DrawnAssetWidget) => T): Array<[string | null, T]> {
  return drawnWidgets(state).flatMap((widget) => {
    const asset = widget as DrawnAssetWidget
    return asset.model === undefined ? [] : [[asset.tag?.id ?? asset.id ?? null, read(asset)]]
  })
}

/** The id of each image or player that `state` draws in place of its text,
 *  with the name that its model label shows (null for no label). */
export function drawnAssetModels(state: EditorState): Array<[string | null, string | null]> {
  return drawnAssetWidgets(state, (asset) => asset.model?.name ?? null)
}

/** The id of each image or player that `state` draws in place of its text,
 *  with the height in px that CodeMirror takes for its line while it has
 *  not drawn it (`estimatedHeight` of `ImageWidget` and `MediaWidget`). */
export function drawnAssetHeights(state: EditorState): Array<[string | null, number]> {
  return drawnAssetWidgets(state, (asset) => asset.estimatedHeight)
}

/** Makes `px` the editor font size that `editorSizePx` (cmEditor.ts)
 *  reads: the inline style of `<html>`, in a document that the unit tests
 *  do not have. `vi.unstubAllGlobals()` takes it away again. */
export function stubEditorFontSize(px: number): void {
  const getPropertyValue = (name: string): string => name === EDITOR_FONT_SIZE_PROPERTY ? `${px}px` : ''
  vi.stubGlobal('document', { documentElement: { style: { getPropertyValue } } })
}

/** Runs a key command on a fake view; the next state is unchanged when the
 *  command does not handle the key. */
export function runCommand(state: EditorState, command: (view: EditorView) => boolean): { handled: boolean, state: EditorState } {
  let next = state
  const view = {
    get state() {
      return next
    },
    dispatch(...specs: [Transaction] | TransactionSpec[]) {
      next = 'startState' in specs[0] ? specs[0].state : next.update(...specs as TransactionSpec[]).state
    },
  } as EditorView
  const handled = command(view)
  return { handled, state: next }
}
