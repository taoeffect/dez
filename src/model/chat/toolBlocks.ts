import { MARKER_ATTRIBUTES, escapeMarkerAttribute, markerAttributes } from '../../utils/markerAttribute'
import { fitsParameterType } from '../tools/arguments'
import { toolDefinition } from '../tools/registry'
import type { ToolArguments, ToolArgumentValue, ToolParameterType } from '../tools/types'
import { APP_TAG_NAME, appTagText, splitAppTags } from './appTags'
import { bridgedCallsText, hasBridgedCalls, readBridgedCalls, type BridgedCalls } from './bridgedCalls'
import { AGENT_MESSAGE_TAG_NAME, COMPACTION_TAG_NAME, USER_MESSAGE_TAG_NAME } from './compaction'
import { stripLiveSentinels } from './content'
import { parseDurationMs } from './duration'
import { FONT_TAG_NAME, fontTagRequestText, splitFontTags } from './fontTags'
import { MEDIA_TAG_NAMES, mediaTagRequestText, splitMediaTags } from './mediaTags'
import { readShownPictures, shownPicturesText, type ShownPicture } from './shownPictures'
import { tagEscape } from './tagEscape'

// A Dez tool call is plain text in an agent section, as an image reference
// is: no content node kind and no sentinel. Conversation files and clipboard
// text hold it as it is. This module is the one place that writes and
// recognizes it; requests, the editor, and the search, preview, and Markdown
// text all call it.
//
//   <dez:tool id="call_7Qx" name="model_list" filter="gemini 3 pro">
//   1 model matches "gemini 3 pro" (full id | name | provider | type | inputs | released). …
//   venice/gemini-3-pro-preview | Gemini 3 Pro Preview | Venice | t | t,i | 2025-11-18
//   </dez:tool>
//
// - The opening tag is one whole line, and so is the closing tag: a block
//   starts at the text start or after `\n`, and ends at the text end or
//   before `\n`. An opening tag with no closing line is plain text, and so
//   is a tag with no `id` or no `name`.
// - Attributes, in this order: `id` (the provider's call id, sent back byte
//   for byte), `name` (the tool name as the model gave it), `status` (absent
//   for success), `duration-ms` (absent for a call that took less than
//   `TIMED_CALL_MIN_MS`, or did not run), `pictures` (absent when the call
//   showed none), `bridged` (absent when the code of the call made no tool
//   call), then one per argument, in definition order. A string argument is
//   written as it is, a number or boolean as its JSON text; on read, the
//   tool's definition gives the type back. Values are escaped
//   (`escapeMarkerAttribute`), so the tag stays on one line.
// - The body is the result, escaped (`resultEscape`) so that no body line
//   can end the block or read as a pill or prompt line in a conversation
//   file.
// - Blocks count in agent sections only; in a user section the same text is
//   plain text. Callers check the role, and give the recognizer the text of
//   one section at a time, never a whole doc: it stops only at the next
//   `dez:` tag, so an opening line could pair with a later section's
//   closing line.
// - Answer text from a model is escaped too (`ModelTextEscaper`), so a model
//   cannot write a block.

/** `running`: the tool runs now, or ran when the app stopped. `error`: the
 *  result is an error message. */
export type ToolBlockStatus = 'success' | 'error' | 'running'

/** The error result of a `running` block that no reply runs: the app stopped
 *  while the tool ran. Requests send it, and the editor shows it. */
export const INTERRUPTED_TOOL_RESULT = 'Interrupted.'

/** The result of a block whose result is blank. Requests send it, as
 *  Anthropic refuses an error result with no content, and the editor shows
 *  it. */
export const EMPTY_TOOL_RESULT = 'No result.'

/** One tool call and its result, as a block holds them. */
export interface ToolBlockData {
  id: string
  name: string
  status: ToolBlockStatus
  /** The arguments by parameter name; the writer puts them in definition
   *  order, and so does the reader. Keys must be parameter names of a Dez
   *  tool: the registry test checks that they fit the attribute grammar and
   *  are not in `RESERVED_TOOL_ATTRIBUTES`. */
  arguments: ToolArguments
  result: string
  /** The copies of the pictures that the call showed its model
   *  (shownPictures.ts): each later request of the conversation sends the
   *  pictures from them, until a compaction takes the call out, and the
   *  panel of its chip shows them. No request sends the attribute. Absent
   *  when there are none. */
  pictures?: readonly ShownPicture[]
  /** The tool calls that the code of a `js_eval` call made
   *  (bridgedCalls.ts), for the panel of its chip and for the rule of the
   *  jobs (`blockJobStarts`, tools/jobs.ts). No request sends the
   *  attribute. Absent when the code made none. */
  bridged?: BridgedCalls
  /** How long the call ran, in whole milliseconds; only for a call that ran
   *  `TIMED_CALL_MIN_MS` or longer (a stopped one too). Requests tell it to
   *  the model (`toolResult`, streams/messages.ts), and the chip shows it.
   *  Absent for a quicker call, a refused one, and a `running` block. */
  durationMs?: number
}

/** One block in a text. */
export interface ToolBlock extends ToolBlockData {
  /** Offset of the `<` of the opening tag. */
  from: number
  /** Offset after the `>` of the closing tag. */
  to: number
}

/** A run of a text: plain text, or one tool block. */
export type ToolTextPiece =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; block: ToolBlock }

/** The attributes that every block writes before the arguments. No tool
 *  parameter may use these names. */
export const RESERVED_TOOL_ATTRIBUTES: readonly string[] = ['id', 'name', 'status', 'duration-ms', 'pictures', 'bridged']

const OPEN_PREFIX = '<dez:tool'
const CLOSE_TAG = '</dez:tool>'
// Tested on one line only, so the `\s` of the attribute rule cannot cross a
// line break.
const OPENING_LINE = new RegExp(String.raw`^<dez:tool${MARKER_ATTRIBUTES}>$`)
// The start of any `dez:` tag, which no escaped body holds. Global for its
// `lastIndex`, which each use sets first.
const ANY_TAG = /<\/?dez:/g

// Every `dez:` tag run in a result gets the `tagEscape` escape, so any result
// reads back exactly, also one that already holds the escaped form. A body
// then holds no `</dez:tool>` closing line, and no `<dez:pill` or
// `<dez:prompt` line that would start a section or a prompt in a
// conversation file or clipboard text.
const resultEscape = tagEscape('dez:')

// Live sentinels in doc text break the editor's section and pill scan, and
// tool values come from a model or a tool, so the writer removes them.
function attributeValue(value: string): string {
  return escapeMarkerAttribute(stripLiveSentinels(value))
}

// The parameters of the tool's definition first, in definition order, then
// any other keys in their own order (a stable sort). Requests send the
// arguments in this order, so the bytes do not change when a hand edit
// moves an attribute.
function inDefinitionOrder<T>(name: string, entries: [string, T][]): [string, T][] {
  const parameters = toolDefinition(name)?.parameters ?? []
  const rank = (key: string): number => {
    const index = parameters.findIndex((parameter) => parameter.name === key)
    return index < 0 ? parameters.length : index
  }
  return entries.sort((a, b) => rank(a[0]) - rank(b[0]))
}

/** The text of a block, with live sentinels removed from every value. A
 *  running block has an empty result. */
export function toolBlockText(block: ToolBlockData): string {
  let tag = `${OPEN_PREFIX} id="${attributeValue(block.id)}" name="${attributeValue(block.name)}"`
  if (block.status !== 'success') tag += ` status="${block.status}"`
  if (block.durationMs !== undefined) tag += ` duration-ms="${block.durationMs}"`
  if (block.pictures !== undefined && block.pictures.length > 0) tag += ` pictures="${attributeValue(shownPicturesText(block.pictures))}"`
  if (block.bridged !== undefined && hasBridgedCalls(block.bridged)) tag += ` bridged="${attributeValue(bridgedCallsText(block.bridged))}"`
  for (const [name, value] of inDefinitionOrder(block.name, Object.entries(block.arguments))) {
    tag += ` ${name}="${attributeValue(typeof value === 'string' ? value : JSON.stringify(value))}"`
  }
  const result = resultEscape.escape(stripLiveSentinels(block.result))
  return `${tag}>\n${result === '' ? '' : `${result}\n`}${CLOSE_TAG}`
}

// Any value other than `running` is an error: a block that Dez did not
// write as a success must not read as one.
function readStatus(value: string | undefined): ToolBlockStatus {
  if (value === undefined) return 'success'
  return value === 'running' ? 'running' : 'error'
}

// The writer gives a number or boolean as its JSON text. A value that does
// not read as its parameter's type (a hand edit) stays the text as written.
function readArgument(type: ToolParameterType, text: string): ToolArgumentValue {
  if (type === 'string') return text
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return text
  }
  return fitsParameterType(type, value) ? value : text
}

// The arguments in definition order. A parameter of the tool's definition
// gets its type back; any other attribute, and every attribute of a tool
// that Dez does not know, reads as a string. `Object.fromEntries` defines
// own keys, so a key such as `__proto__` stays an argument.
function readArguments(name: string, attributes: Map<string, string>): ToolArguments {
  const parameters = toolDefinition(name)?.parameters ?? []
  const entries: [string, ToolArgumentValue][] = []
  for (const [key, text] of attributes) {
    if (RESERVED_TOOL_ATTRIBUTES.includes(key)) continue
    const type = parameters.find((parameter) => parameter.name === key)?.type
    entries.push([key, type ? readArgument(type, text) : text])
  }
  return Object.fromEntries(inDefinitionOrder(name, entries))
}

// The block whose opening tag starts at `from`, a line start; null when the
// text there is not a block.
function readBlock(text: string, from: number): ToolBlock | null {
  const tagEnd = text.indexOf('\n', from)
  if (tagEnd < 0) return null
  const tag = text.slice(from, tagEnd)
  if (!OPENING_LINE.test(tag)) return null
  // The body holds no `dez:` tag, so the first one after the opening line
  // must be the closing line. Any other tag first (a hand edit) leaves the
  // opening tag as plain text, as a pill container does.
  ANY_TAG.lastIndex = tagEnd + 1
  const close = ANY_TAG.exec(text)?.index
  if (close === undefined || text[close - 1] !== '\n' || !text.startsWith(CLOSE_TAG, close)) return null
  const to = close + CLOSE_TAG.length
  if (to < text.length && text[to] !== '\n') return null
  const attributes = markerAttributes(tag.slice(OPEN_PREFIX.length, -1))
  const id = attributes.get('id')
  const name = attributes.get('name')
  if (id === undefined || name === undefined) return null
  // The body is empty, or its lines end with the `\n` before the closing
  // line.
  const body = text.slice(tagEnd + 1, close)
  const picturesText = attributes.get('pictures')
  const pictures = picturesText === undefined ? [] : readShownPictures(picturesText)
  const bridgedText = attributes.get('bridged')
  const bridged = bridgedText === undefined ? null : readBridgedCalls(bridgedText)
  const durationMs = parseDurationMs(attributes.get('duration-ms'))
  return {
    from,
    to,
    id,
    name,
    status: readStatus(attributes.get('status')),
    arguments: readArguments(name, attributes),
    result: resultEscape.unescape(body.slice(0, -1)),
    ...(pictures.length > 0 ? { pictures } : {}),
    ...(bridged !== null && hasBridgedCalls(bridged) ? { bridged } : {}),
    ...(durationMs === null ? {} : { durationMs }),
  }
}

/** The tool blocks in a text, in order. */
export function findToolBlocks(text: string): ToolBlock[] {
  const blocks: ToolBlock[] = []
  for (let from = text.indexOf(OPEN_PREFIX); from >= 0;) {
    const block = from === 0 || text[from - 1] === '\n' ? readBlock(text, from) : null
    if (block) blocks.push(block)
    from = text.indexOf(OPEN_PREFIX, block ? block.to : from + 1)
  }
  return blocks
}

/** Whether `line`, one whole line, can open a block. The editor's
 *  markdown parse reads each block as one node with this test and
 *  `isToolBlockClosingLine` (`toolBlockMarkdown`, `cmEditor.ts`). */
export function isToolBlockOpeningLine(line: string): boolean {
  return OPENING_LINE.test(line)
}

/** Whether `line`, one whole line, is the closing line of a block. */
export function isToolBlockClosingLine(line: string): boolean {
  return line === CLOSE_TAG
}

/** A text as its plain-text and tool block pieces, in order. Empty text
 *  pieces are left out; whitespace is kept. */
export function splitToolBlocks(text: string): ToolTextPiece[] {
  const pieces: ToolTextPiece[] = []
  let start = 0
  for (const block of findToolBlocks(text)) {
    if (block.from > start) pieces.push({ kind: 'text', text: text.slice(start, block.from) })
    pieces.push({ kind: 'tool', block })
    start = block.to
  }
  if (start < text.length) pieces.push({ kind: 'text', text: text.slice(start) })
  return pieces
}

/** A text with each tool block replaced by `label`. */
export function labelToolBlocks(text: string, label: string): string {
  return splitToolBlocks(text).map((piece) => (piece.kind === 'text' ? piece.text : label)).join('')
}

/** A text for people to read (Copy Markdown, Save As Markdown), with its
 *  tool blocks left out, as the agent thinking is. The text pieces around
 *  the blocks are joined by one blank line: the blank lines next to a block
 *  and the blank pieces go. A text with no block comes back as it is. */
export function withoutToolBlocks(text: string): string {
  const pieces = splitToolBlocks(text)
  if (!pieces.some((piece) => piece.kind === 'tool')) return text
  const kept: string[] = []
  pieces.forEach((piece, index) => {
    if (piece.kind === 'tool') return
    let part = piece.text
    if (pieces[index - 1]?.kind === 'tool') part = part.replace(/^(?:[^\S\n]*\n)+/, '')
    if (pieces[index + 1]?.kind === 'tool') part = part.trimEnd()
    if (part.trim() !== '') kept.push(part)
  })
  return kept.join('\n\n')
}

// Model answer text gets the `tagEscape` escape for the tags that Dez itself
// writes into agent text: `dez:tool`, the media tags (mediaTags.ts), the
// font tag (fontTags.ts), the app tag (appTags.ts), the compaction tag
// (compaction.ts), and the tags of the message parts in the notes
// (compactionNotes.ts): a message of the user, and the reply of the
// assistant before the final one. So no answer can hold a block's opening
// or closing tag, a media tag, a font tag, an app tag, a compaction tag, or
// a message part. Requests remove the escape (`agentTextForRequest`,
// `unescapedModelText`), so the provider gets the model's own bytes. Prose
// about other tags (`dez:pill`) keeps its bytes. The escape takes each name
// as the start of a name, so `<dez:apps` gets it too, and loses it again
// in a request.
//
// Text that a model wrote before a tag was in this list has no escape for
// it, and no way tells the two apart. So a line of such a text that has
// the form of a media tag or a font tag reads as one, and an old
// `<\dez:audio` or `<\dez:compaction` loses its `\` in a request. Stored
// text never changes.
const MODEL_TEXT_TAGS: readonly string[] = ['dez:tool', ...MEDIA_TAG_NAMES, FONT_TAG_NAME, APP_TAG_NAME, COMPACTION_TAG_NAME, USER_MESSAGE_TAG_NAME, AGENT_MESSAGE_TAG_NAME]
const modelTextEscape = tagEscape(...MODEL_TEXT_TAGS)

/** Text that a model wrote, as a provider gets it: with the
 *  `ModelTextEscaper` escape removed. For a text that holds no tool block,
 *  no media tag, no font tag, and no app tag of Dez (a caller that reads
 *  those first). */
export function unescapedModelText(text: string): string {
  return modelTextEscape.unescape(text)
}

/** `text`, a whole text that a model wrote, with the `ModelTextEscaper`
 *  escape: for a text that Dez writes in one piece, not as a stream (the
 *  notes of a compaction, chat/compactionNotes.ts). */
export function escapedModelText(text: string): string {
  return modelTextEscape.escape(text)
}

/** The text of an agent section outside its tool blocks, as a provider
 *  gets it: the answer text as the model wrote it (the `ModelTextEscaper`
 *  escape removed), each media tag and font tag in its request form, and
 *  each app tag in the text of its writer. The tags are found first: after
 *  the unescape, a tag that a model wrote would read as one that Dez
 *  wrote. */
export function agentTextForRequest(text: string): string {
  return splitMediaTags(text, 'agent')
    .map((piece) => (piece.kind === 'text' ? modelTextAroundFontTags(piece.text) : mediaTagRequestText(piece.tag)))
    .join('')
}

// `text`, a run of an agent section between two media tags, as a provider
// gets it. A run starts and ends where a line of the section does (a media
// tag is a whole line), so the font tags of the run are those of the
// section.
function modelTextAroundFontTags(text: string): string {
  return splitFontTags(text, 'agent')
    .map((piece) => (piece.kind === 'text' ? modelTextAroundAppTags(piece.text) : fontTagRequestText(piece.tag)))
    .join('')
}

// `text`, a run of an agent section between two media tags or font tags,
// as a provider gets it. A run starts and ends where a line of the section
// does (a tag is a whole line), so the app tags of the run are those of
// the section.
function modelTextAroundAppTags(text: string): string {
  return splitAppTags(text, 'agent')
    .map((piece) => (piece.kind === 'text' ? unescapedModelText(piece.text) : appTagText(piece.tag.name)))
    .join('')
}

// True when `text`, which starts with `<`, can still grow into an escaped
// run: `<`, `\`…, an optional `/`, and a proper start of a tag name.
function couldGrowIntoTag(text: string): boolean {
  let index = 1
  while (text[index] === '\\') index++
  if (text[index] === '/') index++
  const rest = text.slice(index)
  return MODEL_TEXT_TAGS.some((tag) => rest.length < tag.length && tag.startsWith(rest))
}

/** Escapes a model's answer text as it streams in. A tag can be split across
 *  tokens, so the escaper holds back a text end that can still grow into a
 *  tag until a later token or `flush` decides. The joined output of every
 *  `push` and the last `flush` is the escaped text of the joined tokens,
 *  with no sentinel of the editor. */
export class ModelTextEscaper {
  private held = ''

  /** The escaped text that can be shown now. */
  push(token: string): string {
    // A sentinel of the editor (`SENTINEL_CHAR`) in the store would read as
    // a section break or a prompt pill when the doc is built, so it never
    // gets there. Each sentinel is one UTF-16 unit, so the strip of each
    // token takes out all of them; only the id text of a pill header that
    // a model splits over two tokens stays, as plain text.
    const text = this.held + stripLiveSentinels(token)
    // A run holds no `<` after its first char, so only a run that starts at
    // the last `<` can reach the text end.
    const last = text.lastIndexOf('<')
    const holdFrom = last >= 0 && couldGrowIntoTag(text.slice(last)) ? last : text.length
    this.held = text.slice(holdFrom)
    return modelTextEscape.escape(text.slice(0, holdFrom))
  }

  /** The held text, at the end of a request round. It holds no whole run, so
   *  it needs no escape. */
  flush(): string {
    const held = this.held
    this.held = ''
    return held
  }
}
