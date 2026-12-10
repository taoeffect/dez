import type { MediaTagKind } from '../model/chat/mediaTags'
import { ROUND_STROKE, svgIcon, type IconShapes } from './editor/svgIcon'

// The label of an image or a clip that a job of an earlier reply made (a
// reply that the user cut, or a reply of an earlier start of Dez), in the
// hover overlay of the asset, after the model label (`createImage` in
// editor/images.ts, `MediaPlayer.vue`). The job comes from
// `earlierReplyJob` (model/chat/assetModels.ts). The label tells why the
// asset is in this reply, and its tooltip names the job.

/** The texts of the label of an asset of kind `kind` that the job `jobId`
 *  of an earlier reply made: its name, the title and the text of its
 *  tooltip, and its accessible name. */
export function earlierReplyTexts(jobId: string, kind: 'image' | MediaTagKind): { name: string, title: string, text: string, ariaLabel: string } {
  const noun = kind === 'image' ? 'image' : `${kind} clip`
  return {
    name: 'Earlier reply',
    title: 'From an earlier reply',
    text: `The job ${jobId} of an earlier reply made this ${noun}. That reply stopped before the job ended, so this reply got the ${noun}.`,
    ariaLabel: `From the job ${jobId} of an earlier reply`,
  }
}

/** The symbol of the label: a clock with an arrow back, in the 16 by 16
 *  view box and the line of the asset symbols (assetIcons.ts). */
export const EARLIER_REPLY_ICON_SHAPES: IconShapes = [
  ['path', { d: 'M2 8a6 6 0 1 0 6-6 6.5 6.5 0 0 0-4.5 1.8L2 5.3', ...ROUND_STROKE, 'stroke-width': '1.3' }],
  ['path', { d: 'M2 2v3.3h3.3', ...ROUND_STROKE, 'stroke-width': '1.3' }],
  ['path', { d: 'M8 4.7V8l2.7 1.3', ...ROUND_STROKE, 'stroke-width': '1.3' }],
]

/** The symbol of the label, as an inline SVG element. */
export function earlierReplyIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', EARLIER_REPLY_ICON_SHAPES)
}
