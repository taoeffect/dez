import { describe, expect, it } from 'vitest'
import { compactionBlockText } from '../chat/compaction'
import { conversationCostText } from '../chat/compactionNotes'
import type { ConversationCost } from '../chat/conversationCost'
import { mediaTagText } from '../chat/mediaTags'
import { holdsStoredFilePath } from '../chat/storedFilePaths'
import { idImage } from '../chat/testing'
import type { Section } from '../chat/types'
import { jobsListText } from '../tools/jobs'
import { FILM, jobInfo, RED, SKY } from '../tools/testing'
import { compactionScope, earlierMessageStarts } from './compactionAssets'
import {
  answerHasNotes,
  compactionInstruction,
  compactionReason,
  newestReplyModel,
  readCompactionAnswer,
  repliedSinceCompaction,
  type AnswerAsset,
  type AnswerBlock,
  type AnswerMessage,
  type AssetDecision,
  type CompactionAnswer,
  type CompactionInstruction,
  type CompactionReason,
  type MessageDecision,
} from './compactionRequest'
import { NO_PICTURE_BUDGET, type PictureBudget } from './pictureBudget'
import { model, reply, user } from './testing'

const LIMITS: PictureBudget = { tokens: 50_000, bytes: 20_000_000, pictures: 20 }
// What a compaction leaves of LIMITS: half of each (`compactedPictureLimits`).
const LEAVES: PictureBudget = { tokens: 25_000, bytes: 10_000_000, pictures: 10 }

function reason(fields: Partial<Parameters<typeof compactionReason>[0]>): CompactionReason | null {
  return compactionReason({
    contextTokens: 0,
    dueSize: 100_000,
    limits: LIMITS,
    leaves: LEAVES,
    spent: NO_PICTURE_BUDGET,
    kept: NO_PICTURE_BUDGET,
    ...fields,
  })
}

describe('compactionReason', () => {
  it('is due for the context size at exactly its due size, and not one token under it', () => {
    expect(reason({ contextTokens: 100_000 })).toBe('tokens')
    expect(reason({ contextTokens: 99_999 })).toBeNull()
  })

  // 0.9 of the limits of LIMITS: 18 pictures, 18,000,000 bytes, 45,000 tokens.
  it.each<[CompactionReason, Partial<PictureBudget>, Partial<PictureBudget>]>([
    ['images', { pictures: 18 }, { pictures: 17 }],
    ['bytes', { bytes: 18_000_000 }, { bytes: 17_999_999 }],
    ['pictureTokens', { tokens: 45_000 }, { tokens: 44_999 }],
  ])('is due for %s at exactly 0.9 of its limit, and not just under it', (expected, at, under) => {
    expect(reason({ spent: { ...NO_PICTURE_BUDGET, ...at } })).toBe(expected)
    expect(reason({ spent: { ...NO_PICTURE_BUDGET, ...under } })).toBeNull()
  })

  it('names the first due reason in the order tokens, images, bytes, picture tokens', () => {
    const over: PictureBudget = { tokens: 50_000, bytes: 20_000_000, pictures: 20 }

    expect([
      reason({ contextTokens: 100_000, spent: over }),
      reason({ spent: over }),
      reason({ spent: { ...over, pictures: 0 } }),
      reason({ spent: { ...over, pictures: 0, bytes: 0 } }),
    ]).toStrictEqual(['tokens', 'images', 'bytes', 'pictureTokens'])
  })

  // The images of the kept messages of the user stay in the compaction
  // message, so a second compaction would make no room for pictures.
  it.each<[CompactionReason, keyof PictureBudget]>([
    ['images', 'pictures'],
    ['bytes', 'bytes'],
    ['pictureTokens', 'tokens'],
  ])('is not due for %s while the pictures cost no more than the newest compaction left', (expected, part) => {
    const spent = { ...NO_PICTURE_BUDGET, [part]: LIMITS[part] }

    expect(reason({ spent, kept: spent })).toBeNull()
    expect(reason({ spent, kept: { ...spent, [part]: LIMITS[part] - 1 } })).toBe(expected)
    // The context size does not follow the pictures.
    expect(reason({ contextTokens: 100_000, spent, kept: spent })).toBe('tokens')
  })

  // 0.9 of a limit of 1 picture is under 1 picture, and a compaction
  // leaves 1: without this rule, each request would compact.
  it('is not due for images while the context holds no more of them than a compaction leaves', () => {
    const one = { ...NO_PICTURE_BUDGET, pictures: 1 }

    expect(reason({ limits: { ...LIMITS, pictures: 1 }, leaves: { ...LEAVES, pictures: 1 }, spent: one })).toBeNull()
    expect(reason({ limits: { ...LIMITS, pictures: 2 }, leaves: { ...LEAVES, pictures: 1 }, spent: { ...one, pictures: 2 } })).toBe('images')
  })

  it('is never due for the pictures of a model that takes no image, or of one with no image limit', () => {
    expect(reason({ limits: { ...LIMITS, pictures: 0 }, leaves: { ...LEAVES, pictures: 0 } })).toBeNull()
    expect(reason({ limits: { ...LIMITS, pictures: Infinity }, leaves: { ...LEAVES, pictures: Infinity }, spent: { ...NO_PICTURE_BUDGET, pictures: 5000 } })).toBeNull()
  })
})

// The compaction section of a compacted conversation.
const notes = reply('notes', compactionBlockText({ count: 1, lastId: null, pictures: [] }, 'The notes.'))

describe('repliedSinceCompaction', () => {
  it.each<[string, Section[], boolean]>([
    ['a first message', [user('u1', 'Hi'), reply('b', '')], false],
    ['a message after a reply', [user('u1', 'Hi'), reply('a1', 'Hello'), user('u2', 'More'), reply('b', '')], true],
    ['a message after a reply that has no text', [user('u1', 'Hi'), reply('a1', ' \n'), user('u2', 'More'), reply('b', '')], false],
    ['a message right after a compaction', [notes, user('u1', 'Hi'), user('u2', 'More'), reply('b', '')], false],
    ['a message after a reply since the compaction', [notes, user('u1', 'Hi'), reply('a1', 'Hello'), user('u2', 'More'), reply('b', '')], true],
    // The text of the reply that runs is no earlier reply.
    ['a reply that runs, with text', [user('u1', 'Hi'), reply('b', 'So far')], false],
    ['a reply after the one that runs', [user('u1', 'Hi'), reply('b', ''), user('u2', 'Typed'), reply('a2', 'Later')], false],
  ])('for %s', (_name, sections, expected) => {
    expect(repliedSinceCompaction(sections, 'b')).toBe(expected)
  })
})

describe('newestReplyModel', () => {
  const other = { providerId: 'other', modelId: 'large' }

  it('gives the model of the newest reply with text before the reply that runs', () => {
    const sections: Section[] = [
      user('u1', 'Hi'),
      { ...reply('a1', 'Hello'), model: other },
      user('u2', 'More'),
      // A reply with no text, and one that tells no model.
      reply('a2', ''),
      { id: 'a3', role: 'agent', content: [{ kind: 'text', text: 'From an older Dez' }] },
      reply('b', ''),
      { ...reply('a4', 'Later'), model },
    ]

    expect(newestReplyModel(sections, 'b')).toStrictEqual(other)
  })

  it('gives null when no reply before the one that runs tells its model', () => {
    expect(newestReplyModel([user('u1', 'Hi'), reply('b', 'So far')], 'b')).toBeNull()
  })
})

const TABLE = 'The images and the clips of the conversation (id | kind | facts).\n@a | image | 800 x 600 PNG\n@b | audio | 12 s WAV'

function instruction(fields: Partial<CompactionInstruction> = {}): string {
  return compactionInstruction({ messages: [], finalMessage: null, assetTable: TABLE, apps: [], jobs: [], cost: undefined, tools: true, ...fields })
}

describe('compactionInstruction', () => {
  it('holds the asset table as it was given', () => {
    expect(instruction()).toContain(TABLE)
  })

  it('lists the apps of the conversation after the asset table, one line for each, and no list with no app', () => {
    const text = instruction({
      apps: [
        { name: 'notes', kind: 'ui', description: 'Keeps notes | with tags.' },
        { name: 'sheet', kind: '?', description: '(no manifest.json)' },
      ],
      jobs: [jobInfo({ id: 'j1' })],
    })
    const lines = text.split('\n')
    const first = lines.indexOf('/apps/notes | ui | Keeps notes | with tags.')

    expect(lines[first + 1]).toBe('/apps/sheet | ? | (no manifest.json)')
    expect(lines[first - 1]).toContain('(app | kind | description)')
    expect(lines.indexOf('@b | audio | 12 s WAV')).toBeLessThan(first)
    expect(first).toBeLessThan(lines.indexOf('The jobs of this reply:'))
    expect(instruction()).not.toContain('app | kind')
  })

  it('holds the lines of the jobs of the reply', () => {
    const jobs = [
      jobInfo({ id: 'j1', elapsedMs: 12_000, state: 'Queued.', call: { number: 1, label: 'A red cat' } }),
      jobInfo({ id: 'j2', tool: 'shell', status: 'finished', elapsedMs: 3_400, call: { number: 2, label: '' }, cost: 0.04 }),
    ]

    expect(instruction({ jobs })).toContain(jobsListText(jobs))
  })

  it('holds the cost of the conversation so far', () => {
    const cost: ConversationCost = { usd: 1.25, requests: 4, unpriced: 1 }

    expect(instruction({ cost })).toContain(conversationCostText(cost, 'so far'))
  })

  it('names asset_view only in a request that offers the Dez tools', () => {
    expect(instruction({ tools: true })).toContain('asset_view')
    expect(instruction({ tools: false })).not.toContain('asset_view')
  })

  // Only a request with the Dez tools can read the history later.
  it('tells of the compaction history only in a request that offers the Dez tools', () => {
    expect(instruction({ tools: true })).toContain('in a file of /work/compaction-history/ (the saved text): each message of the user under its number')
    expect(instruction({ tools: true })).toContain('search it with apps grep')
    expect(instruction({ tools: false })).not.toContain('compaction-history')
  })

  it('holds no path of a stored file from the asset table', () => {
    const assetTable = [
      'The images and the clips of the conversation (id | kind | facts).',
      `@a | image | ${idImage(RED, 'a')}`,
      `@e | image | 640 x 480 PNG, at ${SKY}`,
    ].join('\n')
    const text = instruction({ assetTable })

    expect(holdsStoredFilePath(text)).toBe(false)
    expect(['/home/u', '.config/dez', 'assets/images', 'red.jpg', 'sky.png'].filter((part) => text.includes(part))).toStrictEqual([])
    expect(text).toContain('![id=a](image)')
  })

  // The lines of the list of the earlier messages: `u1: "start"`.
  const listed = (text: string) => text.split('\n').filter((line) => /^u\d+: "/.test(line))

  it('lists each earlier message of the user by its number, oldest first, on one line with labels and no path of a stored file, and names the newest one', () => {
    const sections: Section[] = [
      user('u1', 'Make a film of a red cat.'),
      user('u2', `For the middle part use my screenshot\n${idImage(SKY, 'e')}\nand my clip\n${mediaTagText(FILM)}\nnot the renders.`),
      user('u3', 'ok'),
      user('u4', 'Make the film now.'),
      reply('r', ''),
    ]
    const text = instruction({ messages: earlierMessageStarts(compactionScope(sections, 'r')), finalMessage: 4 })

    expect(listed(text)).toStrictEqual([
      'u1: "Make a film of a red cat."',
      'u2: "For the middle part use my screenshot [image @e] and my clip [video @c] not the renders."',
      'u3: "ok"',
    ])
    expect(text).toContain('u3: "ok"\nThe newest message of the user is u4: Dez always keeps it, so it needs no line.')
    expect(holdsStoredFilePath(text)).toBe(false)
    expect(['sky.png', 'v1.webm'].filter((part) => text.includes(part))).toStrictEqual([])
  })

  it('tells that the answer needs no message line and no block when no message of the user came before the newest one', () => {
    const text = instruction({ messages: [], finalMessage: 1 })

    expect(listed(text)).toStrictEqual([])
    expect(text).toContain('needs no line and no block under the User messages heading. The newest message of the user is u1:')
    expect(text).not.toContain('replaces a part of')
  })

  // With no tools, a later reply cannot read the saved text, so cut words
  // would be lost to it.
  it('tells the forms of the blocks, with the cut form only in a request that offers the Dez tools', () => {
    const messages = [{ number: 1, start: 'Make a fox.' }]
    const withTools = instruction({ messages, finalMessage: 2, tools: true })
    const withNoTools = instruction({ messages, finalMessage: 2, tools: false })

    for (const text of [withTools, withNoTools]) expect(text).toContain('u7 replaces a part of u1:\nfrom: <the first words of the old part>\nto: <the last words of the old part>\n\nnewest replaces u4')
    expect(withTools).toContain('cut a part of u2:\nfrom: <the first words>\nto: <the last words>')
    expect(withTools).toContain('keeps them in the saved text')
    expect(withNoTools).not.toContain('cut a part of')
    expect(withNoTools).not.toContain('saved text')
    expect(withNoTools).toContain('You cannot read a dropped message, or the words that a block takes out, again.')
  })

  it('asks for the three headings that readCompactionAnswer reads, in the order of its parts', () => {
    const headings = instruction().split('\n').filter((line) => line.startsWith('## '))
    const answer = readCompactionAnswer(headings.map((heading, index) => `${heading}\nu${index + 1}: drop\n@a: keep - Part ${index + 1}.`).join('\n'))

    expect(answer).toStrictEqual({
      requirements: 'u1: drop\n@a: keep - Part 1.',
      messages: [{ number: 2, decision: 'drop' }],
      blocks: [],
      assets: [{ id: 'a', decision: 'keep', sentence: 'Part 3.' }],
    })
  })

  it('gives the forms of the blocks in a form that readCompactionAnswer reads', () => {
    const text = instruction({ messages: [{ number: 1, start: 'Make a fox.' }], finalMessage: 2 })
    const forms = text.slice(text.indexOf('u7 replaces a part of u1:'), text.indexOf('\n- "u7 replaces'))

    expect(readCompactionAnswer(`## User messages\n${forms}`).blocks).toStrictEqual([
      block('replace', 7, 1, '<the first words of the old part>', '<the last words of the old part>'),
      { ...block('replace', 'final', 4, null), part: false },
      block('cut', null, 2, '<the first words>', '<the last words>'),
    ])
  })
})

const asset = (id: string, decision: AssetDecision, sentence = ''): AnswerAsset => ({ id, decision, sentence })
const message = (number: number, decision: MessageDecision): AnswerMessage => ({ number, decision })
// A block that names a part.
function block(kind: AnswerBlock['kind'], source: AnswerBlock['source'], target: AnswerBlock['target'], from: string | null, to: string | null = null): AnswerBlock {
  return { kind, source, target, part: true, from, to }
}

describe('readCompactionAnswer', () => {
  it('reads the three parts, the message lines, and the asset lines of the plain form', () => {
    const text = [
      '## Requirements and decisions',
      'The tail stays long.',
      'The first draft failed: the model gave a dog.',
      '',
      '## User messages',
      'u1: keep',
      'u2: drop',
      '',
      '## Assets',
      '@a: show - The red cat from the user.',
      '@b: drop - The dog of the failed draft.',
    ].join('\n')

    expect(readCompactionAnswer(text)).toStrictEqual({
      requirements: 'The tail stays long.\nThe first draft failed: the model gave a dog.',
      messages: [message(1, 'keep'), message(2, 'drop')],
      blocks: [],
      assets: [asset('a', 'show', 'The red cat from the user.'), asset('b', 'drop', 'The dog of the failed draft.')],
    })
  })

  // The answer starts in the assets part, which loses a line that is no
  // heading and no asset line.
  it.each(['**Requirements & decisions:**', 'Decisions:', '**Summary**', 'Summary:', '### 1. Summary', '## NEXT STEPS', '## Next step'])(
    'reads %s as a heading of the requirements',
    (heading) => {
      expect(readCompactionAnswer(`## Assets\n${heading}\nThe text.`).requirements).toBe('The text.')
    },
  )

  // A model can copy the headings of older notes, which had the parts
  // Summary and Next steps.
  it('reads the text under the Summary and the Next steps headings as requirements', () => {
    const text = '## Summary\nA cat was drawn.\n## Requirements and decisions\nRed only.\n## Next steps\nDraw the tail.'

    expect(readCompactionAnswer(text)).toStrictEqual({ requirements: 'A cat was drawn.\nRed only.\nDraw the tail.', messages: [], blocks: [], assets: [] })
  })

  it.each(['## User messages', '## Middle messages', '**Relevant middle messages:**', '### User messages', 'Messages:'])('reads %s as the heading of the user messages', (heading) => {
    expect(readCompactionAnswer(`Done.\n${heading}\nu1: drop`)).toStrictEqual({ requirements: 'Done.', messages: [message(1, 'drop')], blocks: [], assets: [] })
  })

  // `## Assets of the conversation` is the heading of the earlier notes,
  // which a model can copy at a second compaction.
  it.each(['**Assets:**', '## Assets of the conversation'])('reads %s as the heading of the assets', (heading) => {
    expect(readCompactionAnswer(`Done.\n${heading}\n@a: drop - The cat.`)).toStrictEqual({
      requirements: 'Done.',
      messages: [],
      blocks: [],
      assets: [asset('a', 'drop', 'The cat.')],
    })
  })

  it('reads a bare name line, and a line with a colon that names no part, as text of its part', () => {
    expect(readCompactionAnswer('## Requirements and decisions\nThe plan:\nAssets\nUser messages\nDraw the cat.')).toStrictEqual({
      requirements: 'The plan:\nAssets\nUser messages\nDraw the cat.',
      messages: [],
      blocks: [],
      assets: [],
    })
  })

  it('reads an answer in a code fence as the answer inside it', () => {
    expect(readCompactionAnswer('```markdown\n## Requirements and decisions\nDone.\n## Assets\n@a: keep - The cat.\n```\n')).toStrictEqual({
      requirements: 'Done.',
      messages: [],
      blocks: [],
      assets: [asset('a', 'keep', 'The cat.')],
    })
  })

  it('keeps a code fence inside a part', () => {
    expect(readCompactionAnswer('## Requirements and decisions\nThe test ran:\n```\nnpm test\n```').requirements).toBe('The test ran:\n```\nnpm test\n```')
  })

  it('reads the text before the first heading, and an answer with no heading, as requirements', () => {
    expect(readCompactionAnswer('The user asked for a cat.\n## User messages\nu1: keep\n## Requirements and decisions\nRed only.').requirements)
      .toBe('The user asked for a cat.\nRed only.')
    expect(readCompactionAnswer('Only notes.\nMore notes.')).toStrictEqual({ requirements: 'Only notes.\nMore notes.', messages: [], blocks: [], assets: [] })
  })

  // The parts go into the notes, which the doc holds: a sentinel there
  // would read as a section break or a prompt pill.
  it('takes the sentinels of the editor out of the answer', () => {
    const text = '## Requirements and decisions\nRed\u001E only.\u{E003}Long tail.\n## Assets\n@a: keep - The \u{E000}id\u{E001}cat\u{E002}.'

    expect(readCompactionAnswer(text)).toStrictEqual({ requirements: 'Red only.\nLong tail.', messages: [], blocks: [], assets: [asset('a', 'keep', 'The cat.')] })
  })

  it('goes on with the part of a heading that comes a second time', () => {
    const text = '## Requirements and decisions\nOne.\n## Assets\n@a: keep\n## User messages\nu1: keep\n## Requirements and decisions\nTwo.\n## Assets\n@b: drop\n## User messages\nu2: drop'

    expect(readCompactionAnswer(text)).toStrictEqual({
      requirements: 'One.\nTwo.',
      messages: [message(1, 'keep'), message(2, 'drop')],
      blocks: [],
      assets: [asset('a', 'keep'), asset('b', 'drop')],
    })
  })

  it.each([
    '- @a: keep - The cat.',
    '1. @a: keep - The cat.',
    '| @a | keep | The cat. |',
    '**@a**: **keep** - The cat.',
    '`@a`: `keep` - The cat.',
    '@a: KEEP - The cat.',
    '@a | keep | The cat.',
    '@a = keep = The cat.',
    '@a - keep - The cat.',
    '@a > keep > The cat.',
  ])('reads the asset line %s', (line) => {
    expect(readCompactionAnswer(`## Assets\n${line}`).assets).toStrictEqual([asset('a', 'keep', 'The cat.')])
  })

  it('gives a blank sentence to an asset line with none', () => {
    expect(readCompactionAnswer('## Assets\n@a: drop\n| @b | show | |').assets).toStrictEqual([asset('a', 'drop'), asset('b', 'show')])
  })

  // A line that the reader took as `a` would win over the later line of `a`.
  it.each([
    ['an upper-case id', '@A: drop'],
    // `@a-team` is no mention of `a` (imageMentions.ts).
    ['a hyphenated word that starts with an id', '@a-team: drop'],
    ['a word that only starts with a decision', '@a: dropped by the user'],
  ])('takes no decision from a line with %s', (_name, line) => {
    expect(readCompactionAnswer(`## Assets\n${line}\n@a: keep - The cat.`).assets).toStrictEqual([asset('a', 'keep', 'The cat.')])
  })

  it('reads an asset line outside the assets part as text of its part', () => {
    expect(readCompactionAnswer('## Requirements and decisions\n@a: drop - The cat.\n## Assets\n@b: keep - The dog.')).toStrictEqual({
      requirements: '@a: drop - The cat.',
      messages: [],
      blocks: [],
      assets: [asset('b', 'keep', 'The dog.')],
    })
  })

  it('joins the lines that go on with the sentence of an asset line, up to a blank line', () => {
    const text = [
      '## Assets',
      '@a: keep - The first cat,',
      'drawn by studio/paint,',
      'with a long tail.',
      '@b: drop - A draft.',
      '',
      'A free line after a blank line.',
      '@c: show',
    ].join('\n')

    expect(readCompactionAnswer(text).assets).toStrictEqual([
      asset('a', 'keep', 'The first cat, drawn by studio/paint, with a long tail.'),
      asset('b', 'drop', 'A draft.'),
      asset('c', 'show'),
    ])
  })

  it('keeps the first line of an id that comes two times, and joins no line after the second one to it', () => {
    const text = '## Assets\n@a: show - The first line.\n@a: drop - The second line,\nwhich goes on.\n@b: keep - The dog.'

    expect(readCompactionAnswer(text).assets).toStrictEqual([asset('a', 'show', 'The first line.'), asset('b', 'keep', 'The dog.')])
  })

  it('gives the assets in the order of their lines', () => {
    expect(readCompactionAnswer('## Assets\n@c: keep\n@a: drop\n@b: show').assets.map(({ id }) => id)).toStrictEqual(['c', 'a', 'b'])
  })

  it.each([
    '- u2: drop',
    '1. u2: drop',
    '| u2 | drop |',
    '**u2**: **drop**',
    '`u2`: `drop`',
    'u2: DROP',
    'U2: Drop',
    'u2 | drop',
    'u2 = drop',
    'u2 - drop',
    'u2 > drop',
    'u2 – drop',
    'u2: drop - Its work is done.',
    // Older instructions named a message `m2`.
    'm2: drop',
  ])('reads the message line %s', (line) => {
    expect(readCompactionAnswer(`## User messages\n${line}`).messages).toStrictEqual([message(2, 'drop')])
  })

  // A model can quote a message of the user under the heading, or copy a
  // line of the list of the instruction (`u1: "start"`). Dez quotes the
  // kept messages itself.
  it('skips each line under the heading of the user messages that is no message line, no block header, and no from or to line', () => {
    const text = [
      '## User messages',
      'The user asked for the screenshots here:',
      'u1: "keep going with the screenshots"',
      'u1: dropped by the user',
      '@a: drop - The cat.',
      'u2: keep',
    ].join('\n')

    expect(readCompactionAnswer(text)).toStrictEqual({ requirements: '', messages: [message(2, 'keep')], blocks: [], assets: [] })
  })

  it('reads a message line outside the part of the user messages as text of its part', () => {
    expect(readCompactionAnswer('u1: drop\n## Assets\n@a: keep - The cat.\nu2: drop\n## User messages\nu3: keep')).toStrictEqual({
      requirements: 'u1: drop',
      messages: [message(3, 'keep')],
      blocks: [],
      assets: [asset('a', 'keep', 'The cat. u2: drop')],
    })
  })

  it('keeps the first line of a number that comes two times, and gives the messages in the order of their lines', () => {
    expect(readCompactionAnswer('## User messages\nu2: drop\nu1: keep\nu2: keep').messages).toStrictEqual([message(2, 'drop'), message(1, 'keep')])
  })

  it('reads an answer whose lines end with CRLF', () => {
    expect(readCompactionAnswer('## Requirements and decisions\r\nDone.\r\n## User messages\r\nu1: drop\r\nu3 replaces a part of u2:\r\nfrom: red\r\n## Assets\r\n@a: keep - The cat.\r\n@b: drop\r\n')).toStrictEqual({
      requirements: 'Done.',
      messages: [message(1, 'drop')],
      blocks: [block('replace', 3, 2, 'red')],
      assets: [asset('a', 'keep', 'The cat.'), asset('b', 'drop')],
    })
  })
})

describe('readCompactionAnswer of blocks', () => {
  // The blocks of `lines` under the heading of the user messages.
  const blocksOf = (...lines: string[]) => readCompactionAnswer(['## User messages', ...lines].join('\n')).blocks

  it.each<[string, AnswerBlock]>([
    ['u7 replaces a part of u1:', block('replace', 7, 1, 'old words')],
    ['u7 replaces part of u1', block('replace', 7, 1, 'old words')],
    ['**u7 replaces a part of u1:**', block('replace', 7, 1, 'old words')],
    ['- `u7` replaces a part of `u1`:', block('replace', 7, 1, 'old words')],
    ['### U7 Replaces A Part Of U1', block('replace', 7, 1, 'old words')],
    ['m7 replaces a part of m1:', block('replace', 7, 1, 'old words')],
    ['newest replaces a part of u1:', block('replace', 'final', 1, 'old words')],
    ['final message replaces a part of u1:', block('replace', 'final', 1, 'old words')],
    ['u7 replaces u1:', { ...block('replace', 7, 1, 'old words'), part: false }],
    ['cut a part of u2:', block('cut', null, 2, 'old words')],
    ['Cut part of u2', block('cut', null, 2, 'old words')],
  ])('reads the block header %s', (header, expected) => {
    expect(blocksOf(header, 'from: old words')).toStrictEqual([expected])
  })

  it('reads a header with no from line as a block with no part', () => {
    expect(blocksOf('newest replaces u4')).toStrictEqual([{ ...block('replace', 'final', 4, null), part: false }])
  })

  it.each(['from: red fur', '- from: red fur', '**from:** red fur', '**from**: red fur', '`from`: red fur', 'From: red fur', '1. FROM:   red fur  '])('reads the from line %s', (line) => {
    expect(blocksOf('u3 replaces a part of u1:', line)).toStrictEqual([block('replace', 3, 1, 'red fur')])
  })

  it('gives the to line to the block of its header, before or after its from line', () => {
    expect(blocksOf('u3 replaces a part of u1:', 'from: red', 'to: fur')).toStrictEqual([block('replace', 3, 1, 'red', 'fur')])
    expect(blocksOf('u3 replaces a part of u1:', 'to: fur', 'from: red')).toStrictEqual([block('replace', 3, 1, 'red', 'fur')])
  })

  it('starts a second block with the same header at a second from line, and gives a to line to the block of the newest from line', () => {
    expect(blocksOf('u3 replaces a part of u1:', 'from: red', 'to: fur', 'from: long', 'to: tail', 'from: blue')).toStrictEqual([
      block('replace', 3, 1, 'red', 'fur'),
      block('replace', 3, 1, 'long', 'tail'),
      block('replace', 3, 1, 'blue'),
    ])
  })

  // The grouped form of two parts. The second to line must not go back to
  // the first block: that block would then take the words between the two
  // parts.
  it('gives a to line to no block before the newest from line', () => {
    expect(blocksOf('u7 replaces a part of u1:', 'from: alpha one', 'from: gamma three', 'to: beta two', 'to: delta four')).toStrictEqual([
      block('replace', 7, 1, 'alpha one'),
      block('replace', 7, 1, 'gamma three', 'beta two'),
    ])
  })

  it('leaves out a from or a to line with no value, a second to line, and a from or to line with no header before it', () => {
    expect(blocksOf('from: red', 'u3 replaces a part of u1:', 'from:', 'to:  ', 'from: long', 'to: tail', 'to: end', 'u2: keep', 'from: blue')).toStrictEqual([
      block('replace', 3, 1, 'long', 'tail'),
    ])
  })

  it('ends the from and to lines of a header at a message line and at the next header', () => {
    const answer = readCompactionAnswer('## User messages\ncut a part of u1:\nfrom: red\nu2: keep\nto: fur\nu4 replaces a part of u2:\nfrom: blue')

    expect(answer.blocks).toStrictEqual([block('cut', null, 1, 'red'), block('replace', 4, 2, 'blue')])
    expect(answer.messages).toStrictEqual([message(2, 'keep')])
  })

  // A header ends with a colon, as a heading can: it must not end the
  // part of the user messages.
  it('reads a header line and a from line as no heading, and a header as no message line', () => {
    const answer = readCompactionAnswer('## User messages\nu2 replaces u1:\nu2 replaces a part of u1 - drop\nfrom:\nu3: keep\n@a: drop')

    expect(answer.blocks).toStrictEqual([{ ...block('replace', 2, 1, null), part: false }])
    expect(answer.messages).toStrictEqual([message(3, 'keep')])
    expect(answer.requirements).toBe('')
    expect(answer.assets).toStrictEqual([])
  })

  it('reads a block header and a from line outside the part of the user messages as text of their part', () => {
    expect(readCompactionAnswer('Done.\nu3 replaces a part of u1:\nfrom: red\n## User messages\nu2: keep')).toStrictEqual({
      requirements: 'Done.\nu3 replaces a part of u1:\nfrom: red',
      messages: [message(2, 'keep')],
      blocks: [],
      assets: [],
    })
  })

  it('keeps the blocks in the order of the answer', () => {
    expect(blocksOf('u5 replaces u3', 'cut a part of u1:', 'from: red', 'newest replaces u2').map(({ kind, target }) => [kind, target])).toStrictEqual([['replace', 3], ['cut', 1], ['replace', 2]])
  })
})

const NO_NOTES: CompactionAnswer = { requirements: '', messages: [], blocks: [], assets: [] }

describe('answerHasNotes', () => {
  // An answer that the model cut off at once holds nothing, or only headings.
  it('is false for an answer with nothing that Dez can read', () => {
    expect(answerHasNotes(readCompactionAnswer(''))).toBe(false)
    expect(answerHasNotes(readCompactionAnswer('## Requirements and decisions\n## User messages\n## Assets\n'))).toBe(false)
  })

  it.each<[string, Partial<CompactionAnswer>]>([
    ['only requirements text', { requirements: 'Red only.' }],
    ['only message lines', { messages: [message(1, 'keep')] }],
    ['only a block', { blocks: [block('replace', 'final', 1, null)] }],
    ['only asset lines', { assets: [asset('a', 'keep', 'The cat.')] }],
  ])('is true for an answer with %s', (_name, part) => {
    expect(answerHasNotes({ ...NO_NOTES, ...part })).toBe(true)
  })
})
