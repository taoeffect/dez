import { describe, expect, it } from 'vitest'
import { jobInfo } from '../tools/testing'
import { compactionNotesText } from './compactionNotes'
import { conversationJobStartIds, textJobStartIds } from './jobStarts'
import { bridgedInvoke, compactionBlock, evalBlock, invokeBlock, notesData, waitBlock } from './testing'
import type { Role, Section } from './types'

// The notes of a compaction whose reply had the jobs `j-aaaa` and `j-bbbb`.
const NOTES = compactionNotesText(notesData({
  jobs: [jobInfo({ id: 'j-aaaa' }), jobInfo({ id: 'j-bbbb', status: 'finished', call: { number: 2, label: 'A dog' } })],
}))

// A reply that started `j-cccc` with a call, and `j-dddd` and `j-eeee` with
// the code of a `js_eval` call, then waited.
const REPLY = [
  'The reply starts its jobs.',
  invokeBlock('j-cccc', { number: 3 }),
  evalBlock([bridgedInvoke('j-dddd', 4), bridgedInvoke('j-eeee', 5)]),
  waitBlock('No job ended yet.'),
  'Done.',
].join('\n')

function section(role: Role, text: string, index: number): Section {
  return { id: `s${index}`, role, content: [{ kind: 'text', text }] }
}

describe('textJobStartIds', () => {
  it('gives the job of each call block and of each call of the code of a js_eval call', () => {
    expect(textJobStartIds('agent', REPLY, false)).toStrictEqual(['j-cccc', 'j-dddd', 'j-eeee'])
  })

  // A block in a message of the user is only text that the user wrote.
  it('gives no job for a section of the user', () => {
    expect(textJobStartIds('user', REPLY, false)).toStrictEqual([])
    expect(textJobStartIds('user', `${compactionBlock(NOTES)}\n${REPLY}`, true)).toStrictEqual([])
  })

  it('counts the job lines of the notes of a compaction as starts, with the blocks of the reply after them', () => {
    expect(textJobStartIds('agent', `${compactionBlock(NOTES)}\n${REPLY}`, true)).toStrictEqual(['j-aaaa', 'j-bbbb', 'j-cccc', 'j-dddd', 'j-eeee'])
    expect(textJobStartIds('agent', compactionBlock(NOTES), true)).toStrictEqual(['j-aaaa', 'j-bbbb'])
  })

  it('gives no job for a reply with no call that started one', () => {
    expect(textJobStartIds('agent', `Some text.\n${waitBlock('No job ended yet.')}`, false)).toStrictEqual([])
  })
})

describe('conversationJobStartIds', () => {
  it('gives the starts of every reply of a compacted conversation, and none of its messages', () => {
    const sections = [
      section('agent', `${compactionBlock(NOTES)}\nThe reply goes on.`, 0),
      section('user', invokeBlock('j-ffff'), 1),
      section('agent', REPLY, 2),
    ]

    expect([...conversationJobStartIds(sections)]).toStrictEqual(['j-aaaa', 'j-bbbb', 'j-cccc', 'j-dddd', 'j-eeee'])
  })

  it('gives no start for a conversation whose reply lost its blocks', () => {
    const sections = [section('user', 'Make a cat.', 0), section('agent', 'The reply starts its jobs.\nDone.', 1)]

    expect(conversationJobStartIds(sections).size).toBe(0)
  })
})
