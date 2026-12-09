import sbp from '@sbp/sbp'
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { ViewPlugin, showTooltip, type EditorView, type PluginValue, type Rect, type Tooltip } from '@codemirror/view'
import type { AssetExport } from '../../model/chat/assetExport'
import { isMacPlatform } from '../../utils/platform'
import { assetIcon, type AssetIconKind } from '../assetIcons'
import type { AssetPlace } from './drawnAssets'
import { ROUND_STROKE, svgIcon } from './svgIcon'

// The overlay of a drawn asset in the editor: the toolbar of an image
// (images.ts) and of a font card (fonts.ts). Its items are two pills
// (`.dez-image__overlay` in `dezTheme`): the info (the id badge, and the
// facts of the asset) and the actions (buttons). Each item can have a
// tooltip of Dez (`addTooltip`), and a context click on the asset pops up
// the asset menu (`addAssetMenu`). The classes keep the `dez-image` names:
// the overlay was the overlay of an image first, and the players use its
// tooltip classes too (MediaPlayer.vue).

/** Tells the key of the asset whose text starts at `from` in `state`, for
 *  the tooltip of an overlay item (`AssetTooltip`); null when no asset of
 *  that kind starts there. Two texts have the same key only when they draw
 *  the same asset, so a tooltip goes when its asset changes. */
export type OverlayAssetKey = (state: EditorState, from: number) => string | null

/** The tooltip of an overlay item of the asset whose text starts at
 *  `from`. */
export interface AssetTooltip {
  from: number
  /** The key of the asset (`keyAt`), so that the tooltip goes when the
   *  asset changes. */
  key: string
  keyAt: OverlayAssetKey
  tooltip: Tooltip
}

/** Shows an overlay item's tooltip (its `from` is in the doc before the
 *  transaction's changes), or hides it (null). */
export const setAssetTooltip = StateEffect.define<AssetTooltip | null>()

/** The overlay item tooltip, if one shows. CM's `hoverTooltip` (the link
 *  tooltip) finds a tooltip from a doc position only, and all the items are
 *  in one widget at one position, so the items show and hide theirs
 *  (`AssetTooltipHover`). It never outlives its asset: it follows the asset
 *  through edits around it (a stream in another section), and goes when
 *  the asset's text changes or goes, as its widget is drawn again then, and
 *  with the state (a tab switch, `setState`). While it follows, its view
 *  and DOM stay (CM keeps a tooltip view while its `create` is the same). */
const assetTooltipField = StateField.define<AssetTooltip | null>({
  create: () => null,
  update(value, tr) {
    let next = value
    for (const effect of tr.effects) if (effect.is(setAssetTooltip)) next = effect.value
    if (!next || (next === value && !tr.docChanged)) return next
    const from = tr.changes.mapPos(next.from, 1)
    if (from !== next.from) next = { ...next, from, tooltip: { ...next.tooltip, pos: from } }
    return next.keyAt(tr.state, from) === next.key ? next : null
  },
  provide: (field) => showTooltip.from(field, (value) => value?.tooltip ?? null),
})

/** The overlay item tooltip that shows in `state`, if any. */
export function assetTooltip(state: EditorState): AssetTooltip | null {
  return state.field(assetTooltipField, false) ?? null
}

/** How long the pointer rests on an overlay item before its tooltip shows:
 *  the hover time of CM's `hoverTooltip`, as for the link URL tooltip. */
const ASSET_TOOLTIP_DELAY_MS = 300

/** The wait before an overlay item's tooltip shows when the pointer comes
 *  onto the item at `now`. There is none for a short time after the
 *  pointer left an item whose tooltip showed (`lastHiddenAt`), so that a
 *  move from the id badge to the trash shows the next tooltip at once. */
export function assetTooltipDelay(now: number, lastHiddenAt: number): number {
  return now - lastHiddenAt < ASSET_TOOLTIP_DELAY_MS ? 0 : ASSET_TOOLTIP_DELAY_MS
}

/** The gap between a tooltip and the toolbar of its item. */
const ASSET_TOOLTIP_GAP_PX = 6

/** A rect outside of every editor: CM hides a tooltip anchored there
 *  (`Tooltip.clip`). */
const OFF_SCREEN: Rect = { left: -1e5, right: -1e5, top: -1e5, bottom: -1e5 }

/** The rect that CM places the tooltip `dom` of `item` against (above, or
 *  below when there is no room above): the top and the bottom of the row
 *  of the toolbar's pills (in the "Image not found" box, of the item's
 *  pill; on a font card, of the item itself), so that the tooltip never
 *  covers an item, and the tooltip's width centered on the item. CM keeps
 *  it inside the window. An item that is no longer in the editor (its
 *  widget was drawn again, or scrolled out of the viewport) hides the
 *  tooltip. */
function tooltipAnchor(item: HTMLElement, dom: HTMLElement): Rect {
  if (!item.isConnected) return OFF_SCREEN
  const { left, right } = item.getBoundingClientRect()
  const toolbar = item.closest('.dez-image__overlay-row') ?? item.closest('.dez-image__overlay') ?? item
  const { top, bottom } = toolbar.getBoundingClientRect()
  const halfWidth = dom.getBoundingClientRect().width / 2
  const center = (left + right) / 2
  return { left: center - halfWidth, right: center + halfWidth, top, bottom }
}

/** Shows and hides the overlay item tooltips (`assetTooltipField`) as the
 *  pointer comes onto an item and leaves it (`addTooltip`), and hides them
 *  when a button of the overlay is pressed (`overlayButton`), and on a
 *  context press of the asset (`addAssetMenu`). */
class AssetTooltipHover implements PluginValue {
  // `number`, the browser's timer id type (see `closeTimer` in
  // ToastCard.vue).
  private timer: number | null = null
  private lastHiddenAt = -Infinity

  constructor(private readonly view: EditorView) {}

  enter(keyAt: OverlayAssetKey, place: AssetPlace, item: HTMLElement, content: () => HTMLElement): void {
    this.cancel()
    const show = (): void => {
      this.timer = null
      const from = place()
      const key = from === null ? null : keyAt(this.view.state, from)
      if (from === null || key === null) return
      // A new `create` each time, so CM makes a new tooltip view.
      const tooltip: Tooltip = {
        pos: from,
        above: true,
        create: () => {
          const dom = content()
          return { dom, offset: { x: 0, y: ASSET_TOOLTIP_GAP_PX }, getCoords: () => tooltipAnchor(item, dom) }
        },
      }
      this.view.dispatch({ effects: setAssetTooltip.of({ from, key, keyAt, tooltip }) })
    }
    const delay = assetTooltipDelay(Date.now(), this.lastHiddenAt)
    if (delay === 0) show()
    else this.timer = window.setTimeout(show, delay)
  }

  leave(): void {
    if (assetTooltip(this.view.state)) this.lastHiddenAt = Date.now()
    this.hide()
  }

  hide(): void {
    this.cancel()
    if (assetTooltip(this.view.state)) this.view.dispatch({ effects: setAssetTooltip.of(null) })
  }

  destroy(): void {
    this.cancel()
  }

  private cancel(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
  }
}

const assetTooltipHover = ViewPlugin.fromClass(AssetTooltipHover)

/** Hides the overlay item tooltip of `view`, and the one that waits for its
 *  hover time: a prompt, the zoom, or a menu shows over it. */
export function hideAssetTooltip(view: EditorView): void {
  view.plugin(assetTooltipHover)?.hide()
}

/** Shows the tooltip `content` while the pointer rests on `item`, an
 *  overlay item of the asset whose text is at `place`; `keyAt` tells the
 *  key of the assets of its kind (`OverlayAssetKey`). */
export function addTooltip(view: EditorView, keyAt: OverlayAssetKey, place: AssetPlace, item: HTMLElement, content: () => HTMLElement): void {
  item.addEventListener('mouseenter', () => view.plugin(assetTooltipHover)?.enter(keyAt, place, item, content))
  item.addEventListener('mouseleave', () => view.plugin(assetTooltipHover)?.leave())
}

/** The content of a tooltip with a title (`.dez-image-tooltip` in
 *  `dezTheme`): what the item is, then what it is for. */
export function tooltipContent(title: string, ...text: Array<string | Node>): HTMLElement {
  const dom = document.createElement('div')
  dom.className = 'dez-image-tooltip'
  dom.setAttribute('role', 'tooltip')
  const titleLine = document.createElement('div')
  titleLine.className = 'dez-image-tooltip__title'
  titleLine.textContent = title
  const textLine = document.createElement('div')
  textLine.className = 'dez-image-tooltip__text'
  textLine.append(...text)
  dom.append(titleLine, textLine)
  return dom
}

/** The kinds of assets that have an overlay, by the noun of their texts. */
const OVERLAY_NOUNS = { image: 'Image', font: 'Font' } as const satisfies Partial<Record<AssetIconKind, string>>

export type OverlayAssetKind = keyof typeof OVERLAY_NOUNS

/** The badge with the id of an asset of `kind` (`.dez-image__id` in
 *  `dezTheme`): the symbol of its kind, then the id. Its text is only the
 *  id. */
export function idBadge(kind: OverlayAssetKind, id: string): HTMLElement {
  const badge = document.createElement('span')
  badge.className = 'dez-image__id'
  badge.setAttribute('role', 'img')
  badge.setAttribute('aria-label', `${OVERLAY_NOUNS[kind]} id: ${id}`)
  badge.append(assetIcon(kind), id)
  return badge
}

/** The id badge's tooltip. Models get the id in the text of the asset
 *  (`withoutStoredFilePaths`), so a message can name the asset by it. */
export function idTooltip(kind: OverlayAssetKind, id: string): HTMLElement {
  const source = document.createElement('code')
  source.textContent = `${kind} @${id}`
  return tooltipContent(`${OVERLAY_NOUNS[kind]} id: ${id}`, `Refer to this ${kind} in a message as `, source, '.')
}

/** A button of the actions pill (`.dez-image__zoom`, `.dez-image__trash`
 *  in `dezTheme`). Its press keeps the focus and the caret where they are
 *  (as the Submit button's does), and hides the tooltip, as what the click
 *  opens (a prompt, the zoom) goes over it. The widget of the asset keeps
 *  its events from CodeMirror. It is out of the Tab order, so Tab in the
 *  editor never lands on it while it is hidden. It has no native `title`:
 *  its tooltip is Dez's own (`addTooltip`). */
export function overlayButton(view: EditorView, className: string, label: string, icon: SVGSVGElement, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.setAttribute('aria-label', label)
  button.tabIndex = -1
  button.appendChild(icon)
  button.addEventListener('mousedown', (event) => {
    event.preventDefault()
    hideAssetTooltip(view)
  })
  button.addEventListener('click', onClick)
  return button
}

/** A magnifier with a plus, for the zoom button. */
export function zoomIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', [
    ['circle', { cx: '7', cy: '7', r: '4.75', ...ROUND_STROKE, 'stroke-width': '1.4' }],
    ['path', { d: 'M10.5 10.5l3.25 3.25M7 5v4M5 7h4', ...ROUND_STROKE, 'stroke-width': '1.4' }],
  ])
}

/** What the asset menu of a drawn asset offers (`dez.controller/menu/
 *  popupAsset`): the file of "Reveal in File Manager", and what "Export…"
 *  exports. Null disables the item, as for a file that is not there. */
export interface AssetMenu {
  file: string | null
  export: AssetExport | null
}

/** Gives the drawn asset `root` the asset menu: a context click on it pops
 *  up the native menu with "Reveal in File Manager" and "Export…" for
 *  `menu()`, in place of the webview's own menu. The click leaves the
 *  caret, the selection, and the focus where they are. */
export function addAssetMenu(view: EditorView, root: HTMLElement, menu: () => AssetMenu): void {
  // A context press (the right button, or on macOS the main button with
  // Ctrl) is canceled: CodeMirror skips a canceled press, so the caret does
  // not move, and the focus does not change. The overlay's tooltip closes,
  // as the menu shows over it.
  root.addEventListener('mousedown', (event) => {
    if (event.button !== 2 && !(isMacPlatform && event.button === 0 && event.ctrlKey)) return
    event.preventDefault()
    hideAssetTooltip(view)
  })
  // On macOS a context click selects the word next to the pointer before
  // its `contextmenu` event, also after a canceled press, when the editor
  // has the focus or the target is text (`sendContextMenuEvent` in WebKit's
  // EventHandler.cpp). That selection starts with `selectstart`, and is
  // canceled with it. No other selection starts in the asset: CodeMirror
  // takes the presses of the main button itself.
  root.addEventListener('selectstart', (event) => event.preventDefault())
  root.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    void sbp('dez.controller/menu/popupAsset', menu())
  })
}

/** The tooltips of the overlay items, for each module that draws an
 *  overlay (CodeMirror keeps one copy of the field and the plugin). */
export function assetOverlay(): Extension {
  return [assetTooltipField, assetTooltipHover]
}
