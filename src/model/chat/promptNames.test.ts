import { describe, expect, it } from 'vitest'
import { cleanPromptName, isPromptName } from './promptNames'

describe('prompt name rule', () => {
  it('takes letters and digits of any language, with their marks, and "-", "_", "."', () => {
    for (const name of ['code-review_v1.2', 'Отчёт', '日本語', 'हिन्दी', 'ภาษาไทย', 'naïve', 'nai\u0308ve', '٣']) {
      expect(isPromptName(name), name).toBe(true)
      expect(cleanPromptName(name), name).toBe(name)
    }
  })

  it('takes out every other character', () => {
    expect(isPromptName('')).toBe(false)
    expect(cleanPromptName('say "hi" now')).toBe('sayhinow')
    expect(cleanPromptName('a\uE000b\uE001c\u001Ed\uE003e')).toBe('abcde')
    expect(cleanPromptName('a/b:c🙂<d>&e\tf')).toBe('abcdef')
    expect(cleanPromptName('"🙂"')).toBe('')
  })
})
