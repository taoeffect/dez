import { assetPlaces } from '../chat/assetOrigins'
import { markText } from '../chat/compactionNotes'
import type { ModelRef, Section } from '../chat/types'
import { compactionAssets, compactionScope, type CompactionAsset } from './compactionAssets'
import type { AnswerBlock, AnswerMessage, MessageDecision } from './compactionRequest'
import { conversationAssets } from './mediaRequest'

// Shared helpers of the unit tests of this folder: the sections of a tab,
// the assets of a compaction, and the lines and marks of its answer.

/** The model of the agent sections that `reply` makes. */
export const model: ModelRef = { providerId: 'local', modelId: 'm' }

/** A user section with one text. */
export const user = (id: string, text: string): Section => ({ id, role: 'user', content: [{ kind: 'text', text }] })

/** An agent section of `model` with one text. */
export const reply = (id: string, text: string): Section => ({ id, role: 'agent', model, content: [{ kind: 'text', text }] })

/** The compaction assets of every image, clip, and font of `sections`,
 *  with the file facts of `facts`, by id, at a compaction in the reply
 *  whose section has the id `replySectionId` (none: no section is the
 *  reply's), with the inputs of the open jobs `jobInputs`, the ids that
 *  the files of the apps and of the work folder name `fileInputs`, and the
 *  sections of the cut replies that handed their jobs on `replySections`. */
export function assetsOf(
  sections: readonly Section[],
  facts: ReadonlyMap<string, string> = new Map(),
  { replySectionId = '', jobInputs = new Map(), fileInputs = new Set(), replySections = [] }: {
    replySectionId?: string
    jobInputs?: ReadonlyMap<string, readonly string[]>
    fileInputs?: ReadonlySet<string>
    replySections?: readonly string[]
  } = {},
): CompactionAsset[] {
  const found = [...conversationAssets(sections).found.values()]
  const scope = compactionScope(sections, replySectionId)
  return compactionAssets({ sections, scope, found, places: assetPlaces(sections, found), facts, jobInputs, fileInputs, replySections })
}

/** A message line of a compaction answer. */
export const message = (number: number, decision: MessageDecision): AnswerMessage => ({ number, decision })

/** A block that replaces the words `from` to `to` of `target` with the
 *  words of `source`. */
export function replacePart(source: AnswerBlock['source'], target: AnswerBlock['target'], from: string | null, to: string | null = null): AnswerBlock {
  return { kind: 'replace', source, target, part: true, from, to }
}

/** A block that replaces the whole message `target` with `source`. */
export function replaceWhole(source: AnswerBlock['source'], target: AnswerBlock['target']): AnswerBlock {
  return { kind: 'replace', source, target, part: false, from: null, to: null }
}

/** A block that cuts the words `from` to `to` of `target`. */
export function cutPart(target: AnswerBlock['target'], from: string | null, to: string | null = null): AnswerBlock {
  return { kind: 'cut', source: null, target, part: true, from, to }
}

/** The mark of Dez of a replacement by the message `source`, or of a cut
 *  (null), that names the saved text of the compaction `compaction` (null:
 *  no saved text). */
export const mark = (source: number | null, compaction: number | null): string => markText({ source, compaction })
