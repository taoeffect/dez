import { describe, expect, it } from 'vitest'
import { historyFileName, isConversationHistoryPath, isHistoryFileName, isInConversationHistory, nextHistoryNumber } from './conversationWork'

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

describe('conversation history paths', () => {
  it('matches the conversation-history folder and its paths in any letter case', () => {
    expect(['conversation-history', 'conversation-history/compaction-001.md', 'Conversation-History', 'CONVERSATION-HISTORY/notes.md'].every(isInConversationHistory)).toBe(true)
    expect(['conversation-history-old', 'conversation-history-old/a.md', 'notes/conversation-history', 'compaction-history'].some(isInConversationHistory)).toBe(false)
  })

  it('matches only virtual paths under /work/conversation-history', () => {
    expect(['/work/conversation-history', '/work/conversation-history/compaction-001.md', '/work/Conversation-History/a.md'].every(isConversationHistoryPath)).toBe(true)
    expect(['/work/conversation-history-old', '/work/notes/conversation-history', '/apps/conversation-history', '/work/compaction-history'].some(isConversationHistoryPath)).toBe(false)
  })
})
