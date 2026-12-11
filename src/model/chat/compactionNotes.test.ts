import { describe, expect, it } from 'vitest'
import { jobResultState, type JobInfo } from '../tools/jobs'
import { jobInfo } from '../tools/testing'
import { COMPACTION_END_LINE, compactionBlockText, readCompactionBlock } from './compaction'
import {
  compactionNotesForPeople,
  compactionNotesParts,
  compactionNotesText,
  compactionTextForPeople,
  conversationCostText,
  messageFence,
  notesAppLines,
  notesAssetLines,
  notesCellText,
  notesFinalReply,
  notesJobLines,
  notesMessages,
  notesNameHistory,
  oldLeftOutCount,
  type NotesApp,
  type NotesAsset,
  type NotesAssetLine,
  type NotesJobLine,
} from './compactionNotes'
import { findFontTags, fontTagTextWithKeptMark } from './fontTags'
import { findImageReferences, imageReferenceTextWithKeptMark } from './images'
import { findMediaTags, mediaTagText } from './mediaTags'
import { FOX_ORIGIN, HIDDEN_IMAGE_PATH, hiddenClip, hiddenImage, idImage, invokeBlock, messagePart, notesData, oldUserMessagesPart, replyPart } from './testing'
import { findToolBlocks, unescapedModelText } from './toolBlocks'

const SUMMARY = '## Summary'
const ASSETS = '## Assets of the conversation'
const APPS = '## Apps of the conversation'
const JOBS = '## Jobs of the reply'
const HISTORY = '## Conversation history'
const COST = '## Cost'
const LAST_MESSAGE = '## Last message'
const REPLY_LABEL = 'The last reply of the assistant before the newest message of the user, with its tool calls left out:'
const FINAL_MESSAGE_LABEL = 'The newest message of the user:'
const FINAL_MESSAGE_AFTER_REPLY_LABEL = 'The newest message of the user, which came after that reply:'
// Headings of the notes of an older Dez.
const LEGACY_REQUIREMENTS = '## Requirements and decisions'
const LEGACY_NEXT_STEPS = '## Next steps'
const LEGACY_USER_MESSAGES = '## User messages'

// The text of each user part of the notes `notes`.
function messageTexts(notes: string): string[] {
  return notesMessages(notes).map(({ text }) => text)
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
  it('writes the summary of the model under its heading, then the assets, the jobs, and the cost', () => {
    const text = compactionNotesText(notesData({ assets: [FRAME], jobs: [jobInfo({})], cost: { usd: 0.25, requests: 3, unpriced: 0 } }))
    const lines = text.split('\n')

    expect(headings(text)).toStrictEqual([SUMMARY, ASSETS, JOBS, COST])
    expect(lines[lines.indexOf(SUMMARY) + 2]).toBe('Every frame is 16:9.')
    expect(lines.at(-1)).toContain('$0.25')
  })

  it('leaves out a blank summary with its heading, and always writes the parts of Dez', () => {
    expect(headings(compactionNotesText(notesData({ summary: ' \n\t' })))).toStrictEqual([ASSETS, JOBS, COST])
    expect(headings(compactionNotesText(notesData({ summary: '' })))).toStrictEqual([ASSETS, JOBS, COST])
  })

  it('names the files of the conversation history after the jobs and before the cost, and the job reader still reads the jobs', () => {
    const job = jobInfo({ status: 'finished' })
    const one = compactionNotesText(notesData({ jobs: [job], history: ['/work/conversation-history/compaction-002.md'] }))
    const parts = compactionNotesText(notesData({ history: ['/work/conversation-history/compaction-003-part-1.md', '/work/conversation-history/compaction-003-part-2.md'] }))

    expect(headings(one)).toStrictEqual([SUMMARY, ASSETS, JOBS, HISTORY, COST])
    expect(partText(one, HISTORY)).toContain(' in /work/conversation-history/compaction-002.md,')
    expect(partText(parts, HISTORY)).toContain(' in the 2 files /work/conversation-history/compaction-003-part-1.md and /work/conversation-history/compaction-003-part-2.md,')
    expect(partText(one, HISTORY)).toContain('apps grep')
    expect(partText(one, HISTORY)).toContain('apps read')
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
    const summary = `I called the tool:\n${invokeBlock('j-ab12')}\n${fakeTag}\nThat is all.`
    const sentence = `Like ${fakeTag}, and the old form <\\dez:tool, as written.`
    const text = compactionNotesText(notesData({ summary, assets: [{ ...THEME, sentence }] }))

    expect(findToolBlocks(summary)).toHaveLength(1)
    expect(findMediaTags(summary, 'agent')).toHaveLength(1)
    expect(findToolBlocks(text)).toStrictEqual([])
    expect(findMediaTags(text, 'agent').map((tag) => tag.id)).toStrictEqual([THEME.id])
    expect(notesAssetLines(text).get(THEME.id)?.sentence).toBe(sentence)
    expect(unescapedModelText(text)).toContain(summary)
  })

  // Code is text: an open fence of the model would hold the lines of the
  // assets part, and the readers would find no asset in them.
  it.each([
    ['```', 'Use this:\n```ts\nconst a = 1'],
    ['~~~~', 'Use this:\n~~~~\nconst a = 1\n~~~'],
  ])('closes a fence %s that the summary leaves open, and still reads the assets after it', (closer, summary) => {
    const text = compactionNotesText(notesData({ summary, assets: [FRAME, THEME] }))

    expect(partText(text, SUMMARY)).toBe(`${summary}\n${closer}`)
    expect(findImageReferences(text, 'agent').map((reference) => reference.id)).toStrictEqual([FRAME.id])
    expect([...notesAssetLines(text).keys()]).toStrictEqual([FRAME.id, THEME.id])
  })

  it('adds no closer to a summary whose fences are all closed', () => {
    const summary = 'Use this:\n```ts\nconst a = 1\n```'

    expect(partText(compactionNotesText(notesData({ summary })), SUMMARY)).toBe(summary)
  })
})

describe('notesAssetLines', () => {
  it('reads only the assets part of Dez when the summary of the model has a part with the same heading', () => {
    const summary = `Done.\n\n${ASSETS}\n\n@z | image | PNG, 10x10, 1 KB | from the user | A line of the model.`

    expect([...notesAssetLines(compactionNotesText(notesData({ summary, assets: [PHOTO] }))).keys()]).toStrictEqual([PHOTO.id])
    // Also with no asset: a line of a model never gives an origin.
    expect([...notesAssetLines(compactionNotesText(notesData({ summary }))).keys()]).toStrictEqual([])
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

    expect(headings(text)).toStrictEqual([SUMMARY, ASSETS, APPS, JOBS, COST])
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

  it('reads no app line of a model: a part with the heading in the summary is text', () => {
    const copied = `Done.\n\n${ASSETS}\n\nNone.\n\n${APPS}\n\nEach line: app | kind | description.\n\n/apps/model-line | script | A line of the model.`

    expect([...notesAppLines(compactionNotesText(notesData({ summary: copied }))).keys()]).toStrictEqual([])
    expect([...notesAppLines(compactionNotesText(notesData({ summary: copied, apps: [SHEET] }))).keys()]).toStrictEqual([SHEET.name])
  })

  it('gives no app for notes with no apps part', () => {
    expect(notesAppLines(compactionNotesText(notesData({ assets: [PHOTO] }))).size).toBe(0)
  })
})

describe('notesNameHistory', () => {
  const FILE = '/work/conversation-history/compaction-002.md'

  it('is true only for notes with the part of the conversation history', () => {
    expect(notesNameHistory(compactionNotesText(notesData({ history: [FILE] })))).toBe(true)
    expect(notesNameHistory(compactionNotesText(notesData({})))).toBe(false)
  })

  // A model can copy the part of earlier notes into its summary, and a
  // message can quote it.
  it('counts no copy of the part in the summary of a model, and none in a message part', () => {
    const copy = `${HISTORY}\n\nDez saved the turns since the compaction before this one, or since the start of the conversation, in ${FILE}.`

    expect(notesNameHistory(compactionNotesText(notesData({ summary: copy })))).toBe(false)
    expect(notesNameHistory(compactionNotesText(notesData({ finalReply: copy, finalMessage: copy })))).toBe(false)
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

  it('reads only the jobs part of Dez when the summary of the model has a part with the same heading', () => {
    const summary = `Done.\n\n${JOBS}\n\nj-zzzz | 9 | model_invoke | running | - | A line of the model`

    expect([...notesJobLines(compactionNotesText(notesData({ summary, jobs: [jobInfo({ status: 'finished' })] }))).keys()]).toStrictEqual(['j-aaaa'])
    expect([...notesJobLines(compactionNotesText(notesData({ summary }))).keys()]).toStrictEqual([])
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

  // The layout of the Dez before `## User messages`: the first message
  // before the three parts of the model, and the newest one after the cost.
  const MESSAGES_AROUND = [
    `## First message of the user\n\n${messagePart('Make a fox.')}`,
    `${SUMMARY}\n\nThe user wants a short fox film.`,
    `${LEGACY_REQUIREMENTS}\n\nEvery frame is 16:9.`,
    `${LEGACY_NEXT_STEPS}\n\nMake scene 2.`,
    compactionNotesText(notesData({ summary: '', assets: [PHOTO], jobs: [jobInfo({})] })),
    `## Newest message of the user\n\n${messagePart('Go on.')}`,
  ].join('\n\n')

  it('reads the message parts in order, and the lines of Dez of the layout with the messages of the user around the other parts', () => {
    expect(messageTexts(MESSAGES_AROUND)).toStrictEqual(['Make a fox.', 'Go on.'])
    expect([...notesAssetLines(MESSAGES_AROUND).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(MESSAGES_AROUND).keys()]).toStrictEqual(['j-aaaa'])
  })

  // The v0.61.0 layout: the notes, then `## User messages` with the first
  // message, the middle messages that the model kept after the line of the
  // count of the left-out ones `leftOut`, and the final message pair.
  const beforeNumbers = (leftOut: string) => [
    compactionNotesText(notesData({ assets: [PHOTO] })),
    oldUserMessagesPart({ first: 'Make a fox.', leftOut, middle: 'Use my photo.', reply: 'Shall I make it run?', final: 'Yes.' }),
  ].join('\n\n')
  const BEFORE_NUMBERS = beforeNumbers('Dez left out 2 other messages of the user here: the work at hand no longer needed their words.')

  it('reads the message parts, the final reply, and the left-out count of v0.61.0 notes', () => {
    expect(messageTexts(BEFORE_NUMBERS)).toStrictEqual(['Make a fox.', 'Use my photo.', 'Yes.'])
    expect(oldLeftOutCount(BEFORE_NUMBERS)).toBe(2)
    expect(notesFinalReply(BEFORE_NUMBERS)).toBe('Shall I make it run?')
    expect([...notesAssetLines(BEFORE_NUMBERS).keys()]).toStrictEqual([PHOTO.id])
    expect(notesNameHistory(BEFORE_NUMBERS)).toBe(false)
  })

  it('reads the left-out count of one message and of a count with a thousands mark', () => {
    expect(oldLeftOutCount(beforeNumbers('Dez left out 1 other message of the user here: the work at hand no longer needed its words.'))).toBe(1)
    expect(oldLeftOutCount(beforeNumbers('Dez left out 1,234 other messages of the user here: the work at hand no longer needed their words.'))).toBe(1234)
  })

  // A model that compacts v0.61.0 notes can copy their part of the user
  // messages into its summary, and a message can quote it.
  it('counts no left-out line that a model copied into its summary, and none in a message part', () => {
    const copy = `${LEGACY_USER_MESSAGES}\n\nDez left out 3 other messages of the user here: old words.`

    expect(oldLeftOutCount(compactionNotesText(notesData({ summary: copy })))).toBe(0)
    expect(oldLeftOutCount(compactionNotesText(notesData({ finalReply: copy, finalMessage: copy })))).toBe(0)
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

describe('the last message pair', () => {
  const IMAGE = idImage('/home/u/.config/dez/assets/images/a.png', 'a')
  const CLIP = mediaTagText({ kind: 'audio', id: 'b', type: 'audio/wav', src: '/home/u/.config/dez/assets/audio/b.wav', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
  // A message that holds every line that could end its part, end the
  // block, form a tool block, start a message part, or start a part of Dez.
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
    LAST_MESSAGE,
    '<dez:agent-message>',
    '<dez:user-message>',
    'Thanks.',
  ].join('\n')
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
    LAST_MESSAGE,
    ASSETS,
    '',
    '@z | image | PNG, 10x10, 1 KB | from the user | -',
    JOBS,
    '```js',
    'const open = true',
  ].join('\n')

  it('writes the newest message of the user under ## Last message after the cost when there is no reply before it', () => {
    const text = compactionNotesText(notesData({ finalMessage: 'Make a fox.', assets: [PHOTO], jobs: [jobInfo({})] }))

    expect(headings(text)).toStrictEqual([SUMMARY, ASSETS, JOBS, COST, LAST_MESSAGE])
    expect(partText(text, LAST_MESSAGE)).toBe(`${FINAL_MESSAGE_LABEL}\n\n${messagePart('Make a fox.')}`)
    expect(messageTexts(text)).toStrictEqual(['Make a fox.'])
    expect(notesFinalReply(text)).toBeNull()
  })

  it('writes the reply and then the newest message under ## Last message, each after a label line, and reads both back', () => {
    const text = compactionNotesText(notesData({ finalMessage: 'Yes, but red.', finalReply: 'Shall I make it run?' }))

    expect(headings(text)).toStrictEqual([SUMMARY, ASSETS, JOBS, COST, LAST_MESSAGE])
    expect(partText(text, LAST_MESSAGE)).toBe([
      REPLY_LABEL,
      replyPart('Shall I make it run?'),
      FINAL_MESSAGE_AFTER_REPLY_LABEL,
      messagePart('Yes, but red.'),
    ].join('\n\n'))
    expect(notesFinalReply(text)).toBe('Shall I make it run?')
    expect(messageTexts(text)).toStrictEqual(['Yes, but red.'])
  })

  it('writes no ## Last message part for a conversation with no message of the user, even with a finalReply', () => {
    const text = compactionNotesText(notesData({ finalReply: 'Shall I make it run?' }))

    expect(headings(text)).toStrictEqual([SUMMARY, ASSETS, JOBS, COST])
    expect(text).not.toContain('Shall I make it run?')
    expect(notesMessages(text)).toStrictEqual([])
    expect(notesFinalReply(text)).toBeNull()
  })

  it('keeps a tricky user message from ending its part or the block, forming a tool block, or giving a line of Dez, and reads it back word for word with its image and its clip', () => {
    const text = compactionNotesText(notesData({ finalMessage: TRICKY, assets: [PHOTO], jobs: [jobInfo({})] }))
    const block = readCompactionBlock(compactionBlockText({ count: 1, lastId: 'b', pictures: [] }, text))

    expect(block?.notes).toBe(text)
    expect(messageTexts(text)).toStrictEqual([TRICKY])
    expect(findToolBlocks(text)).toStrictEqual([])
    expect(findImageReferences(text, 'agent').map((reference) => reference.id)).toStrictEqual(['a'])
    expect(findMediaTags(text, 'agent').map((tag) => tag.id)).toStrictEqual(['b'])
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(text).keys()]).toStrictEqual(['j-aaaa'])
  })

  it('keeps a tricky reply from ending its part or the block, starting a part, forming a tag, or giving a line of Dez, and reads it back word for word', () => {
    const text = compactionNotesText(notesData({ finalMessage: `Yes, like ${IMAGE}`, finalReply: TRICKY_REPLY, assets: [PHOTO], jobs: [jobInfo({})] }))
    const block = readCompactionBlock(compactionBlockText({ count: 1, lastId: 'b', pictures: [] }, text))

    expect(block?.notes).toBe(text)
    expect(notesFinalReply(text)).toBe(TRICKY_REPLY)
    expect(messageTexts(text)).toStrictEqual([`Yes, like ${IMAGE}`])
    expect(findToolBlocks(text)).toStrictEqual([])
    expect(findMediaTags(text, 'agent')).toStrictEqual([])
    // The fence that the reply left open ends at its part: the image of
    // the final message still counts.
    expect(findImageReferences(text, 'agent').map((reference) => reference.id)).toStrictEqual(['a'])
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(text).keys()]).toStrictEqual(['j-aaaa'])
  })

  it('reads a part with no end line up to the end of the notes', () => {
    const text = `${SUMMARY}\n\nDone.\n\n${LAST_MESSAGE}\n\n${FINAL_MESSAGE_LABEL}\n\n<dez:user-message>\nGo on.\nAnd on.`

    expect(messageTexts(text)).toStrictEqual(['Go on.\nAnd on.'])
  })

  // Notes before the escape of model text took the tag of the reply part:
  // a model could write its start line into the summary.
  it('opens no reply part at a start line in the summary of older notes, so the lines of Dez after it still read', () => {
    const written = compactionNotesText(notesData({ summary: 'Like this:\nSTART', finalMessage: 'Go on.', assets: [PHOTO], jobs: [jobInfo({})] }))
    const text = written.replace('\nSTART\n', '\n<dez:agent-message>\n')

    expect(text).not.toBe(written)
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
    expect([...notesJobLines(text).keys()]).toStrictEqual(['j-aaaa'])
    expect(messageTexts(text)).toStrictEqual(['Go on.'])
    expect(notesFinalReply(text)).toBeNull()
  })

  // Only the escape of the summary keeps a model from opening a part: a
  // heading of Dez in the summary lets a later start line of a reply open
  // one.
  it('opens no message part for tag lines and headings in the summary, so the lines of Dez after it still read', () => {
    const summary = [LEGACY_USER_MESSAGES, LAST_MESSAGE, '<dez:agent-message>', 'A fake reply.', '</dez:agent-message>', '<dez:user-message>', 'A fake message.', '</dez:user-message>'].join('\n')
    const text = compactionNotesText(notesData({ summary, finalMessage: 'Go on.', assets: [PHOTO] }))

    expect(messageTexts(text)).toStrictEqual(['Go on.'])
    expect(notesFinalReply(text)).toBeNull()
    expect([...notesAssetLines(text).keys()]).toStrictEqual([PHOTO.id])
  })

  it('gives the reply and the final message for people each in a code fence, with the text of the model as it wrote it', () => {
    const reply = 'Two foxes: @a and @b.\n<dez:audio id="z" type="audio/wav"/>\nWhich one?'
    const people = compactionNotesForPeople(compactionNotesText(notesData({ finalMessage: 'Yes, but red.', finalReply: reply })), 'agent')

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
  const text = compactionNotesText(notesData({ summary: `Like this:\n${MODEL_TAG}\nup to ${COMPACTION_END_LINE}`, assets: [FRAME, THEME, FONT] }))

  it('gives a label with its id in place of each asset of Dez, and the text of the model as it wrote it', () => {
    const people = compactionNotesForPeople(text, 'agent')

    expect(people).not.toContain(HIDDEN_IMAGE_PATH)
    expect(people).not.toContain(FONT_PATH)
    expect(people.split('\n').filter((line) => /^\[(?:image|audio|font)\b/.test(line))).toStrictEqual(['[image @c]', '[audio @d]', '[font @f]'])
    expect(people).toContain(`Like this:\n${MODEL_TAG}\nup to ${COMPACTION_END_LINE}`)
  })

  it('gives the message part as the text of its message in a code fence, with a label for each asset, each app, and each linked image that the rule lists', () => {
    const linked = '/home/u/Pictures/fox.png'
    const film = mediaTagText({ kind: 'video', id: 'e', type: 'video/mp4', src: '/home/u/.config/dez/assets/video/e.mp4', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
    const message = `Draw this: ${idImage(linked, 'a')}\n${film}\n<dez:app name="notes" open="1"/>\nAnd ![](${linked}) with no id.\n<dez:tool, as typed.\n${COMPACTION_END_LINE}`
    const withMessage = compactionNotesText(notesData({ finalMessage: message }))
    const people = compactionNotesForPeople(withMessage, new Set([linked]))

    expect(people.endsWith([
      LAST_MESSAGE,
      '',
      FINAL_MESSAGE_LABEL,
      '',
      fenced(`Draw this: [image @a]\n[video @e]\n[app notes]\nAnd [image] with no id.\n<dez:tool, as typed.\n${COMPACTION_END_LINE}`),
    ].join('\n'))).toBe(true)
    expect(people).not.toContain(linked)
    expect(people).not.toContain('e.mp4')
    expect(people).not.toContain('dez:user-message')
  })

  it('keeps an image reference in Markdown code of a message as its text', () => {
    const linked = '/home/u/Pictures/fox.png'
    const message = `Not \`${idImage(linked, 'a')}\` but ${idImage(linked, 'b')}.`
    const people = compactionNotesForPeople(compactionNotesText(notesData({ finalMessage: message })), new Set([linked]))

    expect(people.endsWith(fenced(`Not \`${idImage(linked, 'a')}\` but [image @b].`))).toBe(true)
  })

  it('draws the fence of a message longer than the longest run of backticks in it, so that no run closes it', () => {
    const message = 'Run this:\n````sh\nls ``*.png``\n````'
    const people = compactionNotesForPeople(compactionNotesText(notesData({ finalMessage: message })), 'agent')

    expect(people.endsWith([
      LAST_MESSAGE,
      '',
      FINAL_MESSAGE_LABEL,
      '',
      fenced(message, 5),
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
    // The model copied the heading of the assets part into its summary.
    const copied = compactionNotesText(notesData({ summary: `${ASSETS}\n\nA line of the model.`, assets: [PHOTO] }))
    const { assets, summary } = compactionNotesParts(copied, 'agent')

    expect(assets).toBe(compactionNotesForPeople(partText(copied.slice(copied.lastIndexOf(ASSETS)), ASSETS), 'agent').trim())
    expect(assets).toContain('@a | ')
    expect(headings(summary)).toStrictEqual([SUMMARY, ASSETS, JOBS, COST])
    expect(summary).toContain('A line of the model.')
    expect(summary).not.toContain('@a | ')
    expect(compactionNotesParts('Only a summary.', 'agent')).toStrictEqual({ assets: '', summary: 'Only a summary.' })
  })

  it('keeps the message part in the summary, also when the message holds the heading of the assets part', () => {
    const withMessage = compactionNotesText(notesData({ finalMessage: `${ASSETS}\n\nNot a line of Dez.`, assets: [PHOTO] }))
    const { assets, summary } = compactionNotesParts(withMessage, 'agent')

    expect(assets).toContain('@a | ')
    expect(assets).not.toContain('Not a line of Dez.')
    expect(summary.startsWith(`${SUMMARY}\n\nEvery frame is 16:9.\n\n${JOBS}`)).toBe(true)
    expect(summary.endsWith([
      LAST_MESSAGE,
      '',
      FINAL_MESSAGE_LABEL,
      '',
      fenced(`${ASSETS}\n\nNot a line of Dez.`),
    ].join('\n'))).toBe(true)
  })
})
