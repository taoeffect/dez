import { describe, expect, it } from 'vitest'
import { cappedModelDocs, MAX_DOC_FIELDS, MAX_DOC_HELP_LENGTH, MAX_DOC_VALUE_LENGTH, MAX_DOC_VALUES, type DocField } from './modelDocs'

describe('cappedModelDocs', () => {
  it('drops a value or a default that is too long, and never cuts it', () => {
    const long = 'x'.repeat(MAX_DOC_VALUE_LENGTH + 1)
    const capped = cappedModelDocs({ fields: [{ name: 'size', type: 'string', default: long, values: ['1:1', long] }] })
    expect(capped.fields).toEqual([{ name: 'size', type: 'string', values: ['1:1'] }])
  })

  it('keeps at most the capped count of fields and values, and a help text on one capped line', () => {
    const fields: DocField[] = Array.from({ length: MAX_DOC_FIELDS + 5 }, (_, at) => ({
      name: `field_${at}`,
      type: 'integer',
      help: `Line one\nline two ${'y'.repeat(MAX_DOC_HELP_LENGTH)}`,
      values: Array.from({ length: MAX_DOC_VALUES + 5 }, (_, value) => value),
    }))
    const capped = cappedModelDocs({ fields, maxPromptLength: 15000 })
    expect(capped.fields).toHaveLength(MAX_DOC_FIELDS)
    expect(capped.maxPromptLength).toBe(15000)
    const first = capped.fields[0]
    expect(first.type === 'integer' && first.values).toHaveLength(MAX_DOC_VALUES)
    expect(first.help).not.toContain('\n')
    expect(first.help?.length).toBeLessThanOrEqual(MAX_DOC_HELP_LENGTH)
  })
})
