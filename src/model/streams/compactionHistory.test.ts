import { describe, expect, it } from 'vitest'
import { CARRIED_USER_ASSETS_LABEL, compactionBlockText } from '../chat/compaction'
import { compactionNotesText, type NotesAsset } from '../chat/compactionNotes'
import { fontTagText } from '../chat/fontTags'
import { mediaTagText } from '../chat/mediaTags'
import { idImage, messagePart, notesData, replyPart } from '../chat/testing'
import { toolBlockText } from '../chat/toolBlocks'
import type { Section } from '../chat/types'
import { READ_MAX_CHARACTERS } from '../tools/appsTool'
import { historyFileName } from '../tools/conversationWork'
import { textOfBytes } from '../tools/lineEdits'
import { compactionHistoryFiles, historyAssetFiles, type HistoryFile } from './compactionHistory'
import { conversationAssets } from './mediaRequest'
import { reply, user } from './testing'

const IMAGE = '/home/u/.config/dez/assets/images/red.png'

const utf8Size = (text: string) => new TextEncoder().encode(text).length

// The text of a file after its header: its messages.
function body(text: string): string {
  return text.slice(text.indexOf('\n\n## ') + 1)
}

// The bodies of the parts of a text as one text, with no heading of a
// message that goes on from the part before.
function joinedParts(files: readonly HistoryFile[]): string {
  return files.map(({ text }) => body(text).replace(/^\n## \d+\. [^\n]+ \(continued\)\n\n/, '')).join('')
}

// A line that starts or ends inside a character.
const brokenCharacter = (line: string) => /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(line)

describe('compactionHistoryFiles', () => {
  it('writes each message under its place and role, with tool calls as text, and no thinking and no path', () => {
    const call = toolBlockText({ id: 'call_1', name: 'model_list', status: 'success', arguments: { filter: 'fox' }, result: '1 model' })
    const sections: Section[] = [
      user('u1', `Make a fox like ![id=a](${IMAGE}).`),
      { ...reply('a1', `Let me look.\n${call}\nDone.`), thinking: { text: 'Secret plan', replay: { kind: 'field', field: 'reasoning' } } },
      user('u2', 'Make @a red.'),
      { ...reply('a2', 'Red it is.'), thinking: { text: 'Second plan', replay: { kind: 'field', field: 'reasoning' } } },
    ]

    const files = compactionHistoryFiles(sections, 4, [])

    expect(files.map(({ name }) => name)).toStrictEqual(['compaction-004.md'])
    expect(files[0].text.startsWith('# Conversation history 4\n')).toBe(true)
    expect(body(files[0].text)).toBe([
      '',
      '## 1. User',
      '',
      'Make a fox like ![id=a](image).',
      '',
      '## 2. Assistant',
      '',
      'Let me look.',
      '[Tool call: model_list {"filter":"fox"}]',
      '1 model',
      '[End of tool result]',
      'Done.',
      '',
      '## 3. User',
      '',
      'Make @a red.',
      '',
      '## 4. Assistant',
      '',
      'Red it is.',
      '',
    ].join('\n'))
    expect(files[0].text).not.toMatch(/Secret plan|Second plan/)
    expect(files[0].text).not.toContain('/home/u')
  })

  // The summary of a model goes into no history file: the model reads it
  // when it writes the new notes.
  it('skips the compaction block of an earlier compaction while keeping the reply text after it', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Notes.')
    const sections = [reply('c', `${block}\nTyped after it.`), user('u1', 'Make it red.')]

    const text = compactionHistoryFiles(sections, 2, [])[0].text
    expect(body(text)).toBe([
      '',
      '## 1. Assistant',
      '',
      'Typed after it.',
      '',
      '## 2. User',
      '',
      'Make it red.',
      '',
    ].join('\n'))
    expect(text).not.toContain('Notes.')
  })

  // When one reply compacts twice in a row with no new user turn between them,
  // section 0 holds both the prior block and the post-block tool rounds.
  it('keeps the post-block reply when one reply compacts twice in a row with no new user turn', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Earlier notes.')
    const call = toolBlockText({ id: 'call_1', name: 'model_list', status: 'success', arguments: { filter: 'fox' }, result: '1 model' })
    const sections = [reply('c', `${block}\nChecking models.\n${call}\nDone.`)]

    const text = compactionHistoryFiles(sections, 2, [])[0].text
    expect(body(text)).toBe([
      '',
      '## 1. Assistant',
      '',
      'Checking models.',
      '[Tool call: model_list {"filter":"fox"}]',
      '1 model',
      '[End of tool result]',
      'Done.',
      '',
    ].join('\n'))
    expect(text).not.toContain('Earlier notes.')
  })

  // When the reply that ran the earlier compaction wrote no text (a stop or
  // error) and the user wrote again, each new user section gets its own clean
  // heading, while legacy carried-assets sections are skipped.
  it('gives new user turns their own headings after a compaction with no reply text, and skips legacy carried-assets sections', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Notes.')
    const sections = [
      reply('c', block),
      user('carried', `${CARRIED_USER_ASSETS_LABEL}\n${idImage(IMAGE, 'a')}`),
      user('u1', 'Try again.'),
      reply('a1', 'Done.'),
      user('u2', ''),
      user('u3', 'Make it red.'),
    ]

    const text = compactionHistoryFiles(sections, 2, [])[0].text
    expect(body(text)).toBe([
      '',
      '## 1. User',
      '',
      'Try again.',
      '',
      '## 2. Assistant',
      '',
      'Done.',
      '',
      '## 3. User',
      '',
      'Make it red.',
      '',
    ].join('\n'))
    expect(text).not.toContain('Notes.')
    expect(text).not.toContain(CARRIED_USER_ASSETS_LABEL)
  })

  // A model searches the files with the pattern of the header to find where
  // each message starts, and a reply often has numbered headings of its own.
  it('tells a pattern that finds the heading of each message, and no numbered heading of a reply or asset list', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Notes.')
    const ownHeadings = ['## 1. Setup', '## 2. Next steps']
    const sections = [
      reply('c', `${block}\nTyped after it.`),
      user('u1', 'Plan the film.'),
      reply('a1', `${ownHeadings[0]}\n\n${'Long step. '.repeat(600)}\n\n${ownHeadings[1]}`),
    ]
    const files = compactionHistoryFiles(sections, 2, [{ id: 'd', file: 'd.png' }], { fileBytes: 4096, lineCharacters: 300 })
    const lines = files.flatMap(({ text }) => text.split('\n'))
    const found = files.flatMap(({ text }) => {
      const pattern = new RegExp(/The pattern "([^"]+)" finds them\./.exec(text)?.[1] ?? '$^')
      return text.split('\n').filter((line) => pattern.test(line))
    })

    expect(files.length).toBeGreaterThan(1)
    expect(lines).toStrictEqual(expect.arrayContaining([...ownHeadings, '## Stored files of the assets']))
    expect(found).toContain('## 2. User')
    expect(found).toContain('## 3. Assistant (continued)')
    expect(found).toStrictEqual(lines.filter((line) => line.startsWith('## ') && !ownHeadings.includes(line) && line !== '## Stored files of the assets'))
  })

  // The `apps` tool reads and searches no file with a zero byte.
  it('writes a zero character as U+FFFD, so that the apps tool reads the file', () => {
    const call = toolBlockText({ id: 'call_1', name: 'js_eval', status: 'success', arguments: { code: 'header()' }, result: 'RIFF\u0000\u0000WAVE' })
    const [file] = compactionHistoryFiles([user('u1', 'Read the header.'), reply('a1', call)], 1, [])

    expect(textOfBytes(new TextEncoder().encode(file.text))).toContain('RIFF\uFFFD\uFFFDWAVE')
  })

  it('breaks each line that one apps read call cannot show whole, between words when it can, and never inside a character', () => {
    const words = Array.from({ length: 30_000 }, (_, index) => `w${index}`).join(' ')
    // One ASCII letter first, so that a cut at the limit falls inside an emoji.
    const emoji = `x${'😀'.repeat(40_000)}`
    const letters = 'x'.repeat(120_000)
    const [file] = compactionHistoryFiles([user('u1', words), user('u2', emoji), user('u3', letters)], 1, [])

    const lines = file.text.split('\n')
    lines.forEach((line, index) => {
      expect(`${index + 1}: ${line}`.length).toBeLessThanOrEqual(READ_MAX_CHARACTERS)
      expect(brokenCharacter(line)).toBe(false)
    })
    const messageLines = (heading: string) => {
      const from = lines.indexOf(heading) + 2
      const to = lines.indexOf('', from)
      return lines.slice(from, to < 0 ? undefined : to)
    }
    const wordLines = messageLines('## 1. User')
    expect(wordLines.length).toBeGreaterThan(1)
    expect(wordLines.slice(0, -1).every((line) => line.endsWith(' '))).toBe(true)
    expect(wordLines.join('')).toBe(words)
    expect(messageLines('## 2. User').join('')).toBe(emoji)
    expect(messageLines('## 3. User').join('')).toBe(letters)
  })

  describe('a text over the size of a file', () => {
    const sections: Section[] = [
      user('u1', 'Short message, é.'),
      reply('a1', Array.from({ length: 800 }, (_, index) => `é${index}`).join(' ')),
      // One ASCII letter first, so that a cut at the limit falls inside an emoji.
      user('u2', `x${'😀'.repeat(1_000)}`),
      ...Array.from({ length: 12 }, (_, index) => reply(`r${index}`, `Reply ${index}: ${'ü'.repeat(150)}`)),
    ]
    const limits = { fileBytes: 4096, lineCharacters: 300 }
    const [whole] = compactionHistoryFiles(sections, 2, [], { ...limits, fileBytes: Infinity })

    it('goes into parts within the size, each with the header, that hold the whole text in order', () => {
      const files = compactionHistoryFiles(sections, 2, [], limits)
      expect(files.length).toBeGreaterThan(2)
      expect(files.map(({ name }) => name)).toStrictEqual(files.map((_, index) => historyFileName(2, index + 1)))
      files.forEach(({ text }, index) => {
        expect(utf8Size(text)).toBeLessThanOrEqual(limits.fileBytes)
        expect(text.startsWith('# Conversation history 2\n')).toBe(true)
        expect(text).toContain(`This text is in ${files.length} parts, compaction-002-part-1.md to compaction-002-part-${files.length}.md, and this is part ${index + 1}.`)
        expect(text.split('\n').some(brokenCharacter)).toBe(false)
        expect(body(text).split('\n').every((line) => line.length <= limits.lineCharacters)).toBe(true)
      })
      // The long reply goes on in the next part, under its heading again.
      expect(files.some(({ text }) => text.includes('\n## 2. Assistant (continued)\n'))).toBe(true)
      expect(joinedParts(files)).toBe(body(whole.text))
    })

    it('is one file when it fits the size exactly', () => {
      const size = utf8Size(whole.text)

      expect(compactionHistoryFiles(sections, 2, [], { ...limits, fileBytes: size })).toStrictEqual([whole])
      expect(compactionHistoryFiles(sections, 2, [], { ...limits, fileBytes: size - 1 }).length).toBeGreaterThan(1)
    })

    it('breaks a line by its bytes, when it holds more than a part does', () => {
      const emoji = '😀'.repeat(3_000)
      const files = compactionHistoryFiles([user('u1', emoji)], 1, [], { fileBytes: 4096, lineCharacters: Infinity })
      expect(files.length).toBeGreaterThan(1)
      files.forEach(({ text }) => {
        expect(utf8Size(text)).toBeLessThanOrEqual(4096)
        expect(text.split('\n').some(brokenCharacter)).toBe(false)
      })
      expect(joinedParts(files).replace(/^\n## 1\. User\n\n/, '').replaceAll('\n', '')).toBe(emoji)
    })
  })

  // No file holds the messages that such notes keep word for word, and the
  // next compaction keeps only the newest message of the user.
  describe('a compaction block whose notes name no history file', () => {
    const HISTORY_LINE = (count: number) => `Each message up to place ${count} is from the notes of the compaction before this one`
    const blockOf = (notes: string) => compactionBlockText({ count: 1, lastId: 'a', pictures: [] }, notes)
    const afterBlock = (notes: string) => [reply('c', `${blockOf(notes)}\nPart two is done.`), user('u1', 'Now part three.')]
    const NEW_TURNS = ['## 1. Assistant', '', 'Part two is done.', '', '## 2. User', '', 'Now part three.', '']

    // The v0.61.0 layout: the first message, the middle messages that the
    // model kept, and the final message pair. That Dez saved no history.
    it('starts the file with the messages that notes of Dez 0.61.0 keep, before the reply after the block, and the header tells which they are', () => {
      const notes = [
        compactionNotesText(notesData({ summary: 'The fox film has three parts.' })),
        '## User messages',
        '### First message',
        messagePart(`THE BRIEF: a film about a fox like ![id=a](${IMAGE}), in three parts.`),
        '### Relevant middle messages',
        'Dez left out 2 other messages of the user here: the work at hand no longer needed their words.',
        messagePart('Each part is 10 seconds long.'),
        '### Final message pair',
        'The last reply of the assistant before the final message of the user, with its tool calls left out:',
        replyPart('Part one is done.'),
        'The final message of the user, which came after that reply:',
        messagePart('Now part two.'),
      ].join('\n\n')

      const [file] = compactionHistoryFiles(afterBlock(notes), 1, [])

      expect(body(file.text)).toBe([
        '',
        '## 1. User',
        '',
        'THE BRIEF: a film about a fox like ![id=a](image), in three parts.',
        '',
        '## 2. User',
        '',
        'Each part is 10 seconds long.',
        '',
        '## 3. Assistant',
        '',
        'Part one is done.',
        '',
        '## 4. User',
        '',
        'Now part two.',
        '',
        '## 5. Assistant',
        '',
        'Part two is done.',
        '',
        '## 6. User',
        '',
        'Now part three.',
        '',
      ].join('\n'))
      expect(file.text).toContain(HISTORY_LINE(4))
      expect(file.text).not.toContain('The fox film has three parts.')
      expect(file.text).not.toContain('Dez left out')
      expect(file.text).not.toContain('/home/u')
    })

    it('takes the last message pair of notes whose history Dez could not save', () => {
      const notes = compactionNotesText(notesData({ finalReply: 'Part one is done.', finalMessage: 'Now part two.' }))

      const [file] = compactionHistoryFiles(afterBlock(notes), 2, [])

      expect(body(file.text)).toBe(['', '## 1. Assistant', '', 'Part one is done.', '', '## 2. User', '', 'Now part two.', '', '## 3. Assistant', '', 'Part two is done.', '', '## 4. User', '', 'Now part three.', ''].join('\n'))
      expect(file.text).toContain(HISTORY_LINE(2))
    })

    it('takes no message of notes that name a history file: that file holds them', () => {
      const notes = compactionNotesText(notesData({ finalReply: 'Part one is done.', finalMessage: 'Now part two.', history: ['/work/conversation-history/compaction-001.md'] }))

      const [file] = compactionHistoryFiles(afterBlock(notes), 2, [])

      expect(body(file.text)).toBe(['', ...NEW_TURNS].join('\n'))
      expect(file.text).not.toContain('from the notes of the compaction before this one')
    })

    it('keeps each part within the size, each with the line of the header', () => {
      const notes = compactionNotesText(notesData({ finalReply: 'ü'.repeat(900), finalMessage: 'Go on.' }))
      const limits = { fileBytes: 4096, lineCharacters: 300 }

      const files = compactionHistoryFiles([reply('c', `${blockOf(notes)}\n${'é'.repeat(2_000)}`)], 2, [], limits)

      expect(files.length).toBeGreaterThan(1)
      files.forEach(({ text }) => {
        expect(utf8Size(text)).toBeLessThanOrEqual(limits.fileBytes)
        expect(text).toContain(HISTORY_LINE(2))
      })
    })
  })

  describe('the stored files of the assets', () => {
    const LIST_HEADING = '## Stored files of the assets'

    it('lists them after the messages, under the heading that the header tells', () => {
      const [file] = compactionHistoryFiles([user('u1', 'Make a fox.'), reply('a1', 'Done.')], 1, [{ id: 'b', file: 'k1.png' }, { id: 'c', file: 'k2.mp4' }])

      expect(body(file.text)).toBe(['', '## 1. User', '', 'Make a fox.', '', '## 2. Assistant', '', 'Done.', '', LIST_HEADING, '', '@b: k1.png', '@c: k2.mp4', ''].join('\n'))
      expect(file.text.slice(0, file.text.indexOf('\n\n## '))).toContain(`"${LIST_HEADING}"`)
    })

    it('goes on with a long list in the next part, under its heading again, within the size', () => {
      const assetFiles = Array.from({ length: 200 }, (_, index) => ({ id: `a${index}`, file: `${String(index).padStart(36, '0')}.png` }))
      const files = compactionHistoryFiles([user('u1', 'Hi.')], 1, assetFiles, { fileBytes: 4096, lineCharacters: 300 })
      expect(files.length).toBeGreaterThan(3)
      files.forEach(({ text }) => expect(utf8Size(text)).toBeLessThanOrEqual(4096))
      // A message that does not fit in the rest of a part starts a new one.
      expect(files.map(({ text }) => body(text).split('\n')[1])).toStrictEqual(['## 1. User', LIST_HEADING, ...files.slice(2).map(() => `${LIST_HEADING} (continued)`)])
      expect(files.flatMap(({ text }) => text.split('\n').filter((line) => line.startsWith('@')))).toStrictEqual(assetFiles.map(({ id, file }) => `@${id}: ${file}`))
    })
  })
})

describe('historyAssetFiles', () => {
  const APP = '/home/u/.config/dez'
  const CACHE = '/home/u/.cache/dez'
  const clip = { url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }

  // A linked file is the user's own, with the user's own name, and no
  // cleanup deletes it.
  it('names the stored file and the temp copy of each asset, in the order of the text, and no linked file and no clip of a URL', () => {
    const sections = [
      user('u1', `Like ${idImage('/home/u/Pictures/fox.png', 'a')} and ${idImage(`${APP}/assets/images/k1.png`, 'b')}.`),
      reply('a1', [
        mediaTagText({ ...clip, kind: 'video', id: 'c', type: 'video/mp4', src: `${CACHE}/media/k2.mp4` }),
        mediaTagText({ ...clip, kind: 'audio', id: 'd', type: 'audio/mpeg', src: null, url: 'https://clips.example/d.mp3' }),
        fontTagText({ id: 'e', type: 'font/ttf', src: `${APP}/assets/fonts/k3.ttf`, name: 'Foco', other: [] }),
      ].join('\n')),
      user('u2', idImage(`${APP}/assets/generated/images/k4.webp`, 'f')),
    ]

    expect(historyAssetFiles(sections, conversationAssets(sections).found.values(), APP, CACHE)).toStrictEqual([
      { id: 'b', file: 'k1.png' },
      { id: 'c', file: 'k2.mp4' },
      { id: 'e', file: 'k3.ttf' },
      { id: 'f', file: 'k4.webp' },
    ])
  })

  // The block of the conversation after one compaction, whose notes keep
  // three assets and name the history files `history`.
  const kept = (id: string, kind: NotesAsset['kind'], text: string): NotesAsset => ({ id, kind, facts: '-', origin: 'from the user', sentence: '', byReply: false, text })
  const blockOf = (history: string[]) => compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, compactionNotesText(notesData({
    assets: [
      kept('a', 'image', idImage(`${APP}/assets/images/old.png`, 'a')),
      kept('b', 'video', mediaTagText({ ...clip, kind: 'video', id: 'b', type: 'video/mp4', src: `${APP}/assets/generated/video/old.mp4` })),
      kept('c', 'font', fontTagText({ id: 'c', type: 'font/ttf', src: `${APP}/assets/fonts/old.ttf`, name: 'Old', other: [] })),
    ],
    history,
  })))
  const afterBlock = (block: string) => [
    // Asset `d` starts right at `block.textFrom`, in the post-block reply.
    reply('c', `${block}\n${idImage(`${APP}/assets/generated/images/post.png`, 'd')}`),
    user('u1', idImage(`${APP}/assets/images/later.png`, 'e')),
    reply('a1', mediaTagText({ ...clip, kind: 'audio', id: 'f', type: 'audio/mpeg', src: `${CACHE}/media/later.mp3` })),
  ]
  const NEW_FILES = [{ id: 'd', file: 'post.png' }, { id: 'e', file: 'later.png' }, { id: 'f', file: 'later.mp3' }]

  // The history file that the notes name lists them.
  it('lists no asset of a compaction block whose notes name a history file, and the assets of the reply after it and of the later turns', () => {
    const sections = afterBlock(blockOf(['/work/conversation-history/compaction-001.md']))

    expect(historyAssetFiles(sections, conversationAssets(sections).found.values(), APP, CACHE)).toStrictEqual(NEW_FILES)
  })

  // No earlier file lists them (notes of Dez 0.61.0, or a save that failed).
  it('lists the assets of a compaction block whose notes name no history file first', () => {
    const sections = afterBlock(blockOf([]))

    expect(historyAssetFiles(sections, conversationAssets(sections).found.values(), APP, CACHE)).toStrictEqual([
      { id: 'a', file: 'old.png' },
      { id: 'b', file: 'old.mp4' },
      { id: 'c', file: 'old.ttf' },
      ...NEW_FILES,
    ])
  })
})
