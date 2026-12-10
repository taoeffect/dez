import { blockJobStarts } from '../tools/jobs'
import { readCompactionBlock, sectionTextParts } from './compaction'
import { notesJobLines } from './compactionNotes'
import { findToolBlocks } from './toolBlocks'
import type { Role, Section } from './types'

// Where a conversation holds the start of a job: the block of the call that
// started it (with the calls of the code of a `js_eval` call), in an agent
// section, or the job line of the notes of a compaction, which take the
// place of that block. An edit of the user that takes out the last start
// of an open job asks whether to end the job (`dez.controller/jobs/checkGone`).
// The text of a user section starts no job: a block there is only text.

const NO_IDS: readonly string[] = []

/** The ids of the jobs whose start is in the text `text` of a section with
 *  the role `role`; `first` tells that it is the first section of its
 *  conversation, where a compaction block can be (`linkedRuleParts`). */
export function textJobStartIds(role: Role, text: string, first: boolean): readonly string[] {
  if (role !== 'agent') return NO_IDS
  const block = first ? readCompactionBlock(text) : null
  return startIds(block === null ? text : text.slice(block.textFrom), block?.notes ?? null)
}

/** The ids of the jobs whose start is in `sections`, the sections of a
 *  conversation. */
export function conversationJobStartIds(sections: readonly Section[]): Set<string> {
  const ids = new Set<string>()
  sections.forEach((section, index) => {
    if (section.role !== 'agent') return
    const { block, text } = sectionTextParts(section, index)
    for (const id of startIds(text, block?.notes ?? null)) ids.add(id)
  })
  return ids
}

// The ids of the starts in the reply text `text`, and in the compaction
// notes `notes` (null: no block).
function startIds(text: string, notes: string | null): readonly string[] {
  const ids = notes === null ? [] : [...notesJobLines(notes).keys()]
  for (const block of findToolBlocks(text)) {
    for (const start of blockJobStarts(block)) ids.push(start.id)
  }
  return ids.length > 0 ? ids : NO_IDS
}
