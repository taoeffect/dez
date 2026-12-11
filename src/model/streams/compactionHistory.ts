import { compactionMessageEnd, isCarriedUserAssets, sectionCompactionBlock, sectionTextParts } from '../chat/compaction'
import { notesMessageParts, notesNameHistory } from '../chat/compactionNotes'
import { sectionIsEmpty, sectionPlainText } from '../chat/content'
import { tempMediaFile } from '../chat/mediaFiles'
import { withoutStoredFilePaths } from '../chat/storedFilePaths'
import type { Section } from '../chat/types'
import { storedFilePath } from '../chat/unusedFiles'
import { APPS_MAX_FILE_BYTES, READ_MAX_CHARACTERS } from '../tools/appsTool'
import { CONVERSATION_HISTORY_VIRTUAL_FOLDER, historyFileName } from '../tools/conversationWork'
import { countText } from '../../utils/countText'
import { fileNameOf } from '../../utils/fileName'
import { foundAssetFrom, foundAssetSource, type FoundAsset } from './mediaRequest'
import { agentSectionMessages, userTextForRequest } from './messages'

// The conversation history of a conversation (`CONVERSATION_HISTORY_FOLDER`,
// tools/conversationWork.ts). At each compaction, Dez saves the new turns
// since the previous compaction (or from the start of the conversation) into
// the work folder of the conversation. Notes cannot hold every detail of long
// work (how a scene was made, the values that worked, the tries that failed),
// so a model finds them later in these files with the `apps` tool (`grep`,
// `read`).
//
// A file holds the turns as a request with no tools and no image parts sends
// them (`agentSectionMessages`, `userTextForRequest`, messages.ts): no
// thinking, each tool call with its result as text, and no path of a stored
// or a linked file (`withoutStoredFilePaths`). Each message is under a
// heading with its place and its role (`## 1. User`, `## 2. Assistant`), so
// a search finds where it starts.
//
// When the conversation was compacted before, `sections[0]` starts with the
// block of that compaction. The text of a reply after the block is always
// kept. The block is left out when its notes name a history file
// (`notesNameHistory`, chat/compactionNotes.ts): that file holds the turns
// that the block replaced, the last message pair of its notes too, and
// lists the files of their assets. Notes that name no file (notes of Dez
// 0.61.0, which saved no history, or a save that failed) are all that is
// left of those turns, and the next compaction keeps only the newest
// message of the user. So the file then starts with the message parts of
// those notes (`notesMessageParts`): the messages that they keep word for
// word, the reply of the final message pair with no tool call. The header
// tells which messages these are, and the list of the stored files takes
// the assets of the block. The summary and the lines of Dez of the notes go
// into no file: the model reads them when it writes the new notes.
//
// The `apps` tool reads and searches a file of at most
// `APPS_MAX_FILE_BYTES`, and one `read` call shows at most
// `READ_MAX_CHARACTERS` of a line. So a longer line is broken into shorter
// lines (`lineParts`), and a longer text goes into parts, each one with
// the header (`partLines`).
//
// After the messages, a part lists the stored file of each image, clip, and
// font introduced in those turns, by its file name (`historyAssetFiles`):
// an earlier history file lists the assets of a block that is left out. The
// text holds no path, and after a compaction drops an asset, no text of the
// conversation names its file. The two cleanups of Settings read the list,
// and keep such a file while the user counts the history as references
// (chat/unusedFiles.ts). A name holds nothing of the user, as Dez names each
// stored file and temp copy with `crypto.randomUUID()`. A linked file is
// never in the list: no cleanup deletes one.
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

/** The stored files of the assets `found` from the turns of `sections` saved
 *  in a history file, in the order of the text: for each asset whose source
 *  is a stored file (`storedFilePath`, in the app folder `appDir`) or a temp
 *  copy of a clip (`tempMediaFile`, in the cache folder `cacheDir`), the name
 *  of that file. A linked file, a clip of a URL, and an asset with no source
 *  give nothing. The assets of the compaction block of `sections[0]` count
 *  only when no earlier history file lists them: when the notes of the block
 *  name no history file (see the top comment). */
export function historyAssetFiles(sections: readonly Section[], found: Iterable<FoundAsset>, appDir: string, cacheDir: string): HistoryAssetFile[] {
  const block = sections.length > 0 ? sectionCompactionBlock(sections[0]) : null
  // The end of the text of section 0 whose assets an earlier file lists.
  const listedEnd = block !== null && notesNameHistory(block.notes) ? block.textFrom : 0
  const ordered = [...found]
    .filter((asset) => !(asset.section === 0 && foundAssetFrom(asset) < listedEnd))
    .sort((a, b) => a.section - b.section || foundAssetFrom(a) - foundAssetFrom(b))
  return ordered.flatMap((asset) => {
    const source = foundAssetSource(asset)
    const path = source === null ? null : storedFilePath(source, appDir) ?? tempMediaFile(source, cacheDir)
    return path === null ? [] : [{ id: asset.id, file: fileNameOf(path) }]
  })
}

// The role in the heading of a message.
const ROLE_HEADINGS = { user: 'User', agent: 'Assistant' } as const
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

/** The files of history `number` (`nextHistoryNumber`,
 *  tools/conversationWork.ts): the new sanitized turns of `sections` since the
 *  previous compaction (see the top comment), and the list of `assetFiles`,
 *  the stored files of their assets (`historyAssetFiles`). One file when the
 *  text is within `limits.fileBytes`, else parts of at most that size. */
export function compactionHistoryFiles(sections: readonly Section[], number: number, assetFiles: readonly HistoryAssetFile[], limits: HistoryLimits = HISTORY_LIMITS): HistoryFile[] {
  const { messages: texts, fromNotes } = historyMessages(sections)
  // The header of a part names the count of parts, which only the split
  // gives. Its room is that of the largest count, so that each part stays
  // within the limit.
  const most = Number.MAX_SAFE_INTEGER
  const budget = limits.fileBytes - linesSize(historyHeader(number, { index: most, count: most }, limits.lineCharacters, fromNotes))
  // The list goes into the parts as one more message, so that a long list
  // goes on in the next part under its heading again.
  if (assetFiles.length > 0) texts.push({ heading: `## ${ASSET_FILES_HEADING}`, text: assetFiles.map(({ id, file }) => `@${id}: ${file}`).join('\n') })
  const messages = texts.map((message) => messageLines(message, limits.lineCharacters, budget))
  const header = historyHeader(number, null, limits.lineCharacters, fromNotes)
  if (linesSize(header) + messages.reduce((sum, message) => sum + message.bytes, 0) <= limits.fileBytes) {
    return [{ name: historyFileName(number), text: fileText(header, messages.flatMap((message) => ['', message.heading, '', ...message.lines])) }]
  }
  const parts = partLines(messages, budget)
  return parts.map((lines, index) => ({
    name: historyFileName(number, index + 1),
    text: fileText(historyHeader(number, { index: index + 1, count: parts.length }, limits.lineCharacters, fromNotes), lines),
  }))
}

interface HistoryMessage {
  heading: string
  text: string
}

const NO_MODEL = { providerId: '', modelId: '' } as const

// The new messages of `sections` since the previous compaction, as a request
// with no tools and no image parts sends them, each under its sequential
// heading (`## <place>. User` or `## <place>. Assistant`). When `sections[0]`
// starts with a compaction block, the reply text after it is kept
// (`sectionTextParts`), and any legacy carried-assets section before
// `compactionMessageEnd` is skipped. The block is skipped too, but for the
// message parts of notes that name no history file: they come first, and
// `fromNotes` is their count (see the top comment). The model of a request
// changes only its thinking replays (`roundThinking`, messages.ts), which a
// file leaves out, so the request names no model.
function historyMessages(sections: readonly Section[]): { messages: HistoryMessage[], fromNotes: number } {
  const compactionEnd = compactionMessageEnd(sections)
  const messages: { role: 'user' | 'agent', content: string }[] = []
  let fromNotes = 0
  const addAgent = (section: Section, text?: string) => {
    for (const message of agentSectionMessages(section, NO_MODEL, false, null, text)) {
      if (message.role === 'agent' && typeof message.content === 'string') messages.push({ role: 'agent', content: message.content })
    }
  }
  sections.forEach((section, index) => {
    if (sectionIsEmpty(section)) return
    if (index === 0 && compactionEnd > 0) {
      const { block, text } = sectionTextParts(section, 0)
      if (block !== null && !notesNameHistory(block.notes)) {
        // Each part as the notes send it in a request with no image part
        // (`addCompactionNotes`, messages.ts), with no code fence.
        for (const part of notesMessageParts(block.notes)) {
          messages.push({ role: part.role, content: withoutStoredFilePaths(part.role === 'user' ? userTextForRequest(part.text) : part.text) })
        }
        fromNotes = messages.length
      }
      addAgent(section, text)
      return
    }
    if (section.role === 'agent') {
      addAgent(section)
      return
    }
    const text = sectionPlainText(section)
    if (index < compactionEnd && isCarriedUserAssets(text)) return
    messages.push({ role: 'user', content: withoutStoredFilePaths(userTextForRequest(text)) })
  })
  return {
    messages: messages.map((message, index) => ({
      heading: `## ${index + 1}. ${ROLE_HEADINGS[message.role]}`,
      text: message.content.replaceAll(ZERO_CHARACTER, '\uFFFD'),
    })),
    fromNotes,
  }
}

// The header of history `number`, as lines: what the file is, and how to
// read it. `part` is the place of the file in the parts of its text; null
// for a text in one file. `fromNotes` is the count of the messages that
// come from the notes of the compaction before (`historyMessages`); 0 for
// none. The text is the same in every file but for the numbers.
function historyHeader(number: number, part: { index: number, count: number } | null, lineCharacters: number, fromNotes: number): string[] {
  const lines = [
    `# Conversation history ${number}`,
    '',
    'Dez saved this file when it compacted this conversation. It holds the turns since the compaction before this one, or since the start of the conversation, as the model read them: '
      + 'each message of the user, and each reply of the assistant with its tool calls and their results as text. It holds no thinking, no image data, and no local file paths.',
    'Each message starts with a heading: "## <place>. User" or "## <place>. Assistant", where <place> is the place of the message in this text. '
      + 'The pattern "^## \\d+\\. (User|Assistant)" finds them.',
    ...(fromNotes === 0
      ? []
      : [`Each message up to place ${countText(fromNotes)} is from the notes of the compaction before this one: those notes kept it word for word (a reply of the assistant with no tool calls). `
        + 'That compaction saved no history file, so no file holds the other turns that it replaced.']),
    `The files of ${CONVERSATION_HISTORY_VIRTUAL_FOLDER}/ with smaller numbers, if there are any, hold the turns before the earlier compactions.`,
    'An @id, an image reference, or a tag in this text can name an image, a clip, or a font that the conversation no longer has, or an app that is gone now. '
      + 'A name in this folder keeps no asset in the conversation.',
    `When these turns bring in an image, a clip, or a font whose file Dez stored, the part "## ${ASSET_FILES_HEADING}" at the end gives the name of that file after the @id. `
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
