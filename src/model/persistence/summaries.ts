import { blockLinkedRule, readCompactionBlock, type CompactionBlock } from '../chat/compaction'
import { compactionTextForPeople, CUT_ID_LABEL_AT_END, notesMessages, notesUserMessages, withAssetLabels, withShortMarks } from '../chat/compactionNotes'
import { labelImageReferences } from '../chat/images'
import { cloneModelRef } from '../chat/modelRef'
import { labelToolBlocks } from '../chat/toolBlocks'
import type { Role } from '../chat/types'
import type { ContentNodeData, ConversationData, ConversationSummary, SectionData } from './types'

/** The text of each node of `sections` for a text that people read (the
 *  preview, the search), as `nodeText` gives it. The block of a compaction
 *  section gives its notes for people (`compactionTextForPeople`), as the
 *  editor shows chips in its place, and `nodeText` gets only the text after
 *  the block: the notes are no text of a section. */
export function readableTexts(sections: SectionData[], nodeText: (node: ContentNodeData, role: Role) => string): string[] {
  return sections.flatMap(({ nodes, role }, index) => nodes.map((node, nodeIndex) => (nodeIndex === 0 && node.kind === 'text'
    ? compactionTextForPeople(node.text, index, role, (text) => nodeText({ ...node, text }, role))
    : nodeText(node, role))))
}

// An image reference shows as `[image]`, not as its path. Prompt bodies
// too: their references are sent as images. A tool block in agent text
// gives a space: its markup and its result are not reply text. A media tag
// shows as `[audio]` or `[video]`, a font tag as `[font <name>]`, and an
// app tag as `[app <name>]`. A reference or a tag in Markdown code is text
// (codeRanges.ts), so it stays as its text, path included.
function nodePlainText(node: ContentNodeData, role: Role): string {
  if (node.kind === 'prompt') return labelImageReferences(node.body, role)
  return withAssetLabels(role === 'agent' ? labelToolBlocks(node.text, ' ') : node.text, role)
}

function sectionHasVisibleContent(section: SectionData): boolean {
  return section.nodes.some((node) => {
    if (node.kind === 'text') return node.text.trim() !== ''
    return true
  })
}

// The block of the compaction section of `sections`, by the rule of
// `compactionTextForPeople`: the block that starts the first node of the
// first section, an agent section; null for none.
function conversationBlock(sections: SectionData[]): CompactionBlock | null {
  const [first] = sections
  const node = first?.nodes[0]
  return first?.role === 'agent' && node?.kind === 'text' ? readCompactionBlock(node.text) : null
}

/** The count of messages on the History row of the conversation
 *  `sections`: each section with visible content, and, in a compacted
 *  conversation, each message of the user before its newest compaction:
 *  the number of the last message of the notes, as each message of the
 *  user has a number for good, from 1 (`notesUserMessages`; for the notes
 *  of an older Dez, the count of their parts and of the messages that they
 *  left out). The replies before a compaction do not count: the notes keep
 *  no count of them. */
export function messageCount(sections: SectionData[]): number {
  const block = conversationBlock(sections)
  const notesCount = block === null ? 0 : notesUserMessages(block.notes).at(-1)?.number ?? 0
  return sections.filter(sectionHasVisibleContent).length + notesCount
}

// The first message of the user that the notes of `block` keep, with a
// label in place of each image, clip, font, and app, as a user section
// gives it (`nodePlainText`), and `[…]` in place of each mark of Dez; null
// when the notes keep none.
function firstNotesMessage(block: CompactionBlock): string | null {
  const [first] = notesMessages(block.notes)
  return first === undefined ? null : withShortMarks(withAssetLabels(first.text, blockLinkedRule(block)))
}

/** The preview on the History row of the conversation `sections`, on one
 *  line, cut to 160 characters. A compacted conversation starts with the
 *  first message of the user that its notes keep, so that its row does not
 *  start with the notes of the model, which come next. */
export function conversationPreview(sections: SectionData[]): string {
  const block = conversationBlock(sections)
  const firstMessage = block === null ? null : firstNotesMessage(block)
  const texts = readableTexts(sections, nodePlainText)
  const text = (firstMessage === null ? texts : [firstMessage, ...texts]).join(' ')
  const normalized = text.split(/\s+/).filter(Boolean).join(' ')
  const maxPreviewChars = 160
  if ([...normalized].length > maxPreviewChars) {
    return `${[...normalized].slice(0, maxPreviewChars).join('')}…`.replace(CUT_ID_LABEL_AT_END, '…')
  }
  return normalized
}

export function conversationSummary(
  data: ConversationData,
  updatedAt = data.created_at,
): ConversationSummary {
  return {
    id: data.id,
    title: data.title,
    createdAt: data.created_at,
    updatedAt,
    model: data.activeModel ? cloneModelRef(data.activeModel) : null,
    messageCount: messageCount(data.sections),
    preview: conversationPreview(data.sections),
    compactions: data.compactions?.count ?? 0,
  }
}
