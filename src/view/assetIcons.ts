import type { AssetKind } from '../model/chat/assetMentions'
import { ROUND_STROKE, svgIcon, type IconShapes } from './editor/svgIcon'

// The symbol of each kind of asset: in the id badge of an image, of a font
// card (`idBadge`, editor/assetOverlay.ts), and of a player
// (media/MediaPlayer.vue), in the square of a font card (editor/fonts.ts),
// and on the chip of a call that hides an asset (editor/toolCalls.ts). A
// kind has one symbol in the whole editor. The shapes fill a 16 by 16 view
// box and carry their own stroke, so that each place draws them the same.

/** The stroke of the asset symbols, which the symbols that go next to them
 *  share (earlierReplyLabel.ts). */
export const LINE = { ...ROUND_STROKE, 'stroke-width': '1.3' }

export const ASSET_ICON_SHAPES: Readonly<Record<AssetKind, IconShapes>> = {
  // A picture frame with a sun and hills, so that the id badge reads as the
  // label of the image.
  image: [
    ['rect', { x: '2', y: '3', width: '12', height: '10', rx: '2', ...LINE }],
    ['circle', { cx: '6', cy: '6.5', r: '1.2', fill: 'currentColor' }],
    ['path', { d: 'M2.6 11.6l3.4-3.3 2.4 2.3 1.9-1.8 3.1 3', ...LINE }],
  ],
  // A film camera.
  video: [
    ['rect', { x: '1.8', y: '4', width: '8.6', height: '8', rx: '1.8', ...LINE }],
    ['path', { d: 'M10.4 7.2l3.8-2.2v6l-3.8-2.2', ...LINE }],
  ],
  // Sound bars.
  audio: [['path', { d: 'M3 6.5v3M5.5 4.4v7.2M8 2.8v10.4M10.5 5v6M13 6.7v2.6', ...LINE }]],
  // "Aa": a capital A, and a small a (a bowl and its stem), as type
  // samples show a font.
  font: [
    ['path', { d: 'M1.6 12.6L5 3.4l3.4 9.2M2.8 9.4h4.4', ...LINE }],
    ['circle', { cx: '11.6', cy: '10.2', r: '2.3', ...LINE }],
    ['path', { d: 'M13.9 7.6v5', ...LINE }],
  ],
}

/** The symbol of an asset kind, as an inline SVG element. */
export function assetIcon(kind: AssetKind): SVGSVGElement {
  return svgIcon('0 0 16 16', ASSET_ICON_SHAPES[kind])
}
