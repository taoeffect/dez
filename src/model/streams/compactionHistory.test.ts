import { describe, expect, it } from 'vitest'
import { COMPACTION_MESSAGE_INTRO, COMPACTION_USER_MESSAGE_LABEL, compactionBlockText } from '../chat/compaction'
import { fontTagText } from '../chat/fontTags'
import { mediaTagText } from '../chat/mediaTags'
import { idImage } from '../chat/testing'
import { toolBlockText } from '../chat/toolBlocks'
import type { Section } from '../chat/types'
import { READ_MAX_CHARACTERS } from '../tools/appsTool'
import { textOfBytes } from '../tools/lineEdits'
import { compactionScope } from './compactionAssets'
import { compactionHistoryFiles, historyAssetFiles, historyFileName, isHistoryFileName, nextHistoryNumber, type HistoryFile } from './compactionHistory'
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
  it('writes each message under its place and role, with the number of each message of the user, tool calls as text, and no thinking and no path', () => {
    const call = toolBlockText({ id: 'call_1', name: 'model_list', status: 'success', arguments: { filter: 'fox' }, result: '1 model' })
    const sections: Section[] = [
      user('u1', `Make a fox like ![id=a](${IMAGE}).`),
      { ...reply('a1', `Let me look.\n${call}\nDone.`), thinking: { text: 'Secret plan', replay: { kind: 'field', field: 'reasoning' } } },
      user('u2', 'Make it red.'),
      { ...reply('a2', 'Red it is.'), thinking: { text: 'Second plan', replay: { kind: 'field', field: 'reasoning' } } },
    ]

    const files = compactionHistoryFiles(sections, 4, new Map([[0, 1], [2, 2]]), [])

    expect(files.map(({ name }) => name)).toStrictEqual(['compaction-004.md'])
    expect(files[0].text.startsWith('# Conversation history 4\n')).toBe(true)
    expect(body(files[0].text)).toBe([
      '',
      '## 1. User message 1',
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
      '## 3. User message 2',
      '',
      'Make it red.',
      '',
      '## 4. Assistant',
      '',
      'Red it is.',
      '',
    ].join('\n'))
    expect(files[0].text).not.toMatch(/Secret plan|Second plan/)
    expect(files[0].text).not.toContain('/home/u')
  })

  // So the history files make one chain.
  it('starts with the notes of the compaction before', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Notes.')
    const sections = [reply('c', `${block}\nTyped after it.`), user('u1', 'Make it red.')]

    expect(body(compactionHistoryFiles(sections, 2, new Map([[1, 4]]), [])[0].text)).toBe([
      '',
      '## 1. Notes of the compaction before',
      '',
      COMPACTION_MESSAGE_INTRO,
      '',
      'Notes.',
      '',
      '## 2. Assistant',
      '',
      'Typed after it.',
      '',
      '## 3. User message 4',
      '',
      'Make it red.',
      '',
    ].join('\n'))
  })

  // The compaction message of a block with no text after it holds the
  // sections up to the first reply.
  it('gives each message of the user the number of its section, past the user sections in the compaction message and the empty ones', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Notes.')
    const sections = [reply('c', block), user('u0', 'In the compaction message.'), reply('a1', 'Done.'), user('u1', ''), user('u2', 'Make it red.')]
    const headings = body(compactionHistoryFiles(sections, 2, new Map([[1, 3], [4, 5]]), [])[0].text).split('\n').filter((line) => line.startsWith('## '))

    expect(headings).toStrictEqual(['## 1. Notes of the compaction before', '## 2. Assistant', '## 3. User message 5'])
  })

  // The reply that ran the compaction wrote no text (a stop, an error),
  // and the user wrote again: that message is in the compaction message,
  // with no heading. The notes of the next compaction name it by its
  // number, and tell a model to search the saved text for "User message
  // <n>".
  describe('a message of the user that the compaction message holds', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Notes.')
    // The saved text of the next compaction, which runs at the submit of
    // the last section of `sections`.
    const savedText = (sections: readonly Section[]) => {
      const scope = compactionScope(sections, sections.at(-1)!.id)
      return body(compactionHistoryFiles(sections.slice(0, scope.end), 2, scope.sectionNumbers, [])[0].text)
    }

    it('has its number in a line of Dez at the start of that message', () => {
      const sections = [reply('c', block), user('u1', 'Try again.'), reply('a1', 'Done.'), user('u2', 'Make it red.'), reply('r', '')]

      expect(savedText(sections)).toBe([
        '',
        '## 1. Notes of the compaction before',
        '',
        `[Dez: User message 1 has no heading of its own. It is in this message, after the notes: its words follow the line "${COMPACTION_USER_MESSAGE_LABEL}".]`,
        '',
        COMPACTION_MESSAGE_INTRO,
        '',
        'Notes.',
        '',
        COMPACTION_USER_MESSAGE_LABEL,
        'Try again.',
        '',
        '## 2. Assistant',
        '',
        'Done.',
        '',
        '## 3. User message 2',
        '',
        'Make it red.',
        '',
      ].join('\n'))
    })

    it('is named with each other such message, in the order of the text', () => {
      const sections = [reply('c', block), user('u1', 'Try again.'), reply('a1', ''), user('u2', 'Are you there?'), reply('r', '')]
      const lines = savedText(sections).split('\n')

      expect(lines[3]).toMatch(/^\[Dez: User message 1 and User message 2 have no heading of their own\. /)
      expect(lines.filter((line) => line.startsWith('## '))).toStrictEqual(['## 1. Notes of the compaction before'])
      expect(lines.slice(-6)).toStrictEqual([COMPACTION_USER_MESSAGE_LABEL, 'Try again.', '', COMPACTION_USER_MESSAGE_LABEL, 'Are you there?', ''])
    })
  })

  // A model searches the files with the pattern of the header to find where
  // each message starts, and a reply often has numbered headings of its own.
  it('tells a pattern that finds the heading of each message, and no numbered heading of a reply', () => {
    const block = compactionBlockText({ count: 1, lastId: 'c', pictures: [] }, 'Notes.')
    const ownHeadings = ['## 1. Setup', '## 2. Next steps']
    const sections = [
      reply('c', `${block}\nTyped after it.`),
      user('u1', 'Plan the film.'),
      reply('a1', `${ownHeadings[0]}\n\n${'Long step. '.repeat(600)}\n\n${ownHeadings[1]}`),
    ]
    const files = compactionHistoryFiles(sections, 2, new Map([[1, 1]]), [], { fileBytes: 4096, lineCharacters: 300 })
    const lines = files.flatMap(({ text }) => text.split('\n'))
    const found = files.flatMap(({ text }) => {
      const pattern = new RegExp(/The pattern "([^"]+)" finds them\./.exec(text)?.[1] ?? '$^')
      return text.split('\n').filter((line) => pattern.test(line))
    })

    expect(files.length).toBeGreaterThan(1)
    expect(lines).toStrictEqual(expect.arrayContaining(ownHeadings))
    expect(found).toContain('## 3. User message 1')
    expect(found).toContain('## 4. Assistant (continued)')
    expect(found).toStrictEqual(lines.filter((line) => line.startsWith('## ') && !ownHeadings.includes(line)))
  })

  // The `apps` tool reads and searches no file with a zero byte.
  it('writes a zero character as U+FFFD, so that the apps tool reads the file', () => {
    const call = toolBlockText({ id: 'call_1', name: 'js_eval', status: 'success', arguments: { code: 'header()' }, result: 'RIFF\u0000\u0000WAVE' })
    const [file] = compactionHistoryFiles([user('u1', 'Read the header.'), reply('a1', call)], 1, new Map(), [])

    expect(textOfBytes(new TextEncoder().encode(file.text))).toContain('RIFF\uFFFD\uFFFDWAVE')
  })

  it('breaks each line that one apps read call cannot show whole, between words when it can, and never inside a character', () => {
    const words = Array.from({ length: 30_000 }, (_, index) => `w${index}`).join(' ')
    // One ASCII letter first, so that a cut at the limit falls inside an emoji.
    const emoji = `x${'😀'.repeat(40_000)}`
    const letters = 'x'.repeat(120_000)
    const [file] = compactionHistoryFiles([user('u1', words), user('u2', emoji), user('u3', letters)], 1, new Map(), [])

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
    const [whole] = compactionHistoryFiles(sections, 2, new Map(), [], { ...limits, fileBytes: Infinity })

    it('goes into parts within the size, each with the header, that hold the whole text in order', () => {
      const files = compactionHistoryFiles(sections, 2, new Map(), [], limits)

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

      expect(compactionHistoryFiles(sections, 2, new Map(), [], { ...limits, fileBytes: size })).toStrictEqual([whole])
      expect(compactionHistoryFiles(sections, 2, new Map(), [], { ...limits, fileBytes: size - 1 }).length).toBeGreaterThan(1)
    })

    it('breaks a line by its bytes, when it holds more than a part does', () => {
      const emoji = '😀'.repeat(3_000)
      const files = compactionHistoryFiles([user('u1', emoji)], 1, new Map(), [], { fileBytes: 4096, lineCharacters: Infinity })

      expect(files.length).toBeGreaterThan(1)
      files.forEach(({ text }) => {
        expect(utf8Size(text)).toBeLessThanOrEqual(4096)
        expect(text.split('\n').some(brokenCharacter)).toBe(false)
      })
      expect(joinedParts(files).replace(/^\n## 1\. User\n\n/, '').replaceAll('\n', '')).toBe(emoji)
    })
  })

  describe('the stored files of the assets', () => {
    const LIST_HEADING = '## Stored files of the assets'

    it('lists them after the messages, under the heading that the header tells', () => {
      const [file] = compactionHistoryFiles([user('u1', 'Make a fox.'), reply('a1', 'Done.')], 1, new Map([[0, 1]]), [{ id: 'b', file: 'k1.png' }, { id: 'c', file: 'k2.mp4' }])

      expect(body(file.text)).toBe(['', '## 1. User message 1', '', 'Make a fox.', '', '## 2. Assistant', '', 'Done.', '', LIST_HEADING, '', '@b: k1.png', '@c: k2.mp4', ''].join('\n'))
      expect(file.text.slice(0, file.text.indexOf('\n\n## '))).toContain(`"${LIST_HEADING}"`)
    })

    it('goes on with a long list in the next part, under its heading again, within the size', () => {
      const assetFiles = Array.from({ length: 200 }, (_, index) => ({ id: `a${index}`, file: `${String(index).padStart(36, '0')}.png` }))
      const files = compactionHistoryFiles([user('u1', 'Hi.')], 1, new Map(), assetFiles, { fileBytes: 4096, lineCharacters: 300 })

      expect(files.length).toBeGreaterThan(3)
      files.forEach(({ text }) => expect(utf8Size(text)).toBeLessThanOrEqual(4096))
      // A message that does not fit in the rest of a part starts a new one.
      expect(files.map(({ text }) => body(text).split('\n')[1])).toStrictEqual(['## 1. User', LIST_HEADING, ...files.slice(2).map(() => `${LIST_HEADING} (continued)`)])
      expect(files.flatMap(({ text }) => text.split('\n').filter((line) => line.startsWith('@')))).toStrictEqual(assetFiles.map(({ id, file }) => `@${id}: ${file}`))
    })
  })
})

describe('history file names', () => {
  it('names a file and a part of one, with at least 3 digits', () => {
    expect(historyFileName(1)).toBe('compaction-001.md')
    expect(historyFileName(12, 2)).toBe('compaction-012-part-2.md')
    expect(historyFileName(1000)).toBe('compaction-1000.md')
  })

  it('gives the number after the highest one of the folder, with a gap left as it is', () => {
    expect(nextHistoryNumber([])).toBe(1)
    expect(nextHistoryNumber(['compaction-001.md', 'compaction-004-part-2.md', 'compaction-002.md'])).toBe(5)
    // No history file: another name, another ending, no number, or a
    // number too large to count.
    expect(nextHistoryNumber(['notes.md', 'compaction-009.md.bak', 'compaction-x.md', `compaction-${'9'.repeat(20)}.md`, 'compaction-003.md'])).toBe(4)
  })

  it('tells the name of a history file and of a part from any other name', () => {
    expect(['compaction-001.md', 'compaction-012-part-2.md', 'compaction-1000.md'].every(isHistoryFileName)).toBe(true)
    expect(['notes.md', 'compaction-009.md.bak', 'compaction-x.md', 'Compaction-001.md', 'compaction-001-part-.md'].some(isHistoryFileName)).toBe(false)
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

    expect(historyAssetFiles(conversationAssets(sections).found.values(), APP, CACHE)).toStrictEqual([
      { id: 'b', file: 'k1.png' },
      { id: 'c', file: 'k2.mp4' },
      { id: 'e', file: 'k3.ttf' },
      { id: 'f', file: 'k4.webp' },
    ])
  })
})
