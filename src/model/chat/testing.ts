// Tests only: the texts of hidden assets (hiddenAssets.ts) and of the
// tool blocks that own them (the block of a call that started a job, and
// the block of a `js_eval` call whose code did), which the model tests and
// the editor tests share; the reference of an image with an id; a
// compaction block, the data of its notes, a message part and a reply part
// of its notes, and an origin of its notes; the texts of the message parts
// of notes, which the model, the controller, and the E2E tests share; the
// start of a JPEG file with no picture data, which the model tests and the
// controller tests share; the start of a font file, which the model tests
// and the editor tests share; a font file with names, which the model, the
// editor, and the controller tests share; and the preview of a font, which
// the model tests and the controller tests share.
import type { PromptInput } from '../streams/mediaRequest'
import { jobStartedText } from '../tools/jobs'
import { invocationInputsText } from '../tools/modelInvoke'
import { imageModelMark } from './assetModels'
import type { BridgedCall } from './bridgedCalls'
import { AGENT_MESSAGE_TAG_NAME, compactionBlockText, USER_MESSAGE_TAG_NAME } from './compaction'
import { notesMessages, type CompactionNotes } from './compactionNotes'
import type { FontPreview, FontPreviewLine } from './fontPreviews'
import { IMAGE_HIDDEN_KEY, IMAGE_TOOL_KEY, imageMarkdown, imageReferenceTextWithKeptMark } from './images'
import { MEDIA_HIDDEN_ATTRIBUTE, MEDIA_TOOL_ATTRIBUTE, mediaTagText, type MediaTagKind } from './mediaTags'
import { toolBlockText } from './toolBlocks'
import type { ModelRef } from './types'

/** The stored file of `hiddenImage`. */
export const HIDDEN_IMAGE_PATH = '/home/u/.config/dez/assets/generated/images/one.png'

/** The saved file of `hiddenClip`. */
export const HIDDEN_CLIP_PATH = '/home/u/.config/dez/assets/generated/audio/one.wav'

/** The block of a compaction section after one compaction, with the notes
 *  `notes`, whose newest id is `b`: an asset that came after it has an id
 *  from `c` on. */
export function compactionBlock(notes: string): string {
  return compactionBlockText({ count: 1, lastId: 'b', pictures: [] }, notes)
}

/** The origin of the line of a made image in the notes of a compaction. */
export const FOX_ORIGIN = 'made by the model_invoke job 2 of its reply: "A red fox"'

/** The data of the notes of a compaction: the summary of the model, with
 *  no message of the user, no asset, no app, no job, no history file, and
 *  no cost, unless `fields` give them. */
export function notesData(fields: Partial<CompactionNotes>): CompactionNotes {
  return {
    finalMessage: null,
    finalReply: null,
    summary: 'Every frame is 16:9.',
    assets: [],
    unnamed: [],
    apps: [],
    jobs: [],
    jobInputs: new Map(),
    history: [],
    cost: undefined,
    ...fields,
  }
}

/** A message part of the notes of a compaction (`notesMessages`,
 *  compactionNotes.ts) that holds the message `text`, with no escape. */
export function messagePart(text: string): string {
  return `<${USER_MESSAGE_TAG_NAME}>\n${text}\n</${USER_MESSAGE_TAG_NAME}>`
}

/** The reply part of the final message pair of the notes of a compaction
 *  (`notesFinalReply`, compactionNotes.ts) that holds the reply `text`,
 *  with no escape. */
export function replyPart(text: string): string {
  return `<${AGENT_MESSAGE_TAG_NAME}>\n${text}\n</${AGENT_MESSAGE_TAG_NAME}>`
}

/** The text of each user part of the notes `notes`. */
export function notesMessageTexts(notes: string): string[] {
  return notesMessages(notes).map(({ text }) => text)
}

/** The part of the messages of the user that Dez 0.61.0 wrote after the
 *  part of the cost of its notes: the first message, the line `leftOut`
 *  of the count of the middle messages that it left out, one middle
 *  message that the model kept, and the final message pair. Each text is
 *  given with no escape. */
export function oldUserMessagesPart({ first, leftOut, middle, reply, final }: { first: string, leftOut: string, middle: string, reply: string, final: string }): string {
  return [
    '## User messages',
    '### First message',
    messagePart(first),
    '### Relevant middle messages',
    leftOut,
    messagePart(middle),
    '### Final message pair',
    'The last reply of the assistant before the final message of the user, with its tool calls left out:',
    replyPart(reply),
    'The final message of the user, which came after that reply:',
    messagePart(final),
  ].join('\n\n')
}

/** The reference of the image `id` at `path`, with the kept mark of a
 *  compaction when `kept`, and the model mark of `model` when given. */
export function idImage(path: string, id: string, kept = false, model?: ModelRef): string {
  return imageReferenceTextWithKeptMark({ path, metadata: [{ key: 'id', value: id }, ...imageModelMark(model)] }, kept)
}

/** The reference of an image that the job `jobId` made for an intermediate
 *  call, with the model mark of `model` when given, as a `model_invoke`
 *  job writes it. */
export function hiddenImage(jobId: string, id = 'b', model?: ModelRef): string {
  return imageMarkdown(HIDDEN_IMAGE_PATH, [{ key: 'id', value: id }, ...imageModelMark(model), { key: IMAGE_TOOL_KEY, value: 'model_invoke' }, { key: IMAGE_HIDDEN_KEY, value: jobId }])
}

/** The tag of a saved clip that the job `jobId` made for an intermediate
 *  call. */
export function hiddenClip(jobId: string, id = 'c', kind: MediaTagKind = 'audio'): string {
  return mediaTagText({
    kind,
    id,
    type: kind === 'audio' ? 'audio/wav' : 'video/webm',
    src: HIDDEN_CLIP_PATH,
    url: 'https://clips.example/one.wav',
    expires: '2026-11-14T00:00:00.000Z',
    fetchUrl: null,
    fetchExpires: null,
    other: [{ name: MEDIA_TOOL_ATTRIBUTE, value: 'model_invoke' }, { name: MEDIA_HIDDEN_ATTRIBUTE, value: jobId }],
  })
}

/** The options of `invokeBlock`. */
interface InvokeBlockOptions {
  /** The job number in the result; 1 unless given. */
  number?: number
  /** The call id; `call_<number>` unless given. */
  id?: string
  /** The prompt of the call; "A cat" unless given. */
  prompt?: string
  /** Whether the call asks to hide what its job makes; true unless given. */
  intermediate?: boolean
  /** The inputs that the result names after the start text, as the runner
   *  writes them (`invocationInputsText`); no such line unless given. */
  inputs?: readonly PromptInput[]
}

/** The block of a `model_invoke` call that started the job `jobId`. */
export function invokeBlock(jobId: string, { number = 1, id = `call_${number}`, prompt = 'A cat', intermediate = true, inputs }: InvokeBlockOptions = {}): string {
  const result = inputs === undefined ? jobStartedText(jobId, number) : `${jobStartedText(jobId, number)}\n${invocationInputsText(inputs)}`
  return toolBlockText({ id, name: 'model_invoke', status: 'success', arguments: { model: 'studio/paint', prompt, ...(intermediate && { is_intermediate: true }) }, result })
}

/** A tool call of the code of a `js_eval` call (`evalBlock`): a
 *  `model_invoke` call that started the job `jobId`, the job `number` of
 *  its reply, and that asked to hide what the job makes. */
export function bridgedInvoke(jobId: string, number = 1, prompt = 'A cat'): BridgedCall {
  return { name: 'model_invoke', arguments: { model: 'studio/paint', prompt, is_intermediate: true }, status: 'success', result: jobStartedText(jobId, number) }
}

/** The block of a `js_eval` call whose code made the tool calls `calls`. */
export function evalBlock(calls: readonly BridgedCall[], id = 'call_e'): string {
  return toolBlockText({ id, name: 'js_eval', status: 'success', arguments: { code: 'return 1' }, result: '1', bridged: { calls, more: 0 } })
}

/** The block of a `jobs_wait` call with the result text `result`. */
export function waitBlock(result: string, id = 'call_w'): string {
  return toolBlockText({ id, name: 'jobs_wait', status: 'success', arguments: {}, result })
}

/** The start of a JPEG file of `width` by `height` pixels, as ffmpeg
 *  writes one, up to its scan, with no picture data: the start marker, a
 *  JFIF segment, a Huffman table (DHT, whose marker is in the range of the
 *  frame headers), the baseline frame header, and the scan header. */
export function jpegHeader(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xFF, 0xD8,
    0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xFF, 0xC4, 0x00, 0x05, 0x00, 0x00, 0x00,
    0xFF, 0xC0, 0x00, 0x11, 0x08, height >> 8, height & 0xFF, width >> 8, width & 0xFF, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xFF, 0xDA, 0x00, 0x0C, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3F, 0x00,
  ])
}

/** The start of a font file (an sfnt) whose first 4 bytes are `tag` (the
 *  bytes, or their ASCII text), with `tableCount` tables: its header, then
 *  a table directory of zeros. */
export function fontHeader(tag: readonly number[] | string, tableCount = 4): Uint8Array {
  const bytes = new Uint8Array(12 + 16 * tableCount)
  bytes.set(typeof tag === 'string' ? [...tag].map((character) => character.charCodeAt(0)) : tag)
  bytes[4] = tableCount >> 8
  bytes[5] = tableCount & 0xFF
  return bytes
}

/** One record of the `name` table of `fontFile`. A string text is in
 *  UTF-16BE, or one byte a char on the Mac platform (1); an array is the
 *  bytes of the text. By default the record is of Windows (3), its BMP
 *  encoding (1), and US English (0x409). */
export interface FontNameRecord {
  nameId: number
  text: string | readonly number[]
  platform?: number
  encoding?: number
  language?: number
}

// The bytes of the text of a name record.
function nameRecordBytes({ text, platform }: Required<FontNameRecord>): number[] {
  if (typeof text !== 'string') return [...text]
  const units = Array.from({ length: text.length }, (_, index) => text.charCodeAt(index))
  return platform === 1 ? units.map((unit) => unit & 0xFF) : units.flatMap((unit) => [unit >> 8, unit & 0xFF])
}

/** A TrueType font file with a `maxp` table of `glyphCount` glyphs (none
 *  when null), then a `name` table of `names`: the tables that fontNames.ts
 *  reads, and no outlines. */
export function fontFile(names: readonly FontNameRecord[], glyphCount: number | null = 10): Uint8Array {
  const records = names.map((record) => ({ ...record, platform: record.platform ?? 3, encoding: record.encoding ?? 1, language: record.language ?? 0x409 }))
  const texts = records.map(nameRecordBytes)
  const nameTable = new Uint8Array(6 + 12 * names.length + texts.reduce((sum, bytes) => sum + bytes.length, 0))
  const name = new DataView(nameTable.buffer)
  name.setUint16(2, names.length)
  name.setUint16(4, 6 + 12 * names.length)
  let textOffset = 0
  records.forEach((record, index) => {
    const at = 6 + 12 * index
    name.setUint16(at, record.platform)
    name.setUint16(at + 2, record.encoding)
    name.setUint16(at + 4, record.language)
    name.setUint16(at + 6, record.nameId)
    name.setUint16(at + 8, texts[index].length)
    name.setUint16(at + 10, textOffset)
    nameTable.set(texts[index], 6 + 12 * names.length + textOffset)
    textOffset += texts[index].length
  })
  // maxp version 0.5: the version, then the glyph count.
  const tables: [string, Uint8Array][] = [
    ...(glyphCount === null ? [] : [['maxp', new Uint8Array([0, 0, 0x50, 0, glyphCount >> 8, glyphCount & 0xFF])] as [string, Uint8Array]]),
    ['name', nameTable],
  ]
  const directoryBytes = 12 + 16 * tables.length
  const bytes = new Uint8Array(directoryBytes + tables.reduce((sum, [, table]) => sum + table.length, 0))
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x00010000)
  view.setUint16(4, tables.length)
  let tableOffset = directoryBytes
  tables.forEach(([tag, table], index) => {
    const at = 12 + 16 * index
    bytes.set([...tag].map((char) => char.charCodeAt(0)), at)
    view.setUint32(at + 8, tableOffset)
    view.setUint32(at + 12, table.length)
    bytes.set(table, tableOffset)
    tableOffset += table.length
  })
  return bytes
}

/** A line of a preview (fontPreviews.ts) with one square glyph of the side
 *  `side` at the start of its box, which starts at `x`, `y`. */
export function previewLine(side: number, x = 0, y = -80): FontPreviewLine {
  return { d: `M0 0L${side} 0L${side} -${side}L0 -${side}Z`, x, y, width: side, height: 100 }
}

/** A preview (fontPreviews.ts) of the em size 100: its sample line has a
 *  square of the side 50, and each specimen line one of a side of 10 more
 *  than the line before, from 10. */
export function fontPreview(): FontPreview {
  return { size: 100, sample: previewLine(50), specimen: [10, 20, 30, 40].map((side) => previewLine(side)) }
}
