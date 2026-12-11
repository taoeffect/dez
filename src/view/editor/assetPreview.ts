import { Prec, type ChangeDesc, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, keymap, type PluginValue, type Rect, type ViewUpdate } from '@codemirror/view'
import type { AssetKind } from '../../model/chat/assetMentions'
import type { JobRowAsset } from '../../model/tools/jobs'
import { confirmRequest } from '../confirm/request'
import { sameModelFacts } from '../modelLabel'
import { editorSizePx, sectionsField } from '../thread/cmEditor'
import { modelDisplayNames } from '../thread/modelChip'
import { mentionTarget, panelMentionTarget, type AssetTarget } from './assetJump'
import { compactionChipData } from './compactionChip'
import type { AssetPlace } from './drawnAssets'
import { focusKeepingScroll } from './focus'
import { isImageZoomOpen } from './imageZoom'
import { shownImageAt, updateImageModel } from './images'
import { shownFontAt } from './fonts'
import { destroyPlayer, isInSelectableTooltip, samePlayerFacts, shownClipAt, updatePlayer } from './media'
import { MENTION_CLASS, mentionAt, type ShownMention } from './mentions'
import { createPanelAssetElement, drawnAssetKey, panelMentionAt, renderedToolCalls, type PanelAsset, type PanelMention } from './toolCalls'

// When the pointer rests on a mention chip (mentions.ts), or on the chip of
// an `@id` in the Job result part of a tool call panel (`panelMentionAt`),
// a box shows the asset that the chip names, next to the chip: the same
// image, player, or font card that the editor draws at the asset's place
// or in the panel of its chip, with its toolbar, its menu, its zoom, and
// its trash, and a clip plays in it. A click on the chip still goes to the
// asset (assetJump.ts).
//
// The box is Dez's own layer, not a CodeMirror tooltip: CM hides a hover
// tooltip as soon as the pointer is off its rect, and its tooltips draw
// over the image zoom. The box is a fixed element in the editor root
// (`view.dom`), outside `contentDOM`, as the zoom is. So CM's input
// handlers do not see its events, and `drawnAssetAt` and
// `selectedAssetLook`, which look only in `contentDOM`, never take the
// asset in the box for the asset at its place: a jump or a flash goes to
// that one.
//
// The box stays while the pointer is in its hover region: the chip, the
// box, and the "bridge", an invisible rect that fills the gap between the
// two (`previewPlace`). Off the region, it goes after a short grace time,
// so a pointer that cuts a corner does not lose it.
//
// A chip outside the editor shows its box too (`previewOutsideChip`): the
// `@id` chip of an asset of a job in the jobs popup of the bottom bar
// (thread/JobsButton.vue). Its box is to the left of the popup, or above
// it when the room on the left is too narrow (`outsidePreviewArea`,
// `outsidePreviewPlace`): the popup draws over the box. The asset of a job
// can be in no text of the conversation yet: its box then draws the file
// of the job, with no trash, no zoom, and no Save, which work on the text
// of an asset.

/** The asset that the box of a mention chip shows: the target of the
 *  mention (`mentionTarget`, the asset that a click goes to), and that
 *  asset as its place or its panel draws it. */
export interface PreviewAsset {
  target: AssetTarget
  asset: PanelAsset
}

/** What the box of `mention` shows in `state`; null when the editor draws
 *  no asset for the mention (`mentionTarget`). */
export function mentionPreviewAsset(state: EditorState, mention: Pick<ShownMention, 'from' | 'id' | 'kind'>): PreviewAsset | null {
  return previewAsset(state, mentionTarget(state, mention), mention.kind)
}

/** What the box of a chip shows: `target` is null for an asset of a job
 *  that no text of the conversation holds (`OutsideChip`). */
interface ChipAsset {
  target: AssetTarget | null
  asset: PanelAsset
}

// What the box of a chip whose asset is `target`, of the kind `kind`,
// shows in `state`.
function previewAsset(state: EditorState, target: AssetTarget | null, kind: AssetKind): PreviewAsset | null {
  const asset = target && targetAsset(state, target, kind)
  return target && asset ? { target, asset } : null
}

// The asset of the outside chip `chip`: the asset with its id as the
// editor draws it, else the file of the job.
function outsideChipAsset(state: EditorState, { asset }: OutsideChip): ChipAsset {
  const kind = asset.kind === 'image' ? 'image' : asset.clip.kind
  return (asset.id === null ? null : previewAsset(state, panelMentionTarget(state, { id: asset.id, kind }), kind)) ?? { target: null, asset: jobFileAsset(asset) }
}

// The file of the asset of a job, as a panel draws it. A clip with no id
// has a blank one, which its box does not show (`data-no-id`).
function jobFileAsset(asset: JobRowAsset): PanelAsset {
  if (asset.kind === 'image') return { kind: 'image', path: asset.path, id: asset.id, linked: false, model: null, earlierJob: null }
  return { kind: 'clip', tag: { ...asset.clip, id: asset.id ?? '', other: [] }, linkedSrc: false, model: null }
}

// The asset of `target` as the place that draws it now draws it: its own
// place, a row of the panel of a tool call chip, or a row of the kept
// assets of the compaction.
function targetAsset(state: EditorState, { from, holder }: AssetTarget, kind: AssetKind): PanelAsset | null {
  if (holder?.kind === 'call') {
    const call = renderedToolCalls(state).find((rendered) => rendered.id === holder.id && rendered.from === holder.from)
    return call?.intermediate?.assets[holder.row] ?? null
  }
  if (holder?.kind === 'compaction') return compactionChipData(state)?.assets[holder.row] ?? null
  if (kind === 'image') {
    const image = shownImageAt(state, from)
    return image && { kind: 'image', ...image }
  }
  if (kind === 'font') {
    const tag = shownFontAt(state, from)
    return tag && { kind: 'font', tag }
  }
  const clip = shownClipAt(state, from)
  return clip && { kind: 'clip', ...clip }
}

/** Which side of its chip the box is on: above or below a chip of the
 *  editor; left of or above the popup of an outside chip. */
export type PreviewSide = VerticalSide | 'left'

type VerticalSide = 'above' | 'below'

/** The side of the popup of an outside chip that its box is on. */
export type OutsideSide = 'left' | 'above'

/** Where the box goes (`previewPlace`, `outsidePreviewPlace`), in window
 *  px. */
export interface PreviewPlace {
  side: PreviewSide
  left: number
  top: number
  /** The invisible part of the hover region between the box and the chip:
   *  from the edge of the box to the near edge of the chip, so that it
   *  never covers the chip. Above or below a chip of the editor, it is as
   *  wide as the two together; next to a popup, it is only as high or as
   *  wide as the chip, so that it covers as little of the popup as it
   *  can. */
  bridge: Rect
}

/** The gap between a chip and its box. The fill of a chip hangs out of its
 *  text, so a box with no gap would touch the fill. */
export const PREVIEW_GAP_PX = 6

/** The place of a box of `size` for the chip at `chip`, in `area`, the part
 *  of the window that the box can use.
 *
 *  Down: on `keepSide` while the box fits there (a box that shows does not
 *  jump over its chip when it grows), else above the chip when it fits
 *  there, else below when it fits there, else on the side with more room.
 *  A box that fits on neither side is not moved into the area: it would
 *  cover its chip.
 *
 *  Across: from the chip's left edge, moved left as far as needed to stay
 *  in the area, but never past the area's left edge. */
export function previewPlace(chip: Rect, size: { width: number, height: number }, area: Rect, keepSide: VerticalSide | null): PreviewPlace {
  const roomAbove = chip.top - PREVIEW_GAP_PX - area.top
  const roomBelow = area.bottom - (chip.bottom + PREVIEW_GAP_PX)
  const fits = (side: VerticalSide): boolean => (side === 'above' ? roomAbove : roomBelow) >= size.height
  let side: VerticalSide
  if (keepSide && fits(keepSide)) side = keepSide
  else if (fits('above')) side = 'above'
  else if (fits('below')) side = 'below'
  else side = roomAbove >= roomBelow ? 'above' : 'below'
  const top = side === 'above' ? chip.top - PREVIEW_GAP_PX - size.height : chip.bottom + PREVIEW_GAP_PX
  const left = Math.max(area.left, Math.min(chip.left, area.right - size.width))
  const bridge = {
    left: Math.min(left, chip.left),
    right: Math.max(left + size.width, chip.right),
    top: side === 'above' ? top + size.height : chip.bottom,
    bottom: side === 'above' ? chip.top : top,
  }
  return { side, left, top, bridge }
}

/** The gap between the popup of an outside chip and the box: more than
 *  `PREVIEW_GAP_PX`, so that the box is clear of the resize handles of the
 *  popup, which are out of its border (`PickerHandles.vue`), and the
 *  shadows of the two do not join into a band. */
export const OUTSIDE_PREVIEW_GAP_PX = 12

/** The side of the popup at `anchor` that the box of an outside chip goes
 *  on, and the part of `bounds` (the part of the window that a box can
 *  use) that it has there. Left of the popup, while that room is as wide
 *  as `minSize`; else above the popup (a wide popup, or a narrow window),
 *  while that room is as high as `minSize`; else left. */
export function outsidePreviewArea(bounds: Rect, anchor: Rect, minSize: { width: number, height: number }): { side: OutsideSide, area: Rect } {
  const left = { ...bounds, right: anchor.left - OUTSIDE_PREVIEW_GAP_PX }
  if (left.right - left.left >= minSize.width) return { side: 'left', area: left }
  const above = { ...bounds, bottom: anchor.top - OUTSIDE_PREVIEW_GAP_PX }
  return above.bottom - above.top >= minSize.height ? { side: 'above', area: above } : { side: 'left', area: left }
}

/** The place of a box of `size` for the outside chip at `chip`, on the
 *  side `side` of the popup at `anchor`, in `area` (`outsidePreviewArea`).
 *  Each place keeps the gap from the popup, and never goes past the area's
 *  top or left edge.
 *
 *  Left: down, at the top of the chip, moved up as far as needed to stay
 *  in the area. Above: across, from the chip's left edge, moved left as
 *  far as needed to stay in the area. */
export function outsidePreviewPlace(chip: Rect, anchor: Rect, side: OutsideSide, size: { width: number, height: number }, area: Rect): PreviewPlace {
  if (side === 'left') {
    const left = Math.max(area.left, anchor.left - OUTSIDE_PREVIEW_GAP_PX - size.width)
    const top = Math.max(area.top, Math.min(chip.top, area.bottom - size.height))
    return { side, left, top, bridge: { left: left + size.width, right: chip.left, top: chip.top, bottom: chip.bottom } }
  }
  const top = Math.max(area.top, anchor.top - OUTSIDE_PREVIEW_GAP_PX - size.height)
  const left = Math.max(area.left, Math.min(chip.left, area.right - size.width))
  return { side, left, top, bridge: { left: chip.left, right: chip.right, top: top + size.height, bottom: chip.top } }
}

const PREVIEW_BOX_CLASS = 'dez-asset-preview'

/** How long the pointer rests on a chip before its box shows: the hover
 *  time of CM's `hoverTooltip`, as for the item tooltips of an image. */
const SHOW_DELAY_MS = 300

/** How long the box stays after the pointer left its hover region. */
const HIDE_GRACE_MS = 200

/** The space that the box keeps from the top and the bottom of the
 *  scroller, as the other tooltips of the editor do (`tooltipSpace` in
 *  ThreadEditor.vue). */
const AREA_MARGIN_PX = 8

/** The largest and the smallest size of the asset in the box, in px at the
 *  default editor font size (`editorSizePx`). The largest size is never
 *  more than the room of the box, and the smallest is for a window with
 *  almost no room. */
const ASSET_MAX_WIDTH_PX = 560
const ASSET_MAX_HEIGHT_PX = 420
const ASSET_MIN_WIDTH_PX = 160
const ASSET_MIN_HEIGHT_PX = 80

/** The length of the entrance of the box. */
const ENTRANCE_MS = 140

/** An `@id` chip of the jobs popup (`previewOutsideChip`): its element,
 *  the popup, the asset of the job, and the text of the chip, which names
 *  the box for a screen reader. */
export interface OutsideChip {
  element: HTMLElement
  anchor: HTMLElement
  asset: JobRowAsset
  label: string
}

/** A chip whose rest shows a box: a mention of the doc text, by its range,
 *  an `@id` of the Job result part of an open tool call panel, by its
 *  element (`panelMentionAt`), or a chip outside the editor, by its
 *  element. */
type PreviewChip =
  | { place: 'text', mention: ShownMention }
  | { place: 'panel', element: HTMLElement, mention: PanelMention }
  | ({ place: 'outside' } & OutsideChip)

/** Whether `a` and `b` are one chip: a text mention by its start (mapped
 *  through the doc changes since), its id, and its kind; a panel chip and
 *  an outside chip by its element. */
function sameChip(a: PreviewChip, b: PreviewChip): boolean {
  if (a.place !== 'text') return b.place === a.place && a.element === b.element
  return b.place === 'text' && a.mention.from === b.mention.from && a.mention.id === b.mention.id && a.mention.kind === b.mention.kind
}

/** `chip` after the doc changes `changes`: a text mention moves with its
 *  text. */
function mapChip(chip: PreviewChip, changes: ChangeDesc): PreviewChip {
  if (chip.place !== 'text') return chip
  const { mention } = chip
  return { place: 'text', mention: { ...mention, from: changes.mapPos(mention.from, 1), to: changes.mapPos(mention.to, -1) } }
}

/** `chip` as `state` has it: the text mention at its start, when it has
 *  the id and the kind of `chip`; null when it is gone. A panel chip and an
 *  outside chip are their element: the box checks its asset
 *  (`chipPreviewAsset`) and its place (`readChipRect`). */
function currentChip(state: EditorState, chip: PreviewChip): PreviewChip | null {
  if (chip.place !== 'text') return chip
  const mention = mentionAt(state, chip.mention.from, 1)
  return mention && mention.id === chip.mention.id && mention.kind === chip.mention.kind ? { place: 'text', mention } : null
}

/** What the box of `chip` shows in `state`: the asset that a click on the
 *  chip goes to (`mentionTarget`, `panelMentionTarget`), as its place or
 *  its panel draws it; null when the editor draws none. An outside chip
 *  always shows its asset (`outsideChipAsset`). */
function chipPreviewAsset(state: EditorState, chip: PreviewChip): ChipAsset | null {
  if (chip.place === 'outside') return outsideChipAsset(state, chip)
  return chip.place === 'text' ? mentionPreviewAsset(state, chip.mention) : previewAsset(state, panelMentionTarget(state, chip.mention), chip.mention.kind)
}

/** The rect of `chip` in the window; null when it is not drawn. A text
 *  mention can wrap: its rect then holds both of its lines. */
function readChipRect(view: EditorView, chip: PreviewChip): Rect | null {
  if (chip.place !== 'text') return chip.element.isConnected ? chip.element.getBoundingClientRect() : null
  const start = view.coordsAtPos(chip.mention.from, 1)
  const end = view.coordsAtPos(chip.mention.to, -1)
  if (!start || !end) return null
  return {
    left: Math.min(start.left, end.left),
    right: Math.max(start.right, end.right),
    top: Math.min(start.top, end.top),
    bottom: Math.max(start.bottom, end.bottom),
  }
}

/** The bottom of the part of the scroller that the find dropdown covers,
 *  from the scroller's top (`EditorView.scrollMargins`). */
function scrollMarginTop(view: EditorView): number {
  let top = 0
  for (const margins of view.state.facet(EditorView.scrollMargins)) top = Math.max(top, margins(view)?.top ?? 0)
  return top
}

function contains(rect: Rect | null, x: number, y: number): boolean {
  return rect !== null && rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom
}

/** A box that waits for its chip's rest time. */
interface Pending {
  chip: PreviewChip
  /** The chip element under the pointer. */
  element: Element
  timer: number
}

/** The box that shows. */
interface Shown {
  chip: PreviewChip
  /** `drawnAssetKey` of the asset: the box closes when it changes. */
  key: string
  asset: PanelAsset
  box: HTMLDivElement
  /** The root element of the image or the player in the box. */
  root: HTMLElement
  /** Whether the asset has its size: the box shows only from then on. */
  ready: boolean
  revealed: boolean
  side: PreviewSide | null
  /** The rect of `chip` at the last place of the box. */
  chipRect: Rect | null
  bridge: Rect | null
  /** The max sizes of the asset that the box has now (CSS values). */
  caps: string
  hideTimer: number | null
  /** A press that started in the box, until its end: a drag on a slider
   *  of a player can go out of the box. */
  pressInBox: boolean
  /** A native menu of the asset is open: the page gets no pointer events
   *  under it, until the first one after it closes. */
  menuOpen: boolean
  /** Takes off the listeners of the box and of the window. */
  dispose: () => void
}

/** The layout facts that place the box (`AssetPreview.readLayout`). */
interface Layout {
  chip: Rect
  /** The popup of an outside chip, and the side of it that the box is on;
   *  null for a chip of the editor. */
  outside: { anchor: Rect, side: OutsideSide } | null
  area: Rect
  width: number
  height: number
  /** The width of the padding and the border of the box. */
  chromeWidth: number
  /** The height of the box less that of its picture (an image, a video). */
  extraHeight: number
}

/** The box of the mention chips of one editor. */
class AssetPreview implements PluginValue {
  pending: Pending | null = null
  shown: Shown | null = null
  /** The chip that the user pressed: it shows no box again until the
   *  pointer leaves it. */
  private pressed: PreviewChip | null = null

  constructor(private readonly view: EditorView) {
    // Listeners of the DOM, not CM's handlers: CM's handlers see no event
    // in a widget that takes its own events (`WidgetType.ignoreEvent`),
    // and the `@id` chips of a tool call panel are in one.
    view.contentDOM.addEventListener('mousemove', this.onEditorMove)
    view.contentDOM.addEventListener('mousedown', this.onEditorPress)
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) {
      const { changes } = update
      if (this.pending) this.pending.chip = mapChip(this.pending.chip, changes)
      if (this.pressed) this.pressed = mapChip(this.pressed, changes)
    }
    const shown = this.shown
    if (!shown) return
    const assetsCanChange = update.docChanged
      || update.startState.field(sectionsField, false) !== update.state.field(sectionsField, false)
      || modelDisplayNames(update.startState) !== modelDisplayNames(update.state)
    if (assetsCanChange && !this.follow(shown, update)) return
    this.measure()
  }

  destroy(): void {
    this.view.contentDOM.removeEventListener('mousemove', this.onEditorMove)
    this.view.contentDOM.removeEventListener('mousedown', this.onEditorPress)
    this.cancelPending()
    this.hide()
  }

  /** The pointer moves in `contentDOM`: a rest on a chip shows its box. */
  private readonly onEditorMove = (event: MouseEvent): void => {
    const hovered = event.buttons === 0 ? this.chipAt(event.target) : null
    if (!hovered) {
      this.cancelPending()
      if (event.buttons === 0) this.pressed = null
      return
    }
    const { chip, element } = hovered
    if (this.pressed && sameChip(this.pressed, chip)) return
    this.pressed = null
    // While a box shows, the window's listener takes the moves
    // (`onPointerMove`).
    if (this.shown || (this.pending && sameChip(this.pending.chip, chip))) return
    this.cancelPending()
    this.pending = { chip, element, timer: window.setTimeout(() => this.showPending(), SHOW_DELAY_MS) }
  }

  /** A press in `contentDOM`: a box that waits does not show, and the
   *  pressed chip shows none until the pointer leaves it. */
  private readonly onEditorPress = (event: MouseEvent): void => {
    this.cancelPending()
    this.pressed = this.chipAt(event.target)?.chip ?? null
  }

  /** Escape: closes the box, unless a layer over it (the image zoom, the
   *  confirm prompt) takes the key. */
  closeByKey(): boolean {
    this.cancelPending()
    if (!this.shown || isImageZoomOpen() || confirmRequest.value !== null) return false
    this.hide()
    return true
  }

  /** The pointer came onto the outside chip `outside`: a rest on it shows
   *  its box, and while a box shows, the box of the chip shows at once, as
   *  on a move from chip to chip in the editor. Null: the popup of the
   *  chips closes, and so does the box of an outside chip. A pointer that
   *  leaves the chip needs no call: the box that waits shows only on a chip
   *  under the pointer (`showPending`), and the box that shows has its
   *  hover region. */
  previewOutside(outside: OutsideChip | null): void {
    if (!outside) {
      if (this.pending?.chip.place === 'outside') this.cancelPending()
      if (this.shown?.chip.place === 'outside') this.hide()
      return
    }
    const chip: PreviewChip = { place: 'outside', ...outside }
    if (this.shown) {
      if (!sameChip(this.shown.chip, chip)) this.show(chip)
      return
    }
    if (this.pending && sameChip(this.pending.chip, chip)) return
    this.cancelPending()
    this.pending = { chip, element: outside.element, timer: window.setTimeout(() => this.showPending(), SHOW_DELAY_MS) }
  }

  /** Asks for a new place of the box after the layout changed. */
  measure(): void {
    this.view.requestMeasure({
      key: this,
      read: () => {
        const { shown } = this
        return shown && { shown, layout: this.readLayout(shown) }
      },
      write: (measured) => {
        if (measured && measured.shown === this.shown) this.writeLayout(measured.shown, measured.layout)
      },
    })
  }

  // The chip of `target`, an element in `contentDOM`, and the element of
  // the chip.
  private chipAt(target: EventTarget | null): { chip: PreviewChip, element: Element } | null {
    const panel = panelMentionAt(this.view, target)
    if (panel) return { chip: { place: 'panel', ...panel }, element: panel.element }
    const element = target instanceof Element && this.view.contentDOM.contains(target) ? target.closest(`.${MENTION_CLASS}`) : null
    const mention = element && mentionAt(this.view.state, this.view.posAtDOM(element), 1)
    return element && mention ? { chip: { place: 'text', mention }, element } : null
  }

  private cancelPending(): void {
    if (this.pending) window.clearTimeout(this.pending.timer)
    this.pending = null
  }

  // The rest time is over: shows the box, if the pointer is still on the
  // chip and the chip still names the same asset.
  private showPending(): void {
    const { pending } = this
    this.pending = null
    if (!pending || !pending.element.isConnected || !pending.element.matches(':hover')) return
    const chip = currentChip(this.view.state, pending.chip)
    if (chip && sameChip(chip, pending.chip)) this.show(chip)
  }

  private show(chip: PreviewChip): void {
    const { view } = this
    const found = chipPreviewAsset(view.state, chip)
    this.hide()
    if (!found) return
    const { asset } = found
    const box = document.createElement('div')
    box.className = PREVIEW_BOX_CLASS
    box.setAttribute('role', 'group')
    box.setAttribute('aria-label', `Preview of ${chip.place === 'outside' ? chip.label : `@${chip.mention.id}`}`)
    // An asset of a job that no text holds (`ChipAsset`): its box has no
    // trash, no zoom, and no Save, and a clip with no id no id badge
    // (`.dez-asset-preview` in `dezTheme`).
    if (found.target === null) box.setAttribute('data-unplaced', '')
    if (chip.place === 'outside' && chip.asset.id === null) box.setAttribute('data-no-id', '')
    // The Save, the Delete, and the trash of the asset find its text by
    // this: the chip's asset in the state of now. Null once the box is
    // gone, as for a widget that left the doc.
    let shown: Shown | null = null
    const place: AssetPlace = () => shown !== null && this.shown === shown ? chipPreviewAsset(view.state, shown.chip)?.target?.from ?? null : null
    // The box holds one player, in the view: its clip loads at once (no
    // scroll box).
    const root = createPanelAssetElement(view, asset, place, null)
    box.append(root)
    const caps = this.writeCaps(box, editorSizePx(ASSET_MAX_WIDTH_PX), editorSizePx(ASSET_MAX_HEIGHT_PX))
    const record: Shown = {
      chip,
      key: drawnAssetKey(asset),
      asset,
      box,
      root,
      // An image whose size the editor knew gets it at once (`setBoxSize`
      // in images.ts); another one gets it at its load. A player and a
      // font card have their size at once.
      ready: asset.kind !== 'image' || root.querySelector<HTMLElement>('.dez-image__img')?.style.getPropertyValue('--dez-image-width') !== '',
      revealed: false,
      side: null,
      chipRect: null,
      bridge: null,
      caps,
      hideTimer: null,
      pressInBox: false,
      menuOpen: false,
      dispose: () => {},
    }
    shown = record
    this.shown = record
    record.dispose = this.listen(record)
    view.dom.append(box)
    this.measure()
  }

  // The listeners of the box `shown`; returns what takes them off.
  private listen(shown: Shown): () => void {
    const { box } = shown
    const ready = (): void => {
      if (shown.ready) return
      shown.ready = true
      this.measure()
    }
    // The chip of an outside box counts by its element too: its
    // `pointerenter` shows the box before the first move on it, and the
    // place of the chip comes only with the next measure.
    const isOnOutsideChip = (target: EventTarget | null): boolean => shown.chip.place === 'outside' && target instanceof Node && shown.chip.element.contains(target)
    const onPointerMove = (event: PointerEvent): void => {
      shown.menuOpen = false
      if (box.contains(event.target as Node) || isOnOutsideChip(event.target) || this.inRegion(shown, event.clientX, event.clientY)) {
        this.cancelHide(shown)
        return
      }
      // A move onto another chip shows that chip's box at once.
      const other = this.chipAt(event.target)?.chip
      if (other && !sameChip(other, shown.chip)) this.show(other)
      else this.armHide(shown)
    }
    const onPointerDown = (event: PointerEvent): void => {
      shown.menuOpen = false
      if (box.contains(event.target as Node)) {
        // A context press opens a native menu, which can take its release.
        shown.pressInBox = event.button === 0
        return
      }
      // A press anywhere else closes the box at once (a press on a chip
      // too: its jump still goes). A press on the image zoom or on the
      // confirm prompt (of the trash of the asset) is for that layer.
      if (isImageZoomOpen() || confirmRequest.value !== null) return
      this.pressed = this.chipAt(event.target)?.chip ?? null
      this.hide()
    }
    const onPressEnd = (): void => {
      shown.pressInBox = false
    }
    // The pointer left the window: the moves stop, so the grace time runs.
    const onMouseOut = (event: MouseEvent): void => {
      if (event.relatedTarget === null) this.armHide(shown)
    }
    const onContextMenu = (): void => {
      shown.menuOpen = true
    }
    // Escape with the keyboard in the box (on a player). A player's own
    // popup takes its Escape first, and fullscreen ends on its own.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement) return
      event.preventDefault()
      const hadFocus = box.contains(document.activeElement)
      this.hide()
      if (hadFocus) focusKeepingScroll(this.view)
    }
    // A press in the box keeps the caret and the focus where they are, as
    // a press on a player in the text does, but for the text of a player
    // tooltip that can be selected.
    const onMouseDown = (event: MouseEvent): void => {
      if (!isInSelectableTooltip(event.target)) event.preventDefault()
    }
    // The box is outside the scroller, so a wheel on it would scroll
    // nothing: it scrolls the conversation, as on the text that it covers.
    // The box follows its chip, and goes when the chip leaves the view.
    const onWheel = (event: WheelEvent): void => {
      if (event.defaultPrevented) return
      const { scrollDOM } = this.view
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? this.view.defaultLineHeight
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scrollDOM.clientHeight
        : 1
      scrollDOM.scrollBy(event.deltaX * unit, event.deltaY * unit)
    }
    // A load or an error of the image gives the asset its size; neither
    // goes up the tree, so the box takes them as they go down.
    box.addEventListener('load', ready, true)
    box.addEventListener('error', ready, true)
    box.addEventListener('contextmenu', onContextMenu, true)
    box.addEventListener('keydown', onKeyDown)
    box.addEventListener('mousedown', onMouseDown)
    box.addEventListener('wheel', onWheel, { passive: true })
    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPressEnd, true)
    window.addEventListener('pointercancel', onPressEnd, true)
    document.addEventListener('mouseout', onMouseOut)
    // The size of the asset changes in place (an image loads, a video gets
    // its size, the font size changes).
    const observer = new ResizeObserver(() => this.measure())
    observer.observe(box)
    return () => {
      observer.disconnect()
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPressEnd, true)
      window.removeEventListener('pointercancel', onPressEnd, true)
      document.removeEventListener('mouseout', onMouseOut)
    }
  }

  // The hover region of the box: the chip, the box, and the bridge.
  private inRegion(shown: Shown, x: number, y: number): boolean {
    return contains(shown.chipRect, x, y) || contains(shown.bridge, x, y) || contains(shown.box.getBoundingClientRect(), x, y)
  }

  // Starts the grace time of the box, which closes it at its end, unless
  // the user still works with the asset: a press that started in the box,
  // an open menu, a player in fullscreen, the image zoom (which can show
  // the image of the box), or the confirm prompt of the trash. Then the
  // grace time starts again.
  private armHide(shown: Shown): void {
    if (shown.hideTimer !== null) return
    shown.hideTimer = window.setTimeout(() => {
      shown.hideTimer = null
      if (this.shown !== shown) return
      const fullscreen = document.fullscreenElement
      const working = shown.pressInBox || shown.menuOpen || (fullscreen !== null && shown.box.contains(fullscreen))
        || isImageZoomOpen() || confirmRequest.value !== null
      if (working) this.armHide(shown)
      else this.hide()
    }, HIDE_GRACE_MS)
  }

  private cancelHide(shown: Shown): void {
    if (shown.hideTimer !== null) window.clearTimeout(shown.hideTimer)
    shown.hideTimer = null
  }

  private hide(): void {
    const { shown } = this
    if (!shown) return
    this.shown = null
    this.cancelHide(shown)
    shown.dispose()
    if (shown.asset.kind === 'clip') destroyPlayer(shown.root)
    shown.box.remove()
  }

  // The doc, the roles, or the model names changed: the box follows its
  // chip, and the asset in it changes in place. It closes when the chip is
  // gone or names another asset now. Only a changed fact goes to the drawn
  // asset, as the widgets do (`ImageWidget.eq`, `samePlayerFacts`): each
  // stream token and each key comes here, and a new model label would end
  // the tooltip that shows on the old one. A font card has no fact to
  // change: its key holds all that it shows.
  private follow(shown: Shown, update: ViewUpdate): boolean {
    const chip = currentChip(update.state, mapChip(shown.chip, update.changes))
    const found = chip && chipPreviewAsset(update.state, chip)
    if (!chip || !found || drawnAssetKey(found.asset) !== shown.key) {
      this.hide()
      return false
    }
    const before = shown.asset
    const after = found.asset
    shown.chip = chip
    shown.asset = after
    if (after.kind === 'image') {
      if (before.kind !== 'image' || !sameModelFacts(before.model, after.model)) updateImageModel(shown.root, after.model)
    } else if (after.kind === 'clip' && (before.kind !== 'clip' || !samePlayerFacts(before, after))) {
      updatePlayer(shown.root, after.tag, after.model)
    }
    return true
  }

  // Null when the chip is not drawn, or when a chip of the editor is not
  // in the visible part of the scroller: the box closes then.
  private readLayout(shown: Shown): Layout | null {
    const { view } = this
    const chip = readChipRect(view, shown.chip)
    if (!chip) return null
    const scroller = view.scrollDOM.getBoundingClientRect()
    const visibleTop = scroller.top + scrollMarginTop(view)
    const top = visibleTop + AREA_MARGIN_PX
    const bottom = scroller.bottom - AREA_MARGIN_PX
    const { box } = shown
    const style = getComputedStyle(box)
    const chrome = (...sides: string[]): number => sides.reduce((sum, side) => sum + (parseFloat(style.getPropertyValue(side)) || 0), 0)
    const picture = box.querySelector<HTMLElement>('.dez-image__img, .media-player__video')
    const height = box.offsetHeight
    const chromeWidth = chrome('padding-left', 'padding-right', 'border-left-width', 'border-right-width')
    const extraHeight = picture ? height - picture.offsetHeight : chrome('padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width')
    let outside: Layout['outside'] = null
    let area: Rect
    if (shown.chip.place === 'outside') {
      // The popup of the chip is over the scroller, at its right: the box
      // has a part of the scroller next to the popup, with room for the
      // smallest asset.
      const anchor = shown.chip.anchor.getBoundingClientRect()
      const bounds = { left: scroller.left + AREA_MARGIN_PX, right: scroller.right - AREA_MARGIN_PX, top, bottom }
      const minSize = { width: editorSizePx(ASSET_MIN_WIDTH_PX) + chromeWidth, height: editorSizePx(ASSET_MIN_HEIGHT_PX) + extraHeight }
      const next = outsidePreviewArea(bounds, anchor, minSize)
      outside = { anchor, side: next.side }
      area = next.area
    } else {
      if (chip.bottom <= visibleTop || chip.top >= scroller.bottom) return null
      // Across, the text column, as for the other tooltips of the editor.
      const content = view.contentDOM.getBoundingClientRect()
      area = { left: content.left, right: content.right, top, bottom }
    }
    return { chip, outside, area, width: box.offsetWidth, height, chromeWidth, extraHeight }
  }

  private writeLayout(shown: Shown, layout: Layout | null): void {
    if (!layout) {
      this.hide()
      return
    }
    const { chip, outside, area } = layout
    // The asset is as large as the room of the side with more room allows,
    // so the box fits on one side of its chip. Next to a popup, it has the
    // height of the area.
    const room = outside ? area.bottom - area.top : Math.max(chip.top - PREVIEW_GAP_PX - area.top, area.bottom - chip.bottom - PREVIEW_GAP_PX)
    const maxWidth = Math.max(editorSizePx(ASSET_MIN_WIDTH_PX), Math.min(editorSizePx(ASSET_MAX_WIDTH_PX), area.right - area.left - layout.chromeWidth))
    const maxHeight = Math.max(editorSizePx(ASSET_MIN_HEIGHT_PX), Math.min(editorSizePx(ASSET_MAX_HEIGHT_PX), room - layout.extraHeight))
    const caps = this.writeCaps(shown.box, maxWidth, maxHeight, shown.caps)
    const resized = caps !== shown.caps
    shown.caps = caps
    const keepSide = shown.revealed && shown.side !== 'left' ? shown.side : null
    const place = outside ? outsidePreviewPlace(chip, outside.anchor, outside.side, layout, area) : previewPlace(chip, layout, area, keepSide)
    shown.box.style.left = `${place.left}px`
    shown.box.style.top = `${place.top}px`
    shown.side = place.side
    shown.chipRect = chip
    shown.bridge = place.bridge
    // New max sizes give the box a new size: it shows at the place of
    // that size, at the next measure.
    if (resized) this.measure()
    else if (shown.ready && !shown.revealed) this.reveal(shown)
  }

  // Gives `box` the max sizes of its asset (`.dez-asset-preview` in
  // `dezTheme`), when they are not `written` already; returns them.
  private writeCaps(box: HTMLElement, maxWidth: number, maxHeight: number, written = ''): string {
    const width = `${Math.floor(maxWidth)}px`
    const height = `${Math.floor(maxHeight)}px`
    const caps = `${width} ${height}`
    if (caps !== written) {
      box.style.setProperty('--dez-preview-max-width', width)
      box.style.setProperty('--dez-preview-max-height', height)
    }
    return caps
  }

  // The entrance: a fade, and a short slide away from the chip unless the
  // user asks for less motion.
  private reveal(shown: Shown): void {
    shown.revealed = true
    shown.box.setAttribute('data-shown', '')
    const slide = shown.side === 'left' ? 'translateX(4px)' : `translateY(${shown.side === 'above' ? 4 : -4}px)`
    const shift = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : slide
    shown.box.animate([{ opacity: 0, transform: shift }, { opacity: 1, transform: 'none' }], { duration: ENTRANCE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
  }
}

const assetPreviewPlugin = ViewPlugin.fromClass(AssetPreview, {
  eventHandlers: {
    scroll() {
      if (this.shown) this.measure()
    },
  },
})

/** The preview box of the mention chips (`mentionChips()`). Escape closes
 *  the box first, before the other uses of the key (Stop, the close of
 *  find). The CSS is in `dezTheme`. */
export function assetPreview(): Extension {
  return [
    assetPreviewPlugin,
    Prec.highest(keymap.of([{ key: 'Escape', run: (view) => view.plugin(assetPreviewPlugin)?.closeByKey() ?? false }])),
  ]
}

/** Shows the box of the outside chip `chip` in the editor `view` after the
 *  rest time, or at once while a box shows (`AssetPreview.previewOutside`);
 *  null closes the box of an outside chip. */
export function previewOutsideChip(view: EditorView, chip: OutsideChip | null): void {
  view.plugin(assetPreviewPlugin)?.previewOutside(chip)
}

/** Whether `target` is in the preview box: a press there is for its asset,
 *  so the popup of an outside chip stays open under it. */
export function isInPreviewBox(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`.${PREVIEW_BOX_CLASS}`) !== null
}
