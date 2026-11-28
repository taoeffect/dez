// The reader of APIMart's API docs, for the doc facts of an image or video
// model (`ModelDocs`, modelDocs.ts). The request schema of a model's entry
// is one general schema for a whole kind of model, so it names fields that
// the model does not take, and it holds no lists of values. The doc page of
// the model tells them, in prose.
//
// The docs are Markdown pages that Mintlify serves. A plain-text index
// (`mediaApi.docsIndexUrl`) lists them: under `### Image Series` and
// `### Video Series`, a `#### <family>` heading, then one link line for each
// page of the family. The parameter part of a page holds one block for each
// field of a request: a header line `**name** \`type\` *required*
// (default: X)`, then its text. The text tells the values, in backticks.
// Each page is written by hand, so these rules are loose: a fact that they
// miss gives no fact, and a value that they read wrongly is only a hint
// (modelDocs.ts). Checked on all 105 image and video pages, 2026-11-27.
//
// The pages come from the network (up to 1 MiB), and Dez reads them on the
// one thread of its page. So each regex here must run in a time linear in
// its text: a part such as `.*` must not scan to the far end of the text
// again from each place where a match fails.
// https://docs.apimart.ai/_llms/en/api-manual.txt
// https://docs.apimart.ai/en/api-reference/videos/magi-2/generation.md
// https://docs.apimart.ai/en/api-reference/videos/doubao/generation.md

import type { DocField, ModelDocs } from './modelDocs'

// --- The page finder ---

const SERIES_HEADING = /^### (?:Image|Video) Series$/
const OUTER_HEADING = /^#{1,3} /
const LINK_LINE = /^- \[([^\]]*)\]\(([^)\s]+)\)/

// A name as the finder compares it: `MiniMax-H3` and `minimax-h3` are
// the same, and so are `seedance-2.5` and `seedance-2-5`.
function matchKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '')
}

// How well the key of a link matches the model id. The same key is the
// best match, and a longer key is better. A key that starts the id, or
// that the id starts, matches with the length of the shorter: the page of
// the family `seedance-1-0-pro` serves `seedance-1-0-pro-fast`, and the
// page `veo3` serves `veo3.1-fast`.
function keyScore(key: string, id: string): number {
  if (key.length < 2) return 0
  if (key === id) return 1000 + key.length
  return id.startsWith(key) || key.startsWith(id) ? Math.min(key.length, id.length) : 0
}

// The parts of the path of a doc page after `api-reference/<kind>/`, with
// no `.md`: `minimax-h3` and `max` of `.../videos/minimax-h3/max.md`.
function pathKeys(url: URL): string[] {
  const parts = url.pathname.replace(/\.md$/, '').split('/')
  const at = parts.indexOf('api-reference')
  return at < 0 ? [] : parts.slice(at + 2)
}

function absoluteUrl(href: string, base: string): URL | null {
  try {
    return new URL(href, base)
  } catch {
    return null
  }
}

/** The doc pages of the index that can be the page of `modelId`, best
 *  match first, then in index order. A page counts only when its model
 *  field names the id (`modelDocsOfPage`), so a caller reads them in this
 *  order until one counts. The URLs can be on any host: the caller checks
 *  them. */
export function docPageCandidates(indexText: string, indexUrl: string, modelId: string): string[] {
  const id = matchKey(modelId)
  if (id.length < 2) return []
  // By URL, in index order (a Map keeps the order of its first entries).
  const scores = new Map<string, number>()
  let inSeries = false
  let family = ''
  for (const line of indexText.split(/\r?\n/)) {
    if (OUTER_HEADING.test(line)) {
      inSeries = SERIES_HEADING.test(line.trimEnd())
      family = ''
      continue
    }
    if (!inSeries) continue
    if (line.startsWith('#### ')) {
      family = line.slice(5)
      continue
    }
    const link = LINK_LINE.exec(line)
    const url = link && absoluteUrl(link[2], indexUrl)
    if (!url) continue
    const score = Math.max(...[family, link[1], ...pathKeys(url)].map((key) => keyScore(matchKey(key), id)))
    if (score > (scores.get(url.href) ?? 0)) scores.set(url.href, score)
  }
  return [...scores].sort(([, a], [, b]) => b - a).map(([url]) => url)
}

// --- The page parser ---

type FieldType = DocField['type']

const PARAMETER_HEADING = /^## (?:Request parameters|Body|Parameters)\s*$/i
const PART_END = /^## /
const HEADING = /^#{1,6} /
const FENCE = /^\s*(?:```|~~~)/
// `**aspect\_ratio** \`string\` (default: 16:9)`: Markdown escapes the `_`
// of a name. A bold line whose name has spaces is prose.
const FIELD_HEADER = /^\*\*((?:[A-Za-z0-9_]|\\_)+)\*\*\s+`([^`]+)`(.*)$/
// A bold line with nothing after it, such as `**Fields**`: the docs put
// one before the fields of the items of an array.
const LABEL_LINE = /^\*\*[^*]+\*\*\s*$/
// The start of the `(default: X)` of a header; `headerDefault` finds its end.
const HEADER_DEFAULT = /\(default:/i
const TOKEN = /`([^`]+)`/g
// A sentence that tells what the provider refuses: its values are no
// values of the field. Not "excluding": magi-2 takes `21:9`, except with a
// first frame. "Only `720p` is supported, not `1080p`" splits before the
// "not" (`sentences`). `isRefusal` adds "return(s) … error".
const REFUSAL = /unsupported|not supported|n't supported|HTTP 4\d\d|rejected|^not\s/i
const ALIAS_FIELD = /^alias (?:for|of)\b/i
// A sentence that names another field that the provider takes in place of
// this one: "Alias: `aspect_ratio`", "You may also pass `size` or `ratio`",
// "(field name `aspect_ratio` is also accepted)".
const ALIAS_SENTENCE = /alias|field name|may also pass/i
// A value is one word of the provider's API: no spaces, quotes, JSON, URL,
// or list of values.
const VALUE_SHAPE = /^[^\s"'{}[\]<>=,;()]+$/
const NUMBER = String.raw`-?\d+(?:\.\d+)?`
// The forms of a range: "from `4` to `30`", "between `a` and `b`",
// "`4`–`30`", "`2` \~ `12`" (Markdown escapes the `~`), "2–30", and, after
// the word "range", "3-15" or "`0-100`" (kling-v3: "Range: 3-15"). A bare
// "3-15" with a hyphen tells no range: it can be a part of a date. A number
// must end where its token ends: "between `-1` and `2^32-1`" tells no
// range.
const RANGES = [
  new RegExp(String.raw`\b(?:from|between)\s+\`?(${NUMBER})\`?\s+(?:to|and)\s+\`?(${NUMBER})(?:\`|(?![\d.^\w]))`, 'gi'),
  new RegExp(String.raw`\`(${NUMBER})\`\s*(?:–|—|-|\\?~|to)\s*\`(${NUMBER})\``, 'g'),
  /(?<![\d.`])(\d+)\s*(?:–|—|\\?~)\s*(\d+)(?![\d.`])/g,
  new RegExp(String.raw`\brange:?\s+\`?(${NUMBER})\s*-\s*(${NUMBER})(?:\`|(?![\d.^\w]))`, 'gi'),
]
const PROSE_DEFAULTS = [/\bdefaults?(?:\s+is|\s+to|:)?\s+`([^`]+)`/i, /`([^`]+)`\s*\(default\)/i]
// The forms of the longest prompt, after the commas of numbers, the
// backticks, and the bold marks are gone: "up to 15000 characters",
// "Maximum: 7000 characters", "max 2500 characters", "no more than 3072
// characters", "must be 1 – 32000 characters long". Not tokens.
const PROMPT_LIMIT = /(?:\b(?:up to|maximum:?|max|at most|no more than|not exceed|no longer than)|≤|\d\s*[–-])\s*(\d+)(?: unicode)? characters/i

interface FieldBlock {
  name: string
  type: string
  // The rest of the header line: `*required*`, `(default: X)`.
  rest: string
  // The text of the field, with no code.
  text: string
  // A heading came between the field before and this one.
  afterHeading: boolean
  // The text ends with a label line, right before the next field.
  endsWithLabel: boolean
}

/** The doc facts of the page `pageText` for `modelId`, or null when the
 *  page is not the page of the model: its model field does not name the
 *  id, or the page has no parameter part. */
export function modelDocsOfPage(pageText: string, modelId: string): ModelDocs | null {
  const lines = pageText.split(/\r?\n/)
  const inCode = codeLines(lines)
  const start = lines.findIndex((line, at) => !inCode[at] && PARAMETER_HEADING.test(line))
  if (start < 0) return null
  const end = lines.findIndex((line, at) => at > start && !inCode[at] && PART_END.test(line))
  const blocks = fieldBlocks(lines.slice(start + 1, end < 0 ? undefined : end), inCode.slice(start + 1, end < 0 ? undefined : end))
  const model = blocks.find((block) => block.name === 'model')
  if (!model || !modelNames(model).some((name) => name.toLowerCase() === modelId.toLowerCase())) return null

  const names = new Set(blocks.map((block) => block.name))
  const fields: DocField[] = []
  let maxPromptLength: number | undefined
  for (const block of topLevelBlocks(blocks, exampleKeys(lines, inCode))) {
    if (block.name === 'prompt') {
      maxPromptLength ??= promptLimit(block.text)
      continue
    }
    const type = scalarType(block.type)
    if (block.name === 'model' || !type || fields.some((field) => field.name === block.name)) continue
    const help = plainText(block.text)
    if (ALIAS_FIELD.test(help)) continue
    fields.push(docField(block, type, names, help))
  }
  return { fields, ...(maxPromptLength !== undefined && { maxPromptLength }) }
}

// Which lines are in a fenced code block, fences included.
function codeLines(lines: readonly string[]): boolean[] {
  let open = false
  return lines.map((line) => {
    if (FENCE.test(line)) {
      open = !open
      return true
    }
    return open
  })
}

// The field blocks of the parameter part, in page order: nested fields
// too, as the docs write the fields of the items of an array at the same
// level as the others.
function fieldBlocks(lines: readonly string[], inCode: readonly boolean[]): FieldBlock[] {
  const blocks: FieldBlock[] = []
  // The block that the next lines belong to; none after a heading, whose
  // text tells of no one field.
  let current: FieldBlock | undefined
  let text: string[] = []
  let afterHeading = false
  const finish = (endsAtField: boolean) => {
    if (current) {
      current.text = text.join('\n').trim()
      const last = text.findLast((line) => line.trim() !== '')
      current.endsWithLabel = endsAtField && last !== undefined && LABEL_LINE.test(last.trim())
    }
    text = []
  }
  for (const [at, line] of lines.entries()) {
    if (inCode[at]) continue
    const header = FIELD_HEADER.exec(line)
    if (header) {
      finish(true)
      current = { name: header[1].replace(/\\_/g, '_'), type: header[2], rest: header[3], text: '', afterHeading, endsWithLabel: false }
      blocks.push(current)
      afterHeading = false
    } else if (HEADING.test(line)) {
      finish(false)
      current = undefined
      afterHeading = true
    } else {
      text.push(line)
    }
  }
  finish(false)
  return blocks
}

// The fields of a request itself, not those of the items of an array or
// an object. The docs give the item fields no mark of their end, so the
// keys of the examples tell it: an item part starts at a label line after
// an array or object field (`**Fields**`), and ends at a heading, at a key
// of a request, or at a field that no item of an example has. The
// examples are the request examples of the page and the JSON tokens in
// the text of the field (`[{"type": "web_search"}]` for `tools`).
function topLevelBlocks(blocks: readonly FieldBlock[], examples: { top: Set<string>, items: Set<string> }): FieldBlock[] {
  const top: FieldBlock[] = []
  let itemKeys: ReadonlySet<string> | null = null
  for (const block of blocks) {
    if (itemKeys && (block.afterHeading || examples.top.has(block.name) || (itemKeys.size > 0 && !itemKeys.has(block.name)))) itemKeys = null
    if (itemKeys) continue
    top.push(block)
    if (block.endsWithLabel && scalarType(block.type) === null) {
      const keys = new Set(examples.items)
      for (const token of tokensOf(block.text)) addItemKeys(jsonValue(token), keys)
      itemKeys = keys
    }
  }
  return top
}

// The keys of the request examples of the page: the code blocks whose JSON
// (or the JSON from their first `{` to their last `}`, as in a curl
// command) is an object with a `model` key. `items` holds the keys of the
// objects inside it, at any depth.
function exampleKeys(lines: readonly string[], inCode: readonly boolean[]): { top: Set<string>, items: Set<string> } {
  const top = new Set<string>()
  const items = new Set<string>()
  for (const code of codeBlocks(lines, inCode)) {
    const example = exampleObject(code)
    if (!example || !('model' in example)) continue
    for (const [key, value] of Object.entries(example)) {
      top.add(key)
      addItemKeys(value, items)
    }
  }
  return { top, items }
}

// Adds the keys of the objects in `value`, at any depth, to `keys`.
function addItemKeys(value: unknown, keys: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) addItemKeys(item, keys)
  } else if (isObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      keys.add(key)
      addItemKeys(inner, keys)
    }
  }
}

function jsonValue(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function codeBlocks(lines: readonly string[], inCode: readonly boolean[]): string[] {
  const blocks: string[] = []
  let block: string[] | null = null
  for (const [at, line] of lines.entries()) {
    if (FENCE.test(line)) {
      if (block) blocks.push(block.join('\n'))
      block = block ? null : []
    } else if (block && inCode[at]) {
      block.push(line)
    }
  }
  return blocks
}

function exampleObject(code: string): Record<string, unknown> | null {
  // The code itself, or a JSON body in a shell command or in the code of a
  // language.
  for (const text of [code, code.slice(code.indexOf('{'), code.lastIndexOf('}') + 1)]) {
    const value = jsonValue(text)
    if (isObject(value)) return value
  }
  return null
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The type of a scalar field, or null for an array, an object, or a URL
// list. `integer | string` takes the number: the docs ask for it.
function scalarType(type: string): FieldType | null {
  const parts = type.replace(/\\/g, '').toLowerCase().split('|').map((part) => part.trim()).filter((part) => part !== 'null')
  const numeric = parts.find((part): part is 'integer' | 'number' => part === 'integer' || part === 'number')
  if (numeric) return parts.every((part) => part === numeric || part === 'string') ? numeric : null
  const [only] = parts
  return parts.length === 1 && (only === 'string' || only === 'boolean') ? only : null
}

// The names of the model field: its backticked names, out of refusals
// (seedance-2-5-flash: "The dotted name `seedance-2.5-flash` is not
// supported"), and its default. A name of an alias sentence counts: the
// provider takes it.
function modelNames(block: FieldBlock): string[] {
  const names = sentences(block.text)
    .filter((sentence) => !isRefusal(sentence))
    .flatMap((sentence) => tokensOf(sentence).map(unquoted))
  const fallback = headerDefault(block)
  return fallback ? [...names, fallback] : names
}

function tokensOf(sentence: string): string[] {
  return [...sentence.matchAll(TOKEN)].map((match) => match[1].trim())
}

// The `(default: X)` of the header of a field, up to the first `)`.
// Markdown escapes some characters there (`allow\_adult`). `indexOf` finds
// the end: the regex `\(default:([^)]*)\)` scans to the end of the line from
// each `(default:` that no `)` comes after.
function headerDefault(block: FieldBlock): string | undefined {
  const mark = HEADER_DEFAULT.exec(block.rest)
  if (!mark) return undefined
  const start = mark.index + mark[0].length
  const end = block.rest.indexOf(')', start)
  return end < 0 ? undefined : unquoted(block.rest.slice(start, end).trim().replace(/\\(.)/g, '$1'))
}

// The sentences of a text: one on each line (a list item, a table row),
// and more on a line after each `.`. "…, not `1080p`" is a sentence of its
// own, which `isRefusal` drops.
function sentences(text: string): string[] {
  return text.split(/\n|(?<=\.)\s+|[,;]\s+(?=not\s)/).map((sentence) => sentence.trim()).filter((sentence) => sentence !== '')
}

// A sentence that tells what the provider refuses (`REFUSAL`), or "return(s)
// … error". The regex `returns? .*error` scans to the end of the sentence
// from each "return", so the "error" after the first "return" is found with
// a second search.
function isRefusal(sentence: string): boolean {
  if (REFUSAL.test(sentence)) return true
  const at = sentence.search(/returns? /i)
  return at >= 0 && /error/i.test(sentence.slice(at))
}

// The text of a field without the tables of other things. A table whose
// header starts with the name of the field (`| size | Type |`) lists its
// values in its first column: only that cell of each row stays. The cells
// of other tables hold values of other fields (the pixels of each
// `size` and `resolution`, a row for each model).
function withFieldTables(text: string, name: string): string {
  const lines: string[] = []
  let tableRow = -1
  let fieldTable = false
  for (const line of text.split('\n')) {
    const cells = /^\s*\|/.test(line) ? line.trim().replace(/^\||\|$/g, '').split('|') : null
    if (!cells) {
      tableRow = -1
      lines.push(line)
      continue
    }
    tableRow += 1
    if (tableRow === 0) fieldTable = cells[0].replace(/[`*\\]/g, '').trim().toLowerCase() === name.toLowerCase()
    // Row 1 is the line of dashes under the header.
    if (fieldTable && tableRow > 1) lines.push(cells[0])
  }
  return lines.join('\n')
}

function docField(block: FieldBlock, type: FieldType, names: ReadonlySet<string>, help: string): DocField {
  const base = { name: block.name, ...(help !== '' && { help }) }
  const kept = sentences(withFieldTables(block.text, block.name)).filter((sentence) => !isRefusal(sentence) && !ALIAS_SENTENCE.test(sentence))
  // A default in prose counts only in a sentence that names no other field:
  // the text of `draft_task_id` tells "`resolution` supports `1080p` /
  // `4k`; it defaults to `1080p`".
  const own = kept.filter((sentence) => !tokensOf(sentence).some((token) => token !== block.name && names.has(token)))
  const fallback = typedValue(type, headerDefault(block) ?? proseDefault(own.join('\n')))
  if (type === 'boolean') return { ...base, type, ...(typeof fallback === 'boolean' && { default: fallback }) }
  const tokens = kept
    .flatMap(tokensOf)
    .filter((token) => !names.has(token) && VALUE_SHAPE.test(token) && /[a-z0-9]/i.test(token) && !token.includes('://'))
  if (type === 'string') {
    const values = uniqueTexts(tokens)
    return { ...base, type, ...(typeof fallback === 'string' && { default: fallback }), ...(values.length > 0 && { values }) }
  }
  const values = [...new Set(tokens.map((token) => typedValue(type, token)).filter((value) => typeof value === 'number'))]
  const range = textRange(kept, type)
  return {
    ...base,
    type,
    ...(typeof fallback === 'number' && { default: fallback }),
    ...(values.length > 0 && { values }),
    ...(range && { range }),
  }
}

function unquoted(text: string): string {
  return text.replace(/^["']|["']$/g, '')
}

// The first default that the text tells: "default `5`", "defaults to
// `5`", "Default: `16:9`", or "`16:9` (default)".
function proseDefault(text: string): string | undefined {
  const matches = PROSE_DEFAULTS.map((form) => form.exec(text)).filter((match) => match !== null)
  return matches.sort((a, b) => a.index - b.index)[0]?.[1]
}

// `token` as a value of a field of `type`, or undefined when it is none.
function typedValue(type: FieldType, token: string | undefined): string | number | boolean | undefined {
  if (token === undefined) return undefined
  if (type === 'boolean') return /^(?:true|false)$/i.test(token) ? token.toLowerCase() === 'true' : undefined
  if (type === 'integer') return /^-?\d+$/.test(token) ? Number(token) : undefined
  if (type === 'number') return new RegExp(`^${NUMBER}$`).test(token) ? Number(token) : undefined
  return VALUE_SHAPE.test(token) && token !== 'null' ? token : undefined
}

// The texts once each: the docs write `16:9` and `16:9` again, or `auto`
// and `AUTO`. The first form stays.
function uniqueTexts(tokens: readonly string[]): string[] {
  const seen = new Set<string>()
  return tokens.filter((token) => {
    const key = token.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// The smallest and the largest number of the ranges of the sentences. A
// whole-number field takes no range of fractions.
function textRange(sentences: readonly string[], type: 'integer' | 'number'): { min: number, max: number } | undefined {
  let range: { min: number, max: number } | undefined
  for (const sentence of sentences) {
    for (const form of RANGES) {
      for (const match of sentence.matchAll(form)) {
        const [min, max] = [Number(match[1]), Number(match[2])]
        if (min > max || (type === 'integer' && !(Number.isInteger(min) && Number.isInteger(max)))) continue
        range = range ? { min: Math.min(range.min, min), max: Math.max(range.max, max) } : { min, max }
      }
    }
  }
  return range
}

function promptLimit(text: string): number | undefined {
  const match = PROMPT_LIMIT.exec(text.replace(/(?<=\d),(?=\d{3})|\*\*|`/g, ''))
  const limit = match ? Number(match[1]) : 0
  return limit > 0 ? limit : undefined
}

// The text of a field as plain text on one line: no Markdown marks, no
// note markers, and the text of each link. A list mark and a link take no
// line break or bracket in their parts, which keeps each regex linear.
function plainText(text: string): string {
  return text
    .replace(/^>\s?\[![A-Z]+\]\s*$/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[ \t]*[*-][ \t]+/gm, '')
    .replace(/\[([^[\]]*)\]\([^()]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/\\(.)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
