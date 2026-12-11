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
// two parts: the summary (text of the model) and what to do with each asset.
// Dez keeps the newest message of the user and the reply right before it
// word for word by itself. This module tells when a compaction is due,
// writes the instruction, and reads the answer. All pure;
// controller/compaction.ts sends the request.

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
 *    cannot take out the images that the newest message of the user names
 *    with an `@id` mention, so with no newer picture it would make no
 *    room. It also covers a model that takes no image, whose limit is 0. */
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

/** The answer of a model to a compaction request. */
export interface CompactionAnswer {
  /** The summary text of the model. */
  summary: string
  /** In the order of the lines; of two lines with one id, only the first. */
  assets: AnswerAsset[]
}

/** The most characters of the sentence of an asset. */
export const MAX_ASSET_SENTENCE_LENGTH = 300

/** What the instruction of a compaction request holds. */
export interface CompactionInstruction {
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

// The list of the apps of the instruction, after two line breaks: one line
// for each app, as the notes hold it. Blank for a conversation with no
// app.
function appsList(apps: readonly NotesApp[]): string {
  if (apps.length === 0) return ''
  const head = 'The apps of the conversation (app | kind | description). Dez keeps this list in the notes by itself, and the files of each app stay as they are, so your answer needs no line for an app. '
    + 'Tell under Summary what the work at hand still does with an app.'
  const lines = apps.map(({ name, kind, description }) => `${APPS_VIRTUAL_ROOT}/${name} | ${kind} | ${notesCellText(description, true)}`)
  return `\n\n${[head, ...lines].join('\n')}`
}

// The paragraph of the instruction on the conversation history
// (streams/compactionHistory.ts), for a request that offers the Dez tools:
// with them, a later reply can search the history, so the summary only
// needs what matters for the unfinished task at hand plus short reminders
// and search keywords for older work. Dez saves the history after the
// answer and names its files in the notes by itself (`historyText`,
// chat/compactionNotes.ts).
const HISTORY_NOTE = `Dez also saves the turns since the compaction before this one, or since the start of the conversation, in ${CONVERSATION_HISTORY_VIRTUAL_FOLDER}/: `
  + 'each message of the user, and each of your replies with its tool calls and their results as text, without thinking or local file paths. '
  + 'Dez names those files in your notes by itself, and later you can search them with apps grep and read them with apps read. '
  + 'So your summary only needs what is relevant to the unfinished task at hand, plus short reminders and search keywords for earlier work.'

// For a request without Dez tools: a later reply cannot read `/work/`
// files, so needed rules, details, and verbatim quotes must stay inline.
const NO_TOOLS_NOTE = 'You have no tools in this conversation, so you cannot read /work/ files later. '
  + 'Carry every rule, detail, and verbatim quote that later work still needs directly in ## Summary.'

// The form of the verbatim quotes of the summary. A text of the user can
// hold a line such as `Assets:`, which `answerHeading` reads as a heading:
// the assets part would then lose the rest of the summary. A `> ` line is
// never a heading of `HEADINGS`.
const QUOTE_FORM = ' Start each line of quoted text with "> ".'

/** The instruction of a compaction request: the text of its last user
 *  message. The answer has the layout that `readCompactionAnswer` reads.
 *  It holds no path of a stored file. */
export function compactionInstruction({ assetTable, apps, jobs, cost, tools }: CompactionInstruction): string {
  const rulesItem = tools
    ? '- Relevant user rules and directives: all past user rules, preferences, corrections, and rejections that still apply. Keep short rules inline. If a long set of rules or a spec is saved in a /work/ file, name the file path and direct the next turn to read it (give headings, keywords, or line numbers if known).'
    : '- Relevant user rules and directives: all past user rules, preferences, corrections, and rejections that still apply.'
  const quotesItem = tools
    ? `- Verbatim quotes worth preserving: exact user text still needed for upcoming tasks (such as lyrics, scripts, or exact copy) if it is not already saved in a /work/ file. If it is saved in a /work/ file, reference the file instead. If a large text was not saved to a file yet and later work will still need it, keep it, or give the words to search for in ${CONVERSATION_HISTORY_VIRTUAL_FOLDER}/, and note to save it to /work/ once work resumes.${QUOTE_FORM}`
    : `- Verbatim quotes worth preserving: exact user text still needed for upcoming tasks (such as lyrics, scripts, or exact copy).${QUOTE_FORM}`
  const pointersItem = tools
    ? `\n- Pointers to earlier work: brief reminders and good search keywords for past decisions, techniques, commands, or failed tries available in ${CONVERSATION_HISTORY_VIRTUAL_FOLDER}/.`
    : ''
  const text = `[Request from Dez, not a message of the user]

The conversation is near the limit of what one request can hold. So Dez now replaces the earlier messages above with your notes. The work goes on right after that, from the notes alone: the next request holds only your notes, the newest message of the user, and your last reply right before it (with no tool calls), word for word. So your notes do not need to repeat that last message pair. The tool calls and their results are gone then, and so is your thinking.

${tools ? HISTORY_NOTE : NO_TOOLS_NOTE}

Write only the notes, as plain text, with these two headings and nothing before or after them.${tools ? ' Call no tool in this answer: Dez does not run it.' : ''}

## Summary
Write what the next turn needs to continue without the earlier messages:
- Goal: what we are working on.
${rulesItem}
${quotesItem}${pointersItem}
- Next steps: concrete steps toward the goal, exact values or settings needed next (names, numbers, prompts, commands), and the job ids of the open jobs that the work waits for.
- Rejected or replaced assets: refer to a rejected or replaced asset by what it was, never by its @id (see Assets).

## Assets
Keep only what the work at hand needs. Dez keeps every asset of the user by itself. Of the assets that a model or a tool made, keep only an asset that you still need to finish the request that you work on now (an input of something that you still have to make or finish, and a result of this reply that the user must get), and an asset that your notes name. Drop every other made asset: the inputs of work that is finished, the versions that a newer one replaced, the versions that the user rejected, and the assets of earlier replies that the work at hand does not use.

One line for each asset of the table below, in this form:
@id: show|keep|drop - one sentence

- show: you must see the asset itself to go on. Dez puts it into the notes as a picture (an image as it is, a video clip as a frame sheet, an audio clip as its wave). Pictures are costly, and Dez shows only as many as fit, in the order of your lines: put the most important one first. A font has no picture, so \`show\` keeps it as \`keep\` does.
- keep: the work at hand needs the asset, but you do not need to see it now. Dez keeps one line about it in the notes, and its id still names it${tools ? ', so a call can use it, and `asset_view` shows it to you again' : ''}.
- drop: the work at hand does not need the asset. Dez takes it out of the conversation, and its id names nothing any more.

The sentence tells what the asset is, how it was made (the model or the tool, and the important parts of the prompt or the command), and what a later step needs it for. You read this sentence again at the next compaction, when the calls that made the asset are gone. At most ${MAX_ASSET_SENTENCE_LENGTH} characters.

Dez drops an asset of an earlier reply that your lines do not name, and keeps an asset of this reply that they do not name. Dez never drops an asset from the user, an asset that an open job uses, an asset that a file of an app or of /work/ names with @id, or an asset that your notes or the newest message of the user (or the reply right before it) name with @id: for those, \`drop\` reads as \`keep\`. So name a rejected or dropped asset in your notes by what it was, not by its @id. When Dez keeps an asset that the user rejected (the newest message of the user names it, or an open job or a file of an app or of /work/ uses it), its sentence tells that the user rejected it, and what the user wants in its place.

${assetTable}${appsList(apps)}

The jobs of this reply:
${jobsListText(jobs)}

${conversationCostText(cost, 'so far')}`
  return withoutStoredFilePaths(text)
}

type AnswerPart = 'summary' | 'assets'

// What a heading line of an answer is: the heading of one of its two
// parts, or the label of an item of the summary.
type AnswerHeading = AnswerPart | 'summaryItem'

// The names of the heading lines of an answer, in lower case.
// - `summary`, `assets`: a name that a model gives one of the two headings.
//   The line starts its part, and is no text of the answer.
// - `summaryItem`: the label of an item of the summary (`Next steps` of the
//   instruction), or a heading of older notes that a model copies
//   (`Requirements and decisions`). The line starts the summary part, so a
//   model that writes it after the asset lines loses no text. It also stays
//   as text of the summary: without its label, the text after it would read
//   as a part of the item before it.
const HEADINGS: ReadonlyMap<string, AnswerHeading> = new Map([
  ['summary', 'summary'],
  ['notes', 'summary'],
  ['requirements and decisions', 'summaryItem'],
  ['requirements & decisions', 'summaryItem'],
  ['requirements', 'summaryItem'],
  ['decisions', 'summaryItem'],
  ['next steps', 'summaryItem'],
  ['next step', 'summaryItem'],
  ['assets', 'assets'],
  ['asset', 'assets'],
  ['asset decisions', 'assets'],
  // The assets heading of the earlier notes (compactionNotes.ts), which a
  // second compaction request holds.
  ['assets of the conversation', 'assets'],
])

// A whole line in bold, with a number before it or a colon after it.
const BOLD_LINE = /^(?:\d+[.)]\s*)?(\*\*|__).+\1:?$/

// What the heading on `line` is; null for a line that is no heading of
// `HEADINGS`. A heading has one of the forms that models write: `## Name`,
// `**Name**`, `Name:`, with a number before the name or a colon after it.
// A line that is only a name is no heading: it can be a line of the notes.
function answerHeading(line: string): AnswerHeading | null {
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
  return HEADINGS.get(name) ?? null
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

// `text` with no code fence around the whole of it.
function withoutFence(text: string): string {
  const lines = text.trim().split('\n')
  if (lines.length < 2 || !lines[0].startsWith('```') || !lines[lines.length - 1].startsWith('```')) return text
  return lines.slice(1, -1).join('\n')
}

/** The answer of a model to a compaction request, read with the small
 *  faults that models make.
 *
 *  - A heading counts in each form of `answerHeading`, in any letter case.
 *    The text before the first heading, and the text of an answer with no
 *    heading, is a part of the summary. A heading that comes two times
 *    goes on with its part.
 *  - The label of an item of the summary on a line of its own
 *    (`**Next steps:**`) starts the summary part as a heading does, and
 *    stays as a line of the summary.
 *  - An asset line counts only under the assets heading. A line of other
 *    text right after an asset line goes on with the sentence of that
 *    line, up to the next blank line.
 *  - A line can end with CRLF.
 *  - The answer holds no sentinel of the editor (`stripLiveSentinels`): its
 *    parts go into the notes, which the store and the doc hold. */
export function readCompactionAnswer(text: string): CompactionAnswer {
  const summary: string[] = []
  const assets = new Map<string, AnswerAsset>()
  let part: AnswerPart = 'summary'
  // The asset whose sentence the next line can go on with.
  let open: AnswerAsset | null = null
  for (const line of withoutFence(stripLiveSentinels(text).replace(/\r\n?/g, '\n')).split('\n')) {
    const heading = answerHeading(line)
    if (heading !== null) {
      open = null
      if (heading === 'summaryItem') {
        part = 'summary'
        summary.push(line)
      } else {
        part = heading
      }
      continue
    }
    if (part === 'summary') {
      summary.push(line)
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
    summary: summary.join('\n').trim(),
    assets: [...assets.values()],
  }
}

// The sentence of an asset line, with no bar of a table row at its end.
function sentenceText(text: string): string {
  return text.replace(/\s*\|\s*$/, '').trim()
}

/** Whether `answer` holds notes: summary text or an asset line. An answer
 *  with nothing that Dez can read (an empty one, or one cut off at once)
 *  must not take the place of a conversation. */
export function answerHasNotes(answer: CompactionAnswer): boolean {
  return answer.summary !== '' || answer.assets.length > 0
}
