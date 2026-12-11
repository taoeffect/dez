import sbp from '@sbp/sbp'
import { StateField, type EditorState, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { imageExport, shownPictureExport } from '../../model/chat/assetExport'
import { assetModel, earlierReplyJob } from '../../model/chat/assetModels'
import { SENTINEL_CHAR, plainLiveText } from '../../model/chat/content'
import { findImageReferences, imageExtension, imageMediaType, type ImageReference, type LinkedPathRule } from '../../model/chat/images'
import { shownPictureSize, type ShownPicture } from '../../model/chat/shownPictures'
import { fileNameOf } from '../../utils/fileName'
import { assetFactsText } from '../assetFacts'
import { assetModelLabel, assetModelTexts, modelIcon } from '../assetModelLabel'
import { earlierReplyIcon, earlierReplyTexts } from '../earlierReplyLabel'
import { sameModelFacts, type ModelFacts } from '../modelLabel'
import { IMAGE_MAX_HEIGHT_PX, SECTION_SEP, editorSizePx, sectionsField, type SectionModel } from '../thread/cmEditor'
import { measureLineHeights } from '../thread/editorMeasure'
import { modelDisplayNames } from '../thread/modelChip'
import { addAssetMenu, addTooltip, assetOverlay, idBadge, idTooltip, overlayButton, tooltipContent, trashAsset, trashTooltip, zoomIcon, type AssetMenu, type OverlayAssetKey } from './assetOverlay'
import { selectedAssetLook } from './assetSelection'
import { compactionBlockEnd } from './compactionBlock'
import { drawnAssetAt, noteDrawnAsset, type AssetPlace } from './drawnAssets'
import { HiddenAssetWidget, hiddenAssetOwnerKinds } from './hiddenAssets'
import { hideIfZoomed, openImageZoom, zoomFollow, type ZoomRequest } from './imageZoom'
import { assetModelsChanged, sectionRolesChanged } from './lineBlocks'
import { pendingRanges, type DocRange } from './pendingRanges'
import { endsOnSeparatorLine, sectionMemo, sectionSpans, sectionSpansField, startsOnSeparatorLine } from './sectionSpans'
import { trashIcon } from './svgIcon'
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
 *  draws again (a new state of the editor, a scroll back into view) sizes
 *  its box from here before its image loads, so the text below does not
 *  jump. */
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
 *  (`deleteImage`; `overlayButton`). Its tooltip is `trashTooltip`. */
function trashButton(view: EditorView, place: AssetPlace, path: string, linked: boolean): HTMLButtonElement {
  return overlayButton(view, 'dez-image__trash', linked ? 'Remove image' : 'Delete image', trashIcon(), () => {
    const from = place()
    if (from !== null) void deleteImage(view, from, path)
  })
}

/** The drawn image of the reference with `path` and `id` in `view`; null
 *  when the editor draws none of it now. */
function drawnImageOf(view: EditorView, path: string, id: string | null): HTMLImageElement | null {
  const image = renderedImages(view.state).find((image) => image.path === path && image.id === id)
  const root = image ? drawnAssetAt(view, image.from) : null
  return root?.querySelector<HTMLImageElement>('img.dez-image__img') ?? null
}

/** What the zoom of a drawn image shows besides the image itself
 *  (`ZoomRequest`): the file at `path`, with the id `id` (null for none),
 *  and its menu; and how the zoom finds the drawn image again. */
type ImageZoom = Pick<ZoomRequest, 'menu' | 'shownIn' | 'findSource'> & { path: string, id: string | null }

/** The magnifier (`overlayButton`) with the accessible name `label`: shows
 *  the drawn image `img` as large as the conversation view (imageZoom.ts).
 *  The zoom gives the keyboard back to the editor on close. Its tooltip is
 *  `zoomTooltip`. */
function zoomButton(view: EditorView, img: HTMLImageElement, label: string, { path, id, ...request }: ImageZoom): HTMLButtonElement {
  return overlayButton(view, 'dez-image__zoom', label, zoomIcon(), () => openImageZoom(view, {
    ...request,
    tabId: sbp('dez.model/tabs/activeId') as string,
    content: { kind: 'image', path, id, url: img.src, alt: img.alt },
  }))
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

/** The label of an image that the job `jobId` of an earlier reply made
 *  (`.dez-image__earlier` in `dezTheme`), with a tooltip that tells why the
 *  image is in this reply. `place` is as `createImage` takes it. */
function earlierItem(view: EditorView, place: AssetPlace, jobId: string): HTMLElement {
  const { name, title, text, ariaLabel } = earlierReplyTexts(jobId, 'image')
  const item = document.createElement('span')
  item.className = 'dez-image__earlier'
  item.setAttribute('role', 'img')
  item.setAttribute('aria-label', ariaLabel)
  const label = document.createElement('span')
  label.className = 'dez-image__earlier-name'
  label.textContent = name
  item.append(earlierReplyIcon(), label)
  addTooltip(view, imageTooltipKey, place, item, () => tooltipContent(title, text))
  return item
}

/** The magnifier's tooltip, for the drawn image `noun`. */
function zoomTooltip(noun: 'image' | 'picture'): HTMLElement {
  return tooltipContent('Zoom', `Shows the ${noun} as large as the conversation view. Press Escape or click next to the ${noun} to close it.`)
}

/** One of the two pills of the toolbar of a drawn image
 *  (`.dez-image__overlay` in `dezTheme`). */
function overlayPill(part: 'info' | 'actions'): HTMLElement {
  const pill = document.createElement('span')
  pill.className = `dez-image__overlay dez-image__${part}`
  return pill
}

/** The row along the top edge of a drawn image in which the pills sit, at
 *  its right end (`.dez-image__overlay-row` in `dezTheme`). The info pill
 *  is in a slot, which gets the room of the row that the actions leave. */
function overlayRow(info: HTMLElement, actions: HTMLElement): HTMLElement {
  const slot = document.createElement('span')
  slot.className = 'dez-image__info-slot'
  slot.appendChild(info)
  const row = document.createElement('span')
  row.className = 'dez-image__overlay-row'
  row.append(slot, actions)
  return row
}

/** The key of the image whose reference starts at `from` in `state`
 *  (`OverlayAssetKey`): its path and its id. */
export const imageTooltipKey: OverlayAssetKey = (state, from) => {
  const image = renderedImages(state).find((image) => image.from === from)
  return image ? JSON.stringify([image.path, image.id]) : null
}

/** The function that shows a new model label in the overlay of each drawn
 *  image, by its root element (`updateImageModel`). */
const modelUpdaters = new WeakMap<HTMLElement, (label: ModelFacts | null) => void>()

/** What `createImage` draws: an image reference, with the label of the
 *  model that made it (null for none), and the id of the job of an earlier
 *  reply that made it (`earlierReplyJob`; null for none). */
export type ImageToDraw = Pick<ImageReference, 'path' | 'id' | 'linked'> & { model: ModelFacts | null, earlierJob: string | null }

/** The asset menu of a drawn image whose file is not there: both items
 *  disabled. */
const NO_ASSET_MENU: AssetMenu = { file: null, export: null }

/** Draws an image, with an overlay that shows while the pointer is over
 *  the image: a small toolbar in its top-right corner with its id (null for
 *  an old reference with no id) in a badge, the facts of the image, the
 *  label of the model that made it (`model`), the label of the job of an
 *  earlier reply that made it (`earlierJob`), a magnifier that zooms the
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
export function createImage(view: EditorView, { path, id, linked, model, earlierJob }: ImageToDraw, place?: AssetPlace): HTMLElement {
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
  // info (the id badge, the facts, the model label, the label of an
  // earlier reply) and the actions (the magnifier, the trash).
  const info = overlayPill('info')
  if (id !== null) {
    const badge = idBadge(view, 'image', id)
    addTooltip(view, imageTooltipKey, placeNow, badge, () => idTooltip('image', id))
    info.appendChild(badge)
  }
  // The pixels and the file size come in after the load.
  const facts = document.createElement('span')
  facts.className = 'dez-image__facts'
  facts.textContent = imageFactsText(path)
  info.appendChild(facts)
  // The mark of an earlier reply is in the text of the reference, so a
  // change of it is a new widget (`ImageWidget.updateDOM`).
  const earlier = earlierJob === null ? null : earlierItem(view, placeNow, earlierJob)
  if (earlier) info.appendChild(earlier)
  const actions = overlayPill('actions')
  const zoom = zoomButton(view, img, 'Zoom image', {
    path,
    id,
    menu: { file: path, export: imageExport(path, id) },
    shownIn: (state) => renderedImages(state).some((image) => image.path === path && image.id === id),
    // CodeMirror draws the image again after a rebuild of the tab.
    findSource: () => img.isConnected ? img : drawnImageOf(view, path, id),
  })
  addTooltip(view, imageTooltipKey, placeNow, zoom, () => zoomTooltip('image'))
  const trash = trashButton(view, placeNow, path, linked)
  addTooltip(view, imageTooltipKey, placeNow, trash, () => trashTooltip('image', trash.closest('.dez-image-missing') !== null, linked))
  actions.append(zoom, trash)
  // The names of the models can come in after the draw: the label changes
  // in place (`updateImageModel`), so the image does not load again. It
  // goes before the label of an earlier reply.
  let modelElement: HTMLElement | null = null
  const showModel = (label: ModelFacts | null): void => {
    let next: HTMLElement | null = null
    if (label) {
      next = modelItem(label)
      addTooltip(view, imageTooltipKey, placeNow, next, () => modelTooltip(label))
    }
    if (modelElement && next) modelElement.replaceWith(next)
    else if (modelElement) modelElement.remove()
    else if (next) info.insertBefore(next, earlier)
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
  wrapper.append(img, overlayRow(info, actions))
  // A context click on the image (or on its "Image not found" box) pops up
  // the asset menu. Its items are disabled while the box shows, as the
  // file is not there.
  addAssetMenu(view, wrapper, () => wrapper.querySelector('.dez-image-missing') !== null
    ? NO_ASSET_MENU
    : { file: path, export: imageExport(path, id) })
  return wrapper
}

/** The chip whose open panel shows the copies of the pictures that a tool
 *  showed its model (`createShownPicture`). */
export interface PictureChip {
  /** Where the chip is in the doc now, for the tooltips. */
  place: AssetPlace
  /** The pictures that the chip shows in `state`. */
  pictures: (state: EditorState) => readonly ShownPicture[]
}

/** Draws the copy of `picture`, a picture that a tool showed its model
 *  (shownPictures.ts), in the open panel of `chip`, with the toolbar of an
 *  image (`createImage`): the facts of the copy, and a magnifier that zooms
 *  it; a context click pops up the asset menu. A picture is no asset: it
 *  has no id and no model, and no trash, as each request must send the
 *  same bytes for the round of its call. Its key for the tooltips is the
 *  name of its copy, which is unique. A copy that does not load shows a
 *  "Picture file not found" box, with no toolbar, and with the items of
 *  its menu disabled, as for an image. */
export function createShownPicture(view: EditorView, picture: ShownPicture, chip: PictureChip): HTMLElement {
  const { file, label } = picture
  // The wrapper stays the root when the picture becomes the box, as in
  // `createImage`.
  const wrapper = document.createElement('span')
  wrapper.className = 'dez-image'
  const img = document.createElement('img')
  img.className = 'dez-image__img'
  img.alt = label
  img.draggable = false
  const shownIn = (state: EditorState): boolean => chip.pictures(state).some((shown) => shown.file === file)
  const keyAt: OverlayAssetKey = (state) => shownIn(state) ? file : null
  const type = imageMediaType(file)
  const facts = document.createElement('span')
  facts.className = 'dez-image__facts'
  // The block tells the size and the byte count of the copy, but a block
  // of an older Dez does not: the size then comes after the load, and the
  // byte count is left out.
  const showFacts = (pixels: ImageSize | null): void => {
    facts.textContent = assetFactsText({ pixels, extension: type && imageExtension(type), bytes: picture.bytes ?? null })
  }
  const size = shownPictureSize(picture)
  if (size) setBoxSize(img, size)
  showFacts(size)
  const info = overlayPill('info')
  info.appendChild(facts)
  const actions = overlayPill('actions')
  wrapper.append(img, overlayRow(info, actions))
  // The path of the copy comes from the native side, after the draw. The
  // magnifier and the menu work only once it is there.
  let path: string | null = null
  const showMissing = (): void => {
    const box = document.createElement('span')
    box.className = 'dez-image-missing'
    box.textContent = 'Picture file not found'
    wrapper.replaceChildren(box)
    measureLineHeights(view)
  }
  // A load or an error changes the panel's height in place, which CM does
  // not see (see `measureLineHeights`).
  img.addEventListener('load', () => {
    const natural = { width: img.naturalWidth, height: img.naturalHeight }
    setBoxSize(img, natural)
    showFacts(natural)
    measureLineHeights(view)
  })
  img.addEventListener('error', showMissing)
  addAssetMenu(view, wrapper, () => path === null || wrapper.querySelector('.dez-image-missing') !== null
    ? NO_ASSET_MENU
    : { file: path, export: shownPictureExport(path) })
  void (sbp('dez.controller/images/shownPicturePath', file) as Promise<string>).then((found) => {
    path = found
    const zoom = zoomButton(view, img, 'Zoom picture', {
      path: found,
      id: null,
      menu: { file: found, export: shownPictureExport(found) },
      shownIn,
      // CodeMirror draws the panel again when it draws its chip again.
      findSource: () => img.isConnected
        ? img
        : Array.from(view.contentDOM.querySelectorAll<HTMLImageElement>('img.dez-image__img')).find((drawn) => drawn.src === img.src) ?? null,
    })
    addTooltip(view, keyAt, chip.place, zoom, () => zoomTooltip('picture'))
    actions.appendChild(zoom)
    img.src = sbp('dez.controller/images/displayUrl', found) as string
    hideIfZoomed(view, img, found, null)
  }, (error: unknown) => {
    console.error(`Failed to find the copy ${file} of a picture that a tool showed:`, error)
    showMissing()
  })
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
  constructor(readonly path: string, readonly id: string | null, readonly linked: boolean, readonly model: ModelFacts | null, readonly earlierJob: string | null) {
    super()
  }
  eq(other: WidgetType): boolean {
    return other instanceof ImageWidget && other.path === this.path && other.id === this.id && other.linked === this.linked
      && sameModelFacts(other.model, this.model) && other.earlierJob === this.earlierJob
  }
  toDOM(view: EditorView): HTMLElement {
    return createImage(view, this)
  }
  // A new model label (the names came in, or the section got its model)
  // goes into the drawn overlay, so the image does not load again.
  updateDOM(dom: HTMLElement, _view: EditorView, from: ImageWidget): boolean {
    return from.path === this.path && from.id === this.id && from.linked === this.linked && from.earlierJob === this.earlierJob
      && updateImageModel(dom, this.model)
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
      widget: owner ? new HiddenAssetWidget('image', image.id, owner) : new ImageWidget(image.path, image.id, image.linked, model, earlierReplyJob(image)),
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
    const { path, id, linked, model, earlierJob } = spec.widget
    shown = { path, id, linked, model, earlierJob }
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

/** The image trash (`trashButton`; `trashAsset`) of the reference that
 *  starts at `from`: it deletes the file (`dez.controller/images/delete`),
 *  but keeps the file of a linked image (linkedFiles.ts), and takes out
 *  only the reference (`imageRemovalRange`). In a new state of the same
 *  tab the reference is found again by its path and id. Other references
 *  to the same file are left as they are. */
export async function deleteImage(view: EditorView, from: number, path: string): Promise<void> {
  const image = renderedImages(view.state).find((image) => image.from === from && image.path === path)
  if (!image) return
  await trashAsset(view, image, {
    kind: 'image',
    shown: renderedImages,
    isSame: (other) => other.path === path && other.id === image.id,
    deleteFile: image.linked ? null : () => sbp('dez.controller/images/delete', path),
    removalRange: imageRemovalRange,
  })
}

/** Images for the thread editor (`buildState()` in `ThreadEditor.vue`).
 *  The Backspace and Delete rules (`deleteImageParen`, `deleteImageBang`)
 *  are in its `sectionKeymap`, and find skips the hidden source
 *  (`protectedRanges` in `find.ts`). An image inside a selection looks
 *  selected (`assetSelection.ts`). The zoom of an image follows its
 *  reference (`zoomFollow`). The CSS is in `dezTheme`. */
export function markdownImages(): Extension {
  return [sectionSpansField, imageDecorationsField, pendingRanges(), assetOverlay(), zoomFollow, selectedAssetLook('dez-image', renderedImages)]
}
