import { Facet, type EditorSelection, type EditorState, type Extension } from '@codemirror/state'
import { ViewPlugin, type EditorView } from '@codemirror/view'
import type { DocRange } from './pendingRanges'

// Images, players, app cards, and font cards are widgets in place of their
// source text. CM draws a selection as a layer behind the text (`tables.ts`),
// and the opaque box of an image, of a player's card, of an app card (also
// the frame host over the card of an app that runs), or of a font card hides
// that layer, so a widget inside a selection did not look selected. This
// module marks the drawn widget of each asset or app that a selection holds
// with `data-selected`, and `dezTheme` (cmEditor.ts) draws a tint of the
// selection color over it.

const SELECTED_ATTRIBUTE = 'data-selected'

/** One kind of asset: the class of its widget's root element, and the doc
 *  ranges of its widgets in a state, in doc order. */
interface AssetKind {
  rootClass: string
  ranges: (state: EditorState) => readonly DocRange[]
}

const assetKinds = Facet.define<AssetKind>()

/** Whether a range of `selection` holds all of `asset`. A caret holds
 *  nothing. The asset ranges are atomic, so a selection that the user makes
 *  holds an asset fully or not at all. */
function selectionHolds(selection: EditorSelection, asset: DocRange): boolean {
  return selection.ranges.some((range) => !range.empty && range.from <= asset.from && range.to >= asset.to)
}

/** Whether `selection` has a range that is no caret. */
function holdsRange(selection: EditorSelection): boolean {
  return selection.ranges.some((range) => !range.empty)
}

/** The range of `ranges` (in doc order) that starts at `from`, if any. */
function rangeStartingAt(ranges: readonly DocRange[], from: number): DocRange | undefined {
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const range = ranges[middle]
    if (range.from === from) return range
    if (range.from < from) low = middle + 1
    else high = middle - 1
  }
  return undefined
}

/** A drawn asset widget (its root element), and whether a selection range
 *  holds its asset. */
type DrawnAsset = [root: HTMLElement, selected: boolean]

/** The drawn asset widgets of `view`. CM draws only the lines near the
 *  view, so this reads the drawn roots and finds each one's range by its
 *  start. A selection with no range holds no asset: this then gives only
 *  the roots that have the mark, with no search of their ranges. */
function drawnAssets(view: EditorView): DrawnAsset[] {
  const { state } = view
  const hasRange = holdsRange(state.selection)
  const drawn: DrawnAsset[] = []
  for (const { rootClass, ranges } of state.facet(assetKinds)) {
    if (!hasRange) {
      for (const root of view.contentDOM.querySelectorAll<HTMLElement>(`.${rootClass}[${SELECTED_ATTRIBUTE}]`)) drawn.push([root, false])
      continue
    }
    const assets = ranges(state)
    if (assets.length === 0) continue
    for (const root of view.contentDOM.querySelectorAll<HTMLElement>(`.${rootClass}`)) {
      const asset = rangeStartingAt(assets, view.posAtDOM(root))
      drawn.push([root, asset !== undefined && selectionHolds(state.selection, asset)])
    }
  }
  return drawn
}

function markSelected(drawn: DrawnAsset[]): void {
  for (const [root, selected] of drawn) {
    if (root.hasAttribute(SELECTED_ATTRIBUTE) !== selected) root.toggleAttribute(SELECTED_ATTRIBUTE, selected)
  }
}

/** One object, so that CM runs it once a frame however often it is asked. */
const markRequest = { read: drawnAssets, write: markSelected }

/** Keeps `data-selected` on the drawn asset widgets. It changes only that
 *  attribute of a root that CM already drew, so a selection change never
 *  draws a widget again: no image loads again, and no player starts anew
 *  (a new player stops its clip: `MediaWidget.updateDOM`, media.ts). The
 *  work is a measure request, which CM runs after it brought the DOM up to
 *  date (a redrawn line has new roots) and before the next paint, in the
 *  frame in which the selection layer draws. While the selection has a
 *  range, it runs after every update: a new root can come with a doc
 *  change, a scroll, or a redraw for other decorations. When the selection
 *  has no range any more, one last run takes the marks away. After it, no
 *  root has the mark, and no update asks for a measure: a caret move, a
 *  key press, or a token of a stream reads nothing of the DOM here. CM
 *  ignores DOM changes inside a widget, so the attribute starts no
 *  update. */
const selectedAssetMarker = ViewPlugin.define((view) => {
  // Whether a root can have the mark: the selection had a range at the
  // last request. The request reads the selection again when it runs, so
  // it is right for the newest state, whatever state asked for it.
  let canBeMarked = false
  const request = (state: EditorState): void => {
    const hasRange = holdsRange(state.selection)
    if (!hasRange && !canBeMarked) return
    canBeMarked = hasRange
    view.requestMeasure(markRequest)
  }
  request(view.state)
  return {
    update: (update) => request(update.state),
  }
})

/** Gives the assets of `ranges`, whose widgets have roots of the class
 *  `rootClass`, the selected look inside a selection. The marker is one
 *  value, so a state with more than one kind of asset still has it once. */
export function selectedAssetLook(rootClass: string, ranges: (state: EditorState) => readonly DocRange[]): Extension {
  return [assetKinds.of({ rootClass, ranges }), selectedAssetMarker]
}
