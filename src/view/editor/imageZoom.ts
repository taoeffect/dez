import type { EditorState } from '@codemirror/state'
import { ViewPlugin, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view'
import sbp from '@sbp/sbp'
import { keyName } from 'w3c-keyname'
import type { AssetMenu } from './assetOverlay'
import { coverBox, type Box } from './coverBox'
import { focusKeepingScroll } from './focus'
import { ROUND_STROKE, svgIcon } from './svgIcon'

// The image zoom: one image of the conversation, or the specimen of a font
// (fonts.ts), as large as it fits in the conversation view, over a dimmed
// and blurred backdrop. The magnifier of an image's or a font's toolbar
// opens it; the X, Escape, or a click on the backdrop closes it.
//
// The layer is a child of the editor's root (`view.dom`), so the editor's
// theme styles it (`.dez-image-zoom` in `dezTheme`), with a fixed place on
// the box of the scroller (`coverBox`). It is not in the scroller: there
// the scroller's stacking context would put it under the scrollbar, and the
// wheel turns and clicks on it would go to CodeMirror, which listens on the
// scroller and the content. The zoom is a modal for the keys of Dez, as an
// expanded app is (`isPanelOpen`, view/panels.ts), and Escape closes it
// after the panels that show over it.
//
// A zoom of the font cards of Help (view/help/shippedFontCards.ts) covers a
// panel in place of the editor (`ZoomRequest.cover`): its layer is in the
// panel, in a holder with the theme classes of the editor, so that the
// theme still styles it. It goes on the new box of the panel after a
// change of the window size, and gives the keyboard back to the panel on
// close. Escape closes it before the panel under it (`isZoomOverPanel`).
//
// The image grows from its place in the text to its zoomed place (a FLIP:
// the zoomed image is drawn at its final place, and a transform animation
// starts it at the drawn image's rect), and goes back to it on close. The
// drawn image hides while the zoom shows it (`data-zoomed`). The specimen
// of a font is on a paper, which is not the card of the font: the paper
// grows out of the card as it fades in, and goes back into it as it fades
// out, and the card stays. With reduced motion the image or the paper only
// fades.
//
// This module knows nothing of the editor state: images.ts and fonts.ts
// tell it what to show and whether a state still shows it
// (`ZoomRequest.shownIn`), and `zoomFollow` closes the zoom when its asset
// goes.

const ZOOM_CLASS = 'dez-image-zoom'

/** The room between the zoomed image or paper and each edge of the
 *  conversation view, in px. The X is in the room of the top-right corner
 *  (32px at 12px from the edges, `.dez-image-zoom__close` in `dezTheme`),
 *  so it never covers the image. */
export const ZOOM_MARGIN_PX = 52

/** The paper of a font's specimen (`.dez-image-zoom__paper` in
 *  `dezTheme`): the room between its edge and its content, and the line of
 *  the font's name over the specimen with the room under it, in px. */
export const ZOOM_PAPER_PADDING_PX = 28
export const ZOOM_FONT_NAME_LINE_PX = 18
export const ZOOM_FONT_NAME_GAP_PX = 14

/** The room that the paper of a specimen takes around it: its padding,
 *  and the name of the font. The specimen gets the rest. */
const PAPER_CHROME: Size = {
  width: 2 * ZOOM_PAPER_PADDING_PX,
  height: 2 * ZOOM_PAPER_PADDING_PX + ZOOM_FONT_NAME_LINE_PX + ZOOM_FONT_NAME_GAP_PX,
}
const NO_CHROME: Size = { width: 0, height: 0 }

/** The attribute of a drawn image whose image the zoom shows: `dezTheme`
 *  hides it. CodeMirror ignores an attribute change in a widget. */
const ZOOMED_ATTRIBUTE = 'data-zoomed'

const OPEN_MS = 240
const CLOSE_MS = 200
const FADE_MS = 160
/** The easing of the image toolbar's entrance (`.dez-image__overlay`). */
const EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
const EASE_IN_OUT = 'cubic-bezier(0.4, 0, 0.2, 1)'

type Size = Pick<Box, 'width' | 'height'>

/** Where the zoomed image of natural size `natural` goes in an area of
 *  size `area`, relative to the area: as large as it fits with `margin` on
 *  each side, at its aspect ratio, in the middle. A small image grows to
 *  fit too. An image with no natural size (an SVG file with none) gets the
 *  whole room inside the margin. Whole px, at least 1 each way. `chrome`
 *  is the room of a frame around the image (the paper of a specimen),
 *  which does not scale: the box holds it, and the image gets the rest. */
export function zoomedImageRect(area: Size, natural: Size, margin: number, chrome: Size = NO_CHROME): Box {
  const roomWidth = Math.max(1, area.width - 2 * margin - chrome.width)
  const roomHeight = Math.max(1, area.height - 2 * margin - chrome.height)
  const sized = natural.width > 0 && natural.height > 0
  const scale = sized ? Math.min(roomWidth / natural.width, roomHeight / natural.height) : 1
  const width = (sized ? Math.max(1, Math.round(natural.width * scale)) : roomWidth) + chrome.width
  const height = (sized ? Math.max(1, Math.round(natural.height * scale)) : roomHeight) + chrome.height
  return {
    left: Math.round((area.width - width) / 2),
    top: Math.round((area.height - height) / 2),
    width,
    height,
  }
}

/** An image file that the zoom shows. */
interface ImageContent {
  kind: 'image'
  /** The URL of the image file (the `src` of the drawn image). */
  url: string
  /** The alt text of the drawn image. */
  alt: string
}

/** The specimen of a font that the zoom shows: a picture of its glyphs
 *  (`fontPreviewSvg`), of `width` by `height` in its own units, which is
 *  the mask of a box in the text color, on a paper under the name of the
 *  font. */
interface FontContent {
  kind: 'font'
  /** The URL of the picture of the specimen. */
  url: string
  width: number
  height: number
  /** The name of the font, the heading of the paper; null for a font that
   *  tells none: the heading is then "Font", and the labels for a screen
   *  reader are plain, as on the card. */
  name: string | null
}

/** What the zoom shows. */
export interface ZoomRequest {
  /** The id of the tab whose conversation the editor shows; null for an
   *  editor that shows no conversation (the font cards of Help). */
  tabId: string | null
  /** The path of the image file, or the `src` of the font tag. */
  path: string
  /** The id of the asset; null for an old image reference with none, and
   *  for a font that Dez ships. */
  id: string | null
  content: ImageContent | FontContent
  /** The asset menu of a context click on the zoomed image or paper; null
   *  for an asset with no menu. */
  menu: AssetMenu | null
  /** The panel that the zoom covers in place of the conversation view, and
   *  which gets the keyboard back on close; with none, the zoom covers the
   *  conversation view. */
  cover?: HTMLElement
  /** Whether the editor state `state` still shows the asset: the zoom
   *  closes when it does not (`zoomFollow`). */
  shownIn: (state: EditorState) => boolean
  /** The drawn asset of the same text now (the image or the font card that
   *  was clicked, while it is in the page); null when the editor draws
   *  none. The zoom grows from it and goes back to it. */
  findSource: () => HTMLElement | null
}

interface OpenZoom extends Omit<ZoomRequest, 'content'> {
  view: EditorView
  kind: ZoomRequest['content']['kind']
  layer: HTMLDivElement
  backdrop: HTMLDivElement
  /** The zoomed image, or the paper of the specimen. */
  content: HTMLElement
  /** The image whose decode the zoom waits for: the zoomed image, or a
   *  second image of the picture of the specimen, which puts the picture
   *  in the cache of the page, so that its mask draws in the first frame. */
  picture: HTMLImageElement
  closeButton: HTMLButtonElement
  /** The size of the specimen; null for an image, whose size is known
   *  after its decode. */
  specimenSize: Size | null
  /** The room that the paper takes around the specimen. */
  chrome: Size
  /** The size that the content scales from, once its picture is decoded;
   *  null before. */
  natural: Size | null
  /** The place that the styles of the layer have now, in the window. */
  layerBox: Box | null
  /** The place that the styles of the content have now, in the layer. */
  contentBox: Box | null
  /** The element of a zoom over a panel that holds the layer in it, with
   *  the theme classes of the editor; null for a zoom of the conversation
   *  view, whose layer is in the editor's root. */
  holder: HTMLDivElement | null
  /** Closes the zoom when the editor gets the keyboard. */
  onEditorFocus: () => void
  /** Puts a zoom over a panel on the new box of the panel. */
  onResize: () => void
}

// The zoom that shows; null when none does. A closed zoom stops being a
// modal at once, while its close animation runs (`closing`).
let shown: OpenZoom | null = null

// The layer of the zoom whose close animation runs, and what ends it at
// once.
let closing: { layer: HTMLDivElement, finish: () => void } | null = null

/** Whether the zoom shows an image or a specimen. */
export function isImageZoomOpen(): boolean {
  return shown !== null
}

/** Whether the zoom that shows covers a panel (`ZoomRequest.cover`), not
 *  the conversation view: Escape closes it before that panel. */
export function isZoomOverPanel(): boolean {
  return shown?.cover !== undefined
}

/** The box in the window that the layer of `zoom` covers: its panel, or
 *  the conversation view. */
function zoomBox(zoom: Pick<OpenZoom, 'view' | 'cover'>): Box {
  if (!zoom.cover) return coverBox(zoom.view)
  const { left, top, width, height } = zoom.cover.getBoundingClientRect()
  return { left, top, width, height }
}

/** Hides the drawn image `img` of `view` when the zoom shows its image: the
 *  editor drew the image again (a rebuild of the tab, a panel that opened)
 *  while the zoom showed it. */
export function hideIfZoomed(view: EditorView, img: HTMLImageElement, path: string, id: string | null): void {
  if (shown?.view === view && shown.kind === 'image' && shown.natural && shown.path === path && shown.id === id) {
    img.setAttribute(ZOOMED_ATTRIBUTE, '')
  }
}

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, part: string): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag)
  made.className = `${ZOOM_CLASS}__${part}`
  return made
}

// The X: two strokes that cross.
function closeIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', [['path', { d: 'M4 4l8 8M12 4l-8 8', ...ROUND_STROKE, 'stroke-width': '1.6' }]])
}

// The zoomed image of `content`.
function imageContent({ url, alt }: ImageContent): Pick<OpenZoom, 'content' | 'picture'> {
  const image = element('img', 'img')
  image.alt = alt
  image.draggable = false
  image.src = url
  return { content: image, picture: image }
}

// The paper of the specimen of `content`: the name of the font, and under
// it the specimen, a box in the text color with the picture of the glyphs
// as its mask, so that the glyphs follow the theme, as on the font card.
function paperContent({ url, name }: FontContent): Pick<OpenZoom, 'content' | 'picture'> {
  const paper = element('div', 'paper')
  const heading = element('div', 'font-name')
  heading.textContent = name ?? 'Font'
  const specimen = element('div', 'specimen')
  specimen.setAttribute('role', 'img')
  specimen.setAttribute('aria-label', name === null ? 'Specimen of the font' : `Specimen of the font ${name}`)
  specimen.style.setProperty('--dez-font-specimen', `url("${url}")`)
  paper.append(heading, specimen)
  const picture = new Image()
  picture.src = url
  return { content: paper, picture }
}

// The layer of `request`, not yet in the page.
function buildZoom(view: EditorView, { content: shows, ...request }: ZoomRequest): OpenZoom {
  const layer = document.createElement('div')
  layer.className = ZOOM_CLASS
  layer.setAttribute('role', 'dialog')
  layer.setAttribute('aria-modal', 'true')
  layer.setAttribute('aria-label', shows.kind === 'image' ? `Zoom of image ${request.id ?? shows.alt}` : shows.name === null ? 'Zoom of the font' : `Zoom of font ${shows.name}`)
  // The layer itself takes the keyboard at the open, not the X: WebKit
  // shows the focus ring of a button that a script focuses after a press
  // in the editor, and a mouse user should not see it.
  layer.tabIndex = -1
  const backdrop = element('div', 'backdrop')
  const { content, picture } = shows.kind === 'image' ? imageContent(shows) : paperContent(shows)
  // Hidden until its picture is decoded and it is placed (`showContent`).
  content.style.visibility = 'hidden'
  const closeButton = element('button', 'close')
  closeButton.type = 'button'
  closeButton.title = 'Close (Escape)'
  closeButton.setAttribute('aria-label', 'Close the zoom')
  closeButton.append(closeIcon())
  layer.append(backdrop, content, closeButton)
  const zoom: OpenZoom = {
    ...request,
    view,
    kind: shows.kind,
    layer,
    backdrop,
    content,
    picture,
    closeButton,
    specimenSize: shows.kind === 'font' ? { width: shows.width, height: shows.height } : null,
    chrome: shows.kind === 'font' ? PAPER_CHROME : NO_CHROME,
    natural: null,
    layerBox: null,
    contentBox: null,
    holder: null,
    onEditorFocus: () => closeImageZoom(),
    onResize: () => {
      if (shown === zoom) placeZoom(zoom, zoomBox(zoom))
    },
  }

  // A click on the backdrop closes the zoom, when the press started there
  // too: a press on the content that ends on the backdrop is no click on
  // it. A press keeps the keyboard in the layer, and starts no text
  // selection and no drag of the image.
  let pressedOnBackdrop = false
  layer.addEventListener('mousedown', (event) => {
    pressedOnBackdrop = event.button === 0 && event.target === backdrop
    if (!closeButton.contains(event.target as Node)) event.preventDefault()
  })
  layer.addEventListener('click', (event) => {
    if (event.target === backdrop && pressedOnBackdrop) closeImageZoom()
  })
  closeButton.addEventListener('click', () => closeImageZoom())
  // The X is the only control, so Tab puts the keyboard on it, and keeps
  // it there: the text under the layer must not get the keyboard. Escape
  // goes on to the window, whose handler closes the top layer
  // (`closeTopPanel`). `keyName`, not `event.key`: WebKitGTK gives
  // Shift+Tab the key `Unidentified` (GTK's `ISO_Left_Tab` has no key
  // value there), and `keyName` reads its key code.
  layer.addEventListener('keydown', (event) => {
    if (keyName(event) !== 'Tab') return
    event.preventDefault()
    closeButton.focus({ preventScroll: true })
  })
  // A context click on the image or the paper pops up the asset menu, as
  // on the drawn asset (`addAssetMenu`, assetOverlay.ts), in place of the
  // webview's own menu; the backdrop has none, nor an asset with no menu.
  layer.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    if (zoom.menu && content.contains(event.target as Node)) void sbp('dez.controller/menu/popupAsset', zoom.menu)
  })
  return zoom
}

// Writes only the styles that change: a write of the same place would
// still make the browser check the layout again.
function placeElement(target: HTMLElement, box: Box, styled: Box | null): void {
  for (const side of ['left', 'top', 'width', 'height'] as const) {
    if (styled?.[side] !== box[side]) target.style[side] = `${box[side]}px`
  }
}

// Puts the layer of `zoom` at `box` (in the window), and its content, once
// its size is known, at its zoomed place in it.
function placeZoom(zoom: OpenZoom, box: Box): void {
  placeElement(zoom.layer, box, zoom.layerBox)
  zoom.layerBox = box
  if (!zoom.natural) return
  const contentBox = zoomedImageRect(box, zoom.natural, ZOOM_MARGIN_PX, zoom.chrome)
  placeElement(zoom.content, contentBox, zoom.contentBox)
  zoom.contentBox = contentBox
}

// The place of the zoomed content of `zoom` in the window, with no
// transform.
function contentWindowBox(zoom: OpenZoom): Box | null {
  const { layerBox, contentBox } = zoom
  if (!layerBox || !contentBox) return null
  return { left: layerBox.left + contentBox.left, top: layerBox.top + contentBox.top, width: contentBox.width, height: contentBox.height }
}

// The transform that draws the content placed at `box` at `rect`, both in
// the window. The content's transform origin is its top-left corner
// (`dezTheme`).
function transformTo(rect: Box, box: Box): string {
  return `translate(${rect.left - box.left}px, ${rect.top - box.top}px) scale(${rect.width / box.width}, ${rect.height / box.height})`
}

// The transform that draws the content placed at `box` inside `rect`, both
// in the window: as large as it fits, at its own aspect ratio, in the
// middle. A font card is far wider than the paper of its specimen, and a
// scale to the card's rect (`transformTo`) would stretch the glyphs.
function transformInto(rect: Box, box: Box): string {
  const scale = Math.min(rect.width / box.width, rect.height / box.height)
  const left = rect.left + (rect.width - box.width * scale) / 2
  const top = rect.top + (rect.height - box.height * scale) / 2
  return `translate(${left - box.left}px, ${top - box.top}px) scale(${scale})`
}

// The rect of the drawn asset `source` in the window when a part of it is
// in the conversation view `box`; null when none is.
function visibleRect(source: HTMLElement | null, box: Box | null): Box | null {
  if (!source?.isConnected || !box) return null
  const rect = source.getBoundingClientRect()
  const inView = rect.width > 0 && rect.height > 0 && rect.right > box.left && rect.left < box.left + box.width
    && rect.bottom > box.top && rect.top < box.top + box.height
  return inView ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
}

// Shows the content of `zoom` once its picture is decoded, so that its
// first frame is whole: it grows from the drawn asset, or fades in when
// that is out of view.
async function showContent(zoom: OpenZoom): Promise<void> {
  const { content, picture } = zoom
  try {
    await picture.decode()
  } catch {
    // The error can name the URL of the file, which stays out of the log.
    if (shown === zoom) {
      console.error(zoom.kind === 'image' ? '[imageZoom] The image could not be decoded' : '[imageZoom] The specimen of the font could not be decoded')
      closeImageZoom('now')
    }
    return
  }
  if (shown !== zoom) return
  zoom.natural = zoom.specimenSize ?? { width: picture.naturalWidth, height: picture.naturalHeight }
  placeZoom(zoom, zoomBox(zoom))
  content.style.visibility = ''
  const source = zoom.findSource()
  const from = visibleRect(source, zoom.layerBox)
  if (zoom.kind === 'image') source?.setAttribute(ZOOMED_ATTRIBUTE, '')
  const box = contentWindowBox(zoom)
  if (from && box && !reducedMotion()) {
    const frames: Keyframe[] = zoom.kind === 'image'
      ? [{ transform: transformTo(from, box) }, { transform: 'none' }]
      : [{ transform: transformInto(from, box), opacity: 0 }, { opacity: 1, offset: 0.5 }, { transform: 'none', opacity: 1 }]
    content.animate(frames, { duration: OPEN_MS, easing: EASE_OUT })
  } else {
    content.animate(fadeFrames(1, 0), { duration: FADE_MS, easing: EASE_OUT })
  }
}

// The frames of a fade of the content to `to` from `from` (both
// opacities): with a small change of size about its middle, unless the
// user asked for reduced motion.
function fadeFrames(to: number, from: number): Keyframe[] {
  if (reducedMotion()) return [{ opacity: from }, { opacity: to }]
  const small = 'scale(0.96)'
  return [
    { opacity: from, transform: to > from ? small : 'none', transformOrigin: 'center' },
    { opacity: to, transform: to > from ? 'none' : small, transformOrigin: 'center' },
  ]
}

/** Shows the image or the specimen of `request` over the conversation view
 *  of `view`, or over the panel `request.cover`, with the keyboard in the
 *  layer. The press on the magnifier keeps the keyboard where it was: the
 *  zoom gives it back to the editor, or to the panel, on close. */
export function openImageZoom(view: EditorView, request: ZoomRequest): void {
  // The new zoom takes the keyboard: the old one gives it back to nothing.
  closeZoom('now', false)
  closing?.finish()
  // Find has no text to show under a zoom of the conversation view. The
  // close gives the keyboard to the editor, before the listener below is
  // there. A zoom over a panel covers no text of the conversation: Find
  // stays open under the panel, as under any modal (FindDropdown.vue).
  if (!request.cover) sbp('dez.editor/closeFind')
  const zoom = buildZoom(view, request)
  shown = zoom
  // The user must never type into text that the zoom covers: the zoom
  // closes when the editor gets the keyboard.
  view.contentDOM.addEventListener('focusin', zoom.onEditorFocus)
  placeZoom(zoom, zoomBox(zoom))
  const { cover } = zoom
  if (cover) {
    // `display: contents` gives the holder no box: the layer has its fixed
    // place in the window, as in the editor's root. The layer takes the
    // rounded corners of the panel, as it covers all of it.
    const holder = document.createElement('div')
    holder.className = view.themeClasses
    holder.style.display = 'contents'
    zoom.layer.style.borderRadius = getComputedStyle(cover).borderRadius
    holder.append(zoom.layer)
    cover.append(holder)
    zoom.holder = holder
    // CodeMirror tells no change of the place of the panel, only of the
    // editor's size (`zoomFollow`).
    window.addEventListener('resize', zoom.onResize)
  } else {
    view.dom.append(zoom.layer)
  }
  zoom.layer.focus({ preventScroll: true })
  zoom.backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OPEN_MS, easing: 'ease-out' })
  // The X comes in a little after the backdrop, so the eye goes to the
  // content first.
  zoom.closeButton.animate(
    reducedMotion() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.85)' }, { opacity: 1, transform: 'none' }],
    { duration: FADE_MS, delay: 80, easing: EASE_OUT, fill: 'backwards' },
  )
  void showContent(zoom)
}

// Takes the layer of `zoom` out of the page, and shows the drawn images
// that it hid.
function removeZoom(zoom: OpenZoom): void {
  zoom.layer.remove()
  zoom.holder?.remove()
  for (const hidden of zoom.view.dom.querySelectorAll(`[${ZOOMED_ATTRIBUTE}]`)) hidden.removeAttribute(ZOOMED_ATTRIBUTE)
}

/** How a close looks: `back` goes back to the drawn asset when it is in
 *  view (else as `fade`), `fade` fades out where it is, `now` ends at once.
 *  With reduced motion `back` fades too. */
export type ZoomClose = 'back' | 'fade' | 'now'

/** Closes the zoom: it stops being a modal at once, and the editor, or the
 *  panel that it covers, gets the keyboard back when the zoom had it.
 *  Returns whether one showed. */
export function closeImageZoom(how: ZoomClose = 'back'): boolean {
  return closeZoom(how, true)
}

// `closeImageZoom`; with `focusBack` false, the keyboard stays where it
// is.
function closeZoom(how: ZoomClose, focusBack: boolean): boolean {
  const zoom = shown
  if (!zoom) return false
  shown = null
  const { view, layer, backdrop, content, closeButton, cover } = zoom
  view.contentDOM.removeEventListener('focusin', zoom.onEditorFocus)
  window.removeEventListener('resize', zoom.onResize)
  layer.setAttribute('data-closing', '')
  const focused = document.activeElement
  if (focusBack && (!focused || focused === document.body || layer.contains(focused))) {
    // Later, as a close can come from inside an editor update (a new state
    // of the editor), where the editor takes no focus.
    queueMicrotask(() => {
      if (cover) {
        if (cover.isConnected) cover.focus({ preventScroll: true })
      } else if (view.dom.isConnected) {
        focusKeepingScroll(view)
      }
    })
  }
  if (how === 'now' || !layer.isConnected) {
    removeZoom(zoom)
    return true
  }

  // Each animation goes on from where the open left it.
  const box = contentWindowBox(zoom)
  const now = content.getBoundingClientRect()
  const opacities = [backdrop, content, closeButton].map((part) => Number(getComputedStyle(part).opacity))
  const target = how === 'back' && box && !reducedMotion() ? visibleRect(zoom.findSource(), zoom.layerBox) : null
  for (const animation of layer.getAnimations({ subtree: true })) animation.cancel()

  let done = false
  const finish = () => {
    if (done) return
    done = true
    if (closing?.layer === layer) closing = null
    removeZoom(zoom)
  }
  closing = { layer, finish }
  const options: KeyframeAnimationOptions = { duration: CLOSE_MS, easing: EASE_IN_OUT, fill: 'forwards' }
  // The longest animation, so the layer goes when all of them are over.
  const fade = backdrop.animate([{ opacity: opacities[0] }, { opacity: 0 }], options)
  closeButton.animate([{ opacity: opacities[2] }, { opacity: 0 }], { duration: 100, fill: 'forwards' })
  if (target && box) {
    const from = transformTo({ left: now.left, top: now.top, width: now.width, height: now.height }, box)
    const frames: Keyframe[] = zoom.kind === 'image'
      ? [{ transform: from }, { transform: transformTo(target, box) }]
      : [{ transform: from, opacity: opacities[1] }, { opacity: opacities[1], offset: 0.5 }, { transform: transformInto(target, box), opacity: 0 }]
    content.animate(frames, options)
  } else if (zoom.natural) {
    content.animate(fadeFrames(0, opacities[1]), { ...options, duration: FADE_MS })
  }
  // A cancel (the layer left the page) rejects `finished`.
  fade.finished.then(finish, finish)
  return true
}

/** Keeps the zoom on its asset. It closes when the editor shows another
 *  tab, and when the editor state does not show its asset
 *  (`ZoomRequest.shownIn`: a delete, an undo, an edit of its text). A
 *  rebuild of the same tab (`setState` of a compaction that keeps the
 *  asset) keeps it, so that the zoom does not close under the user. It goes
 *  on the new box of the conversation view after each change of the
 *  layout. */
class ZoomFollow implements PluginValue {
  // `setState` makes the plugins anew, so the constructor sees each new
  // state. CodeMirror is still in its update then, and the old DOM is in
  // the page: a close there only fades, with no look for the drawn asset.
  constructor(private readonly view: EditorView) {
    this.check(view.state)
  }

  update(update: ViewUpdate): void {
    if (shown?.view !== this.view) return
    if (update.transactions.length > 0 && !this.check(update.state)) return
    if (update.geometryChanged) {
      this.view.requestMeasure({
        key: this,
        read: (view) => shown?.view === view ? zoomBox(shown) : null,
        write: (box, view) => {
          if (box && shown?.view === view) placeZoom(shown, box)
        },
      })
    }
  }

  // An editor that leaves the page takes the zoom's layer with it, and the
  // zoom must not stay a modal. `setState` destroys each plugin too, while
  // the editor stays in the page.
  destroy(): void {
    const { view } = this
    queueMicrotask(() => {
      if (shown?.view === view && !view.dom.isConnected) closeImageZoom('now')
    })
  }

  // Closes the zoom of this editor when `state` does not show its asset.
  // Returns whether the zoom of this editor still shows. A zoom of an
  // editor with no conversation (`tabId` null) follows no tab.
  private check(state: EditorState): boolean {
    const zoom = shown
    if (zoom?.view !== this.view) return false
    const stays = (zoom.tabId === null || zoom.tabId === sbp('dez.model/tabs/activeId')) && zoom.shownIn(state)
    if (!stays) closeImageZoom('fade')
    return stays
  }
}

/** The plugin that keeps the zoom on its asset (`ZoomFollow`), in the
 *  extensions of each kind of asset that the zoom shows. */
export const zoomFollow = ViewPlugin.fromClass(ZoomFollow)
