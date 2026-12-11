import { sectionTextParts } from '../chat/compaction'
import { conversationCostText, notesCellText, type NotesApp } from '../chat/compactionNotes'
import { sectionIsEmpty, stripLiveSentinels } from '../chat/content'
import type { ConversationCost } from '../chat/conversationCost'
import { IMAGE_ID_SOURCE } from '../chat/images'
import { withoutStoredFilePaths } from '../chat/storedFilePaths'
import type { ModelRef, Section } from '../chat/types'
import { APPS_VIRTUAL_ROOT } from '../tools/appsTool'
import { CONVERSATION_HISTORY_VIRTUAL_FOLDER } from '../tools/conversationWork'
import { jobsListText, type JobInfo } from '../tools/jobs'
import type { PictureBudget } from './pictureBudget'

// The compaction request: one request to the model of a reply that asks it
// for the notes that take the place of the conversation (chat/compaction.ts).
// It holds the messages of the next request of the reply, so it reads their
// prompt cache, and one more user message: the instruction. The answer has
// three parts: the requirements and decisions (text of the model), which
// earlier messages of the user the notes keep and which of their words
// leave (the blocks, compactionCuts.ts), and what to do with each asset.
// Dez quotes the kept messages itself, so the model never rewrites the
// words of the user: a block only names the first and the last words of a
// part. This module tells when a compaction is due, writes the
// instruction, and reads the answer. All pure; controller/compaction.ts
// sends the request.

/** Why a compaction is due: the context size, or the images and the
 *  pictures of the context by count, by bytes, or by tokens. */
export type CompactionReason = 'tokens' | 'images' | 'bytes' | 'pictureTokens'

// The share of a picture limit at which a compaction is due. Under 1, so
// that a model in a long reply can still see a picture until then.
const NEAR_PICTURE_LIMIT = 0.9

/** Why the next request of a conversation needs a compaction first; null
 *  when it needs none.
 *
 *  `contextTokens` is the context size of the tab, and `dueSize` the size
 *  at which it needs a compaction (`compactionDueSize`: the compaction
 *  threshold of the model, or more when the newest compaction could not
 *  get the conversation well under it). `spent` is what the images and
 *  the pictures of the next request cost (`contextImageCost`), and
 *  `limits` the picture limits of the model (`pictureLimits`).
 *
 *  A picture limit counts only when a compaction can make room in it, so
 *  only when `spent` is over both of these:
 *  - `leaves`, the most that a compaction leaves
 *    (`compactedPictureLimits`). Without it, a model that takes only a
 *    few images would compact at each request, as the share of a small
 *    limit rounds to the limit itself.
 *  - `kept`, what the images and the pictures cost right after the newest
 *    compaction of the reply (nothing before its first one). A compaction
 *    cannot take out the images that the messages of the user name with
 *    an `@id` mention, so with no newer picture it would make no room. It
 *    also covers a model that takes no image, whose limit is 0. */
export function compactionReason({ contextTokens, dueSize, limits, leaves, spent, kept }: {
  contextTokens: number
  dueSize: number
  limits: PictureBudget
  leaves: PictureBudget
  spent: PictureBudget
  kept: PictureBudget
}): CompactionReason | null {
  if (contextTokens >= dueSize) return 'tokens'
  const isNear = (part: keyof PictureBudget) => spent[part] > Math.max(kept[part], leaves[part]) && spent[part] >= NEAR_PICTURE_LIMIT * limits[part]
  if (isNear('pictures')) return 'images'
  if (isNear('bytes')) return 'bytes'
  if (isNear('tokens')) return 'pictureTokens'
  return null
}

// The index of the section with the id `replySectionId`, or the count of
// the sections when there is none.
function replyIndex(sections: readonly Section[], replySectionId: string): number {
  const index = sections.findIndex((section) => section.id === replySectionId)
  return index < 0 ? sections.length : index
}

/** Whether the conversation `sections` holds a reply with text before the
 *  section of the reply that runs (`replySectionId`). Only the text of a
 *  reply counts (`sectionTextParts`): the compaction block is none, and a
 *  compaction takes the place of every reply before it. So at the first
 *  request of a reply, this tells whether a chat request went since the
 *  newest compaction (`runChatRounds`, controller/stream.ts): a first
 *  message, and a message right after a compaction, bring none. */
export function repliedSinceCompaction(sections: readonly Section[], replySectionId: string): boolean {
  return sections
    .slice(0, replyIndex(sections, replySectionId))
    .some((section, index) => section.role === 'agent' && sectionTextParts(section, index).text.trim() !== '')
}

/** The model of the newest reply with text before the section of the
 *  reply that runs (`replySectionId`); null when no such reply tells its
 *  model. It read the whole conversation in its last request, so it can
 *  write the notes of a conversation that is too large for the model of
 *  the reply that runs. */
export function newestReplyModel(sections: readonly Section[], replySectionId: string): ModelRef | null {
  const newest = sections
    .slice(0, replyIndex(sections, replySectionId))
    .findLast((section) => section.role === 'agent' && section.model !== undefined && !sectionIsEmpty(section))
  return newest?.model ?? null
}

/** What a compaction does with an image, a clip, or a font: `show` keeps
 *  it as a picture for the model (a font has none, so it stays as its
 *  line), `keep` as one line of the notes, and `drop` takes it out of the
 *  conversation. */
export type AssetDecision = 'show' | 'keep' | 'drop'

/** One asset line of an answer. */
export interface AnswerAsset {
  id: string
  decision: AssetDecision
  /** What the model wrote about the asset; blank for none. */
  sentence: string
}

/** What a compaction does with an earlier message of the user: `keep`
 *  quotes it in the notes word for word, and `drop` takes it out of the
 *  conversation. */
export type MessageDecision = 'keep' | 'drop'

/** One message line of an answer: `u2: keep`. */
export interface AnswerMessage {
  /** The number of the message of the user (`u2`, or `m2` as older
   *  instructions named a message). */
  number: number
  decision: MessageDecision
}

/** One block of an answer: words of an earlier message of the user that
 *  leave the notes (compactionCuts.ts). */
export interface AnswerBlock {
  /** `replace`: a newer message gave new words for them (`u7 replaces a
   *  part of u1`, `u9 replaces u7`); `cut`: the work no longer needs them
   *  (`cut a part of u1`). */
  kind: 'replace' | 'cut'
  /** The number of the message that gave the new words, or `final` for
   *  the newest message (`newest`, `final`); null for a cut. */
  source: number | 'final' | null
  /** The number of the message whose words leave, or `final`. */
  target: number | 'final'
  /** The header names a part (`a part of`), or the block is a cut. */
  part: boolean
  /** The first and the last words of the part as the model wrote them,
   *  trimmed; null for no line. A `replace` block with no `from` and no
   *  part in its header replaces the whole target. */
  from: string | null
  to: string | null
}

/** The answer of a model to a compaction request. */
export interface CompactionAnswer {
  /** The text of the model: what the kept messages of the user do not
   *  tell. */
  requirements: string
  /** In the order of the lines; of two lines with one number, only the
   *  first. */
  messages: AnswerMessage[]
  /** In the order of the answer. */
  blocks: AnswerBlock[]
  /** In the order of the lines; of two lines with one id, only the first. */
  assets: AnswerAsset[]
}

/** The most characters of the sentence of an asset. */
export const MAX_ASSET_SENTENCE_LENGTH = 300

/** What the instruction of a compaction request holds. */
export interface CompactionInstruction {
  /** The number and the start of each earlier message of the user,
   *  oldest first, as text for people (`earlierMessageStarts`,
   *  compactionAssets.ts): the list of the user messages part. */
  messages: readonly { number: number, start: string }[]
  /** The number of the final message of the user; null for none. */
  finalMessage: number | null
  /** The table of the assets of the conversation (`assetTableText`,
   *  compactionAssets.ts). */
  assetTable: string
  /** The apps of the conversation, as the notes keep them
   *  (`compactionApp`, compactionApps.ts). */
  apps: readonly NotesApp[]
  /** The jobs of the reply that runs (`CompactionInput.jobs`). A reply
   *  that sent no request yet has only the jobs that it took over from
   *  a reply that the user cut. */
  jobs: readonly JobInfo[]
  /** The cost of the conversation before this request. */
  cost: ConversationCost | undefined
  /** The request offers the Dez tools. */
  tools: boolean
}

// The text under the User messages heading of the instruction after its
// first paragraph: the form of a message line, the list of the earlier
// messages, each with its number and its start in quotes, and the blocks
// (`blocksText`). The quote mark keeps a start such as "keep going" from
// reading as a message line when a model copies the list into its answer.
// With no earlier message, no line and no block can name one.
function messagesPart(messages: CompactionInstruction['messages'], finalMessage: number | null, tools: boolean): string {
  const newest = finalMessage === null ? [] : [`The newest message of the user is u${finalMessage}: Dez always keeps it, so it needs no line.`]
  if (messages.length === 0) return ['No message of the user came before the newest one, so your answer needs no line and no block under the User messages heading.', ...newest].join(' ')
  return `One line for each message of the list below, in this form:
u1: keep|drop

${['The messages of the user before the newest one, oldest first, each as its start (the whole messages are above):', ...messages.map(({ number, start }) => `u${number}: "${start}"`), ...newest].join('\n')}

${blocksText(tools)}`
}

// The part of the instruction on the blocks. The cut form is only for a
// request with the Dez tools: with no tools, a later reply cannot read
// the saved text, so cut words would be lost to it.
function blocksText(tools: boolean): string {
  const forms = ['u7 replaces a part of u1:', 'from: <the first words of the old part>', 'to: <the last words of the old part>', '', 'newest replaces u4']
  if (tools) forms.push('', 'cut a part of u2:', 'from: <the first words>', 'to: <the last words>')
  const rules = [
    '- "u7 replaces a part of u1": the words of u1 from the "from" words to the "to" words, both in, leave u1, and a mark of Dez that names u7 takes their place. With no "to" line, the part is the "from" words alone. You can write two or more "from" lines under one header: each "to" line belongs to the "from" line before it.',
    '- "newest replaces u4": the newest message replaces all that still counts of u4, and u4 leaves the notes. Name the newest message "newest" in a block.',
    ...(tools ? ['- "cut a part of u2": words of a kept message that the work no longer needs leave it. They stay in the saved text, where you can read them later.'] : []),
    '- Copy the words of the message exactly, each value on one line: write a line break as a space. Give enough words that Dez finds them only once in the message. End a part before an image, a clip, a font, or an app, and take a mark of Dez ("[Dez: …]") whole or not at all.',
    '- The message with the new words must be newer than the one that it replaces, and must hold the new words itself: when the user only points back to older words, write no block, and tell it under Requirements and decisions. Write no block for an addition, and none when you are not sure. The newest message is never the target of a block.',
  ]
  return `When a newer message of the user gives new words for a part of an earlier one (new lyrics, a new script, a new list), so that the old words no longer count, write a block. Dez then takes the old words out of the earlier message${tools ? ', keeps them in the saved text,' : ''} and puts a mark in their place that names the newer message. The forms:

${forms.join('\n')}

${rules.join('\n')}

Dez keeps each message that gives the new words of a block, and each message that a mark names.`
}

// The list of the apps of the instruction, after two line breaks: one line
// for each app, as the notes hold it. Blank for a conversation with no
// app.
function appsList(apps: readonly NotesApp[]): string {
  if (apps.length === 0) return ''
  const head = 'The apps of the conversation (app | kind | description). Dez keeps this list in the notes by itself, and the files of each app stay as they are, so your answer needs no line for an app. '
    + 'Tell under Requirements and decisions what the work at hand still does with an app.'
  const lines = apps.map(({ name, kind, description }) => `${APPS_VIRTUAL_ROOT}/${name} | ${kind} | ${notesCellText(description, true)}`)
  return `\n\n${[head, ...lines].join('\n')}`
}

// The paragraph of the instruction on the conversation history
// (streams/compactionHistory.ts), for a request that offers the Dez tools:
// with them, a later reply can search the history, so the notes can point
// there in place of every detail. Dez saves the history after the answer,
// and names its files in the notes by itself (`historyText`,
// chat/compactionNotes.ts).
const HISTORY_NOTE = `Dez also saves the messages above, word for word, in a file of ${CONVERSATION_HISTORY_VIRTUAL_FOLDER}/ (the saved text): `
  + 'each message of the user under its number, and each of your replies with its tool calls and their results as text, but not your thinking. '
  + 'Dez names that file in your notes by itself, and later you can search it with apps grep and read it with apps read. '
  + 'So your notes need not hold every detail of long work: keep in them what the work at hand needs, '
  + 'and for the other details (how a part was made, the values and the commands that worked, the tries that failed) tell what to search for there.'

/** The instruction of a compaction request: the text of its last user
 *  message. The answer has the layout that `readCompactionAnswer` reads.
 *  It holds no path of a stored file. */
export function compactionInstruction({ messages, finalMessage, assetTable, apps, jobs, cost, tools }: CompactionInstruction): string {
  const text = `[Request from Dez, not a message of the user]

The conversation is near the limit of what one request can hold. So Dez now takes every message above out of the conversation and puts your answer to this request in their place, as notes. The work goes on right after that, from the notes alone: the next request holds only your notes, the earlier messages of the user that you keep, which Dez quotes in them word for word (but for the words that your blocks take out), the newest message of the user, and your last reply before it, with no tool call. So your notes need not repeat these texts. The tool calls and their results are gone then, and so is your thinking. Dez gives each message of the user a number for good (u1, u2, …), and the notes name each message by its number.${tools ? `\n\n${HISTORY_NOTE}` : ''}

Write only the notes, as plain text, with these three headings and nothing before or after them.${tools ? ' Call no tool in this answer: Dez does not run it.' : ''}

## Requirements and decisions
What the work needs to know that the kept messages of the user do not tell word for word. Tell the task as it stands now, so that the notes make sense with no message that you drop:
- every decision that was made, with its reason, and what failed and why, so that it is not tried again;
- each requirement, preference, correction, and rejection of the user that is in a message that you drop;
- what the user rejected or replaced, and what to use in its place: name a rejected or replaced asset by what it is, not by its @id (see Assets); for words of a kept message that a newer message replaced, use a block (see User messages);
- the exact values that later work needs: names, numbers, settings, and the important parts of prompts and commands.
End this part with one or two sentences that tell where the work on the newest message of the user stands: what is done, what is not, and the job ids of the jobs that it waits for.

## User messages
Keep each message of the user whose words the work on the newest message still needs: an instruction, a requirement, a correction, or a choice that still counts, also when it is old, and also the first message. Drop a message that the work no longer needs, such as "ok", or a request whose work is done and changes nothing later, and put what still counts of it under Requirements and decisions. Dez quotes each kept message in the notes word for word, with its images, clips, and fonts. A dropped message leaves the conversation, but its images, clips, and fonts stay as assets. ${tools ? 'A dropped message stays in the saved text, where you can read it later.' : 'You cannot read a dropped message, or the words that a block takes out, again.'} Dez keeps a message that your lines do not name.

${messagesPart(messages, finalMessage, tools)}

## Assets
Keep only what the work at hand needs. Dez keeps every asset of the user by itself. Of the assets that a model or a tool made, keep only an asset that you still need to finish the request that you work on now (an input of something that you still have to make or finish, and a result of this reply that the user must get), and an asset that your notes name. Drop every other made asset: the inputs of work that is finished, the versions that a newer one replaced, the versions that the user rejected, and the assets of earlier replies that the work at hand does not use.

One line for each asset of the table below, in this form:
@id: show|keep|drop - one sentence

- show: you must see the asset itself to go on. Dez puts it into the notes as a picture (an image as it is, a video clip as a frame sheet, an audio clip as its wave). Pictures are costly, and Dez shows only as many as fit, in the order of your lines: put the most important one first. A font has no picture, so \`show\` keeps it as \`keep\` does.
- keep: the work at hand needs the asset, but you do not need to see it now. Dez keeps one line about it in the notes, and its id still names it${tools ? ', so a call can use it, and `asset_view` shows it to you again' : ''}.
- drop: the work at hand does not need the asset. Dez takes it out of the conversation, and its id names nothing any more.

The sentence tells what the asset is, how it was made (the model or the tool, and the important parts of the prompt or the command), and what a later step needs it for. You read this sentence again at the next compaction, when the calls that made the asset are gone. At most ${MAX_ASSET_SENTENCE_LENGTH} characters.

Dez drops an asset of an earlier reply that your lines do not name, and keeps an asset of this reply that they do not name. Dez never drops an asset from the user, an asset that an open job uses, an asset that a file of an app of the conversation names with @id, or an asset that your notes or a kept message of the user name with @id: for those, \`drop\` reads as \`keep\`. So name a rejected or dropped asset in your notes by what it was, not by its @id. When Dez keeps an asset that the user rejected (a kept message of the user names it, or an open job or a file of an app uses it), its sentence tells that the user rejected it, and what the user wants in its place.

${assetTable}${appsList(apps)}

The jobs of this reply:
${jobsListText(jobs)}

${conversationCostText(cost, 'so far')}`
  return withoutStoredFilePaths(text)
}

type AnswerPart = 'requirements' | 'messages' | 'assets'

// The names that a model gives the three headings, in lower case. The
// headings of the parts of older notes (`summary`, `next steps`) are text
// of the requirements part: a model can copy them from the notes of an
// earlier compaction, and their text must not be lost.
const HEADING_PARTS: ReadonlyMap<string, AnswerPart> = new Map([
  ['requirements and decisions', 'requirements'],
  ['requirements & decisions', 'requirements'],
  ['requirements', 'requirements'],
  ['decisions', 'requirements'],
  ['summary', 'requirements'],
  ['next steps', 'requirements'],
  ['next step', 'requirements'],
  ['middle messages', 'messages'],
  ['relevant middle messages', 'messages'],
  ['user messages', 'messages'],
  ['messages', 'messages'],
  ['assets', 'assets'],
  ['asset', 'assets'],
  ['asset decisions', 'assets'],
  // The assets heading of the earlier notes (compactionNotes.ts), which a
  // second compaction request holds.
  ['assets of the conversation', 'assets'],
])

// A whole line in bold, with a number before it or a colon after it.
const BOLD_LINE = /^(?:\d+[.)]\s*)?(\*\*|__).+\1:?$/

// The part that the heading on `line` starts; null for a line that is no
// heading of the three. A heading has one of the forms that models write:
// `## Name`, `**Name**`, `Name:`, with a number before the name or a colon
// after it. A line that is only a name is no heading: it can be a line of
// the notes.
function headingPart(line: string): AnswerPart | null {
  const text = line.trim()
  if (!text.startsWith('#') && !text.endsWith(':') && !BOLD_LINE.test(text)) return null
  const name = text
    .replace(/^#+|#+$/g, '')
    .replace(/[*_`]/g, '')
    .replace(/^\s*\d+[.)]\s*/, '')
    .replace(/\s*:\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  return HEADING_PARTS.get(name) ?? null
}

// An asset line in the forms that models write: a list mark or a table bar
// before it, marks of code or bold around the id and the decision, and any
// of `:`, `|`, `=`, `-`, `>`, or a space between the three. The groups: the
// id, the decision, the sentence. With the `i` flag for the decision, so
// the reader checks the letter case of the id itself.
const ASSET_LINE = new RegExp(
  String.raw`^\s*(?:[-*+•]\s+|\d+[.)]\s+)?\|?\s*[\`*_]*@(${IMAGE_ID_SOURCE})[\`*_]*[\s:|=>–—-]+[\`*_]*(show|keep|drop)\b[\`*_]*[\s:|=>–—-]*(.*)$`,
  'i',
)

// A message line in the forms of an asset line, with the number of a
// message of the user (`u2`, or `m2` as older instructions named a
// message) in place of the id. Text after the decision (a reason) is left
// out. The groups: the number, the decision.
const MESSAGE_LINE = new RegExp(String.raw`^\s*(?:[-*+•]\s+|\d+[.)]\s+)?\|?\s*[\`*_]*[mu](\d+)[\`*_]*[\s:|=>–—-]+[\`*_]*(keep|drop)\b`, 'i')

// The name of a message in the header of a block: its number (`u2`, `m2`),
// or the newest message.
const BLOCK_NAME = String.raw`[um]\d+|(?:newest|final)(?: message)?`
const REPLACE_HEADER = new RegExp(String.raw`^(${BLOCK_NAME}) replaces ((?:a )?part of )?(${BLOCK_NAME})$`)
const CUT_HEADER = new RegExp(String.raw`^cut (?:a )?part of (${BLOCK_NAME})$`)

// The number of the message that a name of `BLOCK_NAME` names, or `final`.
function blockName(name: string): number | 'final' {
  return /^[um]\d+$/.test(name) ? Number(name.slice(1)) : 'final'
}

// The block that the header on `line` starts, with no `from` and no `to`;
// null for a line that is no header. The header is read with no list
// mark, heading mark, or mark of bold or code, with no colon at its end,
// and in lower case.
function blockHeader(line: string): AnswerBlock | null {
  const text = line
    .replace(/^\s*(?:[-*+•]\s+|\d+[.)]\s+|#+\s*)?/, '')
    .replace(/[*_`]/g, '')
    .trim()
    .replace(/\s*:$/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
  const replace = REPLACE_HEADER.exec(text)
  if (replace) return { kind: 'replace', source: blockName(replace[1]), target: blockName(replace[3]), part: replace[2] !== undefined, from: null, to: null }
  const cut = CUT_HEADER.exec(text)
  return cut ? { kind: 'cut', source: null, target: blockName(cut[1]), part: true, from: null, to: null } : null
}

// A `from` or `to` line of a block, with a list mark before it, and marks
// of bold or code around the key. The groups: the marks before the key,
// the key, the marks after it, the value.
const KEY_LINE = /^\s*(?:[-*+•]\s+|\d+[.)]\s+)?([*_`]*)(from|to)([*_`]*)\s*:(.*)$/i

// The key and the value of the `from` or `to` line `line`; null for any
// other line. In `**from:** words`, the marks after the colon close the
// ones before the key, so they leave the value.
function blockKey(line: string): { key: 'from' | 'to', value: string } | null {
  const match = KEY_LINE.exec(line)
  if (!match) return null
  let value = match[4].trim()
  if (match[1] !== '' && match[3] === '' && value.startsWith(match[1])) value = value.slice(match[1].length).trim()
  return { key: match[2].toLowerCase() as 'from' | 'to', value }
}

// `text` with no code fence around the whole of it.
function withoutFence(text: string): string {
  const lines = text.trim().split('\n')
  if (lines.length < 2 || !lines[0].startsWith('```') || !lines[lines.length - 1].startsWith('```')) return text
  return lines.slice(1, -1).join('\n')
}

/** The answer of a model to a compaction request, read with the small
 *  faults that models make.
 *
 *  - A heading counts in each form of `headingPart`, in any letter case.
 *    The text before the first heading, and the text of an answer with no
 *    heading, is a part of the requirements. A heading that comes two
 *    times goes on with its part.
 *  - A message line, a block header, and a `from` or `to` line count only
 *    under the messages heading, and any other line there is left out: a
 *    model can quote a message of the user there, which Dez quotes itself.
 *  - A `from` or `to` line belongs to the block header before it
 *    (`blockHeader`), up to the next header, message line, or heading. A
 *    second `from` line starts a second block with the same header; a `to`
 *    line goes to the last block of its header, when that block has no
 *    `to`. Any other `from` or `to` line, and one with no value, is left
 *    out.
 *  - An asset line counts only under the assets heading. A line of other
 *    text right after an asset line goes on with the sentence of that
 *    line, up to the next blank line.
 *  - A line can end with CRLF.
 *  - The answer holds no sentinel of the editor (`stripLiveSentinels`): its
 *    parts go into the notes, which the store and the doc hold. */
export function readCompactionAnswer(text: string): CompactionAnswer {
  const requirements: string[] = []
  const messages = new Map<number, AnswerMessage>()
  const blocks: AnswerBlock[] = []
  const assets = new Map<string, AnswerAsset>()
  let part: AnswerPart = 'requirements'
  // The asset whose sentence the next line can go on with.
  let open: AnswerAsset | null = null
  // The last block of the block header that the next `from` or `to` line
  // belongs to: the block that the header started, or the block of its
  // newest `from` line. Null with no header.
  let lastBlock: AnswerBlock | null = null
  for (const line of withoutFence(stripLiveSentinels(text).replace(/\r\n?/g, '\n')).split('\n')) {
    const heading = headingPart(line)
    if (heading !== null) {
      part = heading
      open = null
      lastBlock = null
      continue
    }
    if (part === 'requirements') {
      requirements.push(line)
      continue
    }
    if (part === 'messages') {
      const match = MESSAGE_LINE.exec(line)
      if (match) {
        const number = Number(match[1])
        if (!messages.has(number)) messages.set(number, { number, decision: match[2].toLowerCase() as MessageDecision })
        lastBlock = null
        continue
      }
      const started = blockHeader(line)
      if (started !== null) {
        blocks.push(started)
        lastBlock = started
        continue
      }
      const key = blockKey(line)
      if (key === null || key.value === '' || lastBlock === null) continue
      if (key.key === 'to') {
        // Only the last block takes a `to`. A `to` line never goes back
        // over a later `from` line to an earlier block: that block would
        // then also take the words between the two parts, which the model
        // kept.
        if (lastBlock.to === null) lastBlock.to = key.value
        continue
      }
      if (lastBlock.from !== null) {
        lastBlock = { ...lastBlock, from: null, to: null }
        blocks.push(lastBlock)
      }
      lastBlock.from = key.value
      continue
    }
    const match = ASSET_LINE.exec(line)
    if (match && match[1] === match[1].toLowerCase()) {
      const asset: AnswerAsset = { id: match[1], decision: match[2].toLowerCase() as AssetDecision, sentence: sentenceText(match[3]) }
      // A second line of an id still takes the lines that go on with it,
      // so that they do not join the asset before.
      open = asset
      if (!assets.has(asset.id)) assets.set(asset.id, asset)
    } else if (line.trim() === '') {
      open = null
    } else if (open) {
      open.sentence = `${open.sentence} ${sentenceText(line)}`.trim()
    }
  }
  return {
    requirements: requirements.join('\n').trim(),
    messages: [...messages.values()],
    blocks,
    assets: [...assets.values()],
  }
}

// The sentence of an asset line, with no bar of a table row at its end.
function sentenceText(text: string): string {
  return text.replace(/\s*\|\s*$/, '').trim()
}

/** Whether `answer` holds notes: requirements text, a message line, a
 *  block, or an asset line. Dez quotes the kept messages of the user
 *  itself, so the text of the model is not the only record of the work.
 *  An answer with nothing that Dez can read (an empty one, or one cut off
 *  at once) must not take the place of a conversation. */
export function answerHasNotes(answer: CompactionAnswer): boolean {
  return answer.requirements !== '' || answer.messages.length > 0 || answer.blocks.length > 0 || answer.assets.length > 0
}
