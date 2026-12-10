import sbp from '@sbp/sbp'
import { StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { fontExport } from '../../model/chat/assetExport'
import { fontPreviewSvg, type FontPreview, type FontPreviewPart, type FontPreviewResult, type FontPreviewSource } from '../../model/chat/fontPreviews'
import { findFontTags, fontExtension, type FontTag, type FontTagData, type FontType, type StoredFontFacts } from '../../model/chat/fontTags'
import { assetFactsText } from '../assetFacts'
import { assetIcon } from '../assetIcons'
import { FONT_CARD_HEIGHT_PX, FONT_CARD_PADDING_PX, editorSizePx } from '../thread/cmEditor'
import { addAssetMenu, addTooltip, assetOverlay, idBadge, idTooltip, overlayButton, tooltipContent, zoomIcon, type AssetMenu, type OverlayAssetKey } from './assetOverlay'
import { selectedAssetLook } from './assetSelection'
import { compactionBlockEnd } from './compactionBlock'
import { drawnAssetAt, noteDrawnAsset, type AssetPlace } from './drawnAssets'
import { syncDomSelection } from './focus'
import { hiddenAssetLines } from './hiddenAssets'
import { openImageZoom, zoomFollow, type ZoomRequest } from './imageZoom'
import { linesRemovalRange } from './images'
import { lineBlocks, sectionRolesChanged, shownSectionTags } from './lineBlocks'
import { followShownRange, pendingRanges, type DocRange } from './pendingRanges'
import { sectionSpansField } from './sectionSpans'
import { trashIcon } from './svgIcon'

// The fonts of every section (font tags, src/model/chat/fontTags.ts), each
// shown as a card in place of its tag: the font symbol, and a sample line
// drawn from the glyphs of the font (`dez.controller/fonts/preview`). The
// card has the toolbar of an image (assetOverlay.ts): the id, the name, and
// the facts of the font, a magnifier that shows its specimen in the zoom
// (imageZoom.ts), and a trash. A context click shows the asset menu.
//
// The Fonts page of Help (view/help/shippedFontCards.ts) shows the fonts
// that Dez ships with the same card (`createShippedFontCard`), which has no
// id, no trash, and no menu. One builder (`buildFontCard`) draws both.

/** A font tag with no doc offsets: what a card shows. */
export function fontTagData({ id, type, src, name, other }: FontTagData): FontTagData {
  return { id, type, src, name, other }
}

/** Whether two cards show the same font in the same way: every field that
 *  a card shows or that its trash and its menu read. The `other`
 *  attributes are not compared: no part of the card reads them. */
export function sameFontFacts(a: FontTagData, b: FontTagData): boolean {
  return a.id === b.id && a.type === b.type && a.src === b.src && a.name === b.name
}

/** The size in bytes of each font file whose size was read, by its `src`.
 *  A stored font never changes (each new font gets a new file name), so a
 *  card that CM draws again needs no second read. */
const fileSizes = new Map<string, number>()

/** Reads the size of the font file of `src` (`fileSizes`). Null for a
 *  missing font; undefined when the system did not let Dez read its
 *  folder. */
async function readFileSize(src: string): Promise<number | null | undefined> {
  try {
    const facts = await sbp('dez.controller/fonts/facts', src) as StoredFontFacts | null
    if (facts) fileSizes.set(src, facts.bytes)
    return facts?.bytes ?? null
  } catch {
    // The error can name the path of the file, which stays out of the log.
    console.error('[fonts] The size of a font file could not be read')
    return undefined
  }
}

// The facts text of a font card: the format, and the file size when it is
// known.
function factsText(extension: string, bytes: number | null): string {
  return assetFactsText({ extension, bytes })
}

function storedFactsText(type: FontType, src: string | null): string {
  return factsText(fontExtension(type), src === null ? null : fileSizes.get(src) ?? null)
}

/** A part of a preview as a picture for a CSS mask (`.dez-font__glyphs`,
 *  `.dez-image-zoom__specimen` in `dezTheme`), and its size in the units
 *  of the preview. */
interface PreviewMask {
  url: string
  width: number
  height: number
}

/** The masks of each preview, by the part and the preview: the preview
 *  controller gives the same object for a font all the session, so a card
 *  that CM draws again, or a second zoom, makes no new picture. A data URL
 *  needs no cleanup, as a blob URL would. */
const previewMasks: Record<FontPreviewPart, WeakMap<FontPreview, PreviewMask>> = {
  sample: new WeakMap(),
  specimen: new WeakMap(),
}

function previewMask(preview: FontPreview, part: FontPreviewPart): PreviewMask {
  let mask = previewMasks[part].get(preview)
  if (!mask) {
    // The SVG holds only ASCII (`fontPreviewSvg`), which `btoa` takes.
    const { svg, width, height } = fontPreviewSvg(preview, part)
    mask = { url: `data:image/svg+xml;base64,${btoa(svg)}`, width, height }
    previewMasks[part].set(preview, mask)
  }
  return mask
}

/** What the sample part of a card shows: a preview result, or `pending`
 *  while Dez makes the preview. */
type SampleState = FontPreviewResult | { kind: 'pending' }

function span(className: string): HTMLSpanElement {
  const element = document.createElement('span')
  element.className = className
  return element
}

/** The note in place of the sample (`.dez-font__note` in `dezTheme`). */
function sampleNote(text: string): HTMLSpanElement {
  const note = span('dez-font__note')
  note.textContent = text
  return note
}

/** The tooltip of the name of a stored font: a long name is cut in the
 *  toolbar. */
function nameTooltip(name: string | null): HTMLElement {
  return name === null
    ? tooltipContent('Font', 'The font file gives no name.')
    : tooltipContent(name, 'The name of the font, from its file.')
}

/** The trash's tooltip. A missing font has no file to delete, so its text
 *  says that only the font's text goes. */
function trashTooltip(missing: boolean): HTMLElement {
  return tooltipContent(
    'Delete font',
    missing
      ? 'The font file is not found, so this removes only the font from the conversation. Dez asks you first. You cannot undo this.'
      : 'Removes the font from the conversation and deletes its file from the Dez folder. Dez asks you first. You cannot undo this.',
  )
}

/** The drawn card of the font with `src` and `id` in `view`; null when the
 *  editor draws none of it now. */
function drawnFontCard(view: EditorView, src: string, id: string): HTMLElement | null {
  const font = renderedFonts(view.state).find((tag) => tag.src === src && tag.id === id)
  const root = font ? drawnAssetAt(view, font.from) : null
  return root?.querySelector<HTMLElement>('.dez-font__card') ?? null
}

/** The magnifier's tooltip; `area` is what the zoom covers. */
function zoomTooltip(area: string): HTMLElement {
  return tooltipContent(
    'Zoom',
    `Shows the font as large as ${area}: a pangram in lower and upper case, the digits, and common signs, or the characters of the font when it has no Latin letters. Press Escape or click next to it to close it.`,
  )
}

/** The parts in which the card of a stored font (`createFontCard`) and
 *  the card of a font that Dez ships (`createShippedFontCard`) differ. */
interface FontCardOptions {
  /** The id of the badge; null for a card with no badge. */
  id: string | null
  /** The name of the font; null for a font that tells none ("Font"). */
  name: string | null
  nameTooltip: () => HTMLElement
  /** The facts text at the start. */
  facts: string
  /** The font of the sample, and the zoom of its magnifier (all but the
   *  content) for the drawn card `card`; null for a missing font. */
  sample: { source: FontPreviewSource, zoom: (card: HTMLElement) => Omit<ZoomRequest, 'content'> } | null
  /** The key of the tooltips (`OverlayAssetKey`). */
  tooltipKey: OverlayAssetKey
  /** Where the font is in the doc now; with none, the DOM of the card
   *  tells (`FontWidget`). */
  place?: AssetPlace
  /** What the zoom covers, for the tooltip of the magnifier. */
  zoomArea: string
  /** The trash: what it does at the place of the font, and its tooltip
   *  for a missing font or not; null for a card with no trash. */
  trash: { run: (from: number) => void, tooltip: (missing: boolean) => HTMLElement } | null
  /** The asset menu of a context click, for a missing font or not; null
   *  for a card with no menu. */
  menu: ((missing: boolean) => AssetMenu) | null
}

/** A drawn card, and what its stored font changes in it later. */
interface FontCard {
  root: HTMLElement
  /** The facts of the toolbar. */
  facts: HTMLElement
  showMissing: () => void
  isMissing: () => boolean
}

/** Draws a font card (`.dez-font` in `dezTheme`): the font symbol, and the
 *  sample line of the font, with a toolbar that shows while the pointer is
 *  over the card: the id badge, the name of the font (or "Font" when it
 *  tells none), its facts (format and file size), a magnifier that shows
 *  its specimen (only on a card with a sample), and a trash. The card
 *  states (`data-state`) are `pending` while Dez makes the sample, `ready`,
 *  `failed` ("No preview: <name>", with the reason in a tooltip), and
 *  `missing` ("Font not found: <name>"); a font with no name has the plain
 *  texts. A missing font has no facts. */
function buildFontCard(view: EditorView, options: FontCardOptions): FontCard {
  const { id, name, tooltipKey } = options
  const root = span('dez-font')
  const placeNow = options.place ?? (() => view.contentDOM.contains(root) ? view.posAtDOM(root) : null)
  noteDrawnAsset(root, placeNow)
  // A press on the card moves no caret and takes no focus, as on an app
  // card: the editor keeps its selection.
  root.addEventListener('mousedown', (event) => event.preventDefault())
  const card = span('dez-font__card')
  const icon = span('dez-font__icon')
  icon.append(assetIcon('font'))
  const sample = span('dez-font__sample')
  // The toolbar: the info pill and the actions pill, in the row of an
  // image's toolbar (`.dez-image__overlay-row` in `dezTheme`).
  const info = span('dez-image__overlay dez-image__info')
  if (id !== null) {
    const badge = idBadge('font', id)
    addTooltip(view, tooltipKey, placeNow, badge, () => idTooltip('font', id))
    info.append(badge)
  }
  const nameItem = span('dez-image__name')
  const nameText = span('dez-image__name-text')
  const shownName = name ?? 'Font'
  nameText.textContent = shownName
  nameItem.append(nameText)
  addTooltip(view, tooltipKey, placeNow, nameItem, options.nameTooltip)
  const facts = span('dez-image__facts')
  facts.textContent = options.facts
  info.append(nameItem, facts)
  const actions = span('dez-image__overlay dez-image__actions')
  const isMissing = (): boolean => card.dataset.state === 'missing'
  const { trash } = options
  if (trash) {
    const button = overlayButton(view, 'dez-image__trash', 'Delete font', trashIcon(), () => {
      const from = placeNow()
      if (from !== null) trash.run(from)
    })
    addTooltip(view, tooltipKey, placeNow, button, () => trash.tooltip(isMissing()))
    actions.append(button)
  }
  const slot = span('dez-image__info-slot')
  slot.append(info)
  const row = span('dez-image__overlay-row')
  row.append(slot, actions)
  card.append(icon, sample, row)
  root.append(card)

  // The magnifier of a card with a sample: the zoom shows the specimen of
  // the same preview.
  let zoom: HTMLButtonElement | null = null
  const showSample = (state: SampleState): void => {
    card.dataset.state = state.kind
    zoom?.remove()
    zoom = null
    if (state.kind === 'ready') {
      const { url, width, height } = previewMask(state.preview, 'sample')
      const glyphs = span('dez-font__glyphs')
      glyphs.setAttribute('role', 'img')
      glyphs.setAttribute('aria-label', name === null ? 'Sample of the font' : `Sample of the font ${name}`)
      glyphs.style.setProperty('--dez-font-sample', `url("${url}")`)
      glyphs.style.setProperty('--dez-font-sample-width', String(width))
      glyphs.style.setProperty('--dez-font-sample-height', String(height))
      sample.replaceChildren(glyphs)
    } else if (state.kind === 'failed') {
      const note = sampleNote(name === null ? 'No preview' : `No preview: ${name}`)
      addTooltip(view, tooltipKey, placeNow, note, () => tooltipContent('No preview', state.reason))
      sample.replaceChildren(note)
    } else if (state.kind === 'missing') {
      facts.remove()
      sample.replaceChildren(sampleNote(name === null ? 'Font not found' : `Font not found: ${name}`))
    } else {
      sample.replaceChildren()
    }
  }
  const { sample: sampleFont } = options
  if (sampleFont === null) {
    showSample({ kind: 'missing' })
  } else {
    showSample({ kind: 'pending' })
    void (sbp('dez.controller/fonts/preview', sampleFont.source) as Promise<FontPreviewResult>).then((result) => {
      if (isMissing()) return
      showSample(result)
      if (result.kind !== 'ready') return
      const { preview } = result
      zoom = overlayButton(view, 'dez-image__zoom', 'Zoom font', zoomIcon(), () => {
        const { url, width, height } = previewMask(preview, 'specimen')
        openImageZoom(view, { ...sampleFont.zoom(card), content: { kind: 'font', url, width, height, name: shownName } })
      })
      addTooltip(view, tooltipKey, placeNow, zoom, () => zoomTooltip(options.zoomArea))
      actions.prepend(zoom)
    })
  }
  const { menu } = options
  if (menu) addAssetMenu(view, root, () => menu(isMissing()))
  return { root, facts, showMissing: () => showSample({ kind: 'missing' }), isMissing }
}

/** Draws the card of a stored font (`buildFontCard`): its id badge, the
 *  name of its tag, the facts of its file, a magnifier that shows its
 *  specimen as large as the conversation view (the zoom gives the keyboard
 *  back to the editor on close), a trash that deletes it (`deleteFont`),
 *  and the asset menu. A font is missing when no file is at `src`, or it
 *  has no `src`; its menu items are then disabled.
 *
 *  `place` tells where the tag of the font is in the doc now, for the trash
 *  and the tooltips. With none, the card is drawn in place of its tag, and
 *  its DOM tells (`FontWidget`). A panel or a preview box gives the place
 *  of the font that it shows. */
export function createFontCard(view: EditorView, { id, type, src, name }: FontTagData, place?: AssetPlace): HTMLElement {
  const card = buildFontCard(view, {
    id,
    name,
    nameTooltip: () => nameTooltip(name),
    facts: storedFactsText(type, src),
    sample: src === null ? null : {
      source: { kind: 'stored', src },
      zoom: (drawn) => ({
        tabId: sbp('dez.model/tabs/activeId') as string,
        path: src,
        id,
        menu: { file: src, export: fontExport(src, id) },
        shownIn: (state) => renderedFonts(state).some((tag) => tag.src === src && tag.id === id),
        // CodeMirror draws the card again after a rebuild of the tab.
        findSource: () => drawn.isConnected ? drawn : drawnFontCard(view, src, id),
      }),
    },
    tooltipKey: fontTooltipKey,
    place,
    zoomArea: 'the conversation view',
    trash: { run: (from) => void deleteFont(view, from, src), tooltip: trashTooltip },
    menu: (missing) => src === null || missing ? { file: null, export: null } : { file: src, export: fontExport(src, id) },
  })
  if (src !== null && !fileSizes.has(src)) {
    void readFileSize(src).then((bytes) => {
      if (bytes === null) card.showMissing()
      else if (bytes !== undefined && !card.isMissing()) card.facts.textContent = storedFactsText(type, src)
    })
  }
  return card.root
}

/** A font that Dez ships, as its card shows it: an entry of
 *  `src-tauri/fonts/manifest.json`. */
export interface ShippedFontCardData {
  /** The file name, the key of the manifest. */
  file: string
  family: string
  style: string
  /** The size of the file in bytes. */
  size: number
}

/** The name of a font that Dez ships on its card: the family, then the
 *  style when it is not "Regular". A light or a black face has a family of
 *  its own, as "Noto Sans Light", and the style "Regular". */
export function shippedFontName(family: string, style: string): string {
  return style === 'Regular' ? family : `${family} ${style}`
}

/** Draws the card of a font that Dez ships (`buildFontCard`), on the Fonts
 *  page of Help: no id badge, no trash, and no asset menu. Its facts are
 *  those of the manifest. Its zoom covers `cover` (the Help panel), and
 *  gives the keyboard back to it on close. A shipped font is never
 *  missing: one that Dez cannot find gets `failed`. */
export function createShippedFontCard(view: EditorView, { file, family, style, size }: ShippedFontCardData, options: { tooltipKey: OverlayAssetKey, place: AssetPlace, cover: HTMLElement }): HTMLElement {
  const name = shippedFontName(family, style)
  return buildFontCard(view, {
    id: null,
    name,
    nameTooltip: () => tooltipContent(name, `The font file ${file}, which Dez ships.`),
    facts: factsText(file.slice(file.lastIndexOf('.') + 1), size),
    sample: {
      source: { kind: 'shipped', file },
      zoom: (card) => ({
        tabId: null,
        path: file,
        id: null,
        menu: null,
        cover: options.cover,
        // The cards of Help never change.
        shownIn: () => true,
        findSource: () => card.isConnected ? card : null,
      }),
    },
    tooltipKey: options.tooltipKey,
    place: options.place,
    zoomArea: 'the Help panel',
    trash: null,
    menu: null,
  }).root
}

/** A font card in place of its tag (`createFontCard`). */
class FontWidget extends WidgetType {
  constructor(readonly tag: FontTagData) {
    super()
  }
  eq(other: WidgetType): boolean {
    return other instanceof FontWidget && sameFontFacts(other.tag, this.tag)
  }
  toDOM(view: EditorView): HTMLElement {
    return createFontCard(view, this.tag)
  }
  // The card has one size, so CM knows the height of a card that it has
  // not drawn yet.
  get estimatedHeight(): number {
    return editorSizePx(FONT_CARD_HEIGHT_PX + 2 * FONT_CARD_PADDING_PX)
  }
  // The card takes its own events; CM leaves them all alone.
  ignoreEvent(): boolean {
    return true
  }
}

interface FontDecorations {
  /** Every tag that the editor shows, in doc order, with doc offsets. */
  fonts: readonly FontTag[]
  /** The tags that show as cards: those after the compaction block. */
  blocks: readonly FontTag[]
  decorations: DecorationSet
}

const shownFontTags = shownSectionTags(findFontTags)

function buildFontDecorations(state: EditorState): FontDecorations {
  const fonts = shownFontTags(state).map(({ tag, from, to }) => ({ ...tag, from, to }))
  // A font of the compaction block gets no card: the block is out of view
  // as a whole, and its fonts show in the panel of the assets chip.
  const blockEnd = compactionBlockEnd(state.doc)
  const blocks = blockEnd === 0 ? fonts : fonts.filter((tag) => tag.from >= blockEnd)
  const decorations = Decoration.set(blocks.map((tag) => Decoration.replace({ widget: new FontWidget(fontTagData(tag)) }).range(tag.from, tag.to)))
  return { fonts, blocks, decorations }
}

/** Each font tag is replaced by its card. The ranges are atomic, so the
 *  caret is never inside the hidden text. */
const fontDecorationsField = StateField.define<FontDecorations>({
  create: buildFontDecorations,
  update: (value, tr) => tr.docChanged || sectionRolesChanged(tr) ? buildFontDecorations(tr.state) : value,
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).decorations),
  ],
})

const NO_FONTS: readonly FontTag[] = []

/** The tags that the editor shows as fonts in `state`, in doc order; none
 *  for a state without `markdownFonts()`. The tags of the compaction block
 *  are here too: they show in the panel of the assets chip, and the trash
 *  finds them here. The array is the same object until the doc or the
 *  sections change. */
export function renderedFonts(state: EditorState): readonly FontTag[] {
  return state.field(fontDecorationsField, false)?.fonts ?? NO_FONTS
}

function fontBlocks(state: EditorState): readonly FontTag[] {
  return state.field(fontDecorationsField, false)?.blocks ?? NO_FONTS
}

/** The font that the editor shows as a card in place of its tag at `from`
 *  (`FontWidget`), with no doc offsets; null when it shows none there: a
 *  font of the compaction block, or no font. */
export function shownFontAt(state: EditorState, from: number): FontTagData | null {
  let shown: FontTagData | null = null
  state.field(fontDecorationsField, false)?.decorations.between(from, from, (start, _end, { spec }) => {
    if (start !== from || !(spec.widget instanceof FontWidget)) return
    shown = spec.widget.tag
    return false
  })
  return shown
}

/** The key of the font whose tag starts at `from` in `state`
 *  (`OverlayAssetKey`): its `src` and its id. */
const fontTooltipKey: OverlayAssetKey = (state, from) => {
  const font = renderedFonts(state).find((tag) => tag.from === from)
  return font ? JSON.stringify([font.src, font.id]) : null
}

/** The font trash: asks whether to delete the font whose tag starts at
 *  `from` and has the `src` `src`, and on "Yes" deletes its file
 *  (`dez.controller/fonts/delete`; a tag with no `src` has none), then takes
 *  the tag's line out of the doc (`linesRemovalRange`; a font of the
 *  compaction block goes with the lines that it takes out of view,
 *  `hiddenAssetLines`). The doc can change while the prompt is open (a
 *  stream), so the tag is followed (`followShownRange`); in a new state of
 *  the same tab it is found again by its id and `src`. When the tag is gone,
 *  no file is deleted, and a toast tells the user. A failed file delete
 *  (the controller has shown a toast) keeps the tag. The removal is not in
 *  the undo history: the file is gone, so an undo could only bring back a
 *  missing font. */
export async function deleteFont(view: EditorView, from: number, src: string | null): Promise<void> {
  const font = renderedFonts(view.state).find((tag) => tag.from === from && tag.src === src)
  if (!font) return
  const followed = followShownRange(view, font, renderedFonts, (other) => other.id === font.id && other.src === src)
  let range: DocRange | null = null
  const confirmed = await sbp('dez.ui/confirm', { message: 'Are you sure you want to delete this font?' }) as boolean
  if (confirmed && !followed.current()) {
    sbp('dez.ui/toast', 'app-global', {
      title: 'Font not deleted',
      message: 'The conversation changed while the prompt was open. Try again.',
      variant: 'warning',
      duration: 8000,
    })
  } else if (confirmed) {
    try {
      if (src !== null) await sbp('dez.controller/fonts/delete', src)
      range = followed.current()
    } catch {
      // The controller has logged the failure and shown a toast.
    }
  }
  const removal = range ? linesRemovalRange(view.state.doc, hiddenAssetLines(view.state, range.from) ?? range) : undefined
  followed.end(removal, { userEvent: 'delete' })
  // The prompt gave the focus back a few ms ago (`syncDomSelection`).
  if (range) syncDomSelection(view)
}

/** Fonts for the thread editor (`buildState()` in `ThreadEditor.vue`): the
 *  cards, the edit rules of whole-line blocks (`lineBlocks`), the tooltips
 *  of the toolbar, the zoom that follows its font (`zoomFollow`), and the
 *  selected look of a card in a selection. The CSS is in `dezTheme`. */
export function markdownFonts(): Extension {
  return [sectionSpansField, fontDecorationsField, lineBlocks(fontBlocks), pendingRanges(), assetOverlay(), zoomFollow, selectedAssetLook('dez-font', fontBlocks)]
}
