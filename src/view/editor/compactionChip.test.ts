import { EditorState, type TransactionSpec } from '@codemirror/state'
import { EditorView, type Decoration, type DecorationSet, type WidgetType } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { CARRIED_USER_ASSETS_LABEL, COMPACTION_END_LINE, compactionBlockText, compactionTagText } from '../../model/chat/compaction'
import type { ShownPicture } from '../../model/chat/shownPictures'
import { HIDDEN_CLIP_PATH } from '../../model/chat/testing'
import type { ModelRef, Role } from '../../model/chat/types'
import { displayNames } from '../../model/providers/testing'
import { SECTION_SEP, sectionsField, toggleSectionRoleEffect } from '../thread/cmEditor'
import { setModelDisplayNamesEffect } from '../thread/modelChip'
import type { PanelAsset } from './toolCalls'
import { addClipLengthsEffect, compactionChip, compactionChipData, keptFilterState, openCompactionChips, setKeptFilterEffect, showKeptAssetEffects, toggleCompactionChipEffect, type CompactionChipData } from './compactionChip'
import { NO_FILTER, type KeptAssetsFilter } from './keptAssetsFilter'
import { CHIP, PLAYER, createState, drawnAssetModels, drawnWidgets, keptClip, keptFont, keptImage, placeOf, withSectionModels } from './testing'

const PICTURES: ShownPicture[] = [{ file: 'f1.png', label: 'asset_view: the sheet of the video clip @d.', width: 64, height: 48, bytes: 300 }]
const SHOWN = '![id=s](/home/u/.config/dez/assets/images/shown.png)'
const LINKED_CLIP = '/home/u/Music/linked.wav'

interface TagOptions {
  count?: number
  dropped?: number
  pictures?: ShownPicture[]
  linked?: string[]
}

/** A compacted conversation in the layout of an older Dez, with the tag
 *  `count`, `dropped`, `pictures`, and `linked`: the block with the notes
 *  `notes`, a kept message of the user, the section of the carried
 *  assets of the user (`carried`), and then one section for each role and
 *  text of `later`. */
function compactedState(notes: string[], carried: string[], { count = 1, dropped, pictures = [], linked }: TagOptions = {}, later: Array<[Role, string]> = []): EditorState {
  const block = compactionBlockText({ count, lastId: 'z', dropped, pictures, linked }, notes.join('\n'))
  return createState([block, 'Ask.', [CARRIED_USER_ASSETS_LABEL, ...carried].join('\n'), ...later.map(([, text]) => text)], ['agent', 'user', 'user', ...later.map(([role]) => role)])
}

type ChipsWidget = WidgetType & { data: CompactionChipData }

/** The widget of the chips that `state` draws, if it draws them. */
function chipsWidget(state: EditorState): ChipsWidget | undefined {
  return drawnWidgets(state).find((widget): widget is ChipsWidget => 'data' in widget)
}

/** The decorations of the chips of `state`: the set that holds their
 *  widget, or null for a state with no chips. The state field of the
 *  chips gives the editor its value as it is, so a state has the same set
 *  object as the state before it when the chips were not built again. */
function chipSet(state: EditorState): DecorationSet | null {
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === 'function') continue
    for (const cursor = source.iter(); cursor.value; cursor.next()) {
      const widget = cursor.value.spec.widget as WidgetType | undefined
      if (widget && 'data' in widget) return source
    }
  }
  return null
}

/** Each asset of the chip as its kind, its id, and, for a clip, whether a
 *  linked file counts for its player (`linkedSrc`). */
function assetSummaries(assets: readonly PanelAsset[]): string[] {
  return assets.map((asset) => {
    if (asset.kind === 'image') return `image ${asset.id}`
    if (asset.kind === 'font') return `font ${asset.tag.id}`
    return `${asset.tag.kind} ${asset.tag.id} ${asset.linkedSrc ? 'linked' : 'unlinked'}`
  })
}

/** The decorations of the state that are not drawn by a view plugin and
 *  that `keep` takes, as [from, to]: a widget has no doc text of its own
 *  (from = to). */
function decorationRanges(state: EditorState, keep: (from: number, spec: Decoration['spec']) => boolean): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === 'function') continue
    for (const cursor = source.iter(); cursor.value; cursor.next()) {
      if (keep(cursor.from, cursor.value.spec)) ranges.push([cursor.from, cursor.to])
    }
  }
  return ranges
}

describe('compactionChipData', () => {
  it('gives the count of the tag, every asset of the block and the kept assets of the user in doc order, and the pictures of the tag', () => {
    const notes = ['Notes.', '', keptImage('k'), '', keptClip('l'), '', keptClip('n', LINKED_CLIP), '', keptClip('o', '/home/u/Music/other.wav'), '', SHOWN]
    const state = compactedState(notes, [keptClip('m'), keptImage('u'), SHOWN], { count: 3, pictures: PICTURES, linked: [LINKED_CLIP] })
    const data = compactionChipData(state)

    expect(data?.count).toBe(3)
    // In the block, a linked file counts only for a clip whose src the tag
    // lists. In the carried assets of the user (an older Dez), it counts
    // for every clip. An asset of the user with no kept mark shows at its
    // place.
    expect(assetSummaries(data?.assets ?? [])).toStrictEqual(['image k', 'audio l unlinked', 'audio n linked', 'audio o unlinked', 'image s', 'audio m linked', 'image u'])
    expect(data?.pictures).toStrictEqual(PICTURES)
  })

  it('gives the assets part of the notes and every other part, each for people', () => {
    const notes = ['## Summary', 'Did a thing with @k.', '', '## Assets of the conversation', `The picture @k. ${keptImage('k')}`, '', '## Next steps', 'Go on.']
    const data = compactionChipData(compactedState(notes, []))

    expect(data?.assetsText).toBe('The picture @k. [image @k]')
    expect(data?.summary).toBe('## Summary\nDid a thing with @k.\n\n## Next steps\nGo on.')
  })

  it('gives chips with nothing in them for a compaction that kept nothing and wrote no notes', () => {
    expect(compactionChipData(compactedState([], [SHOWN]))).toStrictEqual({ count: 1, dropped: null, assets: [], pictures: [], assetsText: '', summary: '' })
  })

  it('gives the count of the dropped assets of the tag, also 0, and null for a tag that does not tell it', () => {
    const dropped = (count?: number) => compactionChipData(compactedState(['Notes.'], [], { dropped: count }))?.dropped

    expect([dropped(5), dropped(0), dropped()]).toStrictEqual([5, 0, null])
  })

  it('reads a block of the old form, whose notes run to the end of the section', () => {
    const tag = compactionTagText({ count: 2, lastId: 'z', pictures: [] }).replace(/>$/, '/>')
    const state = createState([`${tag}\nNotes.\n\n${keptImage('k')}`, 'Ask.'], ['agent', 'user'])

    expect(compactionChipData(state)).toStrictEqual({ count: 2, dropped: null, assets: [{ kind: 'image', path: expect.any(String), id: 'k', linked: false, model: null, earlierJob: null }], pictures: [], assetsText: '', summary: 'Notes.\n\n[image @k]' })
  })

  it('gives null for a doc with no compaction tag, and after a change takes the tag away', () => {
    const state = compactedState(['Notes.'], [keptImage('u')])
    const untagged = state.update({ changes: { from: 0, to: state.doc.line(2).from } }).state

    expect(compactionChipData(createState(['Notes.', 'Ask.'], ['user', 'user']))).toBeNull()
    expect(compactionChipData(untagged)).toBeNull()
  })
})

describe('the compaction chips', () => {
  it('are a block at the end of the tag line, in place of the other lines of the block, only while the doc starts with a tag', () => {
    const state = compactedState(['Notes.', 'More notes.'], [])
    const tagLine = state.doc.line(1)
    const blockEnd = state.doc.line(4).to
    const isBlock = (_from: number, spec: Decoration['spec']) => spec.block === true

    expect(decorationRanges(state, isBlock)).toStrictEqual([[tagLine.to, tagLine.to], [tagLine.to + 1, blockEnd]])
    expect(decorationRanges(createState(['Notes.', 'Ask.'], ['user', 'user']), isBlock)).toStrictEqual([])
  })

  it('draw nothing else for the text of the block: no image, player, or tool call chip', () => {
    const state = compactedState(['Notes.', '', SHOWN, '', keptImage('k'), '', PLAYER, '', CHIP], [])
    const tagLine = state.doc.line(1)
    const blockEnd = state.doc.toString().indexOf(COMPACTION_END_LINE) + COMPACTION_END_LINE.length

    expect(decorationRanges(state, (from) => from < blockEnd)).toStrictEqual([[tagLine.to, tagLine.to], [tagLine.to + 1, blockEnd]])
  })

  // Dez cannot know where the notes of a damaged block (a tag with no end
  // line) end, so the user sees its lines, and an image there is drawn.
  it('hide no line of a damaged block, and leave the assets after its tag line in view', () => {
    const tag = compactionTagText({ count: 1, lastId: 'z', pictures: [] })
    const state = createState([`${tag}\nNotes.\n\n${SHOWN}`, 'Ask.'], ['agent', 'user'])
    const tagLine = state.doc.line(1)

    // The chips at the end of the tag line, and no hidden lines after it.
    expect(decorationRanges(state, (from) => from <= tagLine.to + 1)).toStrictEqual([[tagLine.to, tagLine.to]])
    expect(drawnAssetModels(state)).toStrictEqual([['s', null]])
    expect(compactionChipData(state)).toMatchObject({ count: 1, assets: [], summary: '' })
  })

  it('start closed, and a toggle opens and closes the panel of one chip over doc changes', () => {
    const state = compactedState(['Notes.', '', keptImage('k')], [])
    const opened = state.update({ effects: toggleCompactionChipEffect.of('summary') }).state
    const typed = opened.update({ changes: { from: opened.doc.length, insert: ' More.' } }).state
    const both = typed.update({ effects: toggleCompactionChipEffect.of('assets') }).state

    expect(openCompactionChips(state)).toStrictEqual({ assets: false, summary: false })
    expect(openCompactionChips(typed)).toStrictEqual({ assets: false, summary: true })
    expect(openCompactionChips(both)).toStrictEqual({ assets: true, summary: true })
    expect(openCompactionChips(both.update({ effects: toggleCompactionChipEffect.of('summary') }).state)).toStrictEqual({ assets: true, summary: false })
  })

  // The model of the compaction wrote the notes, not the assets in them.
  it('label a kept asset only by its model mark, not by the model of the compaction, and follow the names', () => {
    const notes = ['Notes.', '', keptImage('k', { providerId: 'studio', modelId: 'paint' }), '', keptClip('l')]
    const state = withSectionModels(compactedState(notes, []), [{ providerId: 'mock', modelId: 'alpha' }])
    const named = state.update({ effects: setModelDisplayNamesEffect.of(displayNames({ 'studio/paint': 'Paint Pro', 'mock/alpha': 'Alpha One' })) }).state
    // The labels of the assets of the drawn chips.
    const labels = (each: EditorState) => chipsWidget(each)?.data.assets.map((asset) => asset.kind === 'font' ? null : asset.model?.name ?? null) ?? []

    expect(labels(state)).toStrictEqual(['paint', null])
    expect(labels(named)).toStrictEqual(['Paint Pro', null])
  })

  // A rebuild of the same tab (ThreadEditor.vue) gives the new state the
  // open panels of the old one.
  it('start with the panels that the extension gets open', () => {
    const state = EditorState.create({ extensions: compactionChip({ assets: true, summary: false }) })

    expect(openCompactionChips(state)).toStrictEqual({ assets: true, summary: false })
  })
})

describe('the filter of the kept assets', () => {
  const OTHER_CLIP_PATH = HIDDEN_CLIP_PATH.replace('one.wav', 'two.wav')
  // The rows: the image k, the clip l, the font f, the clip m.
  const NOTES = ['Notes.', '', keptImage('k'), '', keptClip('l'), '', keptFont('f'), '', keptClip('m', OTHER_CLIP_PATH)]
  const IMAGES: KeptAssetsFilter = { ...NO_FILTER, kind: 'image' }

  /** Whether the assets panel is open, and the filter, after the effects
   *  of a jump to the kept asset at `row` of `state`. */
  function afterJump(state: EditorState, row: number): [boolean, KeptAssetsFilter] {
    const next = state.update({ effects: showKeptAssetEffects(state, row) }).state
    return [openCompactionChips(next).assets, keptFilterState(next).filter]
  }

  it('keeps the filter and the lengths that came over doc changes and the open state', () => {
    const state = compactedState(NOTES, [])
    const filtered = state.update({ effects: [setKeptFilterEffect.of(IMAGES), addClipLengthsEffect.of(new Map([[HIDDEN_CLIP_PATH, 2.5]]))] }).state
    const typed = filtered.update({ changes: { from: filtered.doc.length, insert: ' More.' }, effects: toggleCompactionChipEffect.of('assets') }).state
    const more = typed.update({ effects: addClipLengthsEffect.of(new Map([[OTHER_CLIP_PATH, null]])) }).state

    expect(keptFilterState(state)).toStrictEqual({ filter: NO_FILTER, lengths: new Map() })
    expect(keptFilterState(more)).toStrictEqual({ filter: IMAGES, lengths: new Map([[HIDDEN_CLIP_PATH, 2.5], [OTHER_CLIP_PATH, null]]) })
  })

  it('lets a jump open the panel, and clear the filter only when it hides the asset', () => {
    const images = compactedState(NOTES, []).update({ effects: setKeptFilterEffect.of(IMAGES) }).state
    const open = images.update({ effects: toggleCompactionChipEffect.of('assets') }).state

    expect(afterJump(images, 0)).toStrictEqual([true, IMAGES])
    expect(afterJump(images, 1)).toStrictEqual([true, NO_FILTER])
    expect(showKeptAssetEffects(open, 0)).toStrictEqual([])
    expect(afterJump(open, 2)).toStrictEqual([true, NO_FILTER])
  })

  it('lets a jump clear a length limit that hides a clip whose length Dez did not read', () => {
    const limit: KeptAssetsFilter = { ...NO_FILTER, kind: 'audio', maxSeconds: 5 }
    const limited = compactedState(NOTES, []).update({ effects: [setKeptFilterEffect.of(limit), addClipLengthsEffect.of(new Map([[HIDDEN_CLIP_PATH, 2]]))] }).state

    expect(afterJump(limited, 1)).toStrictEqual([true, limit])
    expect(afterJump(limited, 3)).toStrictEqual([true, NO_FILTER])
  })

  // The slider shows a shortest length past the end of the track at the
  // end: the list then shows a clip there, and a jump to it needs no clear.
  it('lets a jump keep a length limit that the track puts where the list shows the clip', () => {
    const limit: KeptAssetsFilter = { ...NO_FILTER, kind: 'audio', minSeconds: 6 }
    const limited = compactedState(NOTES, []).update({ effects: [setKeptFilterEffect.of(limit), addClipLengthsEffect.of(new Map([[HIDDEN_CLIP_PATH, 2], [OTHER_CLIP_PATH, null]]))] }).state

    expect(afterJump(limited, 1)).toStrictEqual([true, limit])
    expect(afterJump(limited, 3)).toStrictEqual([true, NO_FILTER])
  })
})

// CodeMirror keeps the DOM of the chips while `eq` of their widget holds:
// a part that the compare does not read stays stale on the screen.
describe('the compare of the chips of two states (CompactionChipsWidget.eq)', () => {
  const PAINT: ModelRef = { providerId: 'studio', modelId: 'paint' }
  const NOTES = ['## Summary', 'Did a thing.', '', '## Assets of the conversation', `The picture @k. ${keptImage('k', PAINT)}`, '', keptClip('l'), '', keptClip('n', LINKED_CLIP)]
  const OPTIONS: TagOptions = { count: 2, dropped: 3, pictures: PICTURES, linked: [LINKED_CLIP] }
  const CARRIED = [keptImage('u')]

  /** Whether CodeMirror keeps the drawn chips of `before` for `after`. */
  function keepsChips(before: EditorState, after: EditorState): boolean {
    const [drawn, next] = [chipsWidget(before), chipsWidget(after)]
    if (!drawn || !next) throw new Error('A state draws no compaction chips.')
    return next.eq(drawn)
  }

  it('draws the chips again for a change of each part of their data', () => {
    const [picture] = PICTURES
    const withNotes = (from: string, to: string) => compactedState(NOTES.map((line) => line.replace(from, to)), CARRIED, OPTIONS)
    const withTag = (options: TagOptions) => compactedState(NOTES, CARRIED, { ...OPTIONS, ...options })
    const base = compactedState(NOTES, CARRIED, OPTIONS)
    const changed: Record<string, EditorState> = {
      'the count of the compactions': withTag({ count: 3 }),
      'the count of the dropped assets': withTag({ dropped: 4 }),
      'no count of the dropped assets': withTag({ dropped: undefined }),
      'the file of a picture': withTag({ pictures: [{ ...picture, file: 'f2.png' }] }),
      'the label of a picture': withTag({ pictures: [{ ...picture, label: 'asset_view: the image @e.' }] }),
      'the width of a picture': withTag({ pictures: [{ ...picture, width: 65 }] }),
      'the height of a picture': withTag({ pictures: [{ ...picture, height: 49 }] }),
      'the byte count of a picture': withTag({ pictures: [{ ...picture, bytes: 301 }] }),
      'no size of a picture': withTag({ pictures: [{ file: picture.file, label: picture.label }] }),
      'one more picture': withTag({ pictures: [picture, { ...picture, file: 'f2.png' }] }),
      'no picture': withTag({ pictures: [] }),
      'the summary': withNotes('Did a thing.', 'Did two things.'),
      'the text of the assets': withNotes('The picture @k.', 'The drawing @k.'),
      'one more kept asset': compactedState(NOTES, [...CARRIED, keptImage('v')], OPTIONS),
      'one kept asset less': compactedState(NOTES, [], OPTIONS),
      'the id of an image': compactedState(NOTES, [keptImage('w')], OPTIONS),
      'the file of an image': compactedState(NOTES, [keptImage('u').replace('one.png', 'two.png')], OPTIONS),
      'the model of an image': withNotes(keptImage('k', PAINT), keptImage('k', { providerId: 'studio', modelId: 'draw' })),
      'the name of a model': base.update({ effects: setModelDisplayNamesEffect.of(displayNames({ 'studio/paint': 'Paint Pro' })) }).state,
      'the file of a clip': withNotes(keptClip('l'), keptClip('l', HIDDEN_CLIP_PATH.replace('one.wav', 'two.wav'))),
      'the id of a clip': withNotes(keptClip('l'), keptClip('m')),
      'a linked file of a clip that the tag does not list': withTag({ linked: [] }),
    }

    expect(Object.entries(changed).filter(([, state]) => keepsChips(base, state)).map(([name]) => name)).toStrictEqual([])
  })

  it('keeps the chips for a new state of the same doc, and for text after the block', () => {
    const base = compactedState(NOTES, CARRIED, OPTIONS)

    expect(keepsChips(base, compactedState(NOTES, CARRIED, OPTIONS))).toBe(true)
    expect(keepsChips(base, compactedState(NOTES, CARRIED, OPTIONS, [['agent', 'A reply.']]))).toBe(true)
    expect(keepsChips(base, base.update({ changes: { from: placeOf(base, 'Ask.'), insert: 'Now: ' } }).state)).toBe(true)
  })
})

describe('the chips of a state after a change', () => {
  // The first reply ends the sections that the chips read.
  const LATER: Array<[Role, string]> = [['agent', 'A reply.'], ['user', 'Next.'], ['agent', 'The last reply.']]

  function start(): EditorState {
    return compactedState(['Notes.', '', keptImage('k')], [keptImage('u')], {}, LATER)
  }

  /** The ids of the images that the drawn chips of `state` hold. */
  function imageIds(state: EditorState): Array<string | null> {
    return (chipsWidget(state)?.data.assets ?? []).map((asset) => asset.kind === 'image' ? asset.id : null)
  }

  /** The ranges of the decorations of the chips of `state`, as [from,
   *  to]; none for a state with no chips. */
  function chipRanges(state: EditorState): Array<[number, number]> {
    const ranges: Array<[number, number]> = []
    const set = chipSet(state)
    if (set) for (const cursor = set.iter(); cursor.value; cursor.next()) ranges.push([cursor.from, cursor.to])
    return ranges
  }

  /** The chips of `state` are those of a new state of its doc and its
   *  section models, which are what a read of that doc gives. */
  function expectTrueChips(state: EditorState, name: string): void {
    const fresh = EditorState.create({ doc: state.doc, extensions: [sectionsField.init(() => state.field(sectionsField)), compactionChip()] })
    expect(chipsWidget(state)?.data ?? null, name).toStrictEqual(compactionChipData(fresh))
    expect(chipRanges(state), name).toStrictEqual(chipRanges(fresh))
  }

  // A token of a reply and a key in a message are the most frequent
  // changes: they must not read the block and its assets again.
  it('are not built again for a change after the sections that they read', () => {
    const state = start()
    const chips = chipSet(state)
    const reply = placeOf(state, 'A reply.')
    const changes: Record<string, TransactionSpec> = {
      'a token at the doc end': { changes: { from: state.doc.length, insert: ' More.' } },
      'a key in a later message': { changes: { from: placeOf(state, 'Next.'), insert: 'x' } },
      'an edit of the first reply that leaves text in it': { changes: { from: reply, to: reply + 'A reply'.length, insert: 'An answer' } },
      'a new section at the doc end': { changes: { from: state.doc.length, insert: `\n${SECTION_SEP}\nAnd more.` } },
      'a merge of two later sections': { changes: { from: placeOf(state, 'Next.') - 3, to: placeOf(state, 'Next.') } },
      'the other role for a later section': { effects: toggleSectionRoleEffect.of({ id: state.field(sectionsField)[4].id }) },
      'a move of the caret': { selection: { anchor: 3 } },
    }
    const builtAgain = Object.entries(changes).filter(([, spec]) => chipSet(state.update(spec).state) !== chips).map(([name]) => name)

    expect(chips).not.toBeNull()
    expect(builtAgain).toStrictEqual([])
    for (const [name, spec] of Object.entries(changes)) expectTrueChips(state.update(spec).state, name)
  })

  it('follow a change in a section that they read', () => {
    const state = start()
    const noted = state.update({ changes: { from: placeOf(state, 'Notes.'), insert: 'More ' } }).state
    const carried = state.update({ changes: { from: placeOf(state, keptImage('u')), insert: `${keptImage('v')}\n` } }).state
    const dropped = state.update({ changes: { from: placeOf(state, keptImage('u')), to: placeOf(state, keptImage('u')) + keptImage('u').length } }).state
    const untagged = state.update({ changes: { from: 0, insert: 'x' } }).state

    expect(imageIds(state)).toStrictEqual(['k', 'u'])
    expect(chipsWidget(noted)?.data.summary).toBe('More Notes.\n\n[image @k]')
    expect(imageIds(carried)).toStrictEqual(['k', 'v', 'u'])
    expect(imageIds(dropped)).toStrictEqual(['k'])
    expect(chipsWidget(untagged)).toBeUndefined()
    for (const [name, each] of Object.entries({ noted, carried, dropped, untagged })) expectTrueChips(each, name)
  })

  // A blank section ends the run of the carried assets as little as it
  // ends the compaction message of a request (`findKeptAssets`).
  it('take the carried assets after a first reply that has no text, or that becomes a message of the user', () => {
    const block = compactionBlockText({ count: 1, lastId: 'z', pictures: [] }, `Notes.\n\n${keptImage('k')}`)
    const state = createState([block, 'A reply.', `${CARRIED_USER_ASSETS_LABEL}\n${keptImage('u')}`, 'More.'], ['agent', 'agent', 'user', 'agent'])
    const reply = placeOf(state, 'A reply.')
    const blank = state.update({ changes: { from: reply, to: reply + 'A reply.'.length, insert: ' ' } }).state
    const again = blank.update({ changes: { from: reply, insert: 'A' } }).state
    const asked = state.update({ effects: toggleSectionRoleEffect.of({ id: state.field(sectionsField)[1].id }) }).state

    expect(imageIds(state)).toStrictEqual(['k'])
    expect(imageIds(blank)).toStrictEqual(['k', 'u'])
    expect(imageIds(again)).toStrictEqual(['k'])
    expect(imageIds(asked)).toStrictEqual(['k', 'u'])
    for (const [name, each] of Object.entries({ blank, again, asked })) expectTrueChips(each, name)
  })

  it('are those of a new state of the same doc through changes at chosen-by-chance places', () => {
    // A fixed sequence of numbers, so that each run makes the same edits.
    let seed = 20261205
    const next = (below: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * below)
    }
    const pieces = ['a', ' ', '\n', SECTION_SEP, `\n${SECTION_SEP}\n`, `\n${keptImage('r')}\n`, '']

    for (let run = 0; run < 30; run++) {
      let state = start()
      for (let step = 0; step < 30; step++) {
        const { length } = state.doc
        // Most changes start after the tag line: a change of the tag
        // takes the chips away for the rest of the run.
        const least = next(12) === 0 ? 0 : Math.min(length, state.doc.line(1).to + 1)
        const from = least + next(length - least + 1)
        const change = { from, to: Math.min(length, from + (next(3) === 0 ? next(60) : 0)), insert: pieces[next(pieces.length)] }
        const sections = state.field(sectionsField)
        const effects = next(8) === 0 ? [toggleSectionRoleEffect.of({ id: sections[next(sections.length)].id })] : []
        state = state.update({ changes: change, effects }).state
        expectTrueChips(state, `run ${run}, step ${step}: ${JSON.stringify(change)}`)
      }
    }
  })
})
