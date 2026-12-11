import { describe, expect, it } from 'vitest'
import { CONVERSATION_HISTORY_VIRTUAL_FOLDER, historyFileName } from '../tools/conversationWork'
import { jobResultState, type JobInfo } from '../tools/jobs'
import { jobInfo } from '../tools/testing'
import { COMPACTION_END_LINE, compactionBlockText, readCompactionBlock } from './compaction'
import {
  compactionNotesForPeople,
  compactionNotesParts,
  compactionNotesText,
  compactionTextForPeople,
  conversationCostText,
  markCounts,
  markText,
  messageFence,
  notesAppLines,
  notesAssetLines,
  notesCellText,
  notesFinalReply,
  notesJobLines,
  notesMessages,
  notesUserMessages,
  readMarks,
  withShortMarks,
  type NotesApp,
  type NotesAsset,
  type NotesAssetLine,
  type NotesJobLine,
  type NotesMark,
  type NotesUserMessage,
} from './compactionNotes'
import { findFontTags, fontTagTextWithKeptMark } from './fontTags'
import { findImageReferences, imageReferenceTextWithKeptMark } from './images'
import { findMediaTags, mediaTagText } from './mediaTags'
import { FOX_ORIGIN, HIDDEN_IMAGE_PATH, hiddenClip, hiddenImage, idImage, invokeBlock, messagePart, notesData, replyPart, userMessagesData } from './testing'
import { findToolBlocks, unescapedModelText } from './toolBlocks'

const REQUIREMENTS = '## Requirements and decisions'
const ASSETS = '## Assets of the conversation'
const APPS = '## Apps of the conversation'
const JOBS = '## Jobs of the reply'
const HISTORY = '## Saved text of the conversation'
const COST = '## Cost'
const USER_MESSAGES = '## User messages'
const FINAL_MESSAGE = '### Final message'
const FINAL_PAIR = '### Final message pair'
// The history file of a compaction, which turns on the sentences of the
// saved text.
const SAVED = ['/work/conversation-history/compaction-001.md']
// Headings of the notes of an older Dez.
const SUMMARY = '## Summary'
const NEXT_STEPS = '## Next steps'
const OLD_FIRST_MESSAGE = '### First message'
const OLD_MIDDLE_MESSAGES = '### Relevant middle messages'

// The heading of the earlier message `number` of the user.
function earlierHeading(number: number): string {
  return `### User message ${number}`
}

// The label line of the final message `number` of the user.
function finalLine(number: number, afterReply = false): string {
  return `User message ${number}, the final message of the user${afterReply ? ', which came after that reply' : ''}:`
}

// The number and the text of each user part of the notes `notes`.
function numberedTexts(notes: string): NotesUserMessage[] {
  return notesUserMessages(notes).map(({ number, text }) => ({ number, text }))
}

const PHOTO: NotesAsset = { id: 'a', kind: 'image', facts: 'PNG, 800x600, 120 KB', origin: 'from the user', sentence: 'The reference photo.', byReply: false, text: null }
const FRAME: NotesAsset = {
  id: 'c',
  kind: 'image',
  facts: 'PNG, 1024x768, 1.2 MB',
  origin: 'made by the model_invoke job 1 of its reply: "A cat"',
  sentence: 'The cat frame of scene 1.',
  byReply: true,
  text: hiddenImage('j-ab12', 'c'),
}
const THEME: NotesAsset = {
  id: 'd',
  kind: 'audio',
  facts: 'WAV, 8 s, 1.4 MB',
  origin: 'made by the model_invoke job 2 of its reply: "A theme"',
  sentence: 'The theme of the film.',
  byReply: false,
  text: hiddenClip('j-cd34', 'd'),
}
const FONT_PATH = '/home/u/.config/dez/assets/fonts/k3x9.ttf'
const FONT: NotesAsset = {
  id: 'f',
  kind: 'font',
  facts: 'TTF, Foco Bold, 105 KB',
  origin: 'from the user',
  sentence: 'The font of the titles.',
  byReply: false,
  text: fontTagTextWithKeptMark({ id: 'f', type: 'font/ttf', src: FONT_PATH, name: 'Foco Bold', other: [] }, true),
}

function headings(text: string): string[] {
  return text.split('\n').filter((line) => line.startsWith('## '))
}

// The headings of the parts of the messages of the user in `text`.
function messageHeadings(text: string): string[] {
  return text.split('\n').filter((line) => line.startsWith('### '))
}

// The text `text` in a code fence of `length` backticks.
function fenced(text: string, length = 3): string {
  const fence = '`'.repeat(length)
  return `${fence}\n${text}\n${fence}`
}

function lineData({ text: _text, ...line }: NotesAsset): NotesAssetLine {
  return line
}

// The line that the notes must give back for `job`, whose inputs are
// `inputs`.
function jobLine(job: JobInfo, inputs: string[] = []): NotesJobLine {
  return { id: job.id, number: job.call.number, tool: job.tool, status: job.status, result: jobResultState(job), label: job.call.label, inputs }
}

// The text of the part `heading` of the notes `text`, up to the next part
// of its level.
function partText(text: string, heading: string): string {
  const level = heading.slice(0, heading.indexOf(' ') + 1)
  const start = text.indexOf(`${heading}\n\n`) + heading.length + 2
  const end = text.indexOf(`\n\n${level}`, start)
  return text.slice(start, end < 0 ? text.length : end)
}

// The first line of each part of the notes of an older Dez, with all the
// columns in each line.
const FIRST_FORM_ASSETS_HEAD = 'Each line: @id | kind | facts | who made it | what it is, how it was made, and what a later step needs it for. '
  + 'Every id still names its image or clip. An image or a clip that these notes do not show as a picture is kept as its line only.'
const FIRST_FORM_JOBS_HEAD = 'The jobs of the reply that ran at this compaction. Each line: job id | number in the order of the starts | tool | status | result | how its call begins. '
  + 'result: `ready` means that the next jobs_wait of that reply gives it, `given` that a jobs_wait gave it, and `-` that there is none.'

describe('compactionNotesText', () => {
  it('writes the requirements of the model under their heading, then the assets, the jobs, and the cost', () => {
    const text = compactionNotesText(notesData({ assets: [FRAME], jobs: [jobInfo({})], cost: { usd: 0.25, requests: 3, unpriced: 0 } }))
    const lines = text.split('\n')

    expect(headings(text)).toStrictEqual([REQUIREMENTS, ASSETS, JOBS, COST])
    expect(lines[lines.indexOf(REQUIREMENTS) + 2]).toBe('Every frame is 16:9.')
    expect(lines.at(-1)).toContain('$0.25')
  })

  it('leaves out blank requirements with their heading, and always writes the parts of Dez', () => {
    expect(headings(compactionNotesText(notesData({ requirements: ' \n\t' })))).toStrictEqual([ASSETS, JOBS, COST])
    expect(headings(compactionNotesText(notesData({ requirements: '' })))).toStrictEqual([ASSETS, JOBS, COST])
  })

  it('names the files of the conversation history after the jobs and before the cost, and the job reader still reads the jobs', () => {
    const job = jobInfo({ status: 'finished' })
    const one = compactionNotesText(notesData({ jobs: [job], history: ['/work/conversation-history/compaction-002.md'] }))
    const parts = compactionNotesText(notesData({ history: ['/work/conversation-history/compaction-003-part-1.md', '/work/conversation-history/compaction-003-part-2.md'] }))

    expect(headings(one)).toStrictEqual([REQUIREMENTS, ASSETS, JOBS, HISTORY, COST])
    expect(partText(one, HISTORY)).toContain(' in /work/conversation-history/compaction-002.md, ')
    expect(partText(parts, HISTORY)).toContain(' in the 2 files /work/conversation-history/compaction-003-part-1.md and /work/conversation-history/compaction-003-part-2.md, ')
    expect([...notesJobLines(one).values()]).toStrictEqual([jobLine(job)])
  })

  it('keeps the reference of an image with no id in the assets part', () => {
    const path = '/home/u/.config/dez/assets/generated/images/old.png'
    const text = compactionNotesText(notesData({ unnamed: [imageReferenceTextWithKeptMark({ path, metadata: [] }, true)] }))
    const lines = text.split('\n')

    expect(findImageReferences(text, 'agent').map((reference) => reference.path)).toStrictEqual([path])
    expect(lines.findIndex((line) => line.includes(path))).toBeGreaterThan(lines.indexOf(ASSETS))
    expect(lines.findIndex((line) => line.includes(path))).toBeLessThan(lines.indexOf(JOBS))
  })

  it('puts the text of an asset alone on the line right before its line, and no text with the line of an asset in a message part', () => {
    const userImage: NotesAsset = { ...PHOTO, id: 'e', text: idImage('/home/u/.config/dez/assets/images/e.png', 'e', true) }
    const text = compactionNotesText(notesData({ assets: [PHOTO, FRAME, THEME, userImage] }))
    const lines = text.split('\n')
    const lineIndex = (id: string) => lines.findIndex((line) => line.startsWith(`@${id} | `))

    expect(lines[lineIndex(FRAME.id) - 1]).toBe(FRAME.text)
    expect(lines[lineIndex(THEME.id) - 1]).toBe(THEME.text)
    expect(lines[lineIndex(userImage.id) - 1]).toBe(userImage.text)
    expect(lines[lineIndex(PHOTO.id) - 1]).toBe('')
    expect(findImageReferences(text, 'agent').map((reference) => reference.id)).toStrictEqual([FRAME.id, userImage.id])
    expect(findMediaTags(text, 'agent').map((tag) => tag.id)).toStrictEqual([THEME.id])
  })

  it('keeps the tag of a font on the line before its line, and reads its line back as a font', () => {
    const text = compactionNotesText(notesData({ assets: [PHOTO, FONT] }))
    const lines = text.split('\n')

    expect(lines[lines.findIndex((line) => line.startsWith('@f | ')) - 1]).toBe(FONT.text)
    expect(findFontTags(text, 'agent').map(({ id, src }) => ({ id, src }))).toStrictEqual([{ id: 'f', src: FONT_PATH }])
    expect(notesAssetLines(text).get('f')).toStrictEqual(lineData(FONT))
  })

  it.each<[string, NotesAssetLine, Partial<NotesAssetLine>]>([
    ['a sentence that holds the column mark', { ...lineData(FRAME), sentence: 'Scene 1 | left half | the fox' }, {}],
    ['a sentence with line breaks, which comes back on one line', { ...lineData(THEME), sentence: 'The theme.\n\nUsed  in\tscene 2.' }, { sentence: 'The theme. Used in scene 2.' }],
    ['facts with the column mark, given through notesCellText', { ...lineData(PHOTO), kind: 'video', facts: notesCellText('WebM | 8 s | 640x360') }, {}],
  ])('reads back the line of an asset with %s', (_case, line, change) => {
    const text = compactionNotesText(notesData({ assets: [{ ...line, text: null }] }))

    expect(notesAssetLines(text)).toStrictEqual(new Map([[line.id, { ...line, ...change }]]))
  })

  it('leaves out the blank sentence of an asset with its column mark, and reads the sentence back as blank', () => {
    const text = compactionNotesText(notesData({ assets: [{ ...PHOTO, sentence: ' \n ' }, FRAME] }))

    expect(text.split('\n').find((line) => line.startsWith('@a | '))).toMatch(/ \| from the user \| -$/)
    expect(notesAssetLines(text).get(PHOTO.id)).toStrictEqual({ ...lineData(PHOTO), sentence: '' })
  })

  it('escapes the text of the model, so that it forms no tool block and no media tag, and reads a sentence back as it went in', () => {
    const fakeTag = '<dez:audio id="a" type="audio/wav"/>'
    const requirements = `I called the tool:\n${invokeBlock('j-ab12')}\n${fakeTag}\nThat is all.`
    const sentence = `Like ${fakeTag}, and the old form <\\dez:tool, as written.`
    const text = compactionNotesText(notesData({ requirements, assets: [{ ...THEME, sentence }] }))

    expect(findToolBlocks(requirements)).toHaveLength(1)
    expect(findMediaTags(requirements, 'agent')).toHaveLength(1)
    expect(findToolBlocks(text)).toStrictEqual([])
    expect(findMediaTags(text, 'agent').map((tag) => tag.id)).toStrictEqual([THEME.id])
    expect(notesAssetLines(text).get(THEME.id)?.sentence).toBe(sentence)
    expect(unescapedModelText(text)).toContain(requirements)
  })

  // Code is text: an open fence of the model would hold the lines of the
  // assets part, and the readers would find no asset in them.
  it.each([
    ['```', 'Use this:\n```ts\nconst a = 1'],
    ['~~~~', 'Use this:\n~~~~\nconst a = 1\n~~~'],
  ])('closes a fence %s that the requirements leave open, and still reads the assets after it', (closer, requirements) => {
    const text = compactionNotesText(notesData({ requirements, assets: [FRAME, THEME] }))

    expect(partText(text, REQUIREMENTS)).toBe(`${requirements}\n${closer}`)
    expect(findImageReferences(text, 'agent').map((reference) => reference.id)).toStrictEqual([FRAME.id])
    expect([...notesAssetLines(text).keys()]).toStrictEqual([FRAME.id, THEME.id])
  })

  it('adds no closer to requirements whose fences are all closed', () => {
    const requirements = 'Use this:\n```ts\nconst a = 1\n```'

    expect(partText(compactionNotesText(notesData({ requirements })), REQUIREMENTS)).toBe(requirements)
  })
})

describe('notesAssetLines', () => {
  it('reads only the assets part of Dez when the requirements of the model have a part with the same heading', () => {
    const requirements = `Done.\n\n${ASSETS}\n\n@z | image | PNG, 10x10, 1 KB | from the user | A line of the model.`

    expect([...notesAssetLines(compactionNotesText(notesData({ requirements, assets: [PHOTO] }))).keys()]).toStrictEqual([PHOTO.id])
    // Also with no asset: a line of a model never gives an origin.
    expect([...notesAssetLines(compactionNotesText(notesData({ requirements }))).keys()]).toStrictEqual([])
  })

  it('takes the last of two lines with one id', () => {
    const text = compactionNotesText(notesData({ assets: [PHOTO, { ...PHOTO, sentence: 'The second photo.' }] }))

    expect(notesAssetLines(text)).toStrictEqual(new Map([[PHOTO.id, { ...lineData(PHOTO), sentence: 'The second photo.' }]]))
  })

  it('skips a line with only two cells after the id', () => {
    const text = `${ASSETS}\n\n${FIRST_FORM_ASSETS_HEAD}\n\n@b | image | PNG, 10x10, 1 KB\n\n@c | image | PNG, 10x10, 1 KB | from the user`

    expect(notesAssetLines(text)).toStrictEqual(new Map([['c', { id: 'c', kind: 'image', facts: 'PNG, 10x10, 1 KB', origin: 'from the user', sentence: '', byReply: false }]]))
  })

  it('tells a kind and an origin that every asset has in a line each, and gives every column back', () => {
    const assets = [PHOTO, { ...PHOTO, id: 'b', facts: 'JPEG, 640x480, 80 KB', sentence: 'The sky.' }, { ...PHOTO, id: 'e', facts: 'PNG, 10x10, 1 KB', sentence: '' }]
    const text = compactionNotesText(notesData({ assets }))

    // The reply column stays in the rows: its line in the head would make
    // the text of three rows longer.
    expect(partText(text, ASSETS)).toBe([
      'Every id still names its asset. An asset that these notes do not show as a picture is kept as its line only. '
      + 'Each line: @id | facts | made by the reply that ran at this compaction | what it is, how it was made, and what a later step needs it for.',
      'Each asset is an image.',
      'Each asset is from the user.',
      '',
      '@a | PNG, 800x600, 120 KB | - | The reference photo.',
      '',
      '@b | JPEG, 640x480, 80 KB | - | The sky.',
      '',
      '@e | PNG, 10x10, 1 KB | -',
    ].join('\n'))
    expect([...notesAssetLines(text).values()]).toStrictEqual(assets.map(lineData))
  })

  it.each<[string, NotesAsset[]]>([
    ['one asset', [FRAME]],
    ['assets of the user and made ones', [PHOTO, FRAME, THEME, { ...FRAME, id: 'f', facts: 'PNG, 640x480, 300 KB', text: hiddenImage('j-ef56', 'f') }]],
    ['no asset', []],
  ])('gives every column of each asset back, for %s', (_case, assets) => {
    expect([...notesAssetLines(compactionNotesText(notesData({ assets }))).values()]).toStrictEqual(assets.map(lineData))
  })
})

describe('notesAppLines', () => {
  const SHEET: NotesApp = { name: 'contact-sheet', kind: 'script', description: 'Makes a contact sheet of images.' }
  const TIMER: NotesApp = { name: 'timer_2', kind: 'ui', description: 'A timer | with laps.' }
  const BROKEN: NotesApp = { name: 'x', kind: '?', description: '(no manifest.json)' }

  it('reads back the name, the kind, and the description of each app, from a part between the assets and the jobs', () => {
    const text = compactionNotesText(notesData({ assets: [PHOTO], apps: [SHEET, TIMER, BROKEN], jobs: [jobInfo({})] }))

    expect(headings(text)).toStrictEqual([REQUIREMENTS, ASSETS, APPS, JOBS, COST])
    expect(partText(text, APPS).split('\n')).toContain('/apps/contact-sheet | script | Makes a contact sheet of images.')
    expect(notesAppLines(text)).toStrictEqual(new Map([[SHEET.name, SHEET], [TIMER.name, TIMER], [BROKEN.name, BROKEN]]))
    // The lines of the other parts read as before.
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(text).keys()]).toStrictEqual(['j-aaaa'])
  })

  it('reads a blank description back as blank, and a description on two lines as one line', () => {
    const text = compactionNotesText(notesData({ apps: [{ ...SHEET, description: '' }, { ...TIMER, description: 'A timer.\nWith laps.' }] }))

    expect([...notesAppLines(text).values()]).toStrictEqual([{ ...SHEET, description: '' }, { ...TIMER, description: 'A timer. With laps.' }])
  })

  // A request sends the notes with the escape of model text removed, so a
  // description that holds an escaped form must go out as it was written.
  it('reads a description with the start of a tag of Dez, plain or escaped, back as it went in, and sends it so', () => {
    const description = 'Plays <dez:audio id="a" type="audio/wav"/>, and the old form <\\dez:tool, as written.'
    const text = compactionNotesText(notesData({ apps: [{ ...SHEET, description }] }))

    expect(notesAppLines(text).get(SHEET.name)?.description).toBe(description)
    expect(unescapedModelText(text)).toContain(`/apps/contact-sheet | script | ${description}`)
  })

  it('reads no app line of a model: a part with the heading in the requirements is text', () => {
    const copied = `Done.\n\n${ASSETS}\n\nNone.\n\n${APPS}\n\nEach line: app | kind | description.\n\n/apps/model-line | script | A line of the model.`

    expect([...notesAppLines(compactionNotesText(notesData({ requirements: copied }))).keys()]).toStrictEqual([])
    expect([...notesAppLines(compactionNotesText(notesData({ requirements: copied, apps: [SHEET] }))).keys()]).toStrictEqual([SHEET.name])
  })

  it('gives no app for notes with no apps part', () => {
    expect(notesAppLines(compactionNotesText(notesData({ assets: [PHOTO] }))).size).toBe(0)
  })
})

describe('notesJobLines', () => {
  it('reads back the number, the tool, the status, the result, and the label of each job', () => {
    const jobs = [
      jobInfo({ id: 'j-aaaa', status: 'running', call: { number: 1, label: 'A fox | a dog' } }),
      jobInfo({ id: 'j-bbbb', status: 'finished', call: { number: 2, label: '' } }),
      jobInfo({ id: 'j-cccc', tool: 'video', status: 'failed', delivered: true, call: { number: 3, label: 'join_clips @c @d' } }),
      jobInfo({ id: 'j-dddd', status: 'timed out', call: { number: 4, label: 'Rain\nat night' } }),
      jobInfo({ id: 'j-eeee', status: 'stopped', call: { number: 12, label: 'Show <dez:audio id="a" type="audio/wav"/>' } }),
      jobInfo({ id: 'j-ffff', status: 'cancelled', call: { number: 13, label: 'A wrong cat' } }),
    ]
    const text = compactionNotesText(notesData({ jobs }))

    expect([...notesJobLines(text).values()]).toStrictEqual([
      { id: 'j-aaaa', number: 1, tool: 'model_invoke', status: 'running', result: '-', label: 'A fox | a dog', inputs: [] },
      { id: 'j-bbbb', number: 2, tool: 'model_invoke', status: 'finished', result: 'ready', label: '', inputs: [] },
      { id: 'j-cccc', number: 3, tool: 'video', status: 'failed', result: 'given', label: 'join_clips @c @d', inputs: [] },
      { id: 'j-dddd', number: 4, tool: 'model_invoke', status: 'timed out', result: 'ready', label: 'Rain at night', inputs: [] },
      { id: 'j-eeee', number: 12, tool: 'model_invoke', status: 'stopped', result: '-', label: 'Show <dez:audio id="a" type="audio/wav"/>', inputs: [] },
      { id: 'j-ffff', number: 13, tool: 'model_invoke', status: 'cancelled', result: '-', label: 'A wrong cat', inputs: [] },
    ])
    // A blank label is written as `-`.
    expect(text.split('\n').find((line) => line.startsWith('j-bbbb '))).toMatch(/ \| -$/)
  })

  it.each<[string, Map<string, string[]>]>([
    ['inputs that differ, and a job with none', new Map([['j-aaaa', ['a', 'b']], ['j-bbbb', ['c']]])],
    ['one input that every job has', new Map([['j-aaaa', ['a']], ['j-bbbb', ['a']], ['j-cccc', ['a']]])],
  ])('reads back the inputs of each open job, for %s', (_case, jobInputs) => {
    const jobs = [
      jobInfo({ id: 'j-aaaa', call: { number: 1, label: 'Make @a run to @b' } }),
      jobInfo({ id: 'j-bbbb', status: 'finished', call: { number: 2, label: 'Make @c jump' } }),
      jobInfo({ id: 'j-cccc', call: { number: 3, label: 'Rain' } }),
    ]
    const text = compactionNotesText(notesData({ jobs, jobInputs }))

    expect([...notesJobLines(text).values()]).toStrictEqual(jobs.map((one) => jobLine(one, jobInputs.get(one.id))))
  })

  it('reads only the jobs part of Dez when the requirements of the model have a part with the same heading', () => {
    const requirements = `Done.\n\n${JOBS}\n\nj-zzzz | 9 | model_invoke | running | - | A line of the model`

    expect([...notesJobLines(compactionNotesText(notesData({ requirements, jobs: [jobInfo({ status: 'finished' })] }))).keys()]).toStrictEqual(['j-aaaa'])
    expect([...notesJobLines(compactionNotesText(notesData({ requirements }))).keys()]).toStrictEqual([])
  })

  // The case of the user: 28 model_invoke jobs and a video job, which all
  // finished, and whose results a jobs_wait gave.
  it('tells the status and the result that every job has in a line each, and splits the jobs at the change of their tool, with the range of their numbers', () => {
    const done = { status: 'finished', delivered: true } as const
    const sheets = Array.from({ length: 28 }, (_, index) => jobInfo({ ...done, id: `j-s${index + 1}`, call: { number: index + 1, label: `Character sheet ${index + 1}` } }))
    const jobs = [...sheets, jobInfo({ ...done, id: 'j-film', tool: 'video', call: { number: 29, label: 'join_clips @a @b' } })]
    const text = compactionNotesText(notesData({ jobs }))

    expect(partText(text, JOBS)).toBe([
      'The jobs of the reply that ran at this compaction, in the order of their starts. Each line: job id | how its call begins.',
      'Each job finished.',
      'A jobs_wait of that reply gave the result of each job.',
      'No open job had an input.',
      '',
      'Jobs 1 to 28, tool model_invoke:',
      ...sheets.map(({ id, call }) => `${id} | ${call.label}`),
      '',
      'Job 29, tool video:',
      'j-film | join_clips @a @b',
    ].join('\n'))
    expect([...notesJobLines(text).values()]).toStrictEqual(jobs.map((one) => jobLine(one)))
  })

  it('keeps the numbers in the rows when they have a gap, and the tool when it changes at every row', () => {
    const tools = ['model_invoke', 'video', 'model_invoke', 'audio']
    const jobs = [1, 2, 4, 5].map((number, index) => jobInfo({ id: `j-${number}`, tool: tools[index], status: 'finished', call: { number, label: `Call ${number}` } }))
    const text = compactionNotesText(notesData({ jobs }))

    expect(partText(text, JOBS).split('\n').slice(-4)).toStrictEqual(jobs.map(({ id, tool, call }) => `${id} | ${call.number} | ${tool} | ${call.label}`))
    expect([...notesJobLines(text).values()]).toStrictEqual(jobs.map((one) => jobLine(one)))
  })

  it('explains only the results that the rows hold', () => {
    const jobs = [jobInfo({ id: 'j-a', status: 'finished', call: { number: 1, label: 'A' } }), jobInfo({ id: 'j-b', call: { number: 2, label: 'B' } })]
    const head = partText(compactionNotesText(notesData({ jobs })), JOBS).split('\n')[0]

    expect(head).toContain('`ready`')
    expect(head).toContain('`-`')
    expect(head).not.toContain('`given`')
  })

  it.each<[string, JobInfo[]]>([
    ['one job', [jobInfo({ status: 'finished', call: { number: 1, label: 'A cat' } })]],
    ['a label with the column mark, a blank label, and a job that runs', [
      jobInfo({ id: 'j-a', status: 'finished', delivered: true, call: { number: 1, label: 'A fox | a dog' } }),
      jobInfo({ id: 'j-b', status: 'finished', delivered: true, call: { number: 2, label: '' } }),
      jobInfo({ id: 'j-c', call: { number: 3, label: 'Rain' } }),
    ]],
    ['a status and a result that change in a few runs', [
      ...[1, 2, 3].map((number) => jobInfo({ id: `j-${number}`, status: 'failed', delivered: true, call: { number, label: `Try ${number}` } })),
      ...[4, 5, 6].map((number) => jobInfo({ id: `j-${number}`, status: 'finished', call: { number, label: `Try ${number}` } })),
    ]],
    ['jobs that start at 7', [7, 8, 9].map((number) => jobInfo({ id: `j-${number}`, tool: 'audio', call: { number, label: 'A song' } }))],
  ])('gives every column of each job back, for %s', (_case, jobs) => {
    expect([...notesJobLines(compactionNotesText(notesData({ jobs }))).values()]).toStrictEqual(jobs.map((one) => jobLine(one)))
  })
})

describe('the notes of an older Dez', () => {
  const text = [
    ASSETS,
    '',
    FIRST_FORM_ASSETS_HEAD,
    '',
    hiddenImage('j-aaaa', 'b'),
    `@b | image | PNG, 1024x768, 1.2 MB | ${FOX_ORIGIN} | The fox | scene 1.`,
    '',
    '@a | image | PNG, 800x600, 120 KB | from the user',
    '',
    JOBS,
    '',
    FIRST_FORM_JOBS_HEAD,
    '',
    'j-zzzz | 1 | video | running | - | -',
    'j-aaaa | 2 | model_invoke | finished | given | A red fox',
  ].join('\n')

  it('reads each asset line and each job line of the form with all the columns in each line', () => {
    expect([...notesAssetLines(text).values()]).toStrictEqual([
      { id: 'b', kind: 'image', facts: 'PNG, 1024x768, 1.2 MB', origin: FOX_ORIGIN, sentence: 'The fox | scene 1.', byReply: false },
      { id: 'a', kind: 'image', facts: 'PNG, 800x600, 120 KB', origin: 'from the user', sentence: '', byReply: false },
    ])
    expect([...notesJobLines(text).values()]).toStrictEqual([
      { id: 'j-zzzz', number: 1, tool: 'video', status: 'running', result: '-', label: '', inputs: [] },
      { id: 'j-aaaa', number: 2, tool: 'model_invoke', status: 'finished', result: 'given', label: 'A red fox', inputs: [] },
    ])
  })

  // The form of the Dez before the reply column and the inputs column: a
  // value that every row has is in a line of its own.
  const SHARED_FORM = [
    ASSETS,
    '',
    'Every id still names its image or clip. An image or a clip that these notes do not show as a picture is kept as its line only. '
    + 'Each line: @id | facts | what it is, how it was made, and what a later step needs it for.',
    'Each asset is an image.',
    'Each asset is from the user.',
    '',
    '@a | PNG, 800x600, 120 KB | The reference photo.',
    '',
    JOBS,
    '',
    'The jobs of the reply that ran at this compaction, in the order of their starts. Each line: job id | how its call begins.',
    'Each job finished.',
    'A jobs_wait of that reply gave the result of each job.',
    '',
    'Jobs 1 to 2, tool model_invoke:',
    'j-aaaa | A red fox',
    'j-bbbb | A hare',
  ].join('\n')

  it('reads each asset line and each job line of the form with shared values', () => {
    expect([...notesAssetLines(SHARED_FORM).values()]).toStrictEqual([
      { id: 'a', kind: 'image', facts: 'PNG, 800x600, 120 KB', origin: 'from the user', sentence: 'The reference photo.', byReply: false },
    ])
    expect([...notesJobLines(SHARED_FORM).values()]).toStrictEqual([
      { id: 'j-aaaa', number: 1, tool: 'model_invoke', status: 'finished', result: 'given', label: 'A red fox', inputs: [] },
      { id: 'j-bbbb', number: 2, tool: 'model_invoke', status: 'finished', result: 'given', label: 'A hare', inputs: [] },
    ])
  })

  // The layout of the Dez before the part of the messages of the user: the
  // first message before the three parts of the model, and the newest one
  // after the cost.
  const MESSAGES_AROUND = [
    `## First message of the user\n\n${messagePart('Make a fox.')}`,
    `${SUMMARY}\n\nThe user wants a short fox film.`,
    `${REQUIREMENTS}\n\nEvery frame is 16:9.`,
    `${NEXT_STEPS}\n\nMake scene 2.`,
    compactionNotesText(notesData({ requirements: '', assets: [PHOTO], jobs: [jobInfo({})] })),
    `## Newest message of the user\n\n${messagePart('Go on.')}`,
  ].join('\n\n')

  it('reads the message parts in order, numbered by place, and the lines of Dez of the layout with the messages of the user around the other parts', () => {
    expect(numberedTexts(MESSAGES_AROUND)).toStrictEqual([{ number: 1, text: 'Make a fox.' }, { number: 2, text: 'Go on.' }])
    expect([...notesAssetLines(MESSAGES_AROUND).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(MESSAGES_AROUND).keys()]).toStrictEqual(['j-aaaa'])
  })

  // The layout of the Dez before the numbers: the first message, the
  // middle messages that the model kept after the line of the count of
  // the left-out ones, and the final message pair.
  const BEFORE_NUMBERS = [
    compactionNotesText(notesData({ assets: [PHOTO] })),
    USER_MESSAGES,
    OLD_FIRST_MESSAGE,
    messagePart('Make a fox.'),
    OLD_MIDDLE_MESSAGES,
    'Dez left out 2 other messages of the user here: the work at hand no longer needed their words.',
    messagePart('Use my photo.'),
    FINAL_PAIR,
    'The last reply of the assistant before the final message of the user, with its tool calls left out:',
    replyPart('Shall I make it run?'),
    'The final message of the user, which came after that reply:',
    messagePart('Yes.'),
  ].join('\n\n')

  it('numbers the parts of the layout before the numbers by place, and gives the final part the count of every message up to it', () => {
    expect(numberedTexts(BEFORE_NUMBERS)).toStrictEqual([
      { number: 1, text: 'Make a fox.' },
      { number: 2, text: 'Use my photo.' },
      { number: 5, text: 'Yes.' },
    ])
    expect(notesFinalReply(BEFORE_NUMBERS)).toBe('Shall I make it run?')
    expect([...notesAssetLines(BEFORE_NUMBERS).keys()]).toStrictEqual([PHOTO.id])
  })

  it('gives each message part of that layout in a code fence for people', () => {
    const people = compactionNotesForPeople(MESSAGES_AROUND, 'agent')

    expect(people.startsWith(`## First message of the user\n\n${fenced('Make a fox.')}\n\n${SUMMARY}\n\n`)).toBe(true)
    expect(people.endsWith(`## Newest message of the user\n\n${fenced('Go on.')}`)).toBe(true)
  })
})

describe('conversationCostText', () => {
  const numbers = (text: string) => text.match(/\d+(?:\.\d+)?/g) ?? []

  it('says none for no cost and for no request', () => {
    for (const cost of [undefined, { usd: 0, requests: 0, unpriced: 0 }]) {
      const text = conversationCostText(cost, 'so far')

      expect(text).toContain('so far')
      expect(text).toContain('none')
      expect(numbers(text)).toStrictEqual([])
    }
  })

  it('says unknown, with the count of the requests, when no request has a known price', () => {
    const text = conversationCostText({ usd: 0, requests: 3, unpriced: 3 }, 'so far')

    expect(text).toContain('unknown')
    expect(text).not.toContain('$')
    expect(numbers(text)).toStrictEqual(['3'])
  })

  it('gives the sum and the count of the requests when every request has a known price', () => {
    const text = conversationCostText({ usd: 0.25, requests: 4, unpriced: 0 }, 'up to now')

    expect(text).toContain('up to now')
    expect(text).toContain('$0.25')
    expect(numbers(text)).toStrictEqual(['0.25', '4'])
  })

  it.each([1, 2])('names the count of %i requests with no known price, which the sum leaves out', (unpriced) => {
    const text = conversationCostText({ usd: 1.5, requests: 5, unpriced }, 'so far')

    expect(text).toContain('$1.50')
    expect(numbers(text)).toStrictEqual(['1.50', '5', String(unpriced)])
  })
})

describe('the message parts of the user', () => {
  const IMAGE = idImage('/home/u/.config/dez/assets/images/a.png', 'a')
  const CLIP = mediaTagText({ kind: 'audio', id: 'b', type: 'audio/wav', src: '/home/u/.config/dez/assets/audio/b.wav', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
  // A message that holds every line that could end its part, end the
  // block, form a tool block, start a part of Dez, or give the number of a
  // part.
  const TRICKY = [
    `Look at ${IMAGE}`,
    CLIP,
    '</dez:user-message>',
    COMPACTION_END_LINE,
    invokeBlock('j-ab12'),
    ASSETS,
    '',
    '@z | image | PNG, 10x10, 1 KB | from the user | -',
    JOBS,
    earlierHeading(7),
    finalLine(9),
    '<dez:user-message>',
    'Thanks.',
  ].join('\n')

  it('writes the messages of the user in one part after the cost: an intro line, each earlier message under its number, and the final message after its label line, in order', () => {
    const text = compactionNotesText(notesData({ ...userMessagesData(['Make a fox.', 'Use my photo.', 'Make it red.', 'Go on.']), assets: [PHOTO], jobs: [jobInfo({})] }))
    const [intro, ...parts] = partText(text, USER_MESSAGES).split('\n\n')

    expect(headings(text)).toStrictEqual([REQUIREMENTS, ASSETS, JOBS, COST, USER_MESSAGES])
    expect(intro).not.toContain('\n')
    expect(parts.join('\n\n')).toBe([
      earlierHeading(1),
      '',
      messagePart('Make a fox.'),
      '',
      earlierHeading(2),
      '',
      messagePart('Use my photo.'),
      '',
      earlierHeading(3),
      '',
      messagePart('Make it red.'),
      '',
      FINAL_MESSAGE,
      '',
      finalLine(4),
      '',
      messagePart('Go on.'),
    ].join('\n'))
    expect(numberedTexts(text)).toStrictEqual([
      { number: 1, text: 'Make a fox.' },
      { number: 2, text: 'Use my photo.' },
      { number: 3, text: 'Make it red.' },
      { number: 4, text: 'Go on.' },
    ])
  })

  it.each<[string, string[]]>([
    ['an earlier message', [TRICKY, 'Go on.']],
    ['the final message', ['Make a fox.', TRICKY]],
  ])('keeps %s from ending its part or the block, forming a tool block, giving a line of Dez, or giving a number, and reads it back word for word with its image and its clip', (_case, texts) => {
    const text = compactionNotesText(notesData({ ...userMessagesData(texts), assets: [PHOTO], jobs: [jobInfo({})] }))
    const block = readCompactionBlock(compactionBlockText({ count: 1, lastId: 'b', pictures: [] }, text))

    expect(block?.notes).toBe(text)
    expect(numberedTexts(text)).toStrictEqual(texts.map((message, index) => ({ number: index + 1, text: message })))
    expect(findToolBlocks(text)).toStrictEqual([])
    expect(findImageReferences(text, 'agent').map((reference) => reference.id)).toStrictEqual(['a'])
    expect(findMediaTags(text, 'agent').map((tag) => tag.id)).toStrictEqual(['b'])
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(text).keys()]).toStrictEqual(['j-aaaa'])
  })

  it('writes only the final message when the notes keep no earlier message', () => {
    const text = compactionNotesText(notesData(userMessagesData(['Make a fox.'])))

    expect(messageHeadings(text)).toStrictEqual([FINAL_MESSAGE])
    expect(partText(text, FINAL_MESSAGE)).toBe(`${finalLine(1)}\n\n${messagePart('Make a fox.')}`)
    expect(numberedTexts(text)).toStrictEqual([{ number: 1, text: 'Make a fox.' }])
  })

  it.each<[string, number[], string, number[]]>([
    ['one message', [2], 'Dez left out user message 2: ', [1, 3, 4]],
    ['two messages', [1, 3], 'Dez left out user messages 1 and 3: ', [2, 4, 5]],
    ['a run of three as a range, and a lone number', [1, 2, 3, 5], 'Dez left out user messages 1 to 3 and 5: ', [4, 6, 7]],
    ['a run of two as two numbers, and a range', [2, 3, 5, 6, 7], 'Dez left out user messages 2, 3, and 5 to 7: ', [1, 4, 8]],
  ])('lists the numbers of the left-out messages on one line before the final message, for %s', (_case, leftOut, start, numbers) => {
    const data = userMessagesData(['Make a fox.', 'Use my photo.', 'Go on.'], leftOut)
    const parts = partText(compactionNotesText(notesData({ ...data, history: SAVED })), USER_MESSAGES).split('\n\n')
    const line = parts[parts.indexOf(FINAL_MESSAGE) - 1]
    const unsaved = partText(compactionNotesText(notesData(data)), USER_MESSAGES).split('\n\n')

    expect(line.startsWith(start)).toBe(true)
    expect(line).not.toContain('\n')
    expect(line).toMatch(/ The saved text of the conversation holds (it|them) whole, but for what an earlier compaction took out when Dez saved no text\.$/)
    expect(unsaved[unsaved.indexOf(FINAL_MESSAGE) - 1]).not.toContain('saved text')
    expect(numberedTexts(compactionNotesText(notesData(data))).map(({ number }) => number)).toStrictEqual(numbers)
  })

  // A compaction before this one can have saved no text (an older Dez, a
  // save that failed), so the sentence does not claim every message.
  it('tells in the intro that the saved text holds the messages whole, but for what a compaction with no saved text took out, only when Dez saved one', () => {
    const intro = (history: readonly string[]) => partText(compactionNotesText(notesData({ ...userMessagesData(['Make a fox.', 'Go on.']), history })), USER_MESSAGES).split('\n\n')[0]

    expect(intro(SAVED)).toContain('The saved text of the conversation holds the messages whole, under the heading "User message <n>", but for what an earlier compaction took out when Dez saved no text.')
    expect(intro([])).not.toContain('saved text')
  })

  it('writes no part for a conversation with no message of the user', () => {
    const text = compactionNotesText(notesData({}))

    expect(headings(text)).toStrictEqual([REQUIREMENTS, ASSETS, JOBS, COST])
    expect(messageHeadings(text)).toStrictEqual([])
    expect(notesMessages(text)).toStrictEqual([])
  })

  it('reads a part with no end line up to the end of the notes', () => {
    const text = `${REQUIREMENTS}\n\nDone.\n\n${USER_MESSAGES}\n\n${FINAL_MESSAGE}\n\n${finalLine(3)}\n\n<dez:user-message>\nGo on.\nAnd on.`

    expect(numberedTexts(text)).toStrictEqual([{ number: 3, text: 'Go on.\nAnd on.' }])
  })

  it('numbers the parts by place when the numbers of their lines do not go up', () => {
    const text = compactionNotesText(notesData({ earlierMessages: [{ number: 4, text: 'Make a fox.' }], finalMessage: { number: 2, text: 'Go on.' } }))

    expect(numberedTexts(text)).toStrictEqual([{ number: 1, text: 'Make a fox.' }, { number: 2, text: 'Go on.' }])
  })
})

describe('the marks of Dez', () => {
  const MARKS: Pick<NotesMark, 'source' | 'compaction'>[] = [
    { source: 3, compaction: 2 },
    { source: 3, compaction: null },
    { source: null, compaction: 2 },
    { source: null, compaction: null },
  ]

  it.each(MARKS)('reads back the mark %o at its place in a text', (mark) => {
    const text = `Verse 1:\n${markText(mark)}\nChorus.`

    expect(readMarks(text)).toStrictEqual([{ ...mark, from: 9, to: 9 + markText(mark).length }])
    expect(withShortMarks(text)).toBe('Verse 1:\n[…]\nChorus.')
  })

  it('reads no mark from a text that is only like one', () => {
    expect(readMarks('[Dez: user message x replaced this part.] [Dez: cut words.] [dez: user message 3 replaced this part.]')).toStrictEqual([])
  })

  it('counts a mark of a cut always, and a mark of a replacement only when it names a newer message that the notes know', () => {
    const known = new Set([1, 3, 5])
    const mark = (source: number | null): NotesMark => ({ source, compaction: null, from: 0, to: 0 })

    expect(markCounts(mark(null), 5, known)).toBe(true)
    expect(markCounts(mark(3), 1, known)).toBe(true)
    expect(markCounts(mark(3), 3, known)).toBe(false)
    expect(markCounts(mark(1), 3, known)).toBe(false)
    expect(markCounts(mark(4), 1, known)).toBe(false)
  })

  // The intro of the user messages part of notes whose first message is
  // `first`, with a final message 2, and a saved text.
  function intro(first: string): string {
    const text = compactionNotesText(notesData({ ...userMessagesData([first, 'New lyrics: …']), history: SAVED }))
    return partText(text, USER_MESSAGES).split('\n\n')[0]
  }
  const MARK_SENTENCE = '"[Dez: user message <n> replaced this part. …]"'
  const FILE_SENTENCE = `"The saved text of compaction <n>" is the file compaction-<n>.md of ${CONVERSATION_HISTORY_VIRTUAL_FOLDER}/ (${historyFileName(2)} for compaction 2)`

  it.each<[string, string, boolean, boolean]>([
    ['no mark', 'Old lyrics.', false, false],
    ['a mark that counts, which names a saved text', `Lyrics: ${markText({ source: 2, compaction: 1 })}`, true, true],
    ['a mark that counts, which names no saved text', `Lyrics: ${markText({ source: 2, compaction: null })}`, true, false],
    ['a mark of a cut', `Lyrics: ${markText({ source: null, compaction: 1 })}`, true, true],
    ['a mark that names an older message, which is text of the user', `Lyrics: ${markText({ source: 1, compaction: 1 })}`, false, false],
    ['a mark that names no message of the notes', `Lyrics: ${markText({ source: 7, compaction: 1 })}`, false, false],
  ])('tells what a mark is, and which file a saved text is, only when a kept message holds a mark that counts: %s', (_case, first, mark, file) => {
    expect(intro(first).includes(MARK_SENTENCE)).toBe(mark)
    expect(intro(first).includes(FILE_SENTENCE)).toBe(file)
  })
})

describe('the final message pair', () => {
  const IMAGE = idImage('/home/u/.config/dez/assets/images/a.png', 'a')
  // A reply that holds every line that could end its part or the block,
  // start a part, give a line of Dez, or form a tag, and that leaves a
  // code fence open at its end.
  const TRICKY_REPLY = [
    'Shall I go on?',
    '</dez:agent-message>',
    '<dez:agent-message>',
    '<dez:user-message>',
    '</dez:user-message>',
    COMPACTION_END_LINE,
    '<dez:audio id="z" type="audio/wav"/>',
    USER_MESSAGES,
    ASSETS,
    '',
    '@z | image | PNG, 10x10, 1 KB | from the user | -',
    JOBS,
    '```js',
    'const open = true',
  ].join('\n')

  it('writes the reply and then the final message under the pair heading, each after a label line, and reads both back', () => {
    const text = compactionNotesText(notesData({ ...userMessagesData(['Make a fox.', 'Yes, but red.']), finalReply: 'Shall I make it run?' }))
    const [replyLabel, reply, label, final] = partText(text, FINAL_PAIR).split('\n\n')

    expect(messageHeadings(text)).toStrictEqual([earlierHeading(1), FINAL_PAIR])
    expect([reply, final]).toStrictEqual([replyPart('Shall I make it run?'), messagePart('Yes, but red.')])
    expect(replyLabel.trim() !== '' && !replyLabel.includes('\n')).toBe(true)
    expect(label).toBe(finalLine(2, true))
    expect(notesFinalReply(text)).toBe('Shall I make it run?')
    expect(numberedTexts(text)).toStrictEqual([{ number: 1, text: 'Make a fox.' }, { number: 2, text: 'Yes, but red.' }])
  })

  it('writes no reply with no final message', () => {
    const text = compactionNotesText(notesData({ finalReply: 'Shall I make it run?' }))

    expect(messageHeadings(text)).toStrictEqual([])
    expect(text).not.toContain('Shall I make it run?')
    expect(notesFinalReply(text)).toBeNull()
  })

  it('reads no reply from notes with no reply part', () => {
    expect(notesFinalReply(compactionNotesText(notesData(userMessagesData(['Make a fox.', 'Go on.']))))).toBeNull()
  })

  it('keeps a reply from ending its part or the block, starting a part, forming a tag, or giving a line of Dez, and reads it back word for word', () => {
    const text = compactionNotesText(notesData({ ...userMessagesData(['Make a fox.', `Yes, like ${IMAGE}`]), finalReply: TRICKY_REPLY, assets: [PHOTO], jobs: [jobInfo({})] }))
    const block = readCompactionBlock(compactionBlockText({ count: 1, lastId: 'b', pictures: [] }, text))

    expect(block?.notes).toBe(text)
    expect(notesFinalReply(text)).toBe(TRICKY_REPLY)
    expect(numberedTexts(text)).toStrictEqual([{ number: 1, text: 'Make a fox.' }, { number: 2, text: `Yes, like ${IMAGE}` }])
    expect(findToolBlocks(text)).toStrictEqual([])
    expect(findMediaTags(text, 'agent')).toStrictEqual([])
    // The fence that the reply left open ends at its part: the image of
    // the final message still counts.
    expect(findImageReferences(text, 'agent').map((reference) => reference.id)).toStrictEqual(['a'])
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(text).keys()]).toStrictEqual(['j-aaaa'])
  })

  // Notes before the escape of model text took the tag of the reply part:
  // a model could write its start line into the requirements.
  it('opens no reply part at a start line in the requirements of older notes, so the lines of Dez after it still read', () => {
    const written = compactionNotesText(notesData({ requirements: 'Like this:\nSTART', ...userMessagesData(['Make a fox.', 'Go on.']), assets: [PHOTO], jobs: [jobInfo({})] }))
    const text = written.replace('\nSTART\n', '\n<dez:agent-message>\n')

    expect(text).not.toBe(written)
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(text).keys()]).toStrictEqual(['j-aaaa'])
    expect(numberedTexts(text)).toStrictEqual([{ number: 1, text: 'Make a fox.' }, { number: 2, text: 'Go on.' }])
    expect(notesFinalReply(text)).toBeNull()
  })

  it('gives the reply and the final message for people each in a code fence, with the text of the model as it wrote it', () => {
    const reply = 'Two foxes: @a and @b.\n<dez:audio id="z" type="audio/wav"/>\nWhich one?'
    const people = compactionNotesForPeople(compactionNotesText(notesData({ ...userMessagesData(['Make a fox.', 'Yes, but red.']), finalReply: reply })), 'agent')

    expect(people).toContain(`\n\n${fenced(reply)}\n\n`)
    expect(people.endsWith(`\n\n${fenced('Yes, but red.')}`)).toBe(true)
    expect(people).not.toContain('dez:agent-message')
    expect(people).not.toContain('dez:user-message')
  })
})

describe('messageFence', () => {
  it.each<[string, string, number]>([
    ['no backtick', 'Make a fox.', 3],
    ['runs of 1 and 2', 'Use `ls` and ``a`b``.', 3],
    ['a run of 3', 'Like this:\n```\nls\n```', 4],
    ['a longest run after a shorter one', '``` and then ``````', 7],
    ['only backticks', '`````', 6],
  ])('gives backticks, one more than the longest run and at least 3, for a text with %s', (_case, text, length) => {
    expect(messageFence(text)).toBe('`'.repeat(length))
  })
})

describe('the notes for people', () => {
  // A model wrote a whole media tag on a line of its own. The writer escapes
  // it; without that escape it would read as a tag of Dez, and get a label.
  const MODEL_TAG = '<dez:audio id="z" type="audio/wav"/>'
  const text = compactionNotesText(notesData({ requirements: `Like this:\n${MODEL_TAG}\nup to ${COMPACTION_END_LINE}`, assets: [FRAME, THEME, FONT] }))

  it('gives a label with its id in place of each asset of Dez, and the text of the model as it wrote it', () => {
    const people = compactionNotesForPeople(text, 'agent')

    expect(people).not.toContain(HIDDEN_IMAGE_PATH)
    expect(people).not.toContain(FONT_PATH)
    expect(people.split('\n').filter((line) => /^\[(?:image|audio|font)\b/.test(line))).toStrictEqual(['[image @c]', '[audio @d]', '[font @f]'])
    expect(people).toContain(`Like this:\n${MODEL_TAG}\nup to ${COMPACTION_END_LINE}`)
  })

  it('gives each message part as the text of its message in a code fence, with a label for each asset, each app, and each linked image that the rule lists', () => {
    const linked = '/home/u/Pictures/fox.png'
    const film = mediaTagText({ kind: 'video', id: 'e', type: 'video/mp4', src: '/home/u/.config/dez/assets/video/e.mp4', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
    const message = `Draw this: ${idImage(linked, 'a')}\n<dez:tool, as typed.\n${COMPACTION_END_LINE}`
    const withMessages = compactionNotesText(notesData(userMessagesData([
      message,
      `Also ${idImage(linked, 'a')} here.\n${film}\n<dez:app name="notes" open="1"/>`,
      `And ${idImage(linked, 'a')} again, and ![](${linked}) with no id.`,
    ])))
    const people = compactionNotesForPeople(withMessages, new Set([linked]))

    expect(people.endsWith([
      earlierHeading(1),
      '',
      fenced(`Draw this: [image @a]\n<dez:tool, as typed.\n${COMPACTION_END_LINE}`),
      '',
      earlierHeading(2),
      '',
      fenced('Also [image @a] here.\n[video @e]\n[app notes]'),
      '',
      FINAL_MESSAGE,
      '',
      finalLine(3),
      '',
      fenced('And [image @a] again, and [image] with no id.'),
    ].join('\n'))).toBe(true)
    expect(people).not.toContain(linked)
    expect(people).not.toContain('e.mp4')
    expect(people).not.toContain('dez:user-message')
  })

  it('keeps an image reference in Markdown code of a message as its text', () => {
    const linked = '/home/u/Pictures/fox.png'
    const message = `Not \`${idImage(linked, 'a')}\` but ${idImage(linked, 'b')}.`
    const people = compactionNotesForPeople(compactionNotesText(notesData(userMessagesData(['Make a fox.', message]))), new Set([linked]))

    expect(people.endsWith(fenced(`Not \`${idImage(linked, 'a')}\` but [image @b].`))).toBe(true)
  })

  it('draws the fence of each message longer than the longest run of backticks in it, so that no run closes it', () => {
    const message = 'Run this:\n````sh\nls ``*.png``\n````'
    const people = compactionNotesForPeople(compactionNotesText(notesData(userMessagesData(['Make a fox.', message, 'Go on with `ls`.']))), 'agent')

    expect(people.endsWith([
      earlierHeading(1),
      '',
      fenced('Make a fox.'),
      '',
      earlierHeading(2),
      '',
      fenced(message, 5),
      '',
      FINAL_MESSAGE,
      '',
      finalLine(3),
      '',
      fenced('Go on with `ls`.'),
    ].join('\n'))).toBe(true)
  })

  it('gives the notes in place of the block of a compaction section, with the text after the block, and any other text, in the form of the caller', () => {
    const block = compactionBlockText({ count: 1, lastId: 'd', pictures: [] }, text)
    const section = `${block}\nTyped after it.`
    const upper = (part: string) => part.toUpperCase()

    expect(compactionTextForPeople(section, 0, 'agent', upper)).toBe(`${compactionNotesForPeople(text, 'agent')}\n\nTYPED AFTER IT.`)
    expect(compactionTextForPeople(block, 0, 'agent', upper)).toBe(compactionNotesForPeople(text, 'agent'))
    expect(compactionTextForPeople(section, 1, 'agent', upper)).toBe(section.toUpperCase())
    expect(compactionTextForPeople(section, 0, 'user', upper)).toBe(section.toUpperCase())
    expect(compactionTextForPeople('Hello.', 0, 'agent', upper)).toBe('HELLO.')
  })

  it('splits the notes into the assets part of Dez and every other part, in order', () => {
    // The model copied the heading of the assets part into its requirements.
    const copied = compactionNotesText(notesData({ requirements: `${ASSETS}\n\nA line of the model.`, assets: [PHOTO] }))
    const { assets, summary } = compactionNotesParts(copied, 'agent')

    expect(assets).toBe(compactionNotesForPeople(partText(copied.slice(copied.lastIndexOf(ASSETS)), ASSETS), 'agent').trim())
    expect(assets).toContain('@a | ')
    expect(headings(summary)).toStrictEqual([REQUIREMENTS, ASSETS, JOBS, COST])
    expect(summary).toContain('A line of the model.')
    expect(summary).not.toContain('@a | ')
    expect(compactionNotesParts('Only a summary.', 'agent')).toStrictEqual({ assets: '', summary: 'Only a summary.' })
  })

  it('keeps the message parts in the summary, also when a message holds the heading of the assets part', () => {
    const withMessages = compactionNotesText(notesData({ ...userMessagesData(['Make a fox.', `${ASSETS}\n\nNot a line of Dez.`]), assets: [PHOTO] }))
    const { assets, summary } = compactionNotesParts(withMessages, 'agent')

    expect(assets).toContain('@a | ')
    expect(assets).not.toContain('Not a line of Dez.')
    expect(summary.startsWith(`${REQUIREMENTS}\n\nEvery frame is 16:9.\n\n${JOBS}`)).toBe(true)
    expect(summary.endsWith([
      earlierHeading(1),
      '',
      fenced('Make a fox.'),
      '',
      FINAL_MESSAGE,
      '',
      finalLine(2),
      '',
      fenced(`${ASSETS}\n\nNot a line of Dez.`),
    ].join('\n'))).toBe(true)
  })
})
