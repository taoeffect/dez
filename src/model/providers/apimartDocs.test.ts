import { describe, expect, it } from 'vitest'
import { docPageCandidates, modelDocsOfPage } from './apimartDocs'
import type { DocField, ModelDocs } from './modelDocs'
import doubaoPage from './apimartDocs.doubao.fixture.md?raw'
import gptImage2Page from './apimartDocs.gpt-image-2.fixture.md?raw'
import indexText from './apimartDocs.index.fixture.txt?raw'
import magi2Page from './apimartDocs.magi-2.fixture.md?raw'
import minimaxH3MaxPage from './apimartDocs.minimax-h3-max.fixture.md?raw'
import minimaxH3Page from './apimartDocs.minimax-h3.fixture.md?raw'
import seedanceFlashPage from './apimartDocs.seedance-2-5-flash.fixture.md?raw'

// The fixtures are trimmed copies of the live docs (2026-11-27): the index,
// and of each page the part before its first code block, that block (the
// cURL request), the parameter part, and the request examples.
const INDEX_URL = 'https://docs.apimart.ai/_llms/en/api-manual.txt'
const PAGES = 'https://docs.apimart.ai/en/api-reference/'

function facts(page: string, modelId: string): ModelDocs {
  const docs = modelDocsOfPage(page, modelId)
  if (!docs) throw new Error(`No facts of ${modelId}`)
  return docs
}

// The field `name` with no help text: the help is the text of the docs.
function field(docs: ModelDocs, name: string): Omit<DocField, 'help'> | undefined {
  const found = docs.fields.find((candidate) => candidate.name === name)
  if (!found) return undefined
  const { help: _help, ...rest } = found
  return rest
}

function values(docs: ModelDocs, name: string): Array<string | number> | undefined {
  const found = docs.fields.find((candidate) => candidate.name === name)
  return found && found.type !== 'boolean' ? found.values : undefined
}

describe('modelDocsOfPage', () => {
  it('reads the fields, values, ranges, and defaults of the magi-2 page', () => {
    const docs = facts(magi2Page, 'magi-2')
    expect(field(docs, 'duration')).toMatchObject({ type: 'integer', default: 5, range: { min: 4, max: 30 } })
    expect(values(docs, 'resolution')).toEqual(['1080p'])
    expect(field(docs, 'aspect_ratio')).toMatchObject({ type: 'string', default: '16:9' })
    expect(values(docs, 'aspect_ratio')).toEqual(expect.arrayContaining(['21:9', 'auto']))
    expect(field(docs, 'generate_audio')).toEqual({ name: 'generate_audio', type: 'boolean', default: true })
    // "`-1` for random" is no end of the range.
    expect(field(docs, 'seed')).toMatchObject({ type: 'integer', range: { min: 0, max: 2147483647 } })
    // "`edit` and `extend` are not supported".
    expect(field(docs, 'omni_reference_task_type')).toMatchObject({ default: 'auto', values: ['auto', 'reference'] })
    expect(field(docs, 'seconds')).toBeUndefined()
    expect(field(docs, 'audio')).toBeUndefined()
    expect(docs.maxPromptLength).toBe(15000)
  })

  it('takes no values of a sentence that refuses them', () => {
    const docs = facts(seedanceFlashPage, 'seedance-2-5-flash')
    expect(values(docs, 'resolution')).toEqual(['480p', '720p'])
  })

  it('takes no field name that the provider takes in place of the field as a value', () => {
    // "(field name `aspect_ratio` is also accepted)"
    expect(values(facts(seedanceFlashPage, 'seedance-2-5-flash'), 'size')).not.toContain('aspect_ratio')
    // "You may also pass `size` or `ratio` with the same effect."
    expect(values(facts(minimaxH3Page, 'MiniMax-H3'), 'aspect_ratio')).toEqual(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'])
  })

  it('serves only the model ids that the model field names, out of refusals', () => {
    expect(field(facts(doubaoPage, 'seedance-1-0-pro-fast'), 'duration')).toMatchObject({ range: { min: 2, max: 12 } })
    expect(modelDocsOfPage(doubaoPage, 'seedance-1-0-pro-quality')).not.toBeNull()
    expect(modelDocsOfPage(doubaoPage, 'seedance-1-0-pro')).toBeNull()
    // "The dotted name `seedance-2.5-flash` is not supported."
    expect(modelDocsOfPage(seedanceFlashPage, 'seedance-2.5-flash')).toBeNull()
    expect(modelDocsOfPage(minimaxH3MaxPage, 'MiniMax-H3')).toBeNull()
  })

  it('gives no range when a bound is no number', () => {
    // "between `-1` and `2^32-1`"
    expect(field(facts(doubaoPage, 'seedance-1-0-pro-fast'), 'seed')).not.toHaveProperty('range')
  })

  it('reads a hyphen range only after the word "range"', () => {
    const page = [
      '## Request parameters',
      '**model** `string` *required*',
      '`test-video`',
      '**duration** `integer` (default: 5)',
      'Range: 3-15 (minimum 3 seconds, maximum 15 seconds)',
      '**⚠️ Note:** Must be a plain number (e.g. `6`)',
      '**seed** `integer`',
      'Random seed, range `0-2147483647`.',
      '**steps** `integer`',
      'Changed on 2026-11-25.',
    ].join('\n\n')
    const docs = facts(page, 'test-video')
    expect(field(docs, 'duration')).toMatchObject({ range: { min: 3, max: 15 } })
    expect(field(docs, 'seed')).toMatchObject({ range: { min: 0, max: 2147483647 } })
    expect(field(docs, 'steps')).not.toHaveProperty('range')
  })

  it('leaves out the fields of the items of an array', () => {
    const names = facts(minimaxH3MaxPage, 'MiniMax-H3-Max').fields.map((candidate) => candidate.name)
    expect(names).toEqual(expect.arrayContaining(['duration', 'resolution', 'aspect_ratio']))
    expect(names).not.toContain('url')
    expect(names).not.toContain('role')
  })

  it('leaves out the item fields that only the example of their array names', () => {
    const page = [
      '## Request parameters',
      '**model** `string` *required*',
      '`test-video`',
      '**tools** `array<object>`',
      'Tools. Example: `[{"type": "web_search"}]`',
      '**Field Description**',
      '**type** `string` *required*',
      'Options: `web_search`',
      '**duration** `integer` (default: 5)',
      'From `4` to `10` seconds.',
    ].join('\n\n')
    expect(facts(page, 'test-video').fields.map((candidate) => candidate.name)).toEqual(['duration'])
  })

  it('takes the values of a table of the field, and none of a table of other things', () => {
    const docs = facts(gptImage2Page, 'gpt-image-2')
    // The pixel table under `resolution` lists the ratios of `size`.
    expect(values(docs, 'resolution')).toEqual(['1k', '2k', '4k'])
    expect(values(docs, 'size')).toEqual(expect.arrayContaining(['auto', '1:1', '21:9', '9:21']))
  })

  it('reads a header default without the escapes of Markdown', () => {
    const page = [
      '## Request parameters',
      '**model** `string` *required*',
      '`test-video`',
      '**person\\_generation** `string` (default: allow\\_adult)',
      'Values: `allow_adult`, `disallow`',
    ].join('\n\n')
    expect(field(facts(page, 'test-video'), 'person_generation')).toEqual({ name: 'person_generation', type: 'string', default: 'allow_adult', values: ['allow_adult', 'disallow'] })
  })

  it('takes no prose default from a sentence about another field', () => {
    const page = [
      '## Request parameters',
      '**model** `string` *required*',
      '`test-video`',
      '**draft\\_task\\_id** `string`',
      '* `resolution` supports `1080p` / `4k`; it defaults to `1080p` when omitted',
      '**resolution** `string`',
      'Values: `720p`, `1080p`',
    ].join('\n\n')
    expect(field(facts(page, 'test-video'), 'draft_task_id')).not.toHaveProperty('default')
  })

  it('keeps the text of a field before a heading, and gives the text of the heading to no field', () => {
    const page = [
      '## Request parameters',
      '**model** `string` *required*',
      '`test-video`',
      '**resolution** `string`',
      'Values: `720p`, `1080p`. The size of the video.',
      '### Image fields',
      'For frame images, name the role.',
      '**first\\_frame** `string`',
      'Values: `start`, `end`.',
    ].join('\n\n')
    const docs = facts(page, 'test-video')
    expect(docs.fields.find((candidate) => candidate.name === 'resolution')).toEqual({ name: 'resolution', type: 'string', values: ['720p', '1080p'], help: 'Values: 720p, 1080p. The size of the video.' })
    expect(docs.fields.find((candidate) => candidate.name === 'first_frame')).toEqual({ name: 'first_frame', type: 'string', values: ['start', 'end'], help: 'Values: start, end.' })
  })

  // Each of these texts made a regex of the reader backtrack for 0.7-6 s,
  // and the time grew with the square or the cube of the text's length. A
  // page from the network can have 1 MiB.
  it('reads a page whose text makes a regex backtrack in a short time', () => {
    const page = (header: string, text: string) => ['## Request parameters', '**model** `string` *required*', '`test-video`', header, text].join('\n\n')
    const pages = [
      page(`**seed** \`integer\` (default:${' '.repeat(3000)}`, 'A seed.'),
      page(`**seed** \`integer\` ${'(default:'.repeat(20000)}`, 'A seed.'),
      page('**size** `string`', `Values: \`1:1\` ${'return '.repeat(16000)}`),
      page('**size** `string`', `Values: \`1:1\`${'\n'.repeat(40000)}The size.`),
      page('**size** `string`', `Values: \`1:1\` ${'['.repeat(40000)}`),
    ]
    const started = performance.now()
    const names = pages.map((text) => facts(text, 'test-video').fields.map((candidate) => candidate.name))

    expect(performance.now() - started).toBeLessThan(1000)
    expect(names).toEqual([['seed'], ['seed'], ['size'], ['size'], ['size']])
  })
})

describe('docPageCandidates', () => {
  it('finds the page of a model by its family, its link, or its path', () => {
    expect(docPageCandidates(indexText, INDEX_URL, 'magi-2')).toEqual([`${PAGES}videos/magi-2/generation.md`])
    // The family `seedance-1-0-pro` serves its `-fast` model.
    expect(docPageCandidates(indexText, INDEX_URL, 'seedance-1-0-pro-fast')).toEqual([`${PAGES}videos/doubao/generation.md`])
  })

  it('puts the pages of the same name first, then the pages of the family', () => {
    expect(docPageCandidates(indexText, INDEX_URL, 'MiniMax-H3')).toEqual([
      `${PAGES}videos/minimax-h3/generation.md`,
      `${PAGES}videos/minimax-h3/max.md`,
      `${PAGES}videos/minimax-h3/context-ir.md`,
      `${PAGES}videos/minimax-h3/regeneration.md`,
      `${PAGES}images/minimax-h3-image/generation.md`,
      `${PAGES}images/minimax-h3-image-highspeed/generation.md`,
    ])
    expect(docPageCandidates(indexText, INDEX_URL, 'gpt-image-2.5-flare')[0]).toBe(`${PAGES}images/gpt-image-2.5/generation.md`)
  })

  it('finds no page of a model that the index does not name', () => {
    expect(docPageCandidates(indexText, INDEX_URL, 'whisper-1')).toEqual([])
    expect(docPageCandidates(indexText, INDEX_URL, 'nothing-here')).toEqual([])
  })
})
