import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import sbp from '@sbp/sbp'
import { blockLinkedRule, readCompactionBlock, type CompactionBlock } from '../../model/chat/compaction'
import { compactionNotesParts } from '../../model/chat/compactionNotes'
import { endsKeptAssets } from '../../model/chat/hiddenAssets'
import { linkedPathCounts } from '../../model/chat/images'
import type { MediaTagKind } from '../../model/chat/mediaTags'
import type { ShownPicture } from '../../model/chat/shownPictures'
import { countOf } from '../../utils/countText'
import { sameItems } from '../../utils/sameItems'
import { measureLineHeights } from '../thread/editorMeasure'
import { modelDisplayNames } from '../thread/modelChip'
import { compactionBlockRange } from './compactionBlock'
import { hiddenAssets, hiddenAssetsOfChips } from './hiddenAssets'
import type { PictureChip } from './images'
import { NO_FILTER, filterInTrack, keptAssetShown, keptListHeading, kindHasLength, lengthsToRead, shownRowIndex, type ClipLengths, type KeptAssetsFilter } from './keptAssetsFilter'
import { renderKeptFilterBar } from './keptFilterBar'
import { assetModelsChanged } from './lineBlocks'
import { sectionSpans, type SectionSpan } from './sectionSpans'
import { ROUND_STROKE, svgIcon } from './svgIcon'
import {
  CHIP_CLASS,
  HEADING_CLASS,
  NAME_CLASS,
  PANEL_CLASS,
  ROOT_CLASS,
  cancelChipPress,
  createChip,
  createField,
  createPictures,
  destroyPanelPlayers,
  disclosureTriangle,
  panelAsset,
  renderHiddenPart,
  renderOpenState,
  samePanelAsset,
  showLongListRow,
  span,
  type PanelAsset,
} from './toolCalls'

// The compaction chips: two chips right under the AGENT pill of a
// compaction section, in place of the lines of the compaction block after
// its tag line (compactionBlock.ts). They have the look of a tool call chip
// and its builders (toolCalls.ts), and start closed, as every chip.
//
// - The assets chip: its counts tell how many assets the compaction kept
//   and dropped (the `dropped` of the tag), and how many pictures the model
//   was shown (the `pictures` of the tag). Its panel shows every asset of
//   the block (hiddenAssets.ts), the pictures, and the assets part of the
//   notes. In a conversation of an older Dez, it also shows the kept
//   assets of the section of the carried assets of the user.
// - The summary chip: its panel shows every other part of the notes.
//
// The notes show as text for people (`compactionNotesParts`), in read-only
// fields: the user can select and copy them, but no longer edit them.

/** What the compaction chips of a state show. */
export interface CompactionChipData {
  /** The `count` of the compaction tag. */
  count: number
  /** The `dropped` of the compaction tag: how many assets the compaction
   *  took out; null when the tag does not tell it (a tag of an older
   *  Dez). */
  dropped: number | null
  /** The assets of the block and, in a conversation of an older Dez, the
   *  kept assets of the carried assets of the user, in doc order. */
  assets: readonly PanelAsset[]
  /** The pictures of the compaction tag. */
  pictures: readonly ShownPicture[]
  /** The assets part of the notes, for people. */
  assetsText: string
  /** Every other part of the notes, for people. */
  summary: string
}

/** The two chips. */
export type CompactionChipPart = 'assets' | 'summary'

/** Whether the panel of each chip is open. */
export type CompactionChipsOpen = Readonly<Record<CompactionChipPart, boolean>>

const CLOSED: CompactionChipsOpen = { assets: false, summary: false }

/** The last block text that `notesParts` read, and the parts of its notes.
 *  The chips are read again for a new state, after a change in a section
 *  that they read (`readsSameSections`), for a new model label, and for
 *  the preview box of a kept asset (assetPreview.ts), and the block mostly
 *  stays the same. The key is the whole block, as the rule of its linked
 *  paths is in its tag. */
let lastNotes: { blockText: string, parts: ReturnType<typeof compactionNotesParts> } | null = null

function notesParts(blockText: string, block: CompactionBlock): ReturnType<typeof compactionNotesParts> {
  if (lastNotes?.blockText !== blockText) lastNotes = { blockText, parts: compactionNotesParts(block.notes, blockLinkedRule(block)) }
  return lastNotes.parts
}

/** What the compaction chips of `state` show; null when the doc does not
 *  start with a compaction block. An asset before the end of the block is
 *  in the compaction block, where a linked path counts only when the tag
 *  lists it. Each other one is in a user section of an older Dez that
 *  holds the carried assets of the user (`findKeptAssets`). */
export function compactionChipData(state: EditorState): CompactionChipData | null {
  const [range] = compactionBlockRange(state.doc)
  const blockText = range ? state.sliceDoc(range.from, range.to) : ''
  const block = range && readCompactionBlock(blockText)
  if (!block) return null
  const rule = blockLinkedRule(block)
  const kept = hiddenAssets(state).filter((asset) => asset.owner.kind === 'compaction')
  const names = modelDisplayNames(state)
  const { assets, summary } = notesParts(blockText, block)
  return {
    count: block.count,
    dropped: block.dropped ?? null,
    assets: kept.map((asset) => {
      const inBlock = asset.from < blockText.length
      const src = asset.kind === 'clip' ? asset.tag.src : null
      return panelAsset(asset, inBlock ? src !== null && linkedPathCounts(src, rule) : true, names)
    }),
    pictures: block.pictures,
    assetsText: assets,
    summary,
  }
}

const CHIPS_CLASS = 'dez-compaction-chips'
const COMPACTION_CHIP_CLASS = 'dez-compaction-chip'
const COUNT_CLASS = 'dez-compaction-chip__count'
const NOTES_CLASS = 'dez-compaction-chip__notes'
const PART_ATTRIBUTE = 'data-part'

const PARTS: readonly CompactionChipPart[] = ['assets', 'summary']

function hasPanel(part: CompactionChipPart, data: CompactionChipData): boolean {
  if (part === 'summary') return data.summary !== ''
  return data.assets.length > 0 || data.pictures.length > 0 || data.assetsText !== ''
}

function chipName(part: CompactionChipPart, data: CompactionChipData): string {
  return `Compaction ${data.count} ${part}`
}

/** Two arrows that point at a line from above and below. */
function compressIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', [
    ['path', { d: 'M8 1.5v4.5M5.5 3.5L8 6l2.5-2.5M8 14.5V10M5.5 12.5L8 10l2.5 2.5M2.5 8h11', ...ROUND_STROKE, 'stroke-width': '1.4' }],
  ])
}

/** A picture frame with a hill and a sun. */
function assetsIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', [
    ['rect', { x: '2', y: '3', width: '12', height: '10', rx: '1.5', ...ROUND_STROKE, 'stroke-width': '1.3' }],
    ['path', { d: 'M2.5 11.5l3.5-3.5 2.5 2.5 1.5-1.5 3.5 3.5', ...ROUND_STROKE, 'stroke-width': '1.3' }],
    ['circle', { cx: '10.5', cy: '6', r: '1', ...ROUND_STROKE, 'stroke-width': '1.3' }],
  ])
}

/** Draws the counts at the end of the assets chip `chip`: the kept assets,
 *  the dropped assets whenever the tag tells their count (also 0), and the
 *  pictures when there are some. A chip with a panel gets an accessible
 *  name that holds them, as screen readers skip the triangle. */
function renderCounts(chip: HTMLElement, data: CompactionChipData): void {
  for (const count of chip.querySelectorAll(`.${COUNT_CLASS}`)) count.remove()
  const counts = [
    `${data.assets.length} kept`,
    ...(data.dropped === null ? [] : [`${data.dropped} dropped`]),
    ...(data.pictures.length > 0 ? [countOf(data.pictures.length, 'picture')] : []),
  ]
  chip.append(...counts.map((text) => span(COUNT_CLASS, text)))
  if (hasPanel('assets', data)) chip.setAttribute('aria-label', [chipName('assets', data), ...counts].join(', '))
}

/** Draws the assets as the first part of the open assets `panel`
 *  (`renderHiddenPart`), in a long list: a conversation can keep some
 *  hundred of them, under the filter bar (keptFilterBar.ts). None when
 *  there are none. The list holds only the assets that the filter of the
 *  state of `view` shows, as the bar shows it (`keptListFilter`), and its
 *  heading tells how many. A filter that hides a clip that plays takes its
 *  row out of the list, and its player stops: the user asked to see the
 *  other assets. */
function renderKeptPart(view: EditorView, panel: HTMLElement, data: CompactionChipData): void {
  const { filter, lengths } = keptListFilter(view.state, data.assets)
  const shown = data.assets.map((asset) => keptAssetShown(asset, filter, lengths))
  const heading = keptListHeading(shown.filter(Boolean).length, data.assets.length, filter)
  // Only a filter can leave no row; with no asset, the part is gone.
  const text = data.assets.length > 0 ? NO_FIT_TEXT : ''
  renderHiddenPart(view, panel, { kind: 'compaction' }, heading, data.assets, { long: true, shown: (index) => shown[index], text })
  // The bar reads the filter of the state when the user acts, never the
  // one of this draw.
  renderKeptFilterBar(panel, data.assets, keptFilterState(view.state), (change) => view.dispatch({ effects: setKeptFilterEffect.of(change(keptFilterState(view.state).filter)) }))
}

/** Draws `text` in its own part at the end of `panel`, in a read-only field
 *  (`createField`) under `heading`; none for no text. A new text takes the
 *  place of the drawn one. */
function renderNotesPart(panel: HTMLElement, heading: string | null, text: string): void {
  const drawn = panel.querySelector<HTMLElement>(`.${NOTES_CLASS}`)
  if (drawn?.dataset.text === text) return
  drawn?.remove()
  if (text === '') return
  const part = span(NOTES_CLASS)
  part.dataset.text = text
  if (heading) part.appendChild(span(HEADING_CLASS, heading))
  part.appendChild(createField(text, heading ?? 'Compaction summary', ''))
  panel.appendChild(part)
}

const NOTES_HEADING = 'What each asset is'

const NO_FIT_TEXT = 'No kept asset fits these filters.'

function createPanel(view: EditorView, part: CompactionChipPart, data: CompactionChipData): HTMLElement {
  const panel = span(PANEL_CLASS)
  if (part === 'summary') {
    renderNotesPart(panel, null, data.summary)
    return panel
  }
  if (data.pictures.length > 0) panel.append(...createPictures(view, data.pictures, 'Pictures shown to the model', compactionPictureChip(view)))
  renderNotesPart(panel, NOTES_HEADING, data.assetsText)
  renderKeptPart(view, panel, data)
  return panel
}

/** The data of the chips of `state`: that of the chip widget of the state,
 *  so that no read of the block is needed. Null when the state draws no
 *  chips. */
function chipWidgetData(state: EditorState): CompactionChipData | null {
  for (const cursor = (state.field(compactionChipField, false) ?? Decoration.none).iter(); cursor.value; cursor.next()) {
    const widget: unknown = cursor.value.spec.widget
    if (widget instanceof CompactionChipsWidget) return widget.data
  }
  return null
}

/** The pictures that the assets chip shows in `state`
 *  (`CompactionChipData.pictures`). */
function compactionPictures(state: EditorState): readonly ShownPicture[] {
  return chipWidgetData(state)?.pictures ?? []
}

/** The assets chip for its pictures (`PictureChip`): at the start of the
 *  compaction block. */
function compactionPictureChip(view: EditorView): PictureChip {
  return {
    place: () => compactionBlockRange(view.state.doc)[0]?.from ?? null,
    pictures: compactionPictures,
  }
}

/** Opens or closes the panel of one compaction chip. */
export const toggleCompactionChipEffect = StateEffect.define<CompactionChipPart>()

/** Whether the panel of each compaction chip is open. View state, never
 *  saved: ThreadEditor starts each tab with both closed and copies the
 *  value when it builds the state of the same tab again. */
const compactionChipOpenField = StateField.define<CompactionChipsOpen>({
  create: () => CLOSED,
  update: (open, tr) => tr.effects.reduce((value, effect) => effect.is(toggleCompactionChipEffect) ? { ...value, [effect.value]: !value[effect.value] } : value, open),
})

/** Whether the panel of each compaction chip is open in `state`. */
export function openCompactionChips(state: EditorState): CompactionChipsOpen {
  return state.field(compactionChipOpenField, false) ?? CLOSED
}

/** The filter of the kept assets (keptAssetsFilter.ts), and the lengths of
 *  the kept clips that Dez read for it. */
export interface KeptFilterState {
  filter: KeptAssetsFilter
  lengths: ClipLengths
}

const NO_KEPT_FILTER: KeptFilterState = { filter: NO_FILTER, lengths: new Map() }

/** Sets the filter of the kept assets; `NO_FILTER` clears it. */
export const setKeptFilterEffect = StateEffect.define<KeptAssetsFilter>()

/** Adds the lengths of kept clips that Dez read
 *  (`dez.controller/media/clipLength`), by the `src` of each clip. */
export const addClipLengthsEffect = StateEffect.define<ClipLengths>()

/** The filter of the kept assets, and the clip lengths that Dez read for
 *  it. View state, never saved, as the open state of the chips: CM can
 *  draw the widget again (`toDOM`), and the filter must stay. A new state
 *  of the view (a tab switch, a compaction) starts with no filter and no
 *  length; the memo of the controller gives the lengths again at once. */
const keptFilterField = StateField.define<KeptFilterState>({
  create: () => NO_KEPT_FILTER,
  update: (value, tr) => tr.effects.reduce((current, effect) => {
    if (effect.is(setKeptFilterEffect)) return effect.value === current.filter ? current : { ...current, filter: effect.value }
    if (effect.is(addClipLengthsEffect)) return { ...current, lengths: new Map([...current.lengths, ...effect.value]) }
    return current
  }, value),
})

/** The filter of the kept assets in `state`, and the clip lengths that Dez
 *  read for it. */
export function keptFilterState(state: EditorState): KeptFilterState {
  return state.field(keptFilterField, false) ?? NO_KEPT_FILTER
}

/** The filter of the kept assets `assets` in `state` as their list applies
 *  it (`filterInTrack`), and the clip lengths that Dez read for it. */
function keptListFilter(state: EditorState, assets: readonly PanelAsset[]): KeptFilterState {
  const { filter, lengths } = keptFilterState(state)
  return { filter: filterInTrack(filter, assets, lengths), lengths }
}

/** The effects that show the kept asset at `row` (the kept assets in doc
 *  order) in the assets panel of `state`, for a jump to the asset
 *  (assetJump.ts): they open the panel, and clear the filter when it hides
 *  the asset. */
export function showKeptAssetEffects(state: EditorState, row: number): StateEffect<unknown>[] {
  const effects: StateEffect<unknown>[] = []
  if (!openCompactionChips(state).assets) effects.push(toggleCompactionChipEffect.of('assets'))
  const assets = chipWidgetData(state)?.assets ?? []
  const asset: PanelAsset | undefined = assets[row]
  const { filter, lengths } = keptListFilter(state, assets)
  if (asset && !keptAssetShown(asset, filter, lengths)) effects.push(setKeptFilterEffect.of(NO_FILTER))
  return effects
}

/** The data that each drawn widget root shows. The open state and the
 *  filter change the drawn DOM in place (`compactionPanelUpdater`), which
 *  needs it. */
const drawnData = new WeakMap<HTMLElement, CompactionChipData>()

function partRoot(root: HTMLElement, part: CompactionChipPart): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[${PART_ATTRIBUTE}="${part}"]`)
}

/** Asks the long list of the open assets panel of `view` to draw the kept
 *  asset at `row` (the kept assets in doc order). The list holds only the
 *  assets that the filter shows, so the row of the list is the place of
 *  the asset among those (`shownRowIndex`). False when the panel is not
 *  drawn, or the filter hides the asset. */
export function showKeptAssetRow(view: EditorView, row: number): boolean {
  const root = view.contentDOM.querySelector<HTMLElement>(`.${CHIPS_CLASS}`)
  const data = root && drawnData.get(root)
  const assetsRoot = root && partRoot(root, 'assets')
  if (!data || !assetsRoot) return false
  const { filter, lengths } = keptListFilter(view.state, data.assets)
  const index = shownRowIndex(data.assets, row, filter, lengths)
  return index !== null && showLongListRow(assetsRoot, index)
}

/** `renderOpenState` for the chip `part` of the widget root `root`;
 *  nothing for a chip with no panel. */
function renderPartOpenState(view: EditorView, root: HTMLElement, part: CompactionChipPart, data: CompactionChipData, open: boolean): boolean {
  const chipRoot = partRoot(root, part)
  if (!chipRoot || !hasPanel(part, data)) return false
  const words = `compaction ${part}`
  return renderOpenState(chipRoot, open, open ? `Hide ${words}` : `Show ${words}`, () => createPanel(view, part, data))
}

function createChipRoot(view: EditorView, part: CompactionChipPart, data: CompactionChipData): HTMLElement {
  // A block widget is a child of the content element, so a block element.
  const root = document.createElement('div')
  root.className = `${ROOT_CLASS} ${COMPACTION_CHIP_CLASS}`
  root.setAttribute(PART_ATTRIBUTE, part)
  const toggle = hasPanel(part, data) ? () => view.dispatch({ effects: toggleCompactionChipEffect.of(part) }) : null
  const icon = part === 'assets' ? assetsIcon() : compressIcon()
  const chip = createChip(toggle && disclosureTriangle(), icon, [span(NAME_CLASS, chipName(part, data))], toggle)
  if (part === 'assets') renderCounts(chip, data)
  root.appendChild(chip)
  return root
}

function samePicture(a: ShownPicture, b: ShownPicture): boolean {
  return a.file === b.file && a.label === b.label && a.width === b.width && a.height === b.height && a.bytes === b.bytes
}

// The parts of the data that a drawn widget cannot take in place.
function sameShape(a: CompactionChipData, b: CompactionChipData): boolean {
  return a.count === b.count && PARTS.every((part) => hasPanel(part, a) === hasPanel(part, b)) && sameItems(a.pictures, b.pictures, samePicture)
}

class CompactionChipsWidget extends WidgetType {
  constructor(readonly data: CompactionChipData) {
    super()
  }
  // Every part that `toDOM` draws must be compared here, or CM keeps stale
  // DOM. The data holds no doc offsets. The compare reads the fields, with
  // the assets last, and stops at the first difference: a conversation
  // can keep some hundred assets.
  eq(other: WidgetType): boolean {
    if (!(other instanceof CompactionChipsWidget)) return false
    const { data } = other
    return sameShape(data, this.data) && data.dropped === this.data.dropped && data.assetsText === this.data.assetsText
      && data.summary === this.data.summary && sameItems(data.assets, this.data.assets, samePanelAsset)
  }
  toDOM(view: EditorView): HTMLElement {
    const root = document.createElement('div')
    root.className = CHIPS_CLASS
    const open = openCompactionChips(view.state)
    for (const part of PARTS) {
      root.appendChild(createChipRoot(view, part, this.data))
      renderPartOpenState(view, root, part, this.data, open[part])
    }
    drawnData.set(root, this.data)
    root.addEventListener('mousedown', cancelChipPress)
    return root
  }
  // A Save or a Delete changes the tag of a clip, and the trash takes an
  // image out of the doc. New chips would make new players (a clip that
  // plays would stop), so the drawn chips take the new assets in place
  // (`AssetList.vue`: a clip whose `linkedSrc` changed gets a new player).
  // A change of the count, of the pictures, or of whether a chip has a
  // panel makes new chips.
  updateDOM(dom: HTMLElement, view: EditorView, from: CompactionChipsWidget): boolean {
    const assetsRoot = partRoot(dom, 'assets')
    const chip = assetsRoot?.querySelector<HTMLElement>(`.${CHIP_CLASS}`)
    const { data } = this
    if (!assetsRoot || !chip || !drawnData.has(dom) || !sameShape(from.data, data)) return false
    drawnData.set(dom, data)
    renderCounts(chip, data)
    const assetsPanel = assetsRoot.querySelector<HTMLElement>(`.${PANEL_CLASS}`)
    if (assetsPanel) {
      renderNotesPart(assetsPanel, NOTES_HEADING, data.assetsText)
      renderKeptPart(view, assetsPanel, data)
    }
    const summaryPanel = partRoot(dom, 'summary')?.querySelector<HTMLElement>(`.${PANEL_CLASS}`)
    if (summaryPanel) renderNotesPart(summaryPanel, null, data.summary)
    // A panel can have a new height.
    measureLineHeights(view)
    return true
  }
  destroy(dom: HTMLElement): void {
    destroyPanelPlayers(dom)
  }
  // The widget takes its own events (the chips' presses and keys, the
  // selection, select all, and copy of a notes field, the controls of an
  // asset); CM leaves them all alone.
  ignoreEvent(): boolean {
    return true
  }
}

/** The lines of the block after its tag line: the chips show in their
 *  place. */
const hiddenBlockLines = Decoration.replace({ block: true })

function buildCompactionChips(state: EditorState): DecorationSet {
  const data = compactionChipData(state)
  const [block] = compactionBlockRange(state.doc)
  if (!data || !block) return Decoration.none
  const tagLine = state.doc.line(1)
  const chips = Decoration.widget({ widget: new CompactionChipsWidget(data), block: true, side: 1 }).range(tagLine.to)
  return Decoration.set(block.to > tagLine.to ? [chips, hiddenBlockLines.range(tagLine.to + 1, block.to)] : [chips])
}

/** Whether the chips read the same text in the two states whose section
 *  spans are `before` and `after`. The chips read the first section, and
 *  each section after it up to the first agent section with text
 *  (`findKeptAssets`). A section keeps its key object only while no
 *  change is in it and its role stays (sectionSpans.ts). So when each of
 *  those sections has the key that it had, the doc is the same from its
 *  start to the end of the last one: the chips have the same data, at the
 *  same places. */
function readsSameSections(before: readonly SectionSpan[], after: readonly SectionSpan[]): boolean {
  if (before === after) return true
  for (let index = 0; ; index++) {
    const a: SectionSpan | undefined = before[index]
    const b: SectionSpan | undefined = after[index]
    // The first section is the compaction section: it never ends the run.
    const aEnds = !a || (index > 0 && endsKeptAssets(a.key))
    const bEnds = !b || (index > 0 && endsKeptAssets(b.key))
    if (aEnds || bEnds) return aEnds && bEnds
    if (a.key !== b.key) return false
  }
}

/** The chips, as a block after the tag line, which shows as the pill of
 *  the section, and the other lines of the block out of view. Block
 *  decorations must come from a state field. The value stays while the
 *  sections that the chips read stay (`readsSameSections`): a token of a
 *  later reply, or a key in a later message, builds no chips again. A new
 *  model label of a kept asset (`assetModelsChanged`) goes into the panel
 *  of the assets chip. */
const compactionChipField = StateField.define<DecorationSet>({
  create: buildCompactionChips,
  update: (value, tr) => !readsSameSections(sectionSpans(tr.startState), sectionSpans(tr.state)) || assetModelsChanged(tr) ? buildCompactionChips(tr.state) : value,
  provide: (field) => EditorView.decorations.from(field),
})

/** Changes the drawn panels in place when the state changes what they
 *  show: opens and closes them for the open state, and draws the filter
 *  bar and the kept assets again for a new filter or new clip lengths.
 *  `toDOM` reads the state, so chips that CM draws again are up to date. */
const compactionPanelUpdater = ViewPlugin.define(() => ({
  update({ startState, state, view }: ViewUpdate) {
    const open = openCompactionChips(state)
    const before = openCompactionChips(startState)
    const filtered = keptFilterState(state) !== keptFilterState(startState)
    if (open === before && !filtered) return
    const root = view.contentDOM.querySelector<HTMLElement>(`.${CHIPS_CLASS}`)
    const data = root && drawnData.get(root)
    if (!root || !data) return
    let changed = false
    for (const part of PARTS) {
      if (open[part] !== before[part] && renderPartOpenState(view, root, part, data, open[part])) changed = true
    }
    // An assets panel that opened now drew the kept assets of the filter.
    const assetsPanel = filtered && open.assets === before.assets ? partRoot(root, 'assets')?.querySelector<HTMLElement>(`.${PANEL_CLASS}`) : null
    if (assetsPanel) {
      renderKeptPart(view, assetsPanel, data)
      changed = true
    }
    if (changed) measureLineHeights(view)
  },
}))

/** The reads of clip lengths that run, all for the clips of one kind. */
interface LengthReads {
  kind: MediaTagKind
  stop: AbortController
  /** The `src` of each clip whose length a read was asked for. */
  asked: Set<string>
}

/** Reads the lengths of the kept clips of the kind that the filter chose
 *  (Audio or Video) while the assets panel is open, for the track of the
 *  length slider (`lengthTrack`): one call of
 *  `dez.controller/media/clipLength` for each file that Dez may read and
 *  did not read (`lengthsToRead`). The lengths go into the state at most
 *  once a frame (`addClipLengthsEffect`), never in an update, where CM
 *  takes no dispatch. The reads stop when the kind changes, the panel
 *  closes, or the view gets a new state, which destroys the plugin; a
 *  length that comes after the stop is dropped, and a later read gets it
 *  from the memo of the controller. */
class ClipLengthReader {
  private reads: LengthReads | null = null
  /** The lengths that came, which wait for the next frame. */
  private readonly came = new Map<string, number | null>()
  private frame = 0

  constructor(private readonly view: EditorView) {
    this.readMissing(view.state)
  }

  update({ startState, state }: ViewUpdate): void {
    const changed = keptFilterState(state) !== keptFilterState(startState) || openCompactionChips(state) !== openCompactionChips(startState)
      || state.field(compactionChipField, false) !== startState.field(compactionChipField, false)
    if (changed) this.readMissing(state)
  }

  destroy(): void {
    this.stop()
    cancelAnimationFrame(this.frame)
  }

  /** Stops the reads that `state` needs no more, and asks for each length
   *  that it needs and that no read gives yet. */
  private readMissing(state: EditorState): void {
    const { filter, lengths } = keptFilterState(state)
    const kind = openCompactionChips(state).assets && kindHasLength(filter.kind) ? filter.kind : null
    if (this.reads && this.reads.kind !== kind) this.stop()
    if (kind === null) return
    const missing = lengthsToRead(chipWidgetData(state)?.assets ?? [], kind, lengths).filter((src) => !this.came.has(src) && !this.reads?.asked.has(src))
    if (missing.length === 0) return
    this.reads ??= { kind, stop: new AbortController(), asked: new Set() }
    for (const src of missing) this.read(src, this.reads)
  }

  private read(src: string, reads: LengthReads): void {
    reads.asked.add(src)
    const { signal } = reads.stop
    const length = sbp('dez.controller/media/clipLength', { src }, { signal }) as Promise<number | null>
    length.then((seconds) => {
      if (!signal.aborted) this.take(src, seconds)
    }, (error: unknown) => {
      // The call rejects only with the stop of `signal`.
      if (!signal.aborted) console.error('Dez could not read the length of a kept clip.', error)
    })
  }

  private take(src: string, seconds: number | null): void {
    this.came.set(src, seconds)
    if (this.frame !== 0) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      const came = new Map(this.came)
      this.came.clear()
      this.view.dispatch({ effects: addClipLengthsEffect.of(came) })
    })
  }

  private stop(): void {
    this.reads?.stop.abort()
    this.reads = null
  }
}

const clipLengthReader = ViewPlugin.fromClass(ClipLengthReader)

/** The compaction chips for the thread editor (`buildState()` in
 *  `ThreadEditor.vue`), with the panels of `open` open and no filter of
 *  the kept assets, and the hidden assets (`hiddenAssetsOfChips`), which
 *  hold the assets of the assets chip. The CSS is in `dezTheme`. The state
 *  needs `sectionsField`. */
export function compactionChip(open: CompactionChipsOpen = CLOSED): Extension {
  return [
    hiddenAssetsOfChips(),
    compactionChipField,
    open === CLOSED ? compactionChipOpenField : compactionChipOpenField.init(() => open),
    keptFilterField,
    compactionPanelUpdater,
    clipLengthReader,
  ]
}
