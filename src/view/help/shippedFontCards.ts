import { EditorState, Prec, type Extension } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, tooltips } from '@codemirror/view'
import { EDITOR_FONT_SIZE_DEFAULT, EDITOR_FONT_SIZE_PROPERTY } from '../../model/editorFontSize'
import { assetOverlay, type OverlayAssetKey } from '../editor/assetOverlay'
import { createShippedFontCard, shippedFontName, type ShippedFontCardData } from '../editor/fonts'
import { zoomFollow } from '../editor/imageZoom'
import { dezTheme, FONT_CARD_HEIGHT_PX, FONT_CARD_PADDING_PX } from '../thread/cmEditor'
import { fonts as shippedFontManifest } from '../../../src-tauri/fonts/manifest.json'

// The cards of the fonts that Dez ships, on the Fonts page of Help: the
// font card of a conversation (`createShippedFontCard`, fonts.ts), with a
// caption under it that always shows.
//
// The card, its toolbar and tooltips (assetOverlay.ts), and the zoom
// (imageZoom.ts) need an editor view, and their styles are in `dezTheme`,
// which styles only the inside of a view. So the page draws the cards in a
// small read-only view: its doc has one line for each font (the file name),
// and a widget shows the card in place of each line. The view is not its
// own scroller: it is as tall as its cards, and the page scrolls it.

/** A font that Dez ships, with the text of its caption. */
interface ShippedFont extends ShippedFontCardData {
  /** The scripts of the font, from the manifest. */
  scripts: string
}

const SHIPPED_FONTS: readonly ShippedFont[] = Object.entries(shippedFontManifest).map(([file, { family, style, size, scripts }]) => ({ file, family, style, size, scripts }))

/** The caption under a card: the name line, the line of the file name and
 *  the scripts, and the room around it, in px (`helpTheme`). */
const CAPTION_LINE_PX = 18
const CAPTION_GAP_PX = 2
const ENTRY_GAP_PX = 12

/** The key of a font (`OverlayAssetKey`): the file name of its line. */
const fontKeyAt: OverlayAssetKey = (state, from) => {
  const line = state.doc.lineAt(from)
  return line.from === from ? line.text : null
}

// The caption under the card of `font`: its name, then its file name (the
// name that a model gives in `fonts` of `video ffmpeg`, and that `dez.fonts`
// holds) and its scripts.
function caption(font: ShippedFont): HTMLElement {
  const box = document.createElement('div')
  box.className = 'dez-help-font__caption'
  const name = document.createElement('div')
  name.className = 'dez-help-font__name'
  name.textContent = shippedFontName(font.family, font.style)
  const details = document.createElement('div')
  details.className = 'dez-help-font__details'
  details.textContent = `${font.file} · ${font.scripts}`
  box.append(name, details)
  return box
}

/** The card and the caption of a font in place of its line. */
class ShippedFontWidget extends WidgetType {
  constructor(readonly font: ShippedFont, readonly from: number, readonly cover: HTMLElement) {
    super()
  }
  eq(other: WidgetType): boolean {
    return other instanceof ShippedFontWidget && other.font === this.font
  }
  toDOM(view: EditorView): HTMLElement {
    const root = document.createElement('span')
    root.className = 'dez-help-font'
    const card = createShippedFontCard(view, this.font, { tooltipKey: fontKeyAt, place: () => this.from, cover: this.cover })
    root.append(card, caption(this.font))
    return root
  }
  // The card has one size at the pinned font size (`mountShippedFontCards`),
  // and the caption one line each for the name and the details.
  get estimatedHeight(): number {
    return FONT_CARD_HEIGHT_PX + 2 * FONT_CARD_PADDING_PX + CAPTION_GAP_PX + 2 * CAPTION_LINE_PX + ENTRY_GAP_PX
  }
  // The card takes its own events; CM leaves them all alone.
  ignoreEvent(): boolean {
    return true
  }
}

// What `dezTheme` gives a conversation and the cards do not need: the
// "User" pill, the room for it, the padding and the mono font of the
// scroller, and the height of the editor's pane. `Prec.highest` mounts this
// theme after `dezTheme`, so its rules win at the same specificity.
const helpTheme = Prec.highest(EditorView.theme({
  '&': {
    height: 'auto',
  },
  '.cm-scroller': {
    padding: '0',
    fontFamily: 'inherit',
    lineHeight: 'inherit',
  },
  '.cm-content': {
    padding: '0',
  },
  '.cm-content::before': {
    display: 'none',
  },
  '.dez-help-font': {
    display: 'inline-block',
    boxSizing: 'border-box',
    width: '100%',
    paddingBottom: `${ENTRY_GAP_PX}px`,
    verticalAlign: 'top',
    whiteSpace: 'normal',
  },
  '.dez-help-font__caption': {
    marginTop: `${CAPTION_GAP_PX}px`,
    lineHeight: `${CAPTION_LINE_PX}px`,
  },
  '.dez-help-font__name': {
    fontSize: '13px',
    fontWeight: '600',
  },
  '.dez-help-font__details': {
    color: 'var(--color-muted)',
    fontSize: '12px',
  },
}))

// The nearest ancestor of `element` that scrolls: the page of Help.
function scrollerOf(element: HTMLElement): HTMLElement {
  let node = element.parentElement
  while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY)) node = node.parentElement
  return node ?? document.documentElement
}

/** Draws the cards of the shipped fonts, in the order of
 *  `src-tauri/fonts/manifest.json`, into `parent`. The zoom of a card
 *  covers `cover` (the Help panel), and its tooltips stay inside the part
 *  of the page that shows. Returns the destroy of the view, which also
 *  closes an open zoom of it (`zoomFollow`). */
export function mountShippedFontCards(parent: HTMLElement, cover: HTMLElement): () => void {
  const scroller = scrollerOf(parent)
  const doc = SHIPPED_FONTS.map((font) => font.file).join('\n')
  let from = 0
  const decorations = Decoration.set(SHIPPED_FONTS.map((font) => {
    const range = Decoration.replace({ widget: new ShippedFontWidget(font, from, cover) }).range(from, from + font.file.length)
    from += font.file.length + 1
    return range
  }))
  const extensions: Extension[] = [
    dezTheme,
    helpTheme,
    // The cards do not grow with the editor font size of the user, as the
    // text of Help does not.
    EditorView.editorAttributes.of({ style: `${EDITOR_FONT_SIZE_PROPERTY}: ${EDITOR_FONT_SIZE_DEFAULT}px` }),
    EditorView.editable.of(false),
    EditorState.readOnly.of(true),
    EditorView.decorations.of(decorations),
    // The caret never goes into the text of a line.
    EditorView.atomicRanges.of(() => decorations),
    assetOverlay(),
    zoomFollow,
    // Tooltips stay across the cards and in the shown part of the page. On
    // WebKit, CM moves a tooltip into the box of the view (position:
    // absolute) after its first measure: the page then cuts a tooltip that
    // goes past its top or bottom, and the width of the view limits the
    // width of a tooltip. A wider space gives a narrow tooltip at the zoom
    // button, at the right edge of the view.
    tooltips({
      tooltipSpace: (view) => {
        const { left, right } = view.dom.getBoundingClientRect()
        const { top, bottom } = scroller.getBoundingClientRect()
        const gap = 8
        return { left, right, top: top + gap, bottom: bottom - gap }
      },
    }),
  ]
  const view = new EditorView({ state: EditorState.create({ doc, extensions }), parent })
  return () => view.destroy()
}
