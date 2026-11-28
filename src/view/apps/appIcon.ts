import type { AppKind } from '../../model/tools/appManifest'
import { ROUND_STROKE, svgIcon, type IconShapes } from '../editor/svgIcon'

const STROKE = { ...ROUND_STROKE, 'stroke-width': '1.3' }

// A window with a title bar.
const UI_APP_SHAPES: IconShapes = [
  ['rect', { x: '2', y: '3', width: '12', height: '10', rx: '2', ...STROKE }],
  ['path', { d: 'M2.3 6.3h11.4', ...STROKE }],
]

/** The symbol of each kind of app (viewBox `0 0 16 16`), and of an app
 *  whose manifest tells no kind (`unknown`): a UI app is a window, a
 *  script app a terminal with a prompt, and an app of no known kind a
 *  plain box. Settings › Apps draws them in Vue. */
export const APP_KIND_ICON_SHAPES: Readonly<Record<AppKind | 'unknown', IconShapes>> = {
  ui: UI_APP_SHAPES,
  script: [
    ['rect', { x: '2', y: '3', width: '12', height: '10', rx: '2', ...STROKE }],
    ['path', { d: 'M5 6.5l2 1.5-2 1.5M8.5 10H11', ...STROKE }],
  ],
  unknown: [
    ['rect', { x: '2', y: '3', width: '12', height: '10', rx: '2', ...STROKE }],
  ],
}

/** The symbol of an app, in `currentColor`: on its card, and in the bar of
 *  its frame. Only a UI app has a card and a frame. */
export function appIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', UI_APP_SHAPES)
}
