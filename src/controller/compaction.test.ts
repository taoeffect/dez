import sbp from '@sbp/sbp'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { namedApps } from '../model/chat/appNames'
import { appTagText } from '../model/chat/appTags'
import { sectionCompactionBlock, sectionTextParts } from '../model/chat/compaction'
import { notesAppLines, notesAssetLines, notesJobLines, notesMessages, notesUserMessages } from '../model/chat/compactionNotes'
import { sectionPlainText, textNode } from '../model/chat/content'
import { withRequestCost, type ConversationCost } from '../model/chat/conversationCost'
import { fontTagText, type StoredFontFacts } from '../model/chat/fontTags'
import type { ImageDrawing, ImageSize } from '../model/chat/imageDrawing'
import { findMediaTags, isKeptClip, mediaTagText } from '../model/chat/mediaTags'
import { SHOWN_PICTURE_FOLDER } from '../model/chat/shownPictures'
import { idImage, invokeBlock, jpegHeader } from '../model/chat/testing'
import type { Section } from '../model/chat/types'
import type { ChatUsage } from '../model/providers/chatUsage'
import type { ProviderStreamChatInput, ProviderStreamChatResult } from '../model/providers/streamTypes'
import type { StreamMessage } from '../model/streams/types'
import { model, reply, user } from '../model/streams/testing'
import { jobInfo, probeOutput } from '../model/tools/testing'
import type { ToolDefinition } from '../model/tools/types'
import { ExplainedError } from '../utils/errorText'
import { compactConversation, NO_COMPACTION_NOTES_TEXT, type Compaction, type CompactionInput } from './compaction'
import type { RequestLogRow } from './diagnostics/requestLog'
import { APP_DIR, appFiles, CACHE_DIR, CLIP_FORMAT, ENDED, failureOf, fakeAppFiles, FILE_ID, H264_STREAM, native, resetNative, showinfoLog, STOP } from './testing'
// Side-effect import: registers the dez.model/* selectors.
import '../model/state/index'

const FOX = `${APP_DIR}/assets/images/fox.png`
const DRAFT = `${APP_DIR}/assets/generated/images/draft.png`
const SCENE = `${APP_DIR}/assets/generated/video/scene.mp4`
const SCENE_TAG = mediaTagText({ kind: 'video', id: 'c', type: 'video/mp4', src: SCENE, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })

/** A conversation with the image `a` of the user, and the image `b` and
 *  the video clip `c` that the model made, in a reply (`r`) that runs. */
const SECTIONS: Section[] = [
  user('u1', `Make a fox film like ${idImage(FOX, 'a')}`),
  reply('r1', `A draft:\n${idImage(DRAFT, 'b')}\n${SCENE_TAG}`),
  user('u2', 'Make it longer.'),
  reply('r', 'I look at the film first.'),
]
// One more exchange, for a place before the final message of SECTIONS: the
// notes quote the reply right before that message, and each of its
// mentions keeps its asset, so a test that drops an asset of `r1` puts this
// between them.
const ASIDE: Section[] = [user('u1b', 'Good.'), reply('r1b', 'What next?')]
const MESSAGES: StreamMessage[] = [{ role: 'user', content: 'Make a fox film.' }, { role: 'agent', content: 'A draft.' }]
const TOOLS: ToolDefinition[] = [{ name: 'model_list', description: 'Lists the models.', parameters: [] }]
const NOTES = '## Requirements and decisions\nThe user wants a fox film.\nMake the film longer.'
const USAGE: ChatUsage = { inputTokens: 900, outputTokens: 50 }
// The frame sheet that ffmpeg makes of the clip `c`.
const SHEET_JPEG = jpegHeader(968, 364)
const SHEET_FILE = new RegExp(`^${SHOWN_PICTURE_FOLDER}/${FILE_ID.source}\\.jpg$`)
// The folder of the conversation history of the conversation of the tests,
// and the file of its first compaction.
const HISTORY_FOLDER = 'work/conversation/conversation-history'
const HISTORY_FILE = `${HISTORY_FOLDER}/compaction-001.md`

// The stub chat API: each request, and what the provider does with one (it
// calls the callbacks of the request, as the answer comes). The stub image
// store: the paths of the files that were read. Set in beforeEach and by
// the tests.
let chatRequests: ProviderStreamChatInput[] = []
let streamChat: (input: ProviderStreamChatInput) => Promise<Pick<ProviderStreamChatResult, 'cost' | 'usage'> | void>
let readImages: string[] = []
// The stub font store: one stored font of 1200 bytes, and one font whose
// folder Dez cannot read. Any other font has no file.
const STORED_FONT = `${APP_DIR}/assets/fonts/k3x9.ttf`
const UNREAD_FONT = `${APP_DIR}/assets/fonts/m4p2.ttf`

sbp('sbp/selectors/register', {
  async 'dez.provider/streamChat' (input: ProviderStreamChatInput): Promise<ProviderStreamChatResult> {
    chatRequests.push(input)
    return { requestId: input.requestId ?? '', ...await streamChat(input) ?? {} }
  },
  async 'dez.controller/images/readFile' (path: string): Promise<Blob> {
    readImages.push(path)
    return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
  },
  // Every image is 1000 by 500 pixels.
  async 'dez.controller/images/redraw' (_file: Blob, plan: (size: ImageSize) => ImageDrawing | null): Promise<null> {
    plan({ width: 1000, height: 500 })
    return null
  },
  async 'dez.controller/fonts/facts' (src: string): Promise<StoredFontFacts | null> {
    if (src === UNREAD_FONT) throw new Error('Permission denied.')
    return src === STORED_FONT ? { bytes: 1200 } : null
  },
})

// A provider that writes `text` as its answer.
const answers = (text: string) => async (input: ProviderStreamChatInput) => {
  input.onSent?.()
  input.onToken(text)
  return { cost: 0.25, usage: USAGE }
}

let consoleError: MockInstance<typeof console.error>
let tabId: string
// The cost of the tab, and each price that the compaction counted.
let cost: ConversationCost | undefined
let counted: (number | null)[]

function compactionInput(input: Partial<CompactionInput> = {}): CompactionInput {
  return {
    tabId,
    conversationId: 'conversation',
    sections: SECTIONS,
    replySectionId: 'r',
    model,
    messages: MESSAGES,
    system: 'You are Dez.',
    tools: TOOLS,
    imageOutput: false,
    audioOutput: false,
    providerSettings: { webSearch: false },
    requestId: 'request',
    signal: new AbortController().signal,
    jobs: [],
    replySections: [],
    cost: () => cost,
    countCost: (usd) => {
      counted.push(usd)
      cost = withRequestCost(cost, usd)
    },
    ...input,
  }
}

// The input of the compaction after `first`: its sections, with one more
// message of the user, in a later reply (`r2`).
const later = (first: Compaction) => compactionInput({ sections: [first.sections[0], user('u3', 'And now?'), reply('r2', '')], replySectionId: 'r2' })

// The instruction of the compaction request `index`: its last message.
function instruction(index = 0): string {
  const message = chatRequests[index].messages.at(-1)
  return message?.role === 'user' && typeof message.content === 'string' ? message.content : ''
}

const notesOf = (compaction: Compaction) => sectionPlainText(compaction.sections[0])
const logRows = () => (sbp('dez.diagnostics/requestLog') as RequestLogRow[]).filter((row) => row.tabId === tabId)
const programRuns = (tool: string) => native.runs.filter(({ run }) => run.tool === tool)
const savedPictures = () => native.savedFiles.filter(({ file }) => file.path.startsWith(`${SHOWN_PICTURE_FOLDER}/`))

beforeEach(() => {
  setActivePinia(createPinia())
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  resetNative()
  tabId = crypto.randomUUID()
  cost = { usd: 1, requests: 4, unpriced: 0 }
  counted = []
  chatRequests = []
  streamChat = answers(NOTES)
  readImages = []
  // The probe of the clip, then the frame sheet of three frames.
  native.program = async (run, onOutput) => {
    if (run.tool === 'dez-ffprobe') {
      onOutput({ stream: 'stdout', text: probeOutput([H264_STREAM], CLIP_FORMAT) })
      return ENDED
    }
    onOutput({ stream: 'stderr', text: showinfoLog([0.4167, 1.25, 2.0833]) })
    return ENDED
  }
  native.fileBytes = () => SHEET_JPEG
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('compactConversation', () => {
  it('asks the model of the reply for the notes in one more user message, with the system prompt, the tools, and the settings of the next request', async () => {
    const signal = new AbortController().signal

    await compactConversation(compactionInput({ signal }))

    expect(chatRequests).toHaveLength(1)
    expect(chatRequests[0]).toMatchObject({
      providerId: model.providerId,
      modelId: model.modelId,
      conversationId: 'conversation',
      system: 'You are Dez.',
      tools: TOOLS,
      imageOutput: false,
      audioOutput: false,
      providerSettings: { webSearch: false },
      requestId: 'request',
      signal,
      messages: [...MESSAGES, { role: 'user', content: expect.any(String) }],
    })
  })

  it('tells the model the facts that it read of the file of each asset, and the cost before the request', async () => {
    await compactConversation(compactionInput())

    const lines = instruction().split('\n')
    expect(lines.find((line) => line.startsWith('@a '))).toContain('1000x500')
    expect(lines.find((line) => line.startsWith('@b '))).toContain('1000x500')
    expect(lines.find((line) => line.startsWith('@c '))).toContain('854x480')
    expect(instruction()).toContain('for 4 requests')
    // No path of a stored file goes to the provider.
    expect(instruction()).not.toContain(APP_DIR)
  })

  it('gives the notes, with the first and the final message of the user in them, in the section of the reply as the new sections', async () => {
    const compaction = await compactConversation(compactionInput())

    expect(compaction.sections.map(({ id, role }) => ({ id, role }))).toStrictEqual([{ id: 'r', role: 'agent' }])
    expect(sectionCompactionBlock(compaction.sections[0])).toMatchObject({ count: 1, lastId: 'c', pictures: [] })
    expect(compaction.sections[0].model).toStrictEqual(model)
    expect(notesOf(compaction)).toContain('The user wants a fox film.')
    expect(notesOf(compaction)).toContain('Make the film longer.')
    expect([...notesAssetLines(notesOf(compaction)).keys()]).toStrictEqual(['a', 'b', 'c'])
    expect(notesMessages(sectionCompactionBlock(compaction.sections[0])!.notes).map(({ text }) => text))
      .toStrictEqual([SECTIONS[0], SECTIONS[2]].map(sectionPlainText))
    // The reply starts new on the line after the block.
    expect(sectionTextParts(compaction.sections[0], 0).text).toBe('')
    expect(compaction.dropped).toStrictEqual([])
    expect(compaction.usage).toStrictEqual(USAGE)
  })

  it('counts the price of the request once, logs it as a compaction request, and writes the cost with it into the notes', async () => {
    const compaction = await compactConversation(compactionInput())

    expect(counted).toStrictEqual([0.25])
    expect(logRows()).toMatchObject([{ kind: 'compaction', providerId: model.providerId, modelId: model.modelId, cost: 0.25, outputTokens: 50, imageCount: 0 }])
    expect(notesOf(compaction)).toContain('for 5 requests')
  })

  it('takes an asset out of the conversation that the answer drops, and keeps as text the ones that it keeps', async () => {
    streamChat = answers(`${NOTES}\n\n## Assets\n@b: drop - An old draft.\n@c: keep - The first film.`)

    const compaction = await compactConversation(compactionInput({ sections: [...SECTIONS.slice(0, 2), ...ASIDE, ...SECTIONS.slice(2)] }))

    expect(compaction.dropped.map(({ asset }) => asset.id)).toStrictEqual(['b'])
    expect([...notesAssetLines(notesOf(compaction)).keys()]).toStrictEqual(['a', 'c'])
    expect(notesOf(compaction)).not.toContain(DRAFT)
    expect(findMediaTags(notesOf(compaction), 'agent').map((tag) => ({ id: tag.id, kept: isKeptClip(tag) }))).toStrictEqual([{ id: 'c', kept: true }])
    expect(sectionCompactionBlock(compaction.sections[0])).toMatchObject({ count: 1, dropped: 1 })
  })

  it('drops a made asset of an earlier reply that the answer has no line for, but not one that an open job of the reply uses', async () => {
    const job = jobInfo({ call: { number: 1, label: 'Make @c longer' }, inputs: ['c'] })
    const started = invokeBlock(job.id, { prompt: 'Make @c longer', intermediate: false, inputs: [{ id: 'c', kind: 'video' }] })
    const sections = [...SECTIONS.slice(0, 2), ...ASIDE, SECTIONS[2], reply('r', `I make the film longer.\n\n${started}`)]
    streamChat = answers(`${NOTES}\n\n## Assets\n@a: keep - The photo of the user.`)

    const compaction = await compactConversation(compactionInput({ sections, jobs: [job] }))

    expect(instruction().split('\n').find((line) => line.startsWith('@c '))).toMatch(/ \| open job \| -$/)
    expect(compaction.dropped.map(({ asset }) => asset.id)).toStrictEqual(['b'])
    expect([...notesAssetLines(notesOf(compaction)).keys()]).toStrictEqual(['a', 'c'])
    // The notes tell the model the inputs of the job: the block that
    // started it is gone.
    expect(notesJobLines(notesOf(compaction)).get(job.id)?.inputs).toStrictEqual(['c'])
  })

  // A stop cut the reply `r1`, and the reply `r` took its jobs: the block
  // that started the job is not in the reply's section.
  it('keeps the input of an open job that a cut reply started, and the assets that the cut reply made', async () => {
    const job = jobInfo({ call: { number: 1, label: 'Make @c longer' }, inputs: ['c'] })
    streamChat = answers(`${NOTES}\n\n## Assets\n@a: keep - The photo of the user.`)

    const compaction = await compactConversation(compactionInput({ jobs: [job], replySections: ['r1'] }))

    expect(instruction().split('\n').find((line) => line.startsWith('@c '))).toMatch(/ \| open job \| -$/)
    expect(compaction.dropped).toStrictEqual([])
    expect([...notesAssetLines(notesOf(compaction)).keys()]).toStrictEqual(['a', 'b', 'c'])
  })

  it('reads no file for the facts of an asset that the notes of the compaction before tell', async () => {
    const first = await compactConversation(compactionInput())
    const NEW = `${APP_DIR}/assets/generated/images/new.png`
    // The reply went on after the block, and a later reply runs.
    const [compacted] = first.sections
    const replied = { ...compacted, content: [textNode(`${sectionPlainText(compacted)}A new draft:\n${idImage(NEW, 'd')}`)] }
    const sections = [replied, user('u3', 'And now?'), reply('r2', '')]
    readImages = []
    native.runs = []

    await compactConversation(compactionInput({ sections, replySectionId: 'r2' }))

    expect(readImages).toStrictEqual([NEW])
    expect(programRuns('dez-ffprobe')).toStrictEqual([])
    const lines = instruction(1).split('\n')
    expect(lines.find((line) => line.startsWith('@c '))).toContain('854x480')
    expect(lines.find((line) => line.startsWith('@d '))).toContain('1000x500')
  })

  it('keeps an asset whose file Dez cannot read, with a text in place of its facts', async () => {
    native.program = async () => { throw new Error('No such program.') }

    const compaction = await compactConversation(compactionInput())

    expect([...notesAssetLines(notesOf(compaction)).keys()]).toStrictEqual(['a', 'b', 'c'])
    expect(notesAssetLines(notesOf(compaction)).get('c')?.facts).not.toContain('854x480')
  })

  it('tells the model the format, the name, and the file size of a font, that the file of a font is gone, or that Dez could not read it', async () => {
    const font = (id: string, src: string) => fontTagText({ id, type: 'font/ttf', src, name: 'Foco Bold', other: [] })
    const fonts = [font('f', STORED_FONT), font('g', `${APP_DIR}/assets/fonts/gone.ttf`), font('h', UNREAD_FONT)].join('\n')
    const sections = [user('u1', `${sectionPlainText(SECTIONS[0])}\n${fonts}`), ...SECTIONS.slice(1)]

    const compaction = await compactConversation(compactionInput({ sections }))

    const lines = instruction().split('\n')
    expect(lines.find((line) => line.startsWith('@f '))).toContain('| font | TTF, Foco Bold, 1 KB |')
    expect(lines.find((line) => line.startsWith('@g '))).toContain('| font | TTF, Foco Bold, gone: Dez does not have its file |')
    expect(lines.find((line) => line.startsWith('@h '))).toContain('| font | Dez could not read its file |')
    expect(consoleError).toHaveBeenCalledWith('Failed to read the facts of the font @h:', expect.any(Error))
    expect([...notesAssetLines(notesOf(compaction)).values()].filter(({ kind }) => kind === 'font').map(({ id }) => id)).toStrictEqual(['f', 'g', 'h'])
  })

  describe('the apps of the conversation', () => {
    // The reply `r1` wrote a file of the script app `sheet` and showed the
    // UI app `viewer`. It also names an app that has no folder.
    const sections = [
      SECTIONS[0],
      reply('r1', `A draft:\n${idImage(DRAFT, 'b')}\n${SCENE_TAG}\nI wrote /apps/sheet/main.js, and /apps/gone is no more.\n${appTagText('viewer')}`),
      ...ASIDE,
      ...SECTIONS.slice(2),
    ]
    const APPS = { ...appFiles('sheet', { 'main.js': 'export default () => 1' }), ...appFiles('viewer', {}, 'ui') }

    it('are listed in the instruction when they have a folder, and each keeps a line in the notes, which still names it', async () => {
      fakeAppFiles({ ...APPS, ...appFiles('other') })

      const compaction = await compactConversation(compactionInput({ sections }))

      expect(instruction().split('\n').filter((line) => line.startsWith('/apps/'))).toStrictEqual([
        '/apps/sheet | script | The sheet app.',
        '/apps/viewer | ui | The viewer app.',
      ])
      expect([...notesAppLines(notesOf(compaction)).values()]).toStrictEqual([
        { name: 'sheet', kind: 'script', description: 'The sheet app.' },
        { name: 'viewer', kind: 'ui', description: 'The viewer app.' },
      ])
      // The rule by which Delete Unreferenced Apps keeps an app.
      expect([...namedApps(notesOf(compaction))].sort()).toStrictEqual(['sheet', 'viewer'])
    })

    it('keep a made asset that one of their files names with its id, also when the answer drops it', async () => {
      fakeAppFiles({ ...APPS, 'apps/sheet/lib/inputs.json': '{ "images": ["@b", "@z"] }' })
      streamChat = answers(`${NOTES}\n\n## Assets\n@b: drop - An old draft.\n@c: drop - The first film.`)

      const compaction = await compactConversation(compactionInput({ sections }))

      expect(instruction().split('\n').find((line) => line.startsWith('@b '))).toMatch(/ \| file$/)
      expect(compaction.dropped.map(({ asset }) => asset.id)).toStrictEqual(['c'])
      expect([...notesAssetLines(notesOf(compaction)).keys()]).toStrictEqual(['a', 'b'])
    })

    it('stay in the notes at the next compaction, but for an app whose folder is gone', async () => {
      const files = fakeAppFiles(APPS)
      const first = await compactConversation(compactionInput({ sections }))
      for (const path of [...files.keys()]) if (path.startsWith('apps/viewer')) files.delete(path)

      const compaction = await compactConversation(later(first))

      expect([...notesAppLines(notesOf(compaction)).keys()]).toStrictEqual(['sheet'])
    })

    it('keep the lines of the notes before when Dez cannot read their folders', async () => {
      fakeAppFiles(APPS)
      const first = await compactConversation(compactionInput({ sections }))
      const failure = new Error('Permission denied (os error 13)')
      native.fileTree = () => { throw failure }

      const compaction = await compactConversation(later(first))

      expect(notesAppLines(notesOf(compaction))).toStrictEqual(notesAppLines(notesOf(first)))
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('/apps/sheet'), failure)
    })
  })

  describe('the work folder of the conversation', () => {
    it('keeps a made asset that one of its files names with its id, also when the answer drops it, and no asset that the folder of another conversation names', async () => {
      fakeAppFiles({ 'work/conversation/frames/plan.txt': 'Cut @b at 2 s.', 'work/other/plan.txt': 'Use @c.' })
      streamChat = answers(`${NOTES}\n\n## Assets\n@b: drop - An old draft.\n@c: drop - The first film.`)

      const compaction = await compactConversation(compactionInput({ sections: [...SECTIONS.slice(0, 2), ...ASIDE, ...SECTIONS.slice(2)] }))

      expect(instruction().split('\n').find((line) => line.startsWith('@b '))).toMatch(/ \| file$/)
      expect(instruction().split('\n').find((line) => line.startsWith('@c '))).toMatch(/ \| -$/)
      expect(compaction.dropped.map(({ asset }) => asset.id)).toStrictEqual(['c'])
    })

    it('fails nothing when Dez cannot read it', async () => {
      const failure = new Error('Permission denied (os error 13)')
      native.fileTree = () => { throw failure }
      streamChat = answers(`${NOTES}\n\n## Assets\n@b: drop - An old draft.\n@c: drop - The first film.`)

      const compaction = await compactConversation(compactionInput({ sections: [...SECTIONS.slice(0, 2), ...ASIDE, ...SECTIONS.slice(2)] }))

      expect(compaction.dropped.map(({ asset }) => asset.id)).toStrictEqual(['b', 'c'])
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('/work'), failure)
    })

    it('keeps no asset that only a file of its conversation history names', async () => {
      fakeAppFiles({ [HISTORY_FILE]: 'Cut @b at 2 s.' })
      streamChat = answers(`${NOTES}\n\n## Assets\n@b: drop - An old draft.\n@c: drop - The first film.`)

      const compaction = await compactConversation(compactionInput({ sections: [...SECTIONS.slice(0, 2), ...ASIDE, ...SECTIONS.slice(2)] }))

      expect(instruction().split('\n').find((line) => line.startsWith('@b '))).toMatch(/ \| -$/)
      expect(compaction.dropped.map(({ asset }) => asset.id)).toStrictEqual(['b', 'c'])
    })
  })

  describe('the conversation history', () => {
    const text = (files: Map<string, Uint8Array | null>, path: string) => new TextDecoder().decode(files.get(path) ?? undefined)

    it('saves the conversation that the compaction replaces in the work folder, and the notes name the file', async () => {
      const files = fakeAppFiles()

      const compaction = await compactConversation(compactionInput())

      const saved = text(files, HISTORY_FILE)
      for (const message of ['# Conversation history 1', 'Make it longer.', 'I look at the film first.']) expect(saved).toContain(message)
      // No path of a stored file, as in a request.
      expect(saved).not.toContain(APP_DIR)
      expect(compaction.history).toStrictEqual([{ file: HISTORY_FILE, virtual: '/work/conversation-history/compaction-001.md' }])
      expect(notesOf(compaction)).toContain('/work/conversation-history/compaction-001.md')
    })

    // The cleanups of Settings read the list: the text holds no path.
    it('lists the file name of the stored file of each asset of the replaced text', async () => {
      const files = fakeAppFiles()

      await compactConversation(compactionInput())

      const saved = text(files, HISTORY_FILE)
      expect(saved.slice(saved.indexOf('\n## Stored files of the assets\n'))).toBe('\n## Stored files of the assets\n\n@a: fox.png\n@b: draft.png\n@c: scene.mp4\n')
    })

    it('gives the next compaction the next number, saves only new turns and their stored assets, and omits the prior compaction block', async () => {
      const files = fakeAppFiles()
      const NEW_IMAGE = `${APP_DIR}/assets/images/wolf.png`
      const first = await compactConversation(compactionInput())
      const withPostReply: Section = { ...first.sections[0], content: [textNode(`${sectionPlainText(first.sections[0])}\nAdded a longer cut.`)] }

      const second = await compactConversation(compactionInput({
        sections: [withPostReply, user('u3', `And now? ${idImage(NEW_IMAGE, 'd')}`), reply('r2', '')],
        replySectionId: 'r2',
      }))

      const path = `${HISTORY_FOLDER}/compaction-002.md`
      const saved = text(files, path)
      expect(saved).toContain('## 1. Assistant\n\nAdded a longer cut.')
      expect(saved).toContain('## 2. User\n\nAnd now? ![id=d](image)')
      expect(saved).not.toContain('The user wants a fox film.')
      expect(saved).not.toContain('/work/conversation-history/compaction-001.md')
      expect(saved.slice(saved.indexOf('\n## Stored files of the assets\n'))).toBe('\n## Stored files of the assets\n\n@d: wolf.png\n')
      expect(second.history.map(({ file }) => file)).toStrictEqual([path])
      expect(notesOf(second)).toContain('/work/conversation-history/compaction-002.md')
      expect(notesOf(second)).not.toContain('compaction-001.md')
    })

    it('fails nothing when Dez cannot save it: the notes name no file, and the part that the save left is deleted', async () => {
      const failure = new Error('No space left on device (os error 28)')
      native.saveAppFile = async (file) => { if (file.path.startsWith(`${HISTORY_FOLDER}/`)) throw failure }

      const compaction = await compactConversation(compactionInput())

      expect(compaction.history).toStrictEqual([])
      expect(notesOf(compaction)).not.toContain('/work/conversation-history')
      expect(native.deletedFiles.filter(({ folder }) => !folder)).toStrictEqual([{ root: 'app', path: HISTORY_FILE, folder: false }])
      expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure)
    })

    it('is deleted when the compaction fails after the save', async () => {
      const failure = new Error('The cost cannot be read.')
      // The cost is read for the instruction, and again for the notes,
      // after the save.
      let reads = 0
      const input = compactionInput({ cost: () => { if (++reads > 1) throw failure; return cost } })

      expect(await failureOf(compactConversation(input))).toBe(failure)

      expect(native.savedFiles.map(({ file }) => file.path)).toStrictEqual([HISTORY_FILE])
      expect(native.deletedFiles.filter(({ folder }) => !folder)).toStrictEqual([{ root: 'app', path: HISTORY_FILE, folder: false }])
    })
  })

  describe('the earlier messages of the user', () => {
    const LOOK = `${APP_DIR}/assets/images/look.png`
    // Two messages of the user between the first and the final one: an
    // instruction, and thanks with an image of the user.
    const sections = [
      ...SECTIONS.slice(0, 3),
      reply('r2', 'A longer film.'),
      user('u3', `Thanks, it looks like ${idImage(LOOK, 'd')}`),
      reply('r3', 'Good.'),
      user('u4', 'Now add music.'),
      reply('r', 'I look at the film first.'),
    ]

    it('are listed in the instruction by number, each as its start, with a label in place of an image', async () => {
      await compactConversation(compactionInput({ sections }))

      expect(instruction()).toContain('u1: "Make a fox film like [image @a]"\nu2: "Make it longer."\nu3: "Thanks, it looks like [image @d]"\nThe newest message of the user is u4')
      expect(instruction()).not.toContain(APP_DIR)
    })

    it('stay in the notes word for word under their numbers when the answer keeps them, and leave the notes when it drops them, with their images kept as lines', async () => {
      streamChat = answers(`${NOTES}\n\n## User messages\nu2: keep\nu3: drop`)

      const compaction = await compactConversation(compactionInput({ sections }))

      const notes = sectionCompactionBlock(compaction.sections[0])!.notes
      expect(notesUserMessages(notes).map(({ number, text }) => [number, text])).toStrictEqual([[1, 0], [2, 2], [4, 6]].map(([number, index]) => [number, sectionPlainText(sections[index])]))
      expect(notes).toContain('Dez left out user message 3: ')
      expect(notes).not.toContain('Thanks')
      expect(notesAssetLines(notes).get('d')?.origin).toBe('from the user')
    })

    it('lose the words that a newer message replaced, with a mark that names the newer message and the saved text', async () => {
      streamChat = answers(`${NOTES}\n\n## User messages\nnewest replaces a part of u2:\nfrom: longer`)

      const compaction = await compactConversation(compactionInput({ sections }))

      const notes = sectionCompactionBlock(compaction.sections[0])!.notes
      expect(notesUserMessages(notes).find(({ number }) => number === 2)?.text)
        .toBe('Make it [Dez: user message 4 replaced this part. The old words are in the saved text of compaction 1.].')
      expect(native.savedFiles.find(({ file }) => file.path === HISTORY_FILE)?.content).toContain('Make it longer.')
    })

    it('get a mark that names no saved text when Dez cannot save it', async () => {
      native.saveAppFile = async (file) => { if (file.path.startsWith(`${HISTORY_FOLDER}/`)) throw new Error('No space left on device (os error 28)') }
      streamChat = answers(`${NOTES}\n\n## User messages\nnewest replaces a part of u2:\nfrom: longer`)

      const compaction = await compactConversation(compactionInput({ sections }))

      const notes = sectionCompactionBlock(compaction.sections[0])!.notes
      expect(notesUserMessages(notes).find(({ number }) => number === 2)?.text).toBe('Make it [Dez: user message 4 replaced this part.].')
      expect(notes).not.toContain('saved text of compaction')
    })
  })

  describe('the picture of a clip that the answer shows', () => {
    const SHOW = `${NOTES}\n\n## Assets\n@c: show - The first film.`

    it('is saved as a copy that the compaction tag names, and the tag of the clip has no kept mark', async () => {
      streamChat = answers(SHOW)

      const compaction = await compactConversation(compactionInput())

      const saved = savedPictures()
      expect(saved).toHaveLength(1)
      expect(saved[0].file.path).toMatch(SHEET_FILE)
      expect(saved[0].content).toStrictEqual(SHEET_JPEG)
      const pictures = [{ file: saved[0].file.path.slice(SHOWN_PICTURE_FOLDER.length + 1), label: expect.stringMatching(/^The frame sheet of the video clip @c.*\.$/), width: 968, height: 364, bytes: SHEET_JPEG.length }]
      expect(compaction.pictures).toStrictEqual(pictures)
      expect(sectionCompactionBlock(compaction.sections[0])?.pictures).toStrictEqual(pictures)
      expect(findMediaTags(notesOf(compaction), 'agent').map((tag) => ({ id: tag.id, kept: isKeptClip(tag) }))).toStrictEqual([{ id: 'c', kept: false }])
      expect(native.deletedFiles.filter(({ folder }) => !folder)).toStrictEqual([])
    })

    it('is not made for a clip that the answer keeps', async () => {
      streamChat = answers(`${NOTES}\n\n## Assets\n@c: keep - The first film.`)

      const compaction = await compactConversation(compactionInput())

      expect(programRuns('dez-ffmpeg')).toStrictEqual([])
      expect(savedPictures()).toStrictEqual([])
      expect(findMediaTags(notesOf(compaction), 'agent').map((tag) => isKeptClip(tag))).toStrictEqual([true])
    })

    it('is not made for a model that reads no images', async () => {
      sbp('dez.model/modelCache/applyProviderResult', model.providerId, { ok: true, models: [{ id: model.modelId, name: 'M', provider: model.providerId, imageInput: false }] })
      streamChat = answers(SHOW)

      const compaction = await compactConversation(compactionInput())

      expect(programRuns('dez-ffmpeg')).toStrictEqual([])
      expect(compaction.pictures).toStrictEqual([])
      expect(findMediaTags(notesOf(compaction), 'agent').map((tag) => isKeptClip(tag))).toStrictEqual([true])
    })

    it('is deleted when it does not fit in the picture limits of the model, and the clip is kept as text', async () => {
      // A window whose pictures can take 520 tokens, and the `show` assets
      // half of them: the frame sheet costs 455.
      sbp('dez.model/modelCache/applyProviderResult', model.providerId, { ok: true, models: [{ id: model.modelId, name: 'M', provider: model.providerId, contextWindow: 2000 }] })
      streamChat = answers(SHOW)

      const compaction = await compactConversation(compactionInput())

      const saved = savedPictures()
      expect(saved).toHaveLength(1)
      expect(native.deletedFiles.filter(({ folder }) => !folder)).toStrictEqual([{ root: 'app', path: saved[0].file.path, folder: false }])
      expect(compaction.pictures).toStrictEqual([])
      expect(sectionCompactionBlock(compaction.sections[0])?.pictures).toStrictEqual([])
      expect(findMediaTags(notesOf(compaction), 'agent').map((tag) => isKeptClip(tag))).toStrictEqual([true])
    })

    it('is left out, with the clip kept as text, when ffmpeg makes none', async () => {
      streamChat = answers(SHOW)
      native.fileBytes = () => { throw new Error('No such file.') }

      const compaction = await compactConversation(compactionInput())

      expect(savedPictures()).toStrictEqual([])
      expect(compaction.pictures).toStrictEqual([])
      expect(findMediaTags(notesOf(compaction), 'agent').map((tag) => isKeptClip(tag))).toStrictEqual([true])
    })
  })

  it('saves no image of the answer, and deletes the temp copy of its audio', async () => {
    const audio = `${CACHE_DIR}/media/answer.wav`
    streamChat = async (input) => {
      input.onSent?.()
      input.onImage({ mediaType: 'image/png', bytes: new Uint8Array([1]) })
      await input.onClip({ kind: 'audio', mediaType: 'audio/wav', src: audio, url: null, expires: '2026-11-16T00:00:00.000Z', fetchUrl: null, fetchExpires: null, jobId: null })
      input.onToken(NOTES)
    }

    const compaction = await compactConversation(compactionInput())

    expect(native.deletedFiles.filter(({ folder }) => !folder)).toStrictEqual([{ root: 'cache', path: 'media/answer.wav', folder: false }])
    expect(native.savedFiles.map(({ file }) => file)).toStrictEqual([{ root: 'app', path: HISTORY_FILE }])
    expect(compaction.sections.map(sectionPlainText).join('\n')).not.toContain('answer.wav')
  })

  describe('a compaction that fails', () => {
    it('rejects with the error of a request that failed, and counts a request that went with no known price', async () => {
      const failure = new Error('The connection broke.')
      streamChat = async (input) => {
        input.onSent?.()
        throw failure
      }

      expect(await failureOf(compactConversation(compactionInput()))).toBe(failure)

      expect(counted).toStrictEqual([null])
      expect(logRows()).toMatchObject([{ kind: 'compaction', cost: null }])
    })

    it('counts nothing for a request that did not go', async () => {
      const failure = new Error('The provider has no key.')
      streamChat = async () => { throw failure }

      expect(await failureOf(compactConversation(compactionInput()))).toBe(failure)

      expect(counted).toStrictEqual([])
      expect(logRows()).toStrictEqual([])
    })

    it.each([
      ['an empty answer', ''],
      ['an answer with only other text under the messages heading', '## User messages\nKeep them all.'],
    ])('rejects with an explained error for %s, with the request counted and no picture made', async (_name, text) => {
      streamChat = answers(text)

      const error = await failureOf(compactConversation(compactionInput()))

      expect(error).toBeInstanceOf(ExplainedError)
      expect((error as ExplainedError).explanation).toBe(NO_COMPACTION_NOTES_TEXT)
      expect(counted).toStrictEqual([0.25])
      expect(programRuns('dez-ffmpeg')).toStrictEqual([])
      expect(native.savedFiles).toStrictEqual([])
    })
  })

  describe('a stop', () => {
    it('before the compaction sends no request', async () => {
      const stop = new AbortController()
      stop.abort(STOP)

      expect(await failureOf(compactConversation(compactionInput({ signal: stop.signal })))).toBe(STOP)

      expect(chatRequests).toStrictEqual([])
      expect(readImages).toStrictEqual([])
    })

    // A request that a stop cuts off ends with no error and half an answer.
    it('while the answer comes rejects with the stop, with the request counted and no notes taken', async () => {
      const stop = new AbortController()
      streamChat = async (input) => {
        input.onSent?.()
        input.onToken('## Requirements and decisions\nThe user wa')
        stop.abort(STOP)
      }

      expect(await failureOf(compactConversation(compactionInput({ signal: stop.signal })))).toBe(STOP)

      expect(counted).toStrictEqual([null])
      expect(native.savedFiles).toStrictEqual([])
    })

    it('while ffmpeg makes the picture of a clip rejects with the stop, and saves no picture', async () => {
      const stop = new AbortController()
      streamChat = answers(`${NOTES}\n\n## Assets\n@c: show - The first film.`)
      const probe = native.program
      native.program = async (run, onOutput) => {
        if (run.tool === 'dez-ffprobe') return probe(run, onOutput)
        stop.abort(STOP)
        return { kind: 'cancelled' }
      }

      expect(await failureOf(compactConversation(compactionInput({ signal: stop.signal })))).toBe(STOP)

      expect(savedPictures()).toStrictEqual([])
    })

    it('while a picture is saved rejects with the stop, and deletes the saved copy', async () => {
      const stop = new AbortController()
      streamChat = answers(`${NOTES}\n\n## Assets\n@c: show - The first film.`)
      native.saveAppFile = async () => stop.abort(STOP)

      expect(await failureOf(compactConversation(compactionInput({ signal: stop.signal })))).toBe(STOP)

      const saved = savedPictures()
      expect(saved).toHaveLength(1)
      expect(native.deletedFiles.filter(({ folder }) => !folder)).toStrictEqual([{ root: 'app', path: saved[0].file.path, folder: false }])
    })
  })
})
