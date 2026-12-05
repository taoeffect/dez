import sbp from '@sbp/sbp'
import { StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, showTooltip, type DecorationSet, type PluginValue, type Rect, type Tooltip, type ViewUpdate } from '@codemirror/view'
import { imageExport } from '../../model/chat/assetExport'
import { assetModel } from '../../model/chat/assetModels'
import { SENTINEL_CHAR, plainLiveText } from '../../model/chat/content'
import { findImageReferences, imageExtension, imageMediaType, type ImageReference, type LinkedPathRule } from '../../model/chat/images'
import { fileNameOf } from '../../utils/fileName'
import { isMacPlatform } from '../../utils/platform'
import { assetFactsText } from '../assetFacts'
import { assetIcon } from '../assetIcons'
import { assetModelLabel, assetModelTexts, modelIcon } from '../assetModelLabel'
import { sameModelFacts, type ModelFacts } from '../modelLabel'
import { IMAGE_MAX_HEIGHT_PX, SECTION_SEP, editorSizePx, sectionsField, type SectionModel } from '../thread/cmEditor'
import { measureLineHeights } from '../thread/editorMeasure'
import { modelDisplayNames } from '../thread/modelChip'
import { selectedAssetLook } from './assetSelection'
import { syncDomSelection } from './focus'
import { compactionBlockEnd } from './compactionBlock'
import { coverBox } from './coverBox'
import { drawnAssetAt, noteDrawnAsset, type AssetPlace } from './drawnAssets'
import { HiddenAssetWidget, hiddenAssetLines, hiddenAssetOwnerKinds } from './hiddenAssets'
import { closeImageZoom, hideIfZoomed, openImageZoom, placeImageZoom, zoomedImage } from './imageZoom'
import { assetModelsChanged, sectionRolesChanged } from './lineBlocks'
import { followShownRange, pendingRanges, type DocRange } from './pendingRanges'
import { endsOnSeparatorLine, sectionMemo, sectionSpans, sectionSpansField, startsOnSeparatorLine } from './sectionSpans'
import { ROUND_STROKE, svgIcon, trashIcon } from './svgIcon'
import { tableRowStarts, type TableRowStarts } from './tables'

interface ImageDecorations {
  /** In doc order. */
  images: readonly ImageReference[]
  decorations: DecorationSet
}

interface ImageSize {
  width: number
  height: number
}

/** The natural size of each image that loaded, by path. A widget that CM
 *  draws again (tab switch, stream end, scroll back into view) sizes its box
 *  from here before its image loads, so the text below does not jump. */
const naturalSizes = new Map<string, ImageSize>()

/** The size in bytes of each image file whose size was read, by path, for
 *  the facts of the overlay. A stored image's path names one file for good
 *  (each new image gets a new file name, and no file is written again), so
 *  a widget that CM draws again needs no second read. A linked file can
 *  change in place, so its size is read at each load. */
const fileSizes = new Map<string, number>()

/** Gives the box of `img` the size that the theme computes from its natural
 *  size (`.dez-image__img` in `dezTheme`). */
function setBoxSize(img: HTMLImageElement, size: ImageSize): void {
  img.style.setProperty('--dez-image-width', String(size.width))
  img.style.setProperty('--dez-image-height', String(size.height))
}

/** The badge with an image's id (`.dez-image__id` in `dezTheme`). Its text
 *  is only the id. */
function idBadge(id: string): HTMLElement {
  const badge = document.createElement('span')
  badge.className = 'dez-image__id'
  badge.setAttribute('role', 'img')
  badge.setAttribute('aria-label', `Image id: ${id}`)
  badge.append(assetIcon('image'), id)
  return badge
}

/** The facts of the image at `path` in its overlay (`assetFactsText`): its
 *  pixels and its file size once they are known, and its format from its
 *  extension. */
function imageFactsText(path: string): string {
  const type = imageMediaType(path)
  return assetFactsText({
    pixels: naturalSizes.get(path) ?? null,
    extension: type && imageExtension(type),
    bytes: fileSizes.get(path) ?? null,
  })
}

/** Reads the size of the image file at `path` (`fileSizes`), and then shows
 *  it in the overlay facts `facts`. */
async function showFileSize(path: string, facts: HTMLElement): Promise<void> {
  let size: number | null = null
  try {
    size = await sbp('dez.controller/images/fileSize', path) as number | null
  } catch {
    // The error can name the path of the file, which stays out of the log.
    console.error('[images] The size of an image file could not be read')
  }
  if (size === null) return
  fileSizes.set(path, size)
  facts.textContent = imageFactsText(path)
}

/** The button that deletes the image whose reference is at `place`
 *  (`deleteImage`). Its press keeps the focus and the caret where they are
 *  (as the Submit button's does), and `ImageWidget.ignoreEvent` keeps its
 *  events from CodeMirror. It is out of the Tab order, so Tab in the editor
 *  never lands on it while it is hidden. It has no native `title`: its
 *  tooltip is Dez's own (`trashTooltip`). */
function trashButton(view: EditorView, place: AssetPlace, path: string, linked: boolean): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'dez-image__trash'
  button.setAttribute('aria-label', linked ? 'Remove image' : 'Delete image')
  button.tabIndex = -1
  button.appendChild(trashIcon())
  button.addEventListener('mousedown', (event) => {
    event.preventDefault()
    // The click opens the prompt, which the tooltip must not outlive.
    view.plugin(imageTooltipHover)?.hide()
  })
  button.addEventListener('click', () => {
    const from = place()
    if (from !== null) void deleteImage(view, from, path)
  })
  return button
}

/** A magnifier with a plus, for the zoom button. */
function zoomIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', [
    ['circle', { cx: '7', cy: '7', r: '4.75', ...ROUND_STROKE, 'stroke-width': '1.4' }],
    ['path', { d: 'M10.5 10.5l3.25 3.25M7 5v4M5 7h4', ...ROUND_STROKE, 'stroke-width': '1.4' }],
  ])
}

/** The drawn image of the reference with `path` and `id` in `view`; null
 *  when the editor draws none of it now. */
function drawnImageOf(view: EditorView, path: string, id: string | null): HTMLImageElement | null {
  const image = renderedImages(view.state).find((image) => image.path === path && image.id === id)
  const root = image ? drawnAssetAt(view, image.from) : null
  return root?.querySelector<HTMLImageElement>('img.dez-image__img') ?? null
}

/** The magnifier: shows the drawn image `img` as large as the conversation
 *  view (imageZoom.ts). Its press keeps the focus where it is, as the
 *  trash's does, and the zoom gives the keyboard back to the editor on
 *  close. Like the trash, it is out of the Tab order, and its tooltip is
 *  Dez's own (`zoomTooltip`). */
function zoomButton(view: EditorView, img: HTMLImageElement, path: string, id: string | null): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'dez-image__zoom'
  button.setAttribute('aria-label', 'Zoom image')
  button.tabIndex = -1
  button.appendChild(zoomIcon())
  button.addEventListener('mousedown', (event) => {
    event.preventDefault()
    // The zoom covers the item of the tooltip.
    view.plugin(imageTooltipHover)?.hide()
  })
  button.addEventListener('click', () => openImageZoom(view, {
    tabId: sbp('dez.model/tabs/activeId') as string,
    path,
    id,
    url: img.src,
    alt: img.alt,
    // CodeMirror draws the image again after a rebuild of the tab.
    findSource: () => img.isConnected ? img : drawnImageOf(view, path, id),
  }))
  return button
}

/** The content of a tooltip with a title (`.dez-image-tooltip` in
 *  `dezTheme`): what the item is, then what it is for. The items of an
 *  image overlay use it. */
function tooltipContent(title: string, ...text: Array<string | Node>): HTMLElement {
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

/** The id badge's tooltip. Models get the id in the image's text
 *  (`withoutStoredFilePaths`), so a message can name the image by it. */
function idTooltip(id: string): HTMLElement {
  const source = document.createElement('code')
  source.textContent = `image @${id}`
  return tooltipContent(`Image id: ${id}`, 'Refer to this image in a message as ', source, '.')
}

/** The model label of an image (`.dez-image__model` in `dezTheme`): the
 *  model name, with the model facts as its accessible name. */
function modelItem(label: ModelFacts): HTMLElement {
  const item = document.createElement('span')
  item.className = 'dez-image__model'
  item.setAttribute('role', 'img')
  item.setAttribute('aria-label', assetModelTexts(label, 'image').ariaLabel)
  const name = document.createElement('span')
  name.className = 'dez-image__model-name'
  name.textContent = label.name
  item.append(modelIcon(), name)
  return item
}

/** The model label's tooltip: the facts of the model, each on a line. */
function modelTooltip(label: ModelFacts): HTMLElement {
  const { title, lines } = assetModelTexts(label, 'image')
  return tooltipContent(title, ...lines.map((text) => {
    const line = document.createElement('span')
    line.className = 'dez-image-tooltip__line'
    line.textContent = text
    return line
  }))
}

/** The magnifier's tooltip. */
function zoomTooltip(): HTMLElement {
  return tooltipContent('Zoom', 'Shows the image as large as the conversation view. Press Escape or click next to the image to close it.')
}

/** The trash's tooltip. The "Image not found" box has no file to delete
 *  (`dez.controller/images/delete` deletes none), and Dez never deletes a
 *  linked file (linkedFiles.ts), so their texts say that only the image's
 *  text goes. */
function trashTooltip(missing: boolean, linked: boolean): HTMLElement {
  if (linked) {
    return tooltipContent(
      'Remove image',
      'Removes the image from the conversation. Its file stays where it is. Dez asks you first.',
    )
  }
  return tooltipContent(
    'Delete image',
    missing
      ? 'The image file is not found, so this removes only the image from the conversation. Dez asks you first. You cannot undo this.'
      : 'Removes the image from the conversation and deletes its file from the Dez folder. Dez asks you first. You cannot undo this.',
  )
}

/** Shows the tooltip `content` while the pointer rests on `item`, an
 *  overlay item of the image whose reference is at `place`
 *  (`imageTooltipHover`). */
function addTooltip(view: EditorView, place: AssetPlace, item: HTMLElement, content: () => HTMLElement): void {
  item.addEventListener('mouseenter', () => view.plugin(imageTooltipHover)?.enter(place, item, content))
  item.addEventListener('mouseleave', () => view.plugin(imageTooltipHover)?.leave())
}

/** Gives the image widget `wrapper` the asset menu: a context click on the
 *  image (or on its "Image not found" box) pops up the native menu with
 *  "Reveal in File Manager" and "Export…" (`dez.controller/menu/popupAsset`),
 *  in place of the webview's own menu. The items are disabled while the box
 *  shows, as the file is not there. The click leaves the caret, the
 *  selection, and the focus where they are. */
function addAssetMenu(view: EditorView, wrapper: HTMLElement, path: string, id: string | null): void {
  // A context press (the right button, or on macOS the main button with
  // Ctrl) is canceled: CodeMirror skips a canceled press, so the caret does
  // not move, and the focus does not change. The overlay's tooltip closes,
  // as the menu shows over it.
  wrapper.addEventListener('mousedown', (event) => {
    if (event.button !== 2 && !(isMacPlatform && event.button === 0 && event.ctrlKey)) return
    event.preventDefault()
    view.plugin(imageTooltipHover)?.hide()
  })
  // On macOS a context click selects the word next to the pointer before
  // its `contextmenu` event, also after a canceled press, when the editor
  // has the focus or the target is text (`sendContextMenuEvent` in WebKit's
  // EventHandler.cpp). That selection starts with `selectstart`, and is
  // canceled with it. No other selection starts in the image: CodeMirror
  // takes the presses of the main button itself.
  wrapper.addEventListener('selectstart', (event) => event.preventDefault())
  wrapper.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    const missing = wrapper.querySelector('.dez-image-missing') !== null
    void sbp('dez.controller/menu/popupAsset', missing ? { file: null, export: null } : { file: path, export: imageExport(path, id) })
  })
}

/** The function that shows a new model label in the overlay of each drawn
 *  image, by its root element (`updateImageModel`). */
const modelUpdaters = new WeakMap<HTMLElement, (label: ModelFacts | null) => void>()

/** What `createImage` draws: an image reference, with the label of the
 *  model that made it (null for none). */
export type ImageToDraw = Pick<ImageReference, 'path' | 'id' | 'linked'> & { model: ModelFacts | null }

/** Draws an image, with an overlay that shows while the pointer is over
 *  the image: a small toolbar in its top-right corner with its id (null for
 *  an old reference with no id) in a badge, the facts of the image, the
 *  label of the model that made it (`model`), a magnifier that zooms the
 *  image (imageZoom.ts), and a trash button; each item but the facts has a
 *  tooltip. A reference to a file that does not load shows an "Image not
 *  found" box with the same overlay after its text, with no facts and no
 *  magnifier, so that its text can go too. `linked`: the file is a linked
 *  file (linkedFiles.ts), which the trash does not delete.
 *
 *  `place` tells where the image's reference is in the doc now, for the
 *  trash and the tooltips. With none, the image is drawn in place of its
 *  reference, and its DOM tells (`ImageWidget`). A hidden image is drawn in
 *  the panel of its chip (toolCalls.ts), whose DOM is at the chip's place,
 *  so the chip gives the place; the preview box of a mention
 *  (assetPreview.ts) gives the place of the image that it shows. */
export function createImage(view: EditorView, { path, id, linked, model }: ImageToDraw, place?: AssetPlace): HTMLElement {
  // The image is in a wrapper, so that the root element stays the same
  // when an image that fails to load becomes a box. The wrapper is as big
  // as the image (`.dez-image` in `dezTheme`), so the overlay can be placed
  // over the image.
  const wrapper = document.createElement('span')
  wrapper.className = 'dez-image'
  const placeNow = place ?? (() => view.contentDOM.contains(wrapper) ? view.posAtDOM(wrapper) : null)
  noteDrawnAsset(wrapper, placeNow)
  const img = document.createElement('img')
  img.className = 'dez-image__img'
  img.alt = fileNameOf(path)
  img.draggable = false
  // The toolbar is two pills (`.dez-image__overlay` in `dezTheme`): the
  // info (the id badge, the facts, the model label) and the actions (the
  // magnifier, the trash).
  const info = document.createElement('span')
  info.className = 'dez-image__overlay dez-image__info'
  if (id !== null) {
    const badge = idBadge(id)
    addTooltip(view, placeNow, badge, () => idTooltip(id))
    info.appendChild(badge)
  }
  // The pixels and the file size come in after the load.
  const facts = document.createElement('span')
  facts.className = 'dez-image__facts'
  facts.textContent = imageFactsText(path)
  info.appendChild(facts)
  const actions = document.createElement('span')
  actions.className = 'dez-image__overlay dez-image__actions'
  const zoom = zoomButton(view, img, path, id)
  addTooltip(view, placeNow, zoom, zoomTooltip)
  const trash = trashButton(view, placeNow, path, linked)
  addTooltip(view, placeNow, trash, () => trashTooltip(trash.closest('.dez-image-missing') !== null, linked))
  actions.append(zoom, trash)
  // The names of the models can come in after the draw: the label changes
  // in place (`updateImageModel`), so the image does not load again.
  let modelElement: HTMLElement | null = null
  const showModel = (label: ModelFacts | null): void => {
    let next: HTMLElement | null = null
    if (label) {
      next = modelItem(label)
      addTooltip(view, placeNow, next, () => modelTooltip(label))
    }
    if (modelElement && next) modelElement.replaceWith(next)
    else if (modelElement) modelElement.remove()
    else if (next) info.appendChild(next)
    modelElement = next
  }
  showModel(model)
  modelUpdaters.set(wrapper, showModel)
  const cached = naturalSizes.get(path)
  if (cached) setBoxSize(img, cached)
  // A load or an error changes the line's height in place, which CM does
  // not see (see `measureLineHeights`).
  img.addEventListener('load', () => {
    const size = { width: img.naturalWidth, height: img.naturalHeight }
    naturalSizes.set(path, size)
    setBoxSize(img, size)
    facts.textContent = imageFactsText(path)
    if (linked || !fileSizes.has(path)) void showFileSize(path, facts)
    if (!cached || cached.width !== size.width || cached.height !== size.height) measureLineHeights(view)
  })
  img.addEventListener('error', () => {
    naturalSizes.delete(path)
    facts.remove()
    zoom.remove()
    const box = document.createElement('span')
    box.className = 'dez-image-missing'
    box.textContent = `Image not found: ${img.alt}`
    // The box is one short line of text, so pills over its corner would
    // hide a part of it: the pills go after the text, in the box.
    box.append(info, actions)
    wrapper.replaceChildren(box)
    measureLineHeights(view)
  })
  img.src = sbp('dez.controller/images/displayUrl', path) as string
  hideIfZoomed(view, img, path, id)
  // The row along the image's top edge in which the pills sit, at its right
  // end (`.dez-image__overlay-row` in `dezTheme`). The info pill is in a
  // slot, which gets the room of the row that the actions leave.
  const slot = document.createElement('span')
  slot.className = 'dez-image__info-slot'
  slot.appendChild(info)
  const row = document.createElement('span')
  row.className = 'dez-image__overlay-row'
  row.append(slot, actions)
  wrapper.append(img, row)
  addAssetMenu(view, wrapper, path, id)
  return wrapper
}

/** Shows the model label `label` in the overlay of the image that
 *  `createImage` drew in `root`; false when `root` is no such image. */
export function updateImageModel(root: HTMLElement, label: ModelFacts | null): boolean {
  const showModel = modelUpdaters.get(root)
  showModel?.(label)
  return showModel !== undefined
}

/** An image in place of its reference (`createImage`). */
class ImageWidget extends WidgetType {
  constructor(readonly path: string, readonly id: string | null, readonly linked: boolean, readonly model: ModelFacts | null) {
    super()
  }
  eq(other: WidgetType): boolean {
    return other instanceof ImageWidget && other.path === this.path && other.id === this.id && other.linked === this.linked
      && sameModelFacts(other.model, this.model)
  }
  toDOM(view: EditorView): HTMLElement {
    return createImage(view, this)
  }
  // A new model label (the names came in, or the section got its model)
  // goes into the drawn overlay, so the image does not load again.
  updateDOM(dom: HTMLElement, _view: EditorView, from: ImageWidget): boolean {
    return from.path === this.path && from.id === this.id && from.linked === this.linked && updateImageModel(dom, this.model)
  }
  // CM uses this for the lines that it has not drawn yet: the image's box at
  // the editor font size of now, as `dezTheme` scales its max height. The
  // real box can be smaller (an editor narrower than the image).
  //
  // An image whose size is not known yet (it was not drawn in this
  // session) gets the max height: most images of a conversation are
  // taller than it (a photo, a generated image). Without it, CM takes one
  // text line for each, draws a screen of text lines of images, which
  // all load, and throws most of them away after it measured the first
  // ones. For a lower image, CM draws too few lines at first, and draws
  // the rest after the image loaded (`createImage` asks for the measure).
  get estimatedHeight(): number {
    const maxHeight = editorSizePx(IMAGE_MAX_HEIGHT_PX)
    const size = naturalSizes.get(this.path)
    return size ? Math.min(size.height, maxHeight) : maxHeight
  }
  // CM takes the mouse events, so a click on an image puts the caret before
  // or after it. The magnifier and the trash take their own (`zoomButton`,
  // `trashButton`).
  ignoreEvent(event: Event): boolean {
    return event.target instanceof Element && event.target.closest('.dez-image__zoom, .dez-image__trash') !== null
  }
}

/** An image that the editor shows, with the section that holds it. */
interface RenderedImage {
  image: ImageReference
  section: Pick<SectionModel, 'role' | 'model'>
}

/** An image reference of a text that can show as an image. The offsets
 *  are in that text. */
interface TextImage {
  image: ImageReference
  /** The start of the line of the reference. */
  lineFrom: number
  onFirstLine: boolean
  onLastLine: boolean
}

const NO_TEXT_IMAGES: readonly TextImage[] = []

/** The image references of `text`, the live text of a section, that can
 *  show as images, in order. The text is read as a request reads it: its
 *  plain text (`plainLiveText`), by `rule` (`findImageReferences`): a
 *  linked reference shows only in a user section, and a reference in
 *  Markdown code is text. Left out: a reference with a marker inside it,
 *  and a reference on a line with a sentinel (a pill marker), whose widgets
 *  and atomic ranges must stay the only ones there. */
function textImages(text: string, rule: LinkedPathRule): readonly TextImage[] {
  if (!text.includes('![')) return NO_TEXT_IMAGES
  const plain = plainLiveText(text)
  const images: TextImage[] = []
  for (const reference of findImageReferences(plain.text, rule)) {
    const from = plain.liveOffset(reference.from)
    // The offset of the last char, not of the char after the reference:
    // a marker right after the reference is not part of it.
    const to = plain.liveOffset(reference.to - 1) + 1
    if (to - from !== reference.to - reference.from) continue
    const lineFrom = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1
    const lineBreak = text.indexOf('\n', from)
    const lineTo = lineBreak < 0 ? text.length : lineBreak
    if (SENTINEL_CHAR.test(text.slice(lineFrom, lineTo))) continue
    images.push({ image: { ...reference, from, to }, lineFrom, onFirstLine: lineFrom === 0, onLastLine: lineBreak < 0 })
  }
  return images
}

// `textImages` of a section, kept by its key: a doc change reads again
// only the sections that it changed.
const sectionImages = sectionMemo(({ text, role }) => textImages(text, role))

/** The image references that the editor shows as images, in doc order
 *  (`textImages` of each section, placed in the doc). With no
 *  `sectionsField`, the doc is one agent section with no model (the agent
 *  rule: stored paths only), and nothing is kept for it. Not shown, so
 *  left as source text:
 *  - a reference on the line of a section separator, which is a sentinel
 *    too: an edit that deletes the line break next to a separator puts the
 *    first or the last line of a section there;
 *  - a reference on a table row line (`tableRowStarts`): a widget there
 *    becomes an extra table cell (see `tableDecorationsField` in
 *    `tables.ts`). */
function findRenderedImages(state: EditorState): RenderedImage[] {
  // Most docs have no reference that asks: the tables are read on the
  // first one.
  let rowStarts: TableRowStarts | null = null
  const onTableRow = (lineStart: number): boolean => (rowStarts ??= tableRowStarts(state)).has(lineStart)
  const images: RenderedImage[] = []
  const sections = state.field(sectionsField, false)
  if (!sections) {
    const section = { role: 'agent' as const }
    for (const { image, lineFrom } of textImages(state.doc.toString(), section.role)) {
      if (!onTableRow(lineFrom)) images.push({ image, section })
    }
    return images
  }
  const spans = sectionSpans(state)
  spans.forEach(({ key, from: offset }, index) => {
    const section = sections[index]
    const found = section ? sectionImages(key) : NO_TEXT_IMAGES
    if (found.length === 0) return
    const startsOnSeparator = startsOnSeparatorLine(spans, index)
    const endsOnSeparator = endsOnSeparatorLine(spans, index)
    for (const { image, lineFrom, onFirstLine, onLastLine } of found) {
      if ((onFirstLine && startsOnSeparator) || (onLastLine && endsOnSeparator) || onTableRow(offset + lineFrom)) continue
      images.push({ image: { ...image, from: offset + image.from, to: offset + image.to }, section })
    }
  })
  return images
}

function buildImageDecorations(state: EditorState): ImageDecorations {
  const rendered = findRenderedImages(state)
  // An image of the compaction block gets no widget: the block is out of
  // view as a whole, and its images show in the panel of the assets chip.
  // It stays in `images`, where its trash finds it.
  const blockEnd = compactionBlockEnd(state.doc)
  // A hidden image shows in the panel of its chip (hiddenAssets.ts). It
  // stays an image here, so that its source keeps every rule of an image's
  // source; only its widget is the one of a hidden asset.
  const hidden = hiddenAssetOwnerKinds(state)
  const names = modelDisplayNames(state)
  const decorations = Decoration.set(rendered.filter(({ image }) => image.from >= blockEnd).map(({ image, section }) => {
    const owner = hidden.get(image.from)
    // The filter leaves out the images of the compaction block.
    const model = owner ? null : assetModelLabel(assetModel(image, section, false), names)
    return Decoration.replace({
      widget: owner ? new HiddenAssetWidget('image', image.id, owner) : new ImageWidget(image.path, image.id, image.linked, model),
    }).range(image.from, image.to)
  }))
  return { images: rendered.map(({ image }) => image), decorations }
}

/** Each image reference (`src/model/chat/images.ts`) is replaced by its
 *  image. Like the tables, the decorations come only from the doc text,
 *  never from the cursor: an edit that breaks a reference shows its source,
 *  and the image comes back as soon as the source is valid again (a typed
 *  `)`, an undo). The ranges are atomic, so the caret is never inside the
 *  hidden source. A new model label (`assetModelsChanged`) changes no
 *  image, so the images stay the same object. */
const imageDecorationsField = StateField.define<ImageDecorations>({
  create: buildImageDecorations,
  update(value, tr) {
    if (tr.docChanged || sectionRolesChanged(tr)) return buildImageDecorations(tr.state)
    return assetModelsChanged(tr) ? { ...buildImageDecorations(tr.state), images: value.images } : value
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).decorations),
  ],
})

const NO_IMAGES: readonly ImageReference[] = []

/** The images that the editor shows in `state`, in doc order; none for a
 *  state without `markdownImages()`. The array is the same object until the
 *  doc changes, so callers can cache by it. */
export function renderedImages(state: EditorState): readonly ImageReference[] {
  return state.field(imageDecorationsField, false)?.images ?? NO_IMAGES
}

/** The image that the editor draws in place of its reference at `from`
 *  (`ImageWidget`), as `createImage` takes it, with the model label of
 *  that place; null when it draws none there: a hidden image, an image of
 *  the compaction block, or no image. The preview of a mention draws it
 *  so (assetPreview.ts). */
export function shownImageAt(state: EditorState, from: number): ImageToDraw | null {
  let shown: ImageToDraw | null = null
  state.field(imageDecorationsField, false)?.decorations.between(from, from, (start, _end, { spec }) => {
    if (start !== from || !(spec.widget instanceof ImageWidget)) return
    const { path, id, linked, model } = spec.widget
    shown = { path, id, linked, model }
    return false
  })
  return shown
}

/** Backspace with one caret right after an image deletes only the image's
 *  `)`, so the source shows with the caret in place of the `)`:
 *  `![id=a](/…/x.png|`.
 *  Typing `)` shows the image again. Without this rule, CM's Backspace
 *  deletes the whole atomic range. With many carets,
 *  `strictMultiCursorBackspace` (`cmEditor.ts`) also deletes one char at
 *  each caret, so each image before a caret shows its source too. */
export function deleteImageParen(view: EditorView): boolean {
  const { selection } = view.state
  if (selection.ranges.length !== 1 || !selection.main.empty) return false
  const caret = selection.main.head
  const image = renderedImages(view.state).find((image) => image.to === caret)
  if (!image) return false
  view.dispatch({
    changes: { from: caret - 1, to: caret },
    selection: { anchor: caret - 1 },
    scrollIntoView: true,
    userEvent: 'delete.backward',
  })
  return true
}

/** Delete with one caret right before an image deletes only the image's
 *  `!`, so the source shows as `[id=a](/…/x.png)`, and typing `!` shows the
 *  image again: one key deletes one source char on both sides of an image. */
export function deleteImageBang(view: EditorView): boolean {
  const { selection } = view.state
  if (selection.ranges.length !== 1 || !selection.main.empty) return false
  const caret = selection.main.head
  const image = renderedImages(view.state).find((image) => image.from === caret)
  if (!image) return false
  view.dispatch({
    changes: { from: caret, to: caret + 1 },
    selection: { anchor: caret },
    scrollIntoView: true,
    userEvent: 'delete.forward',
  })
  return true
}

/** The range to delete to take the whole lines `from`..`to` out of `doc`,
 *  with one of their line breaks, so no empty line stays. Lines that are the
 *  only text of their section keep their place as an empty line: their line
 *  breaks frame the section separators (`sectionsToDoc` in cmEditor.ts). */
export function linesRemovalRange(doc: Text, { from, to }: DocRange): DocRange {
  const isSectionText = (number: number): boolean => number >= 1 && number <= doc.lines && !doc.line(number).text.includes(SECTION_SEP)
  if (isSectionText(doc.lineAt(to).number + 1)) return { from, to: to + 1 }
  if (isSectionText(doc.lineAt(from).number - 1)) return { from: from - 1, to }
  return { from, to }
}

/** The doc range to delete to take the image reference at `range` out of
 *  `doc`. When the reference is the only text on its line (white space
 *  aside), the whole line goes (`linesRemovalRange`). */
export function imageRemovalRange(doc: Text, { from, to }: DocRange): DocRange {
  const line = doc.lineAt(from)
  const rest = line.text.slice(0, from - line.from) + line.text.slice(to - line.from)
  if (rest.trim() !== '') return { from, to }
  return linesRemovalRange(doc, line)
}

/** The image trash (`trashButton`): asks whether to delete the image whose
 *  reference starts at `from`, and on "Yes" deletes its file
 *  (`dez.controller/images/delete`), then takes the reference out of the
 *  doc (`imageRemovalRange`; a hidden image goes with the lines that it
 *  takes out of view, `hiddenAssetLines`). A linked image (linkedFiles.ts)
 *  keeps its file: its prompt says so, and only its reference goes. The
 *  doc can change while the prompt is open or the file is being deleted (a
 *  stream), so the reference is followed (`followShownRange`). A new state
 *  of the same tab (the rebuild at the end of a stream) has no pending
 *  ranges: there the reference is found again by its path and id, when
 *  exactly one shown image has them. When the reference is gone (its text
 *  changed, another tab, no single match), no file is deleted, and a toast
 *  tells the user. A failed file delete (the controller has shown a toast)
 *  keeps the reference. If the reference goes while its file is being
 *  deleted, its text stays and shows "Image not found". The removal of a
 *  stored image is not in the undo history: the file is gone, so an undo
 *  could only bring back a broken reference. A linked image's file stays,
 *  so its removal is a normal edit that an undo takes back. Other
 *  references to the same file are left as they are. */
export async function deleteImage(view: EditorView, from: number, path: string): Promise<void> {
  const image = renderedImages(view.state).find((image) => image.from === from && image.path === path)
  if (!image) return
  const followed = followShownRange(view, image, renderedImages, (other) => other.path === path && other.id === image.id)
  let range: DocRange | null = null
  const message = image.linked
    ? 'Are you sure you want to remove this image from the conversation? Its file stays where it is.'
    : 'Are you sure you want to delete this image?'
  const confirmed = await sbp('dez.ui/confirm', { message }) as boolean
  if (confirmed && !followed.current()) {
    sbp('dez.ui/toast', 'app-global', {
      title: image.linked ? 'Image not removed' : 'Image not deleted',
      message: 'The conversation changed while the prompt was open. Try again.',
      variant: 'warning',
      duration: 8000,
    })
  } else if (confirmed && image.linked) {
    range = followed.current()
  } else if (confirmed) {
    try {
      await sbp('dez.controller/images/delete', path)
      range = followed.current()
    } catch {
      // The controller has logged the failure and shown a toast.
    }
  }
  let removal: DocRange | undefined
  if (range) {
    const hiddenLines = hiddenAssetLines(view.state, range.from)
    removal = hiddenLines ? linesRemovalRange(view.state.doc, hiddenLines) : imageRemovalRange(view.state.doc, range)
  }
  followed.end(removal, { undoable: image.linked, userEvent: 'delete' })
  // The prompt gave the focus back a few ms ago (`syncDomSelection`).
  if (range) syncDomSelection(view)
}

/** The tooltip of an overlay item (the id badge, the model label, the
 *  magnifier, or the trash) of the image whose reference starts at `from`. */
export interface ImageTooltip {
  from: number
  /** The image's path and id, so that the tooltip goes when they change. */
  path: string
  id: string | null
  tooltip: Tooltip
}

/** Shows an overlay item's tooltip (its `from` is in the doc before the
 *  transaction's changes), or hides it (null). */
export const setImageTooltip = StateEffect.define<ImageTooltip | null>()

/** The overlay item tooltip, if one shows. CM's `hoverTooltip` (the link
 *  tooltip) finds a tooltip from a doc position only, and all the items are
 *  in one widget at one position, so the items show and hide theirs
 *  (`imageTooltipHover`). It never outlives its image: it follows the image
 *  through edits around it (a stream in another section), and goes when the
 *  image's reference changes or goes, as its widget is drawn again then, and
 *  with the state (a tab switch, `setState`). While it follows, its view
 *  and DOM stay (CM keeps a tooltip view while its `create` is the same). */
const imageTooltipField = StateField.define<ImageTooltip | null>({
  create: () => null,
  update(value, tr) {
    let next = value
    for (const effect of tr.effects) if (effect.is(setImageTooltip)) next = effect.value
    if (!next || (next === value && !tr.docChanged)) return next
    const from = tr.changes.mapPos(next.from, 1)
    if (from !== next.from) next = { ...next, from, tooltip: { ...next.tooltip, pos: from } }
    const { path, id } = next
    return renderedImages(tr.state).some((image) => image.from === from && image.path === path && image.id === id) ? next : null
  },
  provide: (field) => showTooltip.from(field, (value) => value?.tooltip ?? null),
})

/** The overlay item tooltip that shows in `state`, if any. */
export function imageTooltip(state: EditorState): ImageTooltip | null {
  return state.field(imageTooltipField, false) ?? null
}

/** How long the pointer rests on an overlay item before its tooltip shows:
 *  the hover time of CM's `hoverTooltip`, as for the link URL tooltip. */
const IMAGE_TOOLTIP_DELAY_MS = 300

/** The wait before an overlay item's tooltip shows when the pointer comes
 *  onto the item at `now`. There is none for a short time after the
 *  pointer left an item whose tooltip showed (`lastHiddenAt`), so that a
 *  move from the id badge to the trash shows the next tooltip at once. */
export function imageTooltipDelay(now: number, lastHiddenAt: number): number {
  return now - lastHiddenAt < IMAGE_TOOLTIP_DELAY_MS ? 0 : IMAGE_TOOLTIP_DELAY_MS
}

/** The gap between a tooltip and the toolbar of its item. */
const IMAGE_TOOLTIP_GAP_PX = 6

/** A rect outside of every editor: CM hides a tooltip anchored there
 *  (`Tooltip.clip`). */
const OFF_SCREEN: Rect = { left: -1e5, right: -1e5, top: -1e5, bottom: -1e5 }

/** The rect that CM places the tooltip `dom` of `item` against (above, or
 *  below when there is no room above): the top and the bottom of the row
 *  of the toolbar's pills (in the "Image not found" box, of the item's
 *  pill), so that the tooltip never covers an item, and the tooltip's
 *  width centered on the item. CM keeps it inside the window. An item that
 *  is no longer in the editor (its widget was drawn again, or scrolled out
 *  of the viewport) hides the tooltip. */
function tooltipAnchor(item: HTMLElement, dom: HTMLElement): Rect {
  if (!item.isConnected) return OFF_SCREEN
  const { left, right } = item.getBoundingClientRect()
  const toolbar = item.closest('.dez-image__overlay-row') ?? item.closest('.dez-image__overlay') ?? item
  const { top, bottom } = toolbar.getBoundingClientRect()
  const halfWidth = dom.getBoundingClientRect().width / 2
  const center = (left + right) / 2
  return { left: center - halfWidth, right: center + halfWidth, top, bottom }
}

/** Shows and hides the overlay item tooltips (`imageTooltipField`) as the
 *  pointer comes onto an item and leaves it (`addTooltip`), and hides them
 *  when the trash or the magnifier is pressed (`trashButton`,
 *  `zoomButton`), and on a context press of the image (`addAssetMenu`). */
class ImageTooltipHover implements PluginValue {
  // `number`, the browser's timer id type (see `closeTimer` in
  // ToastCard.vue).
  private timer: number | null = null
  private lastHiddenAt = -Infinity

  constructor(private readonly view: EditorView) {}

  enter(place: AssetPlace, item: HTMLElement, content: () => HTMLElement): void {
    this.cancel()
    const show = (): void => {
      this.timer = null
      const from = place()
      const image = from === null ? undefined : renderedImages(this.view.state).find((image) => image.from === from)
      if (from === null || !image) return
      // A new `create` each time, so CM makes a new tooltip view.
      const tooltip: Tooltip = {
        pos: from,
        above: true,
        create: () => {
          const dom = content()
          return { dom, offset: { x: 0, y: IMAGE_TOOLTIP_GAP_PX }, getCoords: () => tooltipAnchor(item, dom) }
        },
      }
      this.view.dispatch({ effects: setImageTooltip.of({ from, path: image.path, id: image.id, tooltip }) })
    }
    const delay = imageTooltipDelay(Date.now(), this.lastHiddenAt)
    if (delay === 0) show()
    else this.timer = window.setTimeout(show, delay)
  }

  leave(): void {
    if (imageTooltip(this.view.state)) this.lastHiddenAt = Date.now()
    this.hide()
  }

  hide(): void {
    this.cancel()
    if (imageTooltip(this.view.state)) this.view.dispatch({ effects: setImageTooltip.of(null) })
  }

  destroy(): void {
    this.cancel()
  }

  private cancel(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
  }
}

const imageTooltipHover = ViewPlugin.fromClass(ImageTooltipHover)

/** Keeps the zoom of an image (imageZoom.ts) on its image. It closes when
 *  the editor shows another tab, and when the editor state has no
 *  reference with the path and the id of its image (a delete, an undo, an
 *  edit of the reference). A rebuild of the same tab (`setState` at the
 *  end of a stream, a compaction that keeps the image) keeps it, so that
 *  the zoom does not close under the user. It goes on the new box of the
 *  conversation view after each change of the layout. */
class ImageZoomFollow implements PluginValue {
  // `setState` makes the plugins anew, so the constructor sees each new
  // state. CodeMirror is still in its update then, and the old DOM is in
  // the page: a close there only fades, with no look for the drawn image.
  constructor(private readonly view: EditorView) {
    this.check(view.state)
  }

  update(update: ViewUpdate): void {
    if (zoomedImage()?.view !== this.view) return
    if (renderedImages(update.state) !== renderedImages(update.startState) && !this.check(update.state)) return
    if (update.geometryChanged) {
      this.view.requestMeasure({ key: this, read: (view) => coverBox(view), write: (box, view) => placeImageZoom(view, box) })
    }
  }

  // An editor that leaves the page takes the zoom's layer with it, and the
  // zoom must not stay a modal. `setState` destroys each plugin too, while
  // the editor stays in the page.
  destroy(): void {
    const { view } = this
    queueMicrotask(() => {
      if (zoomedImage()?.view === view && !view.dom.isConnected) closeImageZoom('now')
    })
  }

  // Closes the zoom of this editor when `state` does not show its image.
  // Returns whether the zoom of this editor still shows.
  private check(state: EditorState): boolean {
    const zoom = zoomedImage()
    if (zoom?.view !== this.view) return false
    const shown = zoom.tabId === sbp('dez.model/tabs/activeId')
      && renderedImages(state).some((image) => image.path === zoom.path && image.id === zoom.id)
    if (!shown) closeImageZoom('fade')
    return shown
  }
}

const imageZoomFollow = ViewPlugin.fromClass(ImageZoomFollow)

/** Images for the thread editor (`buildState()` in `ThreadEditor.vue`).
 *  The Backspace and Delete rules (`deleteImageParen`, `deleteImageBang`)
 *  are in its `sectionKeymap`, and find skips the hidden source
 *  (`protectedRanges` in `find.ts`). An image inside a selection looks
 *  selected (`assetSelection.ts`). The zoom of an image follows its
 *  reference (`ImageZoomFollow`). The CSS is in `dezTheme`. */
export function markdownImages(): Extension {
  return [sectionSpansField, imageDecorationsField, pendingRanges(), imageTooltipField, imageTooltipHover, imageZoomFollow, selectedAssetLook('dez-image', renderedImages)]
}
