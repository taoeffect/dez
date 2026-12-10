import { describe, expect, it } from 'vitest'
import { parsePromptsJson, serializePromptsJson } from './prompts'

describe('prompts persistence format', () => {
  it('falls back to an empty prompt list when JSON is malformed', () => {
    expect(parsePromptsJson('{')).toEqual([])
  })

  it('filters invalid prompt entries and serializes valid prompts', () => {
    const prompts = parsePromptsJson(JSON.stringify([
      { id: '1', name: 'a', content: 'body' },
      { id: '2', name: 'missing content' },
      null,
    ]))

    expect(prompts).toEqual([{ id: '1', name: 'a', content: 'body' }])
    expect(serializePromptsJson(prompts)).toBe(JSON.stringify(prompts, null, 2))
  })

  it('takes the bad characters out of a name, and numbers a name that is then empty or taken', () => {
    const prompts = parsePromptsJson(JSON.stringify([
      { id: '1', name: 're"view', content: 'a' },
      { id: '2', name: 'review', content: 'b' },
      { id: '3', name: '"🙂"', content: 'c' },
      { id: '4', name: '🙂', content: 'd' },
      { id: '5', name: 'Отчёт.v2', content: 'e' },
    ]))

    expect(prompts.map((prompt) => prompt.name)).toStrictEqual(['review-2', 'review', 'prompt', 'prompt-2', 'Отчёт.v2'])
    expect(prompts.map((prompt) => prompt.content)).toStrictEqual(['a', 'b', 'c', 'd', 'e'])
  })
})
