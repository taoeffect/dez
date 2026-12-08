import { describe, expect, it } from 'vitest'
import { OpenAiStreamParser } from './openaiSse'
import type { SseStreamEnd, SseTokenEvent } from './types'

type Delta = Record<string, unknown>

function chunk(delta: Delta, finishReason: string | null = null): string {
  return JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finishReason }] })
}

// Feeds the payloads in order and returns every event, with the events of
// `finish()` last, plus the replay.
function run(payloads: string[], thinking = true): { events: SseTokenEvent[], end: SseStreamEnd } {
  const parser = new OpenAiStreamParser(thinking)
  const events = payloads.flatMap((data) => parser.parse(data))
  const end = parser.finish()
  return { events: [...events, ...end.events], end }
}

// Joins neighboring text events of one kind, so tests do not depend on how
// the parser cuts the text.
function joined(events: SseTokenEvent[]): SseTokenEvent[] {
  const result: SseTokenEvent[] = []
  for (const event of events) {
    const last = result[result.length - 1]
    if ((event.kind === 'token' || event.kind === 'thinking') && last && last.kind === event.kind) {
      result[result.length - 1] = { kind: event.kind, token: last.token + event.token }
    } else {
      result.push(event)
    }
  }
  return result
}

describe('OpenAiStreamParser reasoning text', () => {
  it.each(['reasoning_content', 'reasoning', 'reasoning_text'])('reads %s as thinking', (field) => {
    const { events } = run([chunk({ [field]: 'Plan.' }), chunk({ content: 'Answer.' }), '[DONE]'])

    expect(events).toStrictEqual([
      { kind: 'thinking', token: 'Plan.' },
      { kind: 'token', token: 'Answer.' },
      { kind: 'done' },
    ])
  })

  it('ignores null and empty reasoning fields', () => {
    const { events, end } = run([
      chunk({ reasoning_content: null, reasoning: '', content: 'Hi' }),
      '[DONE]',
    ])

    expect(events).toStrictEqual([{ kind: 'token', token: 'Hi' }, { kind: 'done' }])
    expect(end.replay).toBeUndefined()
  })

  it('takes the text of one field per chunk when a server sends it twice', () => {
    const { events } = run([
      chunk({
        reasoning_content: 'Once.',
        reasoning: 'Once.',
        reasoning_details: [{ type: 'reasoning.text', text: 'Once.', index: 0 }],
      }),
    ])

    expect(events).toStrictEqual([{ kind: 'thinking', token: 'Once.' }])
  })

  // A live NanoGPT reply of Claude Haiku 5.5 (2026-12-07; cut: no ids, a
  // short signature). It streams `reasoning`, then sends the whole text
  // again in `reasoning_details`, with the signature. Its `anthropic_event`
  // chunks hold the text a third time, in a field that Dez does not read.
  it('shows the text once when the details repeat the text of a field that streamed', () => {
    const pieces = ['I\'m fact', 'oring 1001 into ', '7 ×', ' 11 × 13, so', ' it is', 'n\'t prime.', '\n\n']
    const anthropicEvent = (delta: Delta) =>
      chunk({ anthropic_event: { event: { type: 'content_block_delta', index: 0, delta }, blockType: 'thinking' } })
    const details = [{ type: 'reasoning.text', text: pieces.join(''), format: 'anthropic-claude-v1', index: 0, signature: 'CAQS0gMK' }]
    const answer = 'No, 1001 is not prime because it equals 7 × 11 × 13.'
    const { events, end } = run([
      chunk({ role: 'assistant' }),
      ...pieces.flatMap((piece) => [anthropicEvent({ type: 'thinking_delta', thinking: piece }), chunk({ reasoning: piece })]),
      anthropicEvent({ type: 'signature_delta', signature: 'CAQS0gMK' }),
      chunk({ reasoning_details: details }),
      chunk({ content: answer }),
      chunk({}, 'stop'),
      '[DONE]',
    ])

    expect(joined(events)).toStrictEqual([
      { kind: 'thinking', token: pieces.join('') },
      { kind: 'token', token: answer },
      { kind: 'done' },
    ])
    expect(end.replay).toStrictEqual({ kind: 'reasoningDetails', details })
  })

  it('shows the text and summary of reasoning_details when no text field is set', () => {
    const { events } = run([
      chunk({ reasoning_details: [{ type: 'reasoning.summary', summary: 'Short. ', index: 0 }] }),
      chunk({ reasoning_details: [{ type: 'reasoning.text', text: 'Long.', index: 1 }] }),
      chunk({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'xyz', index: 2 }] }),
    ])

    expect(events).toStrictEqual([
      { kind: 'thinking', token: 'Short. ' },
      { kind: 'thinking', token: 'Long.' },
    ])
  })

  it('drops all reasoning and keeps the content as it is without thinking support', () => {
    const { events, end } = run([
      chunk({ reasoning_content: 'Plan.', content: '<think>x</think>Answer' }),
      '[DONE]',
    ], false)

    expect(events).toStrictEqual([
      { kind: 'token', token: '<think>x</think>Answer' },
      { kind: 'done' },
    ])
    expect(end).toStrictEqual({ events: [] })
  })
})

describe('OpenAiStreamParser replay', () => {
  it('names the text field of the first reasoning', () => {
    expect(run([chunk({ reasoning_content: 'a' }), chunk({ reasoning: 'b' }), '[DONE]']).end.replay)
      .toStrictEqual({ kind: 'field', field: 'reasoning_content' })
    expect(run([chunk({ reasoning: 'a' }), chunk({}, 'stop')]).end.replay)
      .toStrictEqual({ kind: 'field', field: 'reasoning' })
  })

  it('gives no field replay for reasoning_text, which servers do not take back', () => {
    expect(run([chunk({ reasoning_text: 'a' }), '[DONE]']).end.replay).toBeUndefined()
  })

  it('gives no replay when the stream ends before [DONE] or a finish_reason', () => {
    expect(run([chunk({ reasoning_content: 'a' }), chunk({ content: 'b' })]).end.replay).toBeUndefined()
  })

  // OpenRouter reports a failure after the 200 status as a chunk with a
  // top-level `error` and `finish_reason: "error"`. The last detail can then
  // lack the signature that a later piece would bring.
  it('gives no replay when the server reports an error inside the stream', () => {
    const details = chunk({ reasoning_details: [{ type: 'reasoning.text', text: 'Th', index: 0 }] })
    const errorChunk = JSON.stringify({
      error: { code: 'server_error', message: 'Provider disconnected unexpectedly' },
      choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
    })

    expect(run([details, errorChunk, '[DONE]']).end.replay).toBeUndefined()
    expect(run([details, chunk({}, 'error')]).end.replay).toBeUndefined()
    expect(run([details, chunk({}, 'stop'), '{"error":{"message":"late"}}']).end.replay).toBeUndefined()
  })

  it('merges reasoning_details pieces by index, in stream order', () => {
    const { end } = run([
      chunk({ reasoning_details: [{ type: 'reasoning.text', text: 'Th', index: 0, format: 'anthropic-claude-v1', signature: null }] }),
      chunk({ reasoning_details: [{ type: 'reasoning.text', text: 'ink.', index: 0 }] }),
      chunk({ reasoning_details: [{ type: 'reasoning.text', index: 0, signature: 'sig' }] }),
      // An object literal cannot hold an own `__proto__` key; JSON text can.
      '{"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.encrypted","data":"xyz","index":1,"__proto__":{"polluted":true}}]}}]}',
      chunk({ content: 'Answer' }, 'stop'),
    ])

    expect(end.replay).toStrictEqual({
      kind: 'reasoningDetails',
      details: [
        { type: 'reasoning.text', text: 'Think.', index: 0, format: 'anthropic-claude-v1', signature: 'sig' },
        { type: 'reasoning.encrypted', data: 'xyz', index: 1 },
      ],
    })
  })

  it('prefers reasoning_details over the text field it came with', () => {
    const { end } = run([
      chunk({ reasoning: 'a', reasoning_details: [{ type: 'reasoning.text', text: 'a', index: 0 }] }),
      '[DONE]',
    ])

    expect(end.replay?.kind).toBe('reasoningDetails')
  })

  it('keeps the last GitHub Copilot reasoning_opaque', () => {
    const { events, end } = run([
      chunk({ reasoning_text: 'Plan.' }),
      chunk({ reasoning_opaque: 'first' }),
      chunk({ reasoning_opaque: 'last' }),
      chunk({ content: 'Answer' }, 'stop'),
    ])

    expect(events).toStrictEqual([{ kind: 'thinking', token: 'Plan.' }, { kind: 'token', token: 'Answer' }])
    expect(end.replay).toStrictEqual({ kind: 'copilot', opaque: 'last' })
  })
})

describe('OpenAiStreamParser errors', () => {
  const errorChunk = (error: unknown, content = '') => JSON.stringify({
    error,
    choices: [{ index: 0, delta: { content }, finish_reason: 'error' }],
  })

  it.each([
    // OpenRouter: `code` is the HTTP status of the failure.
    ['an OpenRouter error', { code: 429, message: 'Rate limited', metadata: { error_type: 'rate_limit_exceeded' } }, { status: 429, code: 'rate_limit_exceeded', message: 'Rate limited' }],
    ['a string code', { code: 'server_error', message: 'Provider disconnected' }, { code: 'server_error', message: 'Provider disconnected' }],
    ['an OpenAI error type', { type: 'server_error', code: null, message: 'Overloaded' }, { code: 'server_error', message: 'Overloaded' }],
    // Only a number in the error range of HTTP is a status.
    ['a number code that is no HTTP status', { code: 1301, message: 'Unsafe content' }, { code: '1301', message: 'Unsafe content' }],
    ['a string error', 'Upstream failed', { message: 'Upstream failed' }],
    ['no error object', undefined, { message: '' }],
  ])('gives an error event for %s', (_case, error, fields) => {
    expect(run([errorChunk(error)]).events).toStrictEqual([{ kind: 'error', ...fields }])
  })

  it('gives the text of the chunk before its error, and the error after the end too', () => {
    const error = { code: 502, message: 'Provider returned error' }

    expect(run([chunk({ content: 'Partial' }), errorChunk(error, ' answer')]).events).toStrictEqual([
      { kind: 'token', token: 'Partial' },
      { kind: 'token', token: ' answer' },
      { kind: 'error', status: 502, message: 'Provider returned error' },
    ])
    expect(run([chunk({ content: 'Done' }, 'stop'), JSON.stringify({ error })]).events).toStrictEqual([
      { kind: 'token', token: 'Done' },
      { kind: 'error', status: 502, message: 'Provider returned error' },
    ])
  })

  it('gives the text held back as a possible inline tag before the error', () => {
    expect(run([chunk({ content: '<thi' }), errorChunk('Failed')]).events).toStrictEqual([
      { kind: 'token', token: '<thi' },
      { kind: 'error', message: 'Failed' },
    ])
  })
})

describe('OpenAiStreamParser inline tags', () => {
  it('moves a leading <think> block to thinking, with tags split across chunks', () => {
    const { events, end } = run([
      chunk({ content: '\n<th' }),
      chunk({ content: 'ink>\nStep one.' }),
      chunk({ content: ' Step two.\n</th' }),
      chunk({ content: 'ink>\n\nThe answer' }),
      chunk({ content: ' is 4.' }),
      '[DONE]',
    ])

    expect(joined(events)).toStrictEqual([
      { kind: 'thinking', token: 'Step one. Step two.' },
      { kind: 'token', token: 'The answer is 4.' },
      { kind: 'done' },
    ])
    expect(end.replay).toBeUndefined()
  })

  it('handles <thought> and a whole block in one chunk', () => {
    const { events } = run([chunk({ content: '<thought>Hmm.</thought>Yes.' })])

    expect(events).toStrictEqual([{ kind: 'thinking', token: 'Hmm.' }, { kind: 'token', token: 'Yes.' }])
  })

  it('shows the thinking of a stream that ends inside the tag', () => {
    const { events } = run([chunk({ content: '<think>Cut ' }), chunk({ content: 'off </thi' })])

    expect(joined(events)).toStrictEqual([{ kind: 'thinking', token: 'Cut off </thi' }])
  })

  it('leaves a tag that is not at the start, and a partial tag at the end, as text', () => {
    expect(joined(run([chunk({ content: 'Use <think> tags.' })]).events))
      .toStrictEqual([{ kind: 'token', token: 'Use <think> tags.' }])
    expect(joined(run([chunk({ content: ' <thi' })]).events))
      .toStrictEqual([{ kind: 'token', token: ' <thi' }])
  })

  it('does not split tags after a reasoning field', () => {
    const { events, end } = run([
      chunk({ reasoning_content: 'Plan.' }),
      chunk({ content: '<think>literal</think>' }),
      '[DONE]',
    ])

    expect(events).toStrictEqual([
      { kind: 'thinking', token: 'Plan.' },
      { kind: 'token', token: '<think>literal</think>' },
      { kind: 'done' },
    ])
    expect(end.replay).toStrictEqual({ kind: 'field', field: 'reasoning_content' })
  })
})

describe('OpenAiStreamParser tool calls', () => {
  const toolCalls = (pieces: Delta[], finishReason: string | null = null) => chunk({ tool_calls: pieces }, finishReason)

  it.each([true, false])('joins the argument pieces of two calls by index, in stream order (thinking %s)', (thinking) => {
    const { events, end } = run([
      chunk({ content: 'Let me look.' }),
      toolCalls([{ index: 0, id: 'call_a', type: 'function', function: { name: 'model_list', arguments: '' } }]),
      toolCalls([{ index: 0, function: { arguments: '{"fil' } }]),
      toolCalls([{ index: 1, id: 'call_b', type: 'function', function: { name: 'model_list', arguments: '{}' } }]),
      toolCalls([{ index: 0, function: { arguments: 'ter":"gemini"}' } }]),
      chunk({}, 'tool_calls'),
      '[DONE]',
    ], thinking)

    expect(events).toStrictEqual([{ kind: 'token', token: 'Let me look.' }, { kind: 'done' }])
    expect(end).toStrictEqual({
      events: [],
      toolCalls: [
        { id: 'call_a', name: 'model_list', argumentsText: '{"filter":"gemini"}' },
        { id: 'call_b', name: 'model_list', argumentsText: '{}' },
      ],
    })
  })

  it('starts a new call when a new id comes at the same index', () => {
    const { end } = run([
      toolCalls([{ index: 0, id: 'a', function: { name: 'model_list', arguments: '{"filter":' } }]),
      toolCalls([{ index: 0, function: { arguments: '"x"}' } }]),
      toolCalls([{ index: 0, id: 'b', function: { name: 'model_list', arguments: '{}' } }], 'tool_calls'),
    ])

    expect(end.toolCalls).toStrictEqual([
      { id: 'a', name: 'model_list', argumentsText: '{"filter":"x"}' },
      { id: 'b', name: 'model_list', argumentsText: '{}' },
    ])
  })

  it('goes on with the last call for a piece with no index, and takes a repeated id and name once', () => {
    const { end } = run([
      toolCalls([{ id: 'a', function: { name: 'model_list', arguments: '{"filter"' } }]),
      toolCalls([{ id: 'a', function: { name: 'model_list', arguments: ':"x"}' } }]),
      toolCalls([{ id: 'b', function: { name: 'model_list' } }]),
      // Some servers end a reply with tool calls with `stop`.
      chunk({}, 'stop'),
    ])

    expect(end.toolCalls).toStrictEqual([
      { id: 'a', name: 'model_list', argumentsText: '{"filter":"x"}' },
      { id: 'b', name: 'model_list', argumentsText: '' },
    ])
  })

  it('gives no calls from a stream that was cut off or failed', () => {
    const call = toolCalls([{ index: 0, id: 'a', function: { name: 'model_list', arguments: '{"filter":"ge' } }])

    expect(run([call]).end).toStrictEqual({ events: [] })
    expect(run([call, chunk({}, 'error')]).end).toStrictEqual({ events: [] })
  })
})

describe('OpenAiStreamParser images', () => {
  const image = (url: unknown) => ({ type: 'image_url', image_url: { url } })

  // The chunks of a live OpenRouter reply, in their order
  // (google/gemini-3.1-flash-lite-image, 2026-11-10), with short values.
  it.each([true, false])('gives the image of `delta.images` at its place in the answer (thinking %s)', (thinking) => {
    const { events } = run([
      chunk({ role: 'assistant', content: 'A red apple on a white table.' }),
      chunk({ role: 'assistant', content: '', reasoning: null, reasoning_details: [{ type: 'reasoning.encrypted', data: 'c2lnbmF0dXJl', format: 'google-gemini-v1', index: 0 }] }),
      chunk({ role: 'assistant', content: '', images: [image('data:image/jpeg;base64,/9j/4AAQ')] }),
      chunk({ role: 'assistant', content: '' }, 'stop'),
      '[DONE]',
    ], thinking)

    expect(events).toStrictEqual([
      { kind: 'token', token: 'A red apple on a white table.' },
      { kind: 'image', url: 'data:image/jpeg;base64,/9j/4AAQ' },
      { kind: 'done' },
    ])
  })

  it('puts the images of a chunk after its text, in list order, and skips an entry with no URL', () => {
    const { events } = run([
      chunk({
        content: 'Two views:',
        images: [image('https://cdn.example.com/a.png'), { type: 'image_url' }, image(''), image(7), 'data:image/png;base64,AAAA', image('data:image/png;base64,BBBB')],
      }),
      chunk({ content: ' Done.' }, 'stop'),
    ], false)

    expect(events).toStrictEqual([
      { kind: 'token', token: 'Two views:' },
      { kind: 'image', url: 'https://cdn.example.com/a.png' },
      { kind: 'image', url: 'data:image/png;base64,BBBB' },
      { kind: 'token', token: ' Done.' },
    ])
  })

  it('gives the text that it held back as a possible inline tag before an image', () => {
    const { events } = run([
      chunk({ content: '<th' }),
      chunk({ images: [image('data:image/png;base64,AAAA')] }),
      chunk({ content: 'ink> is a tag.' }, 'stop'),
    ])

    expect(events).toStrictEqual([
      { kind: 'token', token: '<th' },
      { kind: 'image', url: 'data:image/png;base64,AAAA' },
      { kind: 'token', token: 'ink> is a tag.' },
    ])
  })
})

describe('OpenAiStreamParser audio', () => {
  // The shape of a live GPT Audio Mini answer on OpenRouter (2026-11-14),
  // with short values: the transcript and the data come in pieces.
  const VOICE_ANSWER = [
    chunk({ role: 'assistant', content: '', audio: { id: 'audio_1', transcript: 'Hello' } }),
    chunk({ audio: { transcript: ' there.' } }),
    chunk({ audio: { data: 'AQA' } }),
    chunk({ audio: { data: 'CAAMA' } }),
    chunk({ audio: { expires_at: 1763424000 } }, 'stop'),
    '[DONE]',
  ]

  it.each([true, false])('gives the transcript as answer text, and all data pieces as one audio event at the end (thinking %s)', (thinking) => {
    expect(run(VOICE_ANSWER, thinking).events).toStrictEqual([
      { kind: 'token', token: 'Hello' },
      { kind: 'token', token: ' there.' },
      { kind: 'done' },
      { kind: 'audio', data: 'AQACAAMA' },
    ])
  })

  it('gives the text of a chunk before its transcript', () => {
    expect(joined(run([chunk({ content: 'A', audio: { transcript: 'B' } }, 'stop')]).events))
      .toStrictEqual([{ kind: 'token', token: 'AB' }])
  })

  it.each([
    ['was cut off', VOICE_ANSWER.slice(0, 4)],
    ['failed', [...VOICE_ANSWER.slice(0, 4), JSON.stringify({ error: { message: 'Overloaded' }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] })]],
  ])('gives no audio for a stream that %s', (_name, payloads) => {
    expect(run(payloads).end.events).toStrictEqual([])
  })

  it.each([
    ['no data', { transcript: 'Hi' }],
    ['empty data', { data: '' }],
    ['data that is no text', { data: 7 }],
    ['an audio field that is no object', 'AQACAAMA'],
  ])('gives no audio for %s', (_name, audio) => {
    expect(run([chunk({ audio }, 'stop'), '[DONE]']).end.events).toStrictEqual([])
  })
})

describe('OpenAiStreamParser usage', () => {
  // The last chunks of a live Venice stream (2026-11-14): the usage comes
  // on a chunk with no choices, and the price is a top-level `cost` with a
  // USD part and a DIEM part. Earlier chunks have `usage: null`.
  it('reads the counts of a chunk with no choices and adds the two parts of a top-level cost', () => {
    const { events, end } = run([
      JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: null }], usage: null }),
      chunk({}, 'length'),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 }, cost: { usd: 0.00001, diem: 0.00000232 } }),
      '[DONE]',
    ])

    expect(events).toStrictEqual([{ kind: 'token', token: 'Hi' }, { kind: 'done' }])
    expect(end.usage).toStrictEqual({ inputTokens: 11, outputTokens: 5, providerCost: 0.00001232 })
  })

  // A live OpenRouter chunk (2026-11-14): the usage, with its price and the
  // cached input tokens, comes on a chunk that has choices too.
  it('reads the counts, the cached input tokens, and the cost of a usage chunk that has choices', () => {
    const { events, end } = run([
      JSON.stringify({
        choices: [{ index: 0, delta: { content: 'Done.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1200, completion_tokens: 5, total_tokens: 1205, cost: 2.4e-7, is_byok: false, prompt_tokens_details: { cached_tokens: 1024 } },
      }),
      '[DONE]',
    ])

    expect(events).toStrictEqual([{ kind: 'token', token: 'Done.' }, { kind: 'done' }])
    expect(end.usage).toStrictEqual({ inputTokens: 1200, outputTokens: 5, cachedInputTokens: 1024, providerCost: 2.4e-7 })
  })

  // TrustedRouter's docs (2026-11-19): the usage chunk tells the charge as
  // integer microdollars, `total_cost_microdollars` first.
  it.each([
    ['both fields', { cost_microdollars: 1200, total_cost_microdollars: 1500 }, 0.0015],
    ['only cost_microdollars', { cost_microdollars: 1200 }, 0.0012],
    ['a known free request', { cost_microdollars: 0, total_cost_microdollars: 0 }, 0],
  ])('reads a cost in microdollars: %s', (_name, cost, providerCost) => {
    const { end } = run([
      chunk({ content: 'Done.' }, 'stop'),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 5, ...cost } }),
      '[DONE]',
    ])

    expect(end.usage).toStrictEqual({ inputTokens: 11, outputTokens: 5, providerCost })
  })

  it('knows no cost when the microdollar fields are missing or not numbers', () => {
    const { end } = run([
      chunk({ content: 'Done.' }, 'stop'),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 5, cost_microdollars: '1200' } }),
      '[DONE]',
    ])

    expect(end.usage).toStrictEqual({ inputTokens: 11, outputTokens: 5 })
  })

  // The two names of the docs: OpenRouter's `cache_write_tokens` and
  // Venice's `cache_creation_input_tokens`.
  it.each([
    ['cache_write_tokens', { cached_tokens: 10938, cache_write_tokens: 31 }],
    ['cache_creation_input_tokens', { cached_tokens: 10938, cache_creation_input_tokens: 31 }],
  ])('reads the input tokens that went into the cache from %s', (_name, details) => {
    const { end } = run([
      chunk({ content: 'Done.' }, 'stop'),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 11031, completion_tokens: 60, prompt_tokens_details: details } }),
      '[DONE]',
    ])

    expect(end.usage).toStrictEqual({ inputTokens: 11031, outputTokens: 60, cachedInputTokens: 10938, cacheWriteTokens: 31 })
  })

  // The usage chunks of two live NanoGPT replies of Claude Haiku 5.5
  // (2026-12-07; cut): the first put a long system prompt into the cache,
  // the second read it. The cache counts are at the top level, with
  // Anthropic's names, and `prompt_tokens` counts them too.
  it.each([
    ['wrote', 0, { cache_creation_input_tokens: 14415, cache_read_input_tokens: 0 }, 0.001813975, { cachedInputTokens: 0, cacheWriteTokens: 14415 }],
    ['read', 14415, { cache_read_input_tokens: 14415, cache_creation_input_tokens: 0 }, 0.00015625, { cachedInputTokens: 14415, cacheWriteTokens: 0 }],
  ])('reads the top-level cache counts of a NanoGPT reply that %s the cache', (_name, cachedTokens, cacheCounts, cost, counts) => {
    const { end } = run([
      chunk({ content: 'Done.' }),
      JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        x_nanogpt_pricing: { amount: cost, currency: 'USD' },
        usage: { prompt_tokens: 14436, completion_tokens: 20, total_tokens: 14456, prompt_tokens_details: { cached_tokens: cachedTokens, audio_tokens: 0 }, ...cacheCounts, cost, currency: 'USD', input_tokens: 21 },
      }),
      '[DONE]',
    ])

    expect(end.usage).toStrictEqual({ inputTokens: 14436, outputTokens: 20, ...counts, providerCost: cost })
  })

  it('reads the top-level count of the cached input tokens when the details tell none', () => {
    const { end } = run([
      chunk({ content: 'Done.' }, 'stop'),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 500, completion_tokens: 5, cache_read_input_tokens: 400 } }),
      '[DONE]',
    ])

    expect(end.usage).toStrictEqual({ inputTokens: 500, outputTokens: 5, cachedInputTokens: 400 })
  })

  // NanoGPT's docs (2026-12-07): a request paid from a Nano balance tells
  // its cost in XNO.
  it.each([
    ['in another currency', { currency: 'XNO' }, {}],
    ['in USD', { currency: 'usd' }, { providerCost: 0.0021 }],
    ['with no currency', {}, { providerCost: 0.0021 }],
  ])('takes the cost of a usage chunk only in USD: a cost %s', (_name, currency, cost) => {
    const { end } = run([
      chunk({ content: 'Done.' }, 'stop'),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 5, cost: 0.0021, ...currency } }),
      '[DONE]',
    ])

    expect(end.usage).toStrictEqual({ inputTokens: 11, outputTokens: 5, ...cost })
  })

  it('takes the last counts of a server that sends them on every chunk', () => {
    const counted = (content: string, outputTokens: number, finishReason: string | null = null) => JSON.stringify({
      choices: [{ index: 0, delta: { content }, finish_reason: finishReason }],
      usage: { prompt_tokens: 7, completion_tokens: outputTokens },
    })

    expect(run([counted('A', 1), counted('B', 2, 'stop')]).end.usage).toStrictEqual({ inputTokens: 7, outputTokens: 2 })
  })

  it('gives no usage from a stream that was cut off or failed, as its counts are too low', () => {
    const counted = JSON.stringify({ choices: [{ index: 0, delta: { content: 'A' } }], usage: { prompt_tokens: 7, completion_tokens: 1 } })

    expect(run([counted]).end.usage).toBeUndefined()
    expect(run([counted, chunk({}, 'error')]).end.usage).toBeUndefined()
  })
})
