import { COMPACTION_USER_MESSAGE_LABEL, compactionMessageEnd, sectionCompactionBlock } from '../chat/compaction'
import { sectionIsEmpty } from '../chat/content'
import { tempMediaFile } from '../chat/mediaFiles'
import type { Section } from '../chat/types'
import { storedFilePath } from '../chat/unusedFiles'
import { APPS_MAX_FILE_BYTES, READ_MAX_CHARACTERS } from '../tools/appsTool'
import { COMPACTION_HISTORY_VIRTUAL_FOLDER } from '../tools/conversationWork'
import { countText } from '../../utils/countText'
import { fileNameOf } from '../../utils/fileName'
import { seriesText } from '../../utils/seriesText'
import { foundAssetFrom, foundAssetSource, type FoundAsset } from './mediaRequest'
import { sectionsToStreamMessages } from './messages'

// The compaction history of a conversation (`COMPACTION_HISTORY_FOLDER`,
// tools/conversationWork.ts). At each compaction, Dez saves the text that
// the notes take the place of into the work folder of the conversation.
// Notes cannot hold every detail of long work (how a scene was made, the
// values that worked, the tries that failed), so a model finds them later
// in these files with the `apps` tool (`grep`, `read`).
//
// A file holds the messages as a request with no tools and no image parts
// sends them (`sectionsToStreamMessages`, messages.ts): no thinking, each
// tool call with its result as text, and no path of a stored or a linked
// file (`withoutStoredFilePaths`). A compacted conversation starts with
// the notes of the compaction before (the compaction message), so the
// files make one chain. Each message is under a heading with its place and
// its role (`## 3. Assistant`), so a search finds where it starts. A
// message of the user also has its number for good (`## 2. User message
// 5`): the notes, and their marks, name a message by it. A message of the
// user that the compaction message holds (`compactionMessageEnd`,
// chat/compaction.ts) is no message of its own in a request, so it has no
// heading: a line of Dez at the start of the compaction message names it
// (`joinedMessagesLine`).
//
// The `apps` tool reads and searches a file of at most
// `APPS_MAX_FILE_BYTES`, and one `read` call shows at most
// `READ_MAX_CHARACTERS` of a line. So a longer line is broken into shorter
// lines (`lineParts`), and a longer text goes into parts, each one with
// the header (`partLines`).
//
// After the messages, a part lists the stored file of each image, clip,
// and font of the text, by its file name (`historyAssetFiles`): the text
// holds no path, and after a compaction drops an asset, no text of the
// conversation names its file. The two cleanups of Settings read the list,
// and keep such a file while the user counts the history as references
// (chat/unusedFiles.ts). A name holds nothing of the user, as Dez names
// each stored file and temp copy with `crypto.randomUUID()`. A linked file
// is never in the list: no cleanup deletes one.
//
// All pure: controller/compactionHistory.ts lists the folder and writes
// the files.

/** One file of the history of a compaction: its name in the history
 *  folder, and its text. */
export interface HistoryFile {
  name: string
  text: string
}

/** The stored file of an asset of the text of a history: the id of the
 *  asset, and the name of its file, with no path. */
export interface HistoryAssetFile {
  id: string
  file: string
}

/** The two limits of a history file (see the top comment). */
export interface HistoryLimits {
  /** The most bytes of a file, as UTF-8. */
  fileBytes: number
  /** The most UTF-16 units of a line. */
  lineCharacters: number
}

/** The most bytes of one history file, as UTF-8: the most that the `apps`
 *  tool reads. A longer text goes into parts (see the top comment). */
export const HISTORY_FILE_MAX_BYTES = APPS_MAX_FILE_BYTES

// A row of a `read` result is the number of its line, ": ", and the line
// (`readText`, tools/appsTool.ts). A file of `HISTORY_FILE_MAX_BYTES` has a
// line number of at most 7 digits, so each line of a history file shows
// whole in one call.
const LINE_NUMBER_ROOM = 10

const HISTORY_LIMITS: HistoryLimits = { fileBytes: HISTORY_FILE_MAX_BYTES, lineCharacters: READ_MAX_CHARACTERS - LINE_NUMBER_ROOM }

// The name of a history file is `compaction-<number>.md`, and of a part of
// one `compaction-<number>-part-<part>.md`. The number has at least 3
// digits, so that the names sort in the order of the compactions up to
// 999.
const NUMBER_DIGITS = 3
const HISTORY_FILE_NAME = /^compaction-(\d+)(?:-part-\d+)?\.md$/

/** Whether `name` has the form of the name of a history file or of a part
 *  of one (`historyFileName`). */
export function isHistoryFileName(name: string): boolean {
  return HISTORY_FILE_NAME.test(name)
}

/** The name of history file `number`, or of its part `part` (from 1). */
export function historyFileName(number: number, part?: number): string {
  const stem = `compaction-${String(number).padStart(NUMBER_DIGITS, '0')}`
  return part === undefined ? `${stem}.md` : `${stem}-part-${part}.md`
}

/** The number of the next history file of a folder whose files have the
 *  names `names`: one more than the highest number of a history file
 *  there, or 1 for none. The count of the compaction tag is no source: a
 *  user who deletes the block starts that count again, and a name would be
 *  taken. A gap that a deleted file left stays. */
export function nextHistoryNumber(names: Iterable<string>): number {
  let highest = 0
  for (const name of names) {
    const number = Number(HISTORY_FILE_NAME.exec(name)?.[1] ?? 0)
    // The user or code can name a file with any count of digits.
    if (Number.isSafeInteger(number)) highest = Math.max(highest, number)
  }
  return highest + 1
}

/** The stored files of the assets `found` of the text of a history, in
 *  the order of the text: for each asset whose source is a stored file
 *  (`storedFilePath`, in the app folder `appDir`) or a temp copy of a clip
 *  (`tempMediaFile`, in the cache folder `cacheDir`), the name of that
 *  file. A linked file, a clip of a URL, and an asset with no source give
 *  nothing. */
export function historyAssetFiles(found: Iterable<FoundAsset>, appDir: string, cacheDir: string): HistoryAssetFile[] {
  const ordered = [...found].sort((a, b) => a.section - b.section || foundAssetFrom(a) - foundAssetFrom(b))
  return ordered.flatMap((asset) => {
    const source = foundAssetSource(asset)
    const path = source === null ? null : storedFilePath(source, appDir) ?? tempMediaFile(source, cacheDir)
    return path === null ? [] : [{ id: asset.id, file: fileNameOf(path) }]
  })
}

// The role in the heading of a message. The first message of a
// conversation that was compacted before is the notes of that compaction.
const ROLE_HEADINGS = { user: 'User', agent: 'Assistant' } as const
const NOTES_HEADING = 'Notes of the compaction before'
// The heading of the list of the stored files (see the top comment). The
// pattern of the header finds no such heading.
const ASSET_FILES_HEADING = 'Stored files of the assets'
// The end of the heading of a message again at the start of the next part.
const CONTINUED = ' (continued)'

// The `apps` tool reads and searches no file with a zero byte
// (`textOfBytes`, tools/lineEdits.ts), and a message can hold U+0000 (for
// example the output of a js_eval call in a tool result). So it goes into
// the file as U+FFFD, before `messageLines` measures the text.
const ZERO_CHARACTER = '\u0000'

/** The files of history `number` (`nextHistoryNumber`): the text of
 *  `sections`, the sections that a compaction replaces, as a request with
 *  no tools and no image parts sends them (see the top comment), and the
 *  list of `assetFiles`, the stored files of its assets
 *  (`historyAssetFiles`). `numbers` gives the number of the message of
 *  each user section, by its index (`CompactionScope.sectionNumbers`,
 *  compactionAssets.ts). One file when the text is within
 *  `limits.fileBytes`, else parts of at most that size. */
export function compactionHistoryFiles(sections: readonly Section[], number: number, numbers: ReadonlyMap<number, number>, assetFiles: readonly HistoryAssetFile[], limits: HistoryLimits = HISTORY_LIMITS): HistoryFile[] {
  // The header of a part names the count of parts, which only the split
  // gives. Its room is that of the largest count, so that each part stays
  // within the limit.
  const most = Number.MAX_SAFE_INTEGER
  const budget = limits.fileBytes - linesSize(historyHeader(number, { index: most, count: most }, limits.lineCharacters))
  // The list goes into the parts as one more message, so that a long list
  // goes on in the next part under its heading again.
  const texts = historyMessages(sections, numbers)
  if (assetFiles.length > 0) texts.push({ heading: `## ${ASSET_FILES_HEADING}`, text: assetFiles.map(({ id, file }) => `@${id}: ${file}`).join('\n') })
  const messages = texts.map((message) => messageLines(message, limits.lineCharacters, budget))
  const header = historyHeader(number, null, limits.lineCharacters)
  if (linesSize(header) + messages.reduce((sum, message) => sum + message.bytes, 0) <= limits.fileBytes) {
    return [{ name: historyFileName(number), text: fileText(header, messages.flatMap((message) => ['', message.heading, '', ...message.lines])) }]
  }
  const parts = partLines(messages, budget)
  return parts.map((lines, index) => ({
    name: historyFileName(number, index + 1),
    text: fileText(historyHeader(number, { index: index + 1, count: parts.length }, limits.lineCharacters), lines),
  }))
}

interface HistoryMessage {
  heading: string
  text: string
}

// The messages of `sections` as a request with no tools and no image parts
// sends them, each under its heading, with the number of each message of
// the user from `numbers`: in its heading, or for a message that the
// compaction message holds, in the line of Dez at the start of that
// message (`joinedMessagesLine`). The model of a request changes only its
// thinking replays (`roundThinking`, messages.ts), which a file leaves
// out, so the request names no model.
function historyMessages(sections: readonly Section[], numbers: ReadonlyMap<number, number>): HistoryMessage[] {
  const { messages } = sectionsToStreamMessages(sections, { providerId: '', modelId: '' }, { sendImages: false, sendTools: false })
  // `sectionsToStreamMessages` puts the compaction message first.
  const notesFirst = sections.length > 0 && sectionCompactionBlock(sections[0]) !== null
  // The section of each message of the user after the compaction message,
  // in order: a user section that is not empty, and that the compaction
  // message does not hold.
  const compactionEnd = notesFirst ? compactionMessageEnd(sections) : 0
  const userSections = sections.flatMap((section, index) => (section.role === 'user' && index >= compactionEnd && !sectionIsEmpty(section) ? [index] : []))
  let users = 0
  // With no tools and no image parts, each message is one text of the
  // user or of the assistant.
  return messages.flatMap((message, index) => {
    if (message.role === 'tool') return []
    let role: string = ROLE_HEADINGS[message.role]
    if (index === 0 && notesFirst) role = NOTES_HEADING
    else if (message.role === 'user') {
      const user = numbers.get(userSections[users++])
      if (user !== undefined) role = userMessageName(user)
    }
    if (typeof message.content !== 'string') return []
    // Only the compaction message, which is the first message, holds
    // other messages of the user.
    const text = index === 0 ? joinedMessagesLine(numbers, compactionEnd) + message.content : message.content
    return [{ heading: `## ${index + 1}. ${role}`, text: text.replaceAll(ZERO_CHARACTER, '\uFFFD') }]
  })
}

// The name of the message of the user with the number `number`, as its
// heading has it. The notes tell a model to search the saved text for
// this name (`userMessagesIntro`, chat/compactionNotes.ts).
function userMessageName(number: number): string {
  return `${ROLE_HEADINGS.user} message ${number}`
}

// The line of Dez at the start of the compaction message, with the blank
// line after it. It names each message of the user that the compaction
// message holds: each user section before `compactionEnd` that has a
// number in `numbers`. The words of such a message come after the notes,
// after the label of the request (`COMPACTION_USER_MESSAGE_LABEL`), with
// no heading and no number. But the notes of the next compaction name the
// message by its number, so a search for the name of its heading must
// find it here. Blank with no such message.
function joinedMessagesLine(numbers: ReadonlyMap<number, number>, compactionEnd: number): string {
  const names: string[] = []
  for (let index = 0; index < compactionEnd; index++) {
    const number = numbers.get(index)
    if (number !== undefined) names.push(userMessageName(number))
  }
  if (names.length === 0) return ''
  const place = names.length === 1
    ? `has no heading of its own. It is in this message, after the notes: its words follow the line "${COMPACTION_USER_MESSAGE_LABEL}".`
    : `have no heading of their own. They are in this message, after the notes, in this order: the words of each one follow a line "${COMPACTION_USER_MESSAGE_LABEL}".`
  return `[Dez: ${seriesText(names, 'and')} ${place}]\n\n`
}

// The header of history `number`, as lines: what the file is, and how to
// read it. `part` is the place of the file in the parts of its text; null
// for a text in one file. The text is the same in every file but for the
// numbers.
function historyHeader(number: number, part: { index: number, count: number } | null, lineCharacters: number): string[] {
  const lines = [
    `# Conversation history ${number}`,
    '',
    'Dez saved this file when it compacted this conversation. It holds the text that the notes of the compaction took the place of, as the model read it: '
      + 'each message of the user, and each reply of the assistant with its tool calls and their results as text. It holds no thinking.',
    `Each message starts with a heading: "## <place>. User message <n>", "## <place>. Assistant", or "## 1. ${NOTES_HEADING}" for the notes of an earlier compaction. `
      + 'Here <place> is the place of the message in this text, and <n> is the number that the notes give that message of the user, for good. '
      + `The pattern "^## \\d+\\. (User message \\d+|User|Assistant|${NOTES_HEADING})" finds them.`,
    `The files of ${COMPACTION_HISTORY_VIRTUAL_FOLDER}/ with smaller numbers hold the text before the earlier compactions.`,
    'An @id, an image reference, or a tag in this text can name an image, a clip, or a font that the conversation no longer has, or an app that is gone now. '
      + 'A name in this folder keeps no asset in the conversation.',
    `When the text names an image, a clip, or a font whose file Dez stored, the part "## ${ASSET_FILES_HEADING}" at its end gives the name of that file after the @id. `
      + 'The names are for Dez: no tool opens a file by such a name.',
    `Dez broke each line of more than ${countText(lineCharacters)} characters into shorter lines.`,
  ]
  if (part !== null) {
    lines.push(`This text is in ${part.count} parts, ${historyFileName(number, 1)} to ${historyFileName(number, part.count)}, and this is part ${part.index}. `
      + `A message that goes on in the next part has its heading again there, with "${CONTINUED.trim()}".`)
  }
  return lines
}

// One message in a file: its heading, and the lines of its text after
// the breaks, with the size of each. `bytes` is the size of the message
// in a file: a blank line, the heading, a blank line, and the lines.
interface MessageLines {
  heading: string
  lines: string[]
  sizes: number[]
  bytes: number
}

// The lines of `message`. A line is broken so that it fits a part with
// the heading of its message again (`partLines`): `budget` is the room of
// a part after its header.
function messageLines(message: HistoryMessage, lineCharacters: number, budget: number): MessageLines {
  const lineBytes = budget - lineSize(`${message.heading}${CONTINUED}`) - 3
  const lines = message.text.replace(/^\n+/, '').trimEnd().split('\n').flatMap((line) => lineParts(line, lineCharacters, lineBytes))
  const sizes = lines.map(lineSize)
  return { heading: message.heading, lines, sizes, bytes: 3 + utf8Size(message.heading) + sizes.reduce((sum, size) => sum + size, 0) }
}

// The lines of the parts of a text whose messages are `messages`, each
// part within `budget` bytes. A message starts a new part when it does
// not fit in the rest of the part. A message that does not fit in a whole
// part goes on in the next one, under its heading again.
function partLines(messages: readonly MessageLines[], budget: number): string[][] {
  const parts: string[][] = []
  let part: string[] = []
  let used = 0
  const add = (line: string, size = lineSize(line)) => {
    part.push(line)
    used += size
  }
  const nextPart = () => {
    parts.push(part)
    part = []
    used = 0
  }
  for (const message of messages) {
    if (used > 0 && used + message.bytes > budget) nextPart()
    for (const line of ['', message.heading, '']) add(line)
    message.lines.forEach((line, index) => {
      const size = message.sizes[index]
      if (used + size > budget) {
        nextPart()
        for (const start of ['', `${message.heading}${CONTINUED}`, '']) add(start)
      }
      add(line, size)
    })
  }
  parts.push(part)
  return parts
}

// The pieces that `line` is broken into: each of at most `maxCharacters`
// UTF-16 units and `maxBytes` bytes of UTF-8. A break goes after the last
// space of the second half of a piece, so that words stay whole, else at
// the limit; never inside a character.
function lineParts(line: string, maxCharacters: number, maxBytes: number): string[] {
  // A UTF-16 unit is at most 3 bytes of UTF-8.
  if (line.length <= maxCharacters && line.length * 3 <= maxBytes) return [line]
  const pieces: string[] = []
  let from = 0
  while (from < line.length) {
    let to = from
    let bytes = 0
    while (to < line.length) {
      const size = characterBytes(line, to)
      const units = size === 4 ? 2 : 1
      if (to + units - from > maxCharacters || bytes + size > maxBytes) break
      to += units
      bytes += size
    }
    if (to < line.length) {
      const space = line.lastIndexOf(' ', to - 1)
      if (space >= from + (to - from) / 2) to = space + 1
    }
    pieces.push(line.slice(from, to))
    from = to
  }
  return pieces
}

// The text of a file of the lines `header` and `lines`.
function fileText(header: readonly string[], lines: readonly string[]): string {
  return `${header.concat(lines).join('\n')}\n`
}

// The size of `lines` in a file, each with its line end.
function linesSize(lines: readonly string[]): number {
  return lines.reduce((sum, line) => sum + lineSize(line), 0)
}

function lineSize(line: string): number {
  return utf8Size(line) + 1
}

// The size of `text` in UTF-8, as a file holds it.
function utf8Size(text: string): number {
  let size = 0
  for (let index = 0; index < text.length;) {
    const bytes = characterBytes(text, index)
    size += bytes
    index += bytes === 4 ? 2 : 1
  }
  return size
}

// The UTF-8 size of the character that starts at `index` of `text`: 4
// bytes for a surrogate pair (two UTF-16 units), else 1 to 3. A lone half
// of a pair is written as U+FFFD: 3 bytes.
function characterBytes(text: string, index: number): number {
  const code = text.charCodeAt(index)
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  const next = text.charCodeAt(index + 1)
  return code >= 0xD800 && code < 0xDC00 && next >= 0xDC00 && next < 0xE000 ? 4 : 3
}
