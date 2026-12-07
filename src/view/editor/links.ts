import sbp from '@sbp/sbp'
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, hoverTooltip, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { SENTINEL_CHAR } from '../../model/chat/content'
import { compactionBlockEnd } from './compactionBlock'
import { renderedImages } from './images'
import { pressClicks } from './pressClicks'
import { tableRowStarts } from './tables'

/** A markdown link that the editor can show as a link. */
export interface MarkdownLink {
  /** Doc range of the whole link source. */
  from: number
  to: number
  /** Doc range of the text that the rendered link shows: the link text, or
   *  the address of an autolink or of a bare URL. The source before and
   *  after it is hidden; a bare URL has none. */
  textFrom: number
  textTo: number
  /** The destination that opens. */
  url: string
}

/** The URLs that `dez.controller/openUrl` can open: the URL scope of the
 *  opener plugin's `opener:default` permission
 *  (`src-tauri/capabilities/default.json`). Other links stay source text.
 *  Like the plugin, it matches case-sensitively; link URLs get a lower-case
 *  scheme first (`withLowerCaseScheme`). */
const OPENABLE_URL = /^(?:https?:\/\/|mailto:|tel:)/

/** The scheme of a CommonMark URI autolink. An autolink without one is an
 *  email autolink, whose destination is `mailto:` + the address. */
const URI_SCHEME = /^[a-z][a-z0-9+.-]{1,31}:/i

/** A CommonMark backslash escape of an ASCII punctuation char. */
const BACKSLASH_ESCAPE = /\\([!-/:-@[-`{-~])/g

/** `url` with its scheme in lower case. A scheme does not depend on case
 *  (RFC 3986 §3.1), but the opener plugin matches its URL scope
 *  (`https://*`, …) case-sensitively, so `HTTPS://…` would not open. */
function withLowerCaseScheme(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:/i, (scheme) => scheme.toLowerCase())
}

/** An inline link, `[text](url "title")`. Its link marks are `[`, `]`, `(`,
 *  and `)`; a reference link (`[text][ref]`, `[text]`) has no `(`. The
 *  destination loses its `<` `>` and its backslash escapes, as CommonMark
 *  reads it (entity references are kept as written). */
function inlineLink(state: EditorState, node: SyntaxNode): MarkdownLink | null {
  const marks = node.getChildren('LinkMark')
  const url = node.getChild('URL')
  if (marks.length !== 4 || !url || state.sliceDoc(marks[2].from, marks[2].to) !== '(') return null
  const destination = state.sliceDoc(url.from, url.to)
  const unbracketed = destination.startsWith('<') ? destination.slice(1, -1) : destination
  return { from: node.from, to: node.to, textFrom: marks[0].to, textTo: marks[1].from, url: withLowerCaseScheme(unbracketed.replace(BACKSLASH_ESCAPE, '$1')) }
}

/** An autolink, `<url>` or `<address>`. Backslash escapes do not work in
 *  autolinks (CommonMark). */
function autolink(state: EditorState, node: SyntaxNode): MarkdownLink | null {
  const url = node.getChild('URL')
  if (!url) return null
  const address = state.sliceDoc(url.from, url.to)
  return { from: node.from, to: node.to, textFrom: url.from, textTo: url.to, url: URI_SCHEME.test(address) ? withLowerCaseScheme(address) : `mailto:${address}` }
}

/** The chars that GitHub's parser cuts from the end of a bare URL, as many
 *  as there are (`gfmAddressLength`). */
const GFM_TRAILING_PUNCTUATION = '?!.,:*_~"\''

/** The length of the address of a bare URL by GitHub's end rule
 *  (cmark-gfm `autolink_delim`): no trailing `?!.,:*_~"'`, and no trailing
 *  `)` without a `(`. lezer's rule (`bareUrlMarkdown` in cmEditor.ts) keeps
 *  a trailing quote, and so also what is before the quote, as in
 *  `"https://example.com/docs".`. It cut the rest already, so only an
 *  address that ends in a quote gets shorter here. The cut chars keep the
 *  URL color of the syntax tree.
 *  https://github.com/github/cmark-gfm/blob/master/extensions/autolink.c */
function gfmAddressLength(address: string): number {
  let unmatchedClosers = 0
  for (const char of address) {
    if (char === ')') unmatchedClosers++
    else if (char === '(') unmatchedClosers--
  }
  let end = address.length
  for (;;) {
    const last = address[end - 1]
    if (GFM_TRAILING_PUNCTUATION.includes(last)) {
      end--
    } else if (last === ')' && unmatchedClosers > 0) {
      end--
      unmatchedClosers--
    } else {
      return end
    }
  }
}

/** A bare URL (`bareUrlMarkdown` in cmEditor.ts), all of whose source shows,
 *  up to the end that GitHub gives it (`gfmAddressLength`). A `www.`
 *  address opens over `http://`, as GFM reads it. */
function bareUrl(state: EditorState, node: SyntaxNode): MarkdownLink {
  const source = state.sliceDoc(node.from, node.to)
  const address = source.slice(0, gfmAddressLength(source))
  const to = node.from + address.length
  return { from: node.from, to, textFrom: node.from, textTo: to, url: address.startsWith('www.') ? `http://${address}` : address }
}

/** Whether the lines of `link` let it render. Not, so left as source text:
 *  - a link on a line with a sentinel (a section separator or a pill
 *    marker), whose widgets and atomic ranges must stay the only ones
 *    there. A bare URL too: GFM's URL path does not stop at a sentinel
 *    char, so a URL that touches a pill marker holds the marker;
 *  - a link that touches a rendered image (`renderedImages`), as in
 *    `[![id=a](/…/x.png)](https://…)`: the image widget is atomic and the
 *    link markup is not;
 *  - a link with markup on a table row line: a replace decoration there
 *    becomes an extra table cell (see `tableDecorationsField` in
 *    `tables.ts`). A bare URL hides no markup, and its mark nests in the
 *    outer mark of its cell, so it renders there. */
function linesLetLinkRender(state: EditorState, link: MarkdownLink): boolean {
  const { doc } = state
  const firstLine = doc.lineAt(link.from)
  const lastLine = doc.lineAt(link.to)
  if (SENTINEL_CHAR.test(doc.sliceString(firstLine.from, lastLine.to))) return false
  if (renderedImages(state).some((image) => image.from <= link.to && image.to >= link.from)) return false
  if (link.from === link.textFrom && link.textTo === link.to) return true
  const rowStarts = tableRowStarts(state)
  for (let line = firstLine.number; line <= lastLine.number; line++) {
    if (rowStarts.has(doc.line(line).from)) return false
  }
  return true
}

/** The links in `from`–`to` that the editor can render, rendered or not:
 *  inline links, autolinks, and bare URLs from the markdown syntax tree, so
 *  links in code and image descriptions never count, and a Dez image
 *  reference with no `!` (`[id=a](/…/x.png)`) is a link to a path, which
 *  does not open. The URL of a link reference definition (`[ref]: url`) is
 *  no bare URL. Also left as source text: a link with no text to show, and
 *  a link whose hidden markup crosses a line break (a view plugin cannot
 *  replace one). */
function findRenderableLinks(state: EditorState, from: number, to: number): MarkdownLink[] {
  const links: MarkdownLink[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (node.name === 'Image' || node.name === 'LinkReference') return false
      const link = node.name === 'Link' ? inlineLink(state, node.node)
        : node.name === 'Autolink' ? autolink(state, node.node)
        : node.name === 'URL' ? bareUrl(state, node.node)
        : undefined
      if (link === undefined) return
      if (
        link &&
        OPENABLE_URL.test(link.url) &&
        state.sliceDoc(link.textFrom, link.textTo).trim() !== '' &&
        !state.sliceDoc(link.from, link.textFrom).includes('\n') &&
        !state.sliceDoc(link.textTo, link.to).includes('\n') &&
        linesLetLinkRender(state, link)
      ) {
        links.push(link)
      }
      // A link holds no other link.
      return false
    },
  })
  return links
}

/** The links in `from`–`to` (all the doc by default) that the editor shows
 *  rendered in `state`, in doc order. A link shows its source while any
 *  selection range touches it, also at its two ends, so the arrow keys and
 *  a click right after it go into the source one char at a time. A link of
 *  the compaction block is not drawn: the block is out of view
 *  (compactionBlock.ts). */
export function renderedLinks(state: EditorState, from = 0, to = state.doc.length): MarkdownLink[] {
  const { ranges } = state.selection
  const blockEnd = compactionBlockEnd(state.doc)
  return findRenderableLinks(state, Math.max(from, blockEnd), Math.max(to, blockEnd))
    .filter((link) => link.from >= blockEnd && !ranges.some((range) => range.from <= link.to && range.to >= link.from))
}

/** The rendered link under the pointer, from a doc position and a side as
 *  CodeMirror gives them (`hoverTooltip`): `side` is -1 when the pointer is
 *  before `pos`, 1 when it is after. All the positions of a link's hidden
 *  markup show at one point, the edge of its text, so at those positions
 *  only the side tells the link from the char next to it. */
export function renderedLinkAt(state: EditorState, pos: number, side: -1 | 1): MarkdownLink | null {
  return renderedLinks(state, pos, pos).find((link) =>
    (link.textFrom < pos && pos < link.textTo) ||
    (side > 0 && link.from <= pos && pos <= link.textFrom) ||
    (side < 0 && link.textTo <= pos && pos <= link.to),
  ) ?? null
}

const hiddenMarkup = Decoration.replace({})
const linkText = Decoration.mark({ class: 'dez-link' })

function buildLinkDecorations(view: EditorView): DecorationSet {
  const { from, to } = view.viewport
  const ranges: Range<Decoration>[] = []
  for (const link of renderedLinks(view.state, from, to)) {
    // A bare URL has no markup to hide.
    if (link.from < link.textFrom) ranges.push(hiddenMarkup.range(link.from, link.textFrom))
    ranges.push(linkText.range(link.textFrom, link.textTo))
    if (link.textTo < link.to) ranges.push(hiddenMarkup.range(link.textTo, link.to))
  }
  return Decoration.set(ranges)
}

/** Each rendered link (`renderedLinks`) shows only its text, as a link; its
 *  markup (`[`, `](url "title")`, or `<` and `>`; a bare URL has none) is
 *  hidden. Unlike images and tables, the result depends on the selection
 *  and the syntax tree, so this is a view plugin over the viewport, rebuilt
 *  on each change of either. The hidden ranges are not atomic: a caret that
 *  touches a link shows its source. */
const linkRenderer = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = buildLinkDecorations(view)
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = buildLinkDecorations(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

/** A press on a rendered link opens its URL (`pressClicks`). The press
 *  rule keeps the caret out of the link, which would show its source under
 *  the pointer, as for a press on a pill. */
const linkClicks = pressClicks(
  '.dez-link',
  renderedLinkAt,
  (pressed, released) => released.from === pressed.from && released.url === pressed.url,
  (_view, link) => sbp('dez.controller/openUrl', link.url),
)

/** Hovering a rendered link shows its full URL in a tooltip above it, not
 *  below, where the hand of the pointer cursor would cover its start. A
 *  link that shows its source shows its URL already, so it gets none, and
 *  the tooltip goes when its link stops being rendered (a selection
 *  touches it, or an edit changes it). */
const linkUrlTooltip = hoverTooltip(
  (view, pos, side) => {
    const link = renderedLinkAt(view.state, pos, side)
    if (!link) return null
    return {
      pos: link.textFrom,
      end: link.textTo,
      above: true,
      create: () => {
        const dom = document.createElement('div')
        dom.className = 'dez-link-tooltip'
        dom.textContent = link.url
        return { dom }
      },
    }
  },
  { hideOn: (tr, tooltip) => renderedLinkAt(tr.state, tr.changes.mapPos(tooltip.pos), 1) === null },
)

/** Markdown links for the thread editor (`buildState()` in
 *  `ThreadEditor.vue`): rendered, opened by a click, and their URL shown on
 *  hover. The CSS is in `dezTheme`. */
export function markdownLinks(): Extension {
  return [linkRenderer, linkClicks, linkUrlTooltip]
}
