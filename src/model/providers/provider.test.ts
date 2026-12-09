import { describe, expect, it } from 'vitest'
import type { AnthropicThinkingBlock, ThinkingReplay } from '../chat/types'
import { takesChatClip } from '../modelInputs'
import type { ToolCall, ToolDefinition } from '../tools/types'
import { base64ToBytes } from '../../utils/base64'
import type { NativeHttpRequest } from '../../utils/protocol/nativeHttp'
import { secret } from '../../utils/secret'
import { BUILT_IN_PROVIDER_CONFIGS } from './builtins'
import { chatRequestCost } from './chatUsage'
import { TooManyImagesError } from './clipImages'
import { customProviderConfigSchema } from './config'
import { providerStatusError } from './errors'
import { modelToggles } from './modelToggles'
import { Provider, type ChatRequestModel } from './provider'
import nanogptCatalog from './nanogptCatalog.chat.fixture.json'
import { providerModel, type ChatMessage, type ChatPart, type ChatRequestContext, type ModelInfo } from './types'

const messages: ChatMessage[] = [
  { role: 'user', content: 'Search the web for current info.' },
  { role: 'agent', content: 'I can help with that.' },
]

const apiMessages = [
  { role: 'user', content: 'Search the web for current info.' },
  { role: 'assistant', content: 'I can help with that.' },
]

// The Anthropic format, and an OpenAI-format config with `cacheBreakpoints`,
// mark the last two user messages as cache breakpoints; a marked string
// becomes one text block.
const CACHE = { type: 'ephemeral' }
const markedApiMessages = [
  { role: 'user', content: [{ type: 'text', text: 'Search the web for current info.', cache_control: CACHE }] },
  { role: 'assistant', content: 'I can help with that.' },
]

// A call of the model list tool, and its wire forms.
const toolCall = (id: string, filter: string): ToolCall => ({ id, name: 'model_list', arguments: { filter } })
const openAiToolCall = (id: string, filter: string) => ({ id, type: 'function', function: { name: 'model_list', arguments: `{"filter":"${filter}"}` } })
const anthropicToolUse = (id: string, filter: string) => ({ type: 'tool_use', id, name: 'model_list', input: { filter } })

const key = secret('sk-test')

function customProvider(config: Record<string, unknown>): Provider {
  return new Provider(customProviderConfigSchema.parse({
    id: 'local',
    name: 'Local',
    baseUrl: 'http://localhost:8080/v1',
    ...config,
  }), { builtIn: false })
}

function builtInProvider(id: string): Provider {
  const config = BUILT_IN_PROVIDER_CONFIGS.find((candidate) => candidate.id === id)
  if (!config) throw new Error(`No built-in provider ${id}`)
  return new Provider(config, { builtIn: true })
}

const venice = builtInProvider('venice')

function requestBody(request: NativeHttpRequest): Record<string, unknown> {
  expect(typeof request.body).toBe('string')
  return JSON.parse(request.body as string) as Record<string, unknown>
}

// The wire messages of the chat request that sends `sent`.
function sentMessages(provider: Provider, sent: ChatMessage[], overrides: Record<string, boolean> = {}): Array<Record<string, unknown>> {
  return requestBody(provider.chatRequest(sent, { id: 'm' }, key, overrides).request).messages as Array<Record<string, unknown>>
}

describe('OpenAI format requests', () => {
  it('sends a Bearer key, JSON content type, and assistant roles', () => {
    const { request } = customProvider({}).chatRequest(messages, { id: 'llama3' }, key)

    expect(request.method).toBe('POST')
    expect(request.url).toBe('http://localhost:8080/v1/chat/completions')
    expect(request.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-test',
    })
    expect(requestBody(request)).toEqual({ model: 'llama3', messages: apiMessages, stream: true })
  })

  it('sends no Authorization header without a key', () => {
    const provider = customProvider({})

    expect(provider.chatRequest(messages, { id: 'llama3' }, null).request.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(provider.modelListRequest(null)).toEqual({
      method: 'GET',
      url: 'http://localhost:8080/v1/models',
      headers: {},
      timeoutMs: expect.any(Number),
    })
  })
})

describe('Anthropic format requests', () => {
  it('adds the versioned paths once, whether or not the base URL ends in /v1', () => {
    for (const baseUrl of ['https://api.anthropic.com', 'https://api.anthropic.com/', 'https://api.anthropic.com/v1', 'https://api.anthropic.com/v1/']) {
      const provider = customProvider({ apiFormat: 'anthropic', baseUrl })

      expect(provider.chatRequest(messages, { id: 'claude' }, key).request.url).toBe('https://api.anthropic.com/v1/messages')
      expect(provider.modelListRequest(key)?.url).toBe('https://api.anthropic.com/v1/models?limit=1000')
    }
  })

  it('sends x-api-key and anthropic-version, never Authorization', () => {
    const provider = customProvider({ apiFormat: 'anthropic', baseUrl: 'https://api.anthropic.com' })

    expect(provider.chatRequest(messages, { id: 'claude' }, key).request.headers).toEqual({
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': 'sk-test',
    })
    expect(provider.modelListRequest(key)?.headers).toEqual({
      'anthropic-version': '2023-06-01',
      'x-api-key': 'sk-test',
    })
    expect(provider.modelListRequest(null)?.headers).toEqual({ 'anthropic-version': '2023-06-01' })
  })

  it('always sends max_tokens, from maxOutputTokens when set', () => {
    const defaultBody = requestBody(customProvider({ apiFormat: 'anthropic' }).chatRequest(messages, { id: 'claude' }, key).request)
    const minimaxRequest = builtInProvider('minimax').chatRequest(messages, { id: 'MiniMax-M2.7' }, key).request

    expect(defaultBody).toEqual({ model: 'claude', messages: markedApiMessages, stream: true, max_tokens: 32000 })
    expect(minimaxRequest.url).toBe('https://api.minimax.io/anthropic/v1/messages')
    expect(requestBody(minimaxRequest).max_tokens).toBe(65536)
  })

  it('sends Kimi chat and model-list requests under the /coding path', () => {
    const kimi = builtInProvider('kimi')

    expect(kimi.chatRequest(messages, { id: 'k3' }, key).request.url).toBe('https://api.kimi.com/coding/v1/messages')
    expect(kimi.modelListRequest(key)?.url).toBe('https://api.kimi.com/coding/v1/models?limit=1000')
  })
})

describe('static headers', () => {
  it('sends the GitHub Copilot editor headers on chat and model-list requests', () => {
    const copilot = builtInProvider('copilot')
    const editorHeaders = {
      'Editor-Version': 'vscode/1.97.2',
      'Copilot-Integration-Id': 'vscode-chat',
      Authorization: 'Bearer sk-test',
    }

    expect(copilot.chatRequest(messages, { id: 'gpt-4o' }, key).request.headers).toMatchObject(editorHeaders)
    expect(copilot.modelListRequest(key)?.headers).toMatchObject(editorHeaders)
  })

  it('lets a stored key replace a static Authorization header of any case', () => {
    const provider = customProvider({ headers: { authorization: 'Bearer static', 'content-type': 'text/plain' } })

    expect(provider.chatRequest(messages, { id: 'm' }, key).request.headers).toEqual({
      'content-type': 'text/plain',
      Authorization: 'Bearer sk-test',
    })
    expect(provider.chatRequest(messages, { id: 'm' }, null).request.headers).toEqual({
      'content-type': 'text/plain',
      authorization: 'Bearer static',
    })
  })
})

describe('image parts', () => {
  const imageMessages: ChatMessage[] = [
    { role: 'user', content: [{ type: 'text', text: 'Which color?' }, { type: 'image', mediaType: 'image/png', data: 'iVBORw0K' }] },
    { role: 'agent', content: 'Red.' },
  ]

  it('sends OpenAI text parts and image_url parts with a base64 data URL', () => {
    expect(sentMessages(customProvider({}), imageMessages)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Which color?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0K' } },
        ],
      },
      { role: 'assistant', content: 'Red.' },
    ])
  })

  it('sends Anthropic text blocks and base64 image blocks', () => {
    const provider = customProvider({ apiFormat: 'anthropic' })

    expect(sentMessages(provider, imageMessages)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Which color?' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' }, cache_control: CACHE },
        ],
      },
      { role: 'assistant', content: 'Red.' },
    ])
  })

  it('sends the image headers only on a request with an image, after the static headers and before the key', () => {
    const copilot = builtInProvider('copilot')
    const provider = customProvider({
      headers: { 'X-Vision': 'off' },
      imageRequestHeaders: { 'x-vision': 'on', Authorization: 'Bearer image' },
    })

    expect(copilot.chatRequest(imageMessages, { id: 'gpt-4o' }, key).request.headers).toMatchObject({ 'Copilot-Vision-Request': 'true' })
    expect(copilot.chatRequest(messages, { id: 'gpt-4o' }, key).request.headers).not.toHaveProperty('Copilot-Vision-Request')
    expect(provider.chatRequest(imageMessages, { id: 'm' }, key).request.headers).toEqual({
      'Content-Type': 'application/json',
      'x-vision': 'on',
      Authorization: 'Bearer sk-test',
    })
    expect(provider.chatRequest(messages, { id: 'm' }, key).request.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Vision': 'off',
      Authorization: 'Bearer sk-test',
    })
  })

  it('sends OpenAI input_audio parts and video_url parts with a base64 data URL', () => {
    const clipMessages: ChatMessage[] = [{
      role: 'user',
      content: [{ type: 'text', text: 'Does it fit?' }, { type: 'audio', format: 'mp3', data: 'SUQz' }, { type: 'video', mediaType: 'video/webm', data: 'GkXf' }],
    }]

    expect(sentMessages(customProvider({}), clipMessages)).toEqual([{
      role: 'user',
      content: [
        { type: 'text', text: 'Does it fit?' },
        { type: 'input_audio', input_audio: { data: 'SUQz', format: 'mp3' } },
        { type: 'video_url', video_url: { url: 'data:video/webm;base64,GkXf' } },
      ],
    }])
    // No request to an Anthropic-format provider holds a clip (`sendsClips`).
    expect(() => sentMessages(customProvider({ apiFormat: 'anthropic' }), clipMessages)).toThrow('The Anthropic format sends no audio clip')
  })
})

describe('prompt cache', () => {
  const anthropic = customProvider({ apiFormat: 'anthropic' })
  const openAi = customProvider({ cacheBreakpoints: true })
  const image = (data: string): ChatPart => ({ type: 'image', mediaType: 'image/png', data })
  const text = (text: string): ChatPart => ({ type: 'text', text })
  // The prompt that the server caches: every message field and block
  // without its mark, a string being one text block.
  const prompt = (wire: Array<Record<string, unknown>>) => wire.map(({ cache_control: _messageMark, content, ...fields }) => ({
    ...fields,
    content: (typeof content === 'string' ? [{ type: 'text', text: content }] : content as Array<Record<string, unknown>>)
      .map(({ cache_control: _mark, ...block }) => block),
  }))

  it('marks the last block of the last two user messages in the Anthropic format', () => {
    const imageBlock = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })

    expect(sentMessages(anthropic, [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'A1' },
      { role: 'user', content: [image('AA'), text('Q2'), image('BB')] },
      { role: 'agent', content: 'A2' },
      { role: 'user', content: 'Q3' },
    ])).toEqual([
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: [imageBlock('AA'), { type: 'text', text: 'Q2' }, { ...imageBlock('BB'), cache_control: CACHE }] },
      { role: 'assistant', content: 'A2' },
      { role: 'user', content: [{ type: 'text', text: 'Q3', cache_control: CACHE }] },
    ])
  })

  it('marks the last text part of the last two user messages with text in the OpenAI format', () => {
    const imagePart = (data: string) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } })

    expect(sentMessages(openAi, [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'A1' },
      { role: 'user', content: [text('Q2'), image('AA')] },
      { role: 'agent', content: 'A2' },
      { role: 'user', content: [image('BB')] },
    ])).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Q1', cache_control: CACHE }] },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: [{ type: 'text', text: 'Q2', cache_control: CACHE }, imagePart('AA')] },
      { role: 'assistant', content: 'A2' },
      { role: 'user', content: [imagePart('BB')] },
    ])
  })

  it('marks the last tool message of a tool round in the OpenAI format', () => {
    const sent = sentMessages(openAi, [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: '', toolCalls: [toolCall('call_1', 'a'), toolCall('call_2', 'b')] },
      { role: 'tool', results: [{ callId: 'call_1', content: 'R1', isError: false }, { callId: 'call_2', content: 'R2', isError: false }] },
    ])

    expect(sent.map(({ role, content }) => ({ role, content }))).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'Q1', cache_control: CACHE }] },
      { role: 'assistant', content: '' },
      { role: 'tool', content: 'R1' },
      { role: 'tool', content: [{ type: 'text', text: 'R2', cache_control: CACHE }] },
    ])
  })

  it('marks the last tool message itself, keeping its string content, for a config with toolMessageCacheMark "message"', () => {
    const sent = sentMessages(customProvider({ cacheBreakpoints: true, toolMessageCacheMark: 'message' }), [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: '', toolCalls: [toolCall('call_1', 'a'), toolCall('call_2', 'b')] },
      { role: 'tool', results: [{ callId: 'call_1', content: 'R1', isError: false }, { callId: 'call_2', content: 'R2', isError: false }] },
    ])

    expect(sent).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'Q1', cache_control: CACHE }] },
      { role: 'assistant', content: '', tool_calls: [openAiToolCall('call_1', 'a'), openAiToolCall('call_2', 'b')] },
      { role: 'tool', tool_call_id: 'call_1', content: 'R1' },
      { role: 'tool', tool_call_id: 'call_2', content: 'R2', cache_control: CACHE },
    ])
  })

  it('sends the prompt of each request again and marks where that request stored it, also after a turn of more than 20 blocks and in tool rounds', () => {
    // Turn 2 adds 25 blocks: more than a cache read looks back.
    const manyImages = Array.from({ length: 12 }, (_, n) => [text(`Picture ${n}:`), image(`I${n}`)]).flat()
    const modelList = (id: string): ChatMessage[] => [
      { role: 'agent', content: '', toolCalls: [toolCall(id, id)] },
      { role: 'tool', results: [{ callId: id, content: `${id} models`, isError: false }] },
    ]
    const turns: ChatMessage[][] = [[{ role: 'user', content: [text('Q1'), image('AA')] }]]
    turns.push([...turns[0], { role: 'agent', content: 'A1' }, { role: 'user', content: [...manyImages, text('Q2')] }])
    turns.push([...turns[1], { role: 'agent', content: 'A2' }, { role: 'user', content: [image('BB')] }])
    turns.push([...turns[2], { role: 'agent', content: 'A3' }, { role: 'user', content: 'Q4' }])
    // Two tool rounds of one reply, then the next turn.
    turns.push([...turns[3], ...modelList('call_1')])
    turns.push([...turns[4], ...modelList('call_2')])
    turns.push([...turns[5], { role: 'agent', content: 'A4' }, { role: 'user', content: 'Q5' }])

    for (const provider of [anthropic, openAi, customProvider({ cacheBreakpoints: true, toolMessageCacheMark: 'message' })]) {
      for (let turn = 1; turn < turns.length; turn++) {
        const previous = sentMessages(provider, turns[turn - 1])
        const current = sentMessages(provider, turns[turn])
        const stored = previous.findLastIndex((message) => JSON.stringify(message).includes('cache_control'))

        expect(prompt(current.slice(0, previous.length))).toEqual(prompt(previous))
        expect(current[stored]).toEqual(previous[stored])
      }
    }
  })

  it('sends the conversation id as prompt_cache_key only for an OpenAI-format config with promptCacheKey', () => {
    const keyed = customProvider({ promptCacheKey: true })
    const keyedAnthropic = customProvider({ apiFormat: 'anthropic', promptCacheKey: true })

    expect(requestBody(keyed.chatRequest(messages, { id: 'm' }, key, {}, { conversationId: 'conv-1' }).request).prompt_cache_key).toBe('conv-1')
    expect(requestBody(keyed.chatRequest(messages, { id: 'm' }, key).request)).not.toHaveProperty('prompt_cache_key')
    expect(requestBody(openAi.chatRequest(messages, { id: 'm' }, key, {}, { conversationId: 'conv-1' }).request)).not.toHaveProperty('prompt_cache_key')
    expect(requestBody(keyedAnthropic.chatRequest(messages, { id: 'm' }, key, {}, { conversationId: 'conv-1' }).request)).not.toHaveProperty('prompt_cache_key')
    expect(requestBody(builtInProvider('trustedrouter').chatRequest(messages, { id: 'm' }, key, {}, { conversationId: 'conv-1' }).request).prompt_cache_key).toBe('conv-1')
  })
})

describe('system prompt and tools', () => {
  const SEARCH: ToolDefinition = {
    name: 'search',
    description: 'Search the notes.',
    parameters: [{ name: 'query', type: 'string', description: 'The words to find.', required: true }],
  }
  const searchSchema = {
    type: 'object',
    properties: { query: { type: 'string', description: 'The words to find.' } },
    required: ['query'],
  }
  const context = { system: 'You are m.', tools: [SEARCH] }

  it('sends the OpenAI-format system prompt as the first message and the tools as functions', () => {
    expect(requestBody(customProvider({}).chatRequest(messages, { id: 'm' }, key, {}, context).request)).toEqual({
      model: 'm',
      messages: [{ role: 'system', content: 'You are m.' }, ...apiMessages],
      stream: true,
      tools: [{ type: 'function', function: { name: 'search', description: 'Search the notes.', parameters: searchSchema } }],
    })
  })

  it('sends the Anthropic-format system prompt as the top-level system field and the tools with input_schema', () => {
    expect(requestBody(customProvider({ apiFormat: 'anthropic' }).chatRequest(messages, { id: 'm' }, key, {}, context).request)).toEqual({
      model: 'm',
      system: 'You are m.',
      messages: markedApiMessages,
      stream: true,
      tools: [{ name: 'search', description: 'Search the notes.', input_schema: searchSchema }],
      max_tokens: 32000,
    })
  })

  it('puts no cache mark on the OpenAI-format system message', () => {
    const sent = requestBody(customProvider({ cacheBreakpoints: true }).chatRequest(messages, { id: 'm' }, key, {}, context).request).messages

    expect(sent).toEqual([{ role: 'system', content: 'You are m.' }, ...markedApiMessages])
  })

  it('marks the OpenAI-format system message as one text part, else the last tool, only for a config with prefixCacheMark', () => {
    const marked = customProvider({ prefixCacheMark: true })
    const body = (made: ChatRequestContext) => requestBody(marked.chatRequest(messages, { id: 'm' }, key, {}, made).request)
    const searchTool = { type: 'function', function: { name: 'search', description: 'Search the notes.', parameters: searchSchema } }
    const listTool = { type: 'function', function: { name: 'list', description: 'List the notes.', parameters: { type: 'object', properties: {} } } }
    const LIST: ToolDefinition = { name: 'list', description: 'List the notes.', parameters: [] }

    expect(body(context)).toEqual({
      model: 'm',
      messages: [{ role: 'system', content: [{ type: 'text', text: 'You are m.', cache_control: CACHE }] }, ...apiMessages],
      stream: true,
      tools: [searchTool],
    })
    expect(body({ tools: [SEARCH, LIST] }).tools).toEqual([searchTool, { ...listTool, cache_control: CACHE }])
    // An empty text part cannot hold a mark.
    expect(body({ system: '', tools: [SEARCH] })).toMatchObject({ messages: [{ role: 'system', content: '' }, ...apiMessages], tools: [{ ...searchTool, cache_control: CACHE }] })
    expect(body({})).toEqual({ model: 'm', messages: apiMessages, stream: true })
  })

  // A request with a mark is a pay-as-you-go request on NanoGPT, also for a
  // model of the user's subscription.
  it('sends NanoGPT\'s cache marks only to a model that the model cache tells takes them', () => {
    const nanogpt = builtInProvider('nanogpt')
    const body = (model: ChatRequestModel) => requestBody(nanogpt.chatRequest(messages, model, key, {}, context).request)
    const claude = 'anthropic/claude-haiku-5.5'

    expect(body({ id: claude, cacheMarks: true })).toMatchObject({
      messages: [{ role: 'system', content: [{ type: 'text', text: 'You are m.', cache_control: CACHE }] }, ...markedApiMessages],
    })
    // A model of the subscription, a model that is not Claude, and a model
    // that the model cache does not have.
    for (const model of [{ id: claude, cacheMarks: false }, { id: 'qwen/qwen3.8-27b', cacheMarks: false }, { id: claude }]) {
      const sent = body(model)

      expect(sent.messages, JSON.stringify(model)).toEqual([{ role: 'system', content: 'You are m.' }, ...apiMessages])
      expect(JSON.stringify(sent), JSON.stringify(model)).not.toContain('cache_control')
    }
  })

  it('marks the Anthropic-format system prompt, else the last tool, only for a config with prefixCacheMark', () => {
    const marked = customProvider({ apiFormat: 'anthropic', prefixCacheMark: true })
    const body = (provider: Provider, made: ChatRequestContext) => requestBody(provider.chatRequest(messages, { id: 'm' }, key, {}, made).request)
    const searchTool = { name: 'search', description: 'Search the notes.', input_schema: searchSchema }
    const listTool = { name: 'list', description: 'List the notes.', input_schema: { type: 'object', properties: {} } }
    const LIST: ToolDefinition = { name: 'list', description: 'List the notes.', parameters: [] }

    expect(body(marked, context)).toEqual({
      model: 'm',
      system: [{ type: 'text', text: 'You are m.', cache_control: CACHE }],
      messages: markedApiMessages,
      stream: true,
      tools: [searchTool],
      max_tokens: 32000,
    })
    expect(body(marked, { tools: [SEARCH, LIST] }).tools).toEqual([searchTool, { ...listTool, cache_control: CACHE }])
    // An empty text block cannot hold a mark.
    expect(body(marked, { system: '', tools: [SEARCH] })).toMatchObject({ system: '', tools: [{ ...searchTool, cache_control: CACHE }] })
    expect(body(marked, {})).toEqual({ model: 'm', messages: markedApiMessages, stream: true, max_tokens: 32000 })
    // The other Anthropic-format built-ins keep the plain prefix, so the
    // bytes of their cached prefix do not change.
    for (const id of ['minimax', 'kimi']) {
      const plain = body(builtInProvider(id), context)

      expect(plain.system, id).toBe('You are m.')
      expect(JSON.stringify(plain.tools), id).not.toContain('cache_control')
    }
    expect(body(builtInProvider('anthropic'), context).system).toEqual([{ type: 'text', text: 'You are m.', cache_control: CACHE }])
  })

  it('sends no tools field for an empty tool list', () => {
    for (const apiFormat of ['openai', 'anthropic']) {
      const body = requestBody(customProvider({ apiFormat }).chatRequest(messages, { id: 'm' }, key, {}, { system: 'S', tools: [] }).request)

      expect(body, apiFormat).not.toHaveProperty('tools')
    }
  })

  it('sends a signed replay only with the system prompt and the tools that its request had', () => {
    const q1: ChatMessage = { role: 'user', content: 'Q1' }
    const q2: ChatMessage = { role: 'user', content: 'Q2' }
    const plainReply = { role: 'assistant', content: 'A1' }
    const otherTools = [{ ...SEARCH, description: 'Search the files.' }]
    const contexts: ChatRequestContext[] = [{}, { system: context.system }, context, { ...context, system: 'You are n.' }, { ...context, tools: otherTools }]
    const cases: Array<[Provider, (prefixHash: string) => ThinkingReplay]> = [
      [customProvider({ thinking: {} }), (prefixHash) => ({ kind: 'copilot', opaque: 'op', prefixHash })],
      [
        customProvider({ apiFormat: 'anthropic', thinking: {} }),
        (prefixHash) => ({ kind: 'anthropicBlocks', blocks: [{ type: 'thinking', thinking: 'Plan', signature: 'sig' }], prefixHash }),
      ],
    ]

    for (const [provider, replay] of cases) {
      for (const made of contexts) {
        const prefixHash = provider.chatRequest([q1], { id: 'm' }, key, {}, made).thinking?.prefixHash ?? ''
        const a1: ChatMessage = { role: 'agent', content: 'A1', thinking: { text: 'Plan', replay: replay(prefixHash) } }
        for (const sent of contexts) {
          const wire = requestBody(provider.chatRequest([q1, a1, q2], { id: 'm' }, key, {}, sent).request).messages as unknown[]
          const reply = wire.find((message) => (message as Record<string, unknown>).role === 'assistant')

          expect(JSON.stringify(reply) !== JSON.stringify(plainReply), JSON.stringify({ made, sent })).toBe(made === sent)
        }
      }
    }
  })
})

describe('declarative provider settings', () => {
  it('writes every Venice parameter from the defaults, for a model that every toggle applies to', () => {
    const body = requestBody(venice.chatRequest(messages, { id: 'grok-4-20' }, key).request)

    expect(body.venice_parameters).toEqual({
      include_venice_system_prompt: false,
      enable_web_search: 'on',
      enable_x_search: true,
      enable_web_scraping: true,
    })
    expect(body).toMatchObject({ model: 'grok-4-20', messages: markedApiMessages, stream: true })
  })

  it('applies sparse overrides, including the web search string values', () => {
    const body = requestBody(venice.chatRequest(messages, { id: 'grok-4-20' }, key, { webSearch: false }).request)

    expect(body.venice_parameters).toEqual({
      include_venice_system_prompt: false,
      enable_web_search: 'off',
      enable_x_search: true,
      enable_web_scraping: true,
    })
  })

  it('maps every toggle flipped away from its default, and turns the Venice system prompt off in a normal request', () => {
    // An app_state.json from before the toggle was removed can still hold
    // `veniceSystemPrompt: true`.
    const flipped = {
      ...Object.fromEntries((venice.config.settings ?? []).map((setting) => [setting.key, !setting.default])),
      veniceSystemPrompt: true,
    }

    expect(requestBody(venice.chatRequest(messages, { id: 'grok-4-20' }, key, flipped).request).venice_parameters).toEqual({
      include_venice_system_prompt: false,
      enable_web_search: 'off',
      enable_x_search: false,
      enable_web_scraping: false,
    })
  })

  // An incognito tab asks for the provider's own system prompt
  // (`requestParts`). The field stays the first of `venice_parameters`, so a
  // normal request keeps its bytes (the prompt cache).
  it('turns the Venice system prompt on only for a request that asks for it, before the settings', () => {
    const parameters = (context?: ChatRequestContext) =>
      JSON.stringify(requestBody(venice.chatRequest(messages, { id: 'llama-3.3-70b' }, key, {}, context).request).venice_parameters)

    expect(parameters()).toBe('{"include_venice_system_prompt":false,"enable_web_search":"on","enable_web_scraping":true}')
    expect(parameters({ providerSystemPrompt: false })).toBe(parameters())
    expect(parameters({ providerSystemPrompt: true })).toBe('{"include_venice_system_prompt":true,"enable_web_search":"on","enable_web_scraping":true}')
  })

  it('writes the values of a custom providerSystemPrompt after the requestBody, and nothing for a config with none', () => {
    const provider = customProvider({
      requestBody: { extra: { fixed: 1 } },
      providerSystemPrompt: { bodyPath: 'extra.own_prompt', onValue: 'on', offValue: 'off' },
      settings: [{ key: 'flag', label: 'Flag', type: 'boolean', default: true, bodyPath: 'extra.flag' }],
    })
    const body = (sender: Provider, context?: ChatRequestContext) => requestBody(sender.chatRequest(messages, { id: 'm' }, key, {}, context).request)

    expect(JSON.stringify(body(provider).extra)).toBe('{"fixed":1,"own_prompt":"off","flag":true}')
    expect(JSON.stringify(body(provider, { providerSystemPrompt: true }).extra)).toBe('{"fixed":1,"own_prompt":"on","flag":true}')
    expect(body(customProvider({}), { providerSystemPrompt: true })).toStrictEqual(body(customProvider({})))
  })

  it('merges a config requestBody before the settings and the thinking body, and never changes the config', () => {
    const provider = customProvider({
      requestBody: { extra: { fixed: 1, flag: 'base', thinkingOff: false }, top: 'kept' },
      settings: [{ key: 'flag', label: 'Flag', type: 'boolean', default: true, bodyPath: 'extra.flag' }],
      thinking: { disabledBody: { extra: { thinkingOff: true } } },
    })
    const original = structuredClone(provider.config.requestBody)

    expect(requestBody(provider.chatRequest(messages, { id: 'm' }, key, { thinking: false }).request)).toMatchObject({
      top: 'kept',
      extra: { fixed: 1, flag: true, thinkingOff: true },
    })
    expect(requestBody(provider.chatRequest(messages, { id: 'm' }, key, { flag: false }).request).extra).toEqual({ fixed: 1, flag: false, thinkingOff: false })
    expect(provider.config.requestBody).toEqual(original)
  })

  it('merges the imageOutputBody after the requestBody, only into a request that asks for image output', () => {
    const provider = customProvider({
      requestBody: { modalities: ['text'], top: 'kept' },
      imageOutputBody: { modalities: ['image', 'text'] },
    })
    const body = (sender: Provider, context?: ChatRequestContext) => requestBody(sender.chatRequest(messages, { id: 'm' }, key, {}, context).request)

    expect(body(provider, { imageOutput: true })).toMatchObject({ modalities: ['image', 'text'], top: 'kept' })
    expect(body(provider, { imageOutput: false }).modalities).toEqual(['text'])
    expect(body(provider).modalities).toEqual(['text'])
    expect(body(customProvider({}), { imageOutput: true })).not.toHaveProperty('modalities')
    // OpenRouter refuses `modalities` for a model that cannot make images.
    expect(body(builtInProvider('openrouter'), { imageOutput: true }).modalities).toEqual(['image', 'text'])
    expect(body(builtInProvider('openrouter'))).not.toHaveProperty('modalities')
  })

  it('merges the body of the first audioOutputs entry of the model, only into a request that asks for audio output', () => {
    const provider = customProvider({
      requestBody: { modalities: ['text'], top: 'kept' },
      audioOutputs: [
        { modelIdPrefix: 'voice/', body: { modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'pcm16' } }, contentType: 'audio/pcm;rate=24000', pcmSampleBits: 16 },
        { modelIdPrefix: 'voice/', body: { audio: { format: 'mp3' } }, contentType: 'audio/mpeg' },
        { modelIdPrefix: 'music/', body: { modalities: ['text', 'audio'], audio: { format: 'mp3' } }, contentType: 'audio/mpeg' },
      ],
    })
    const body = (modelId: string, context?: ChatRequestContext) => requestBody(provider.chatRequest(messages, { id: modelId }, key, {}, context).request)

    expect(body('voice/mini', { audioOutput: true })).toMatchObject({ modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'pcm16' }, top: 'kept' })
    expect(body('music/clip', { audioOutput: true })).toMatchObject({ modalities: ['text', 'audio'], audio: { format: 'mp3' } })
    expect(body('voice/mini', { audioOutput: false })).not.toHaveProperty('audio')
    expect(body('voice/mini')).not.toHaveProperty('audio')
    expect(body('other', { audioOutput: true })).toStrictEqual(body('other'))
  })

  it('adds no venice_parameters to a provider without settings', () => {
    const body = requestBody(builtInProvider('openrouter').chatRequest(messages, { id: 'm' }, key, { webSearch: false }).request)

    expect(body).not.toHaveProperty('venice_parameters')
  })

  // The rule of which toggles apply is tested in modelToggles.test.ts; these
  // check that the request follows it.
  it('writes a prefix-gated setting only for a matching model id', () => {
    expect(requestBody(venice.chatRequest(messages, { id: 'grok-4-20' }, key).request).venice_parameters).toHaveProperty('enable_x_search', true)
    expect(requestBody(venice.chatRequest(messages, { id: 'llama-3.3-70b' }, key).request).venice_parameters).toStrictEqual({
      include_venice_system_prompt: false,
      enable_web_search: 'on',
      enable_web_scraping: true,
    })
  })

  it('writes no field of a setting that the model is known not to take, whatever its stored value', () => {
    const model = { id: 'grok-build-0-1', unsupportedSettings: ['webSearch', 'xSearch'] }
    const stored: Array<Record<string, boolean>> = [{}, { webSearch: true, xSearch: true }, { webSearch: false, xSearch: false }]

    for (const overrides of stored) {
      expect(requestBody(venice.chatRequest(messages, model, key, overrides).request).venice_parameters).toStrictEqual({
        include_venice_system_prompt: false,
        enable_web_scraping: true,
      })
    }
  })
})

describe('thinking request bodies', () => {
  const bodyWith = (provider: Provider, overrides: Record<string, boolean> = {}) =>
    requestBody(provider.chatRequest(messages, { id: 'm' }, key, overrides).request)
  const base = { model: 'm', messages: apiMessages, stream: true }
  const markedBase = { ...base, messages: markedApiMessages }

  it('merges each built-in enabledBody when the toggle is on, the default', () => {
    expect(bodyWith(builtInProvider('openrouter'))).toEqual({ ...markedBase, reasoning: { enabled: true } })
    expect(bodyWith(builtInProvider('zai'))).toEqual({ ...base, thinking: { type: 'enabled' } })
    expect(bodyWith(builtInProvider('minimax'))).toEqual({ ...markedBase, max_tokens: 65536, thinking: { type: 'adaptive' } })
    expect(bodyWith(builtInProvider('venice')).reasoning).toEqual({ enabled: true })
    expect(bodyWith(builtInProvider('trustedrouter'))).toEqual({ ...base, stream_options: { include_usage: true }, reasoning: { enabled: true } })
    expect(bodyWith(builtInProvider('nanogpt'))).toEqual({ ...base, stream_options: { include_usage: true }, reasoning: { enabled: true } })
  })

  it('adds only the format default to a built-in with an empty thinking config', () => {
    expect(bodyWith(builtInProvider('charm_hyper'))).toEqual(base)
    expect(bodyWith(builtInProvider('copilot'))).toEqual(base)
    expect(bodyWith(builtInProvider('kimi'))).toEqual({
      ...markedBase,
      max_tokens: 32000,
      thinking: { type: 'adaptive', display: 'summarized' },
    })
  })

  it('sends no thinking fields when the toggle is off, except a disabledBody', () => {
    for (const id of ['zai', 'charm_hyper', 'copilot']) {
      expect(bodyWith(builtInProvider(id), { thinking: false })).toEqual(base)
    }
    expect(bodyWith(builtInProvider('openrouter'), { thinking: false })).toEqual(markedBase)
    expect(bodyWith(builtInProvider('minimax'), { thinking: false })).toEqual({ ...markedBase, max_tokens: 65536 })
    expect(bodyWith(builtInProvider('kimi'), { thinking: false })).toEqual({ ...markedBase, max_tokens: 32000 })
    expect(bodyWith(builtInProvider('trustedrouter'), { thinking: false })).toEqual({ ...base, stream_options: { include_usage: true } })
    expect(bodyWith(builtInProvider('nanogpt'), { thinking: false })).toEqual({ ...base, stream_options: { include_usage: true } })
  })

  it('merges the Venice disabledBody into the venice_parameters that the settings wrote', () => {
    const body = bodyWith(venice, { thinking: false })

    expect(body).not.toHaveProperty('reasoning')
    expect(body.venice_parameters).toEqual({
      include_venice_system_prompt: false,
      enable_web_search: 'on',
      enable_web_scraping: true,
      disable_thinking: true,
    })
  })

  it('uses the format default when a custom config has no enabledBody', () => {
    expect(bodyWith(customProvider({ apiFormat: 'anthropic', thinking: {} }))).toEqual({
      ...markedBase,
      max_tokens: 32000,
      thinking: { type: 'adaptive', display: 'summarized' },
    })
    expect(bodyWith(customProvider({ thinking: {} }))).toEqual(base)
  })

  it('sends no thinking body for a provider without thinking, whatever the toggle', () => {
    const toggles: Array<Record<string, boolean>> = [{}, { thinking: true }, { thinking: false }]
    for (const overrides of toggles) {
      expect(bodyWith(customProvider({ apiFormat: 'anthropic' }), overrides)).not.toHaveProperty('thinking')
    }
  })

  it('sends no thinking body to a model that is known not to think, whatever the toggle, and keeps no reply thinking', () => {
    const provider = customProvider({
      thinking: { enabledBody: { reasoning: { enabled: true } }, disabledBody: { reasoning: { enabled: false } } },
    })
    const toggles: Array<Record<string, boolean>> = [{}, { thinking: true }, { thinking: false }]

    for (const overrides of toggles) {
      const { request, thinking } = provider.chatRequest(messages, { id: 'm', thinking: false }, key, overrides)

      expect(requestBody(request)).toStrictEqual(base)
      expect(thinking).toBeUndefined()
    }
    // A model that thinks, and one that the list tells nothing of.
    for (const model of [{ id: 'm', thinking: true }, { id: 'm' }]) {
      expect(requestBody(provider.chatRequest(messages, model, key).request)).toStrictEqual({ ...base, reasoning: { enabled: true } })
    }
  })

  it('deep-merges an enabledBody into an object that a setting wrote', () => {
    const provider = customProvider({
      thinking: { enabledBody: { options: { think: true, stop: ['</s>'] } } },
      settings: [{ key: 'raw', label: 'Raw', type: 'boolean', bodyPath: 'options.raw', default: true }],
    })

    expect(bodyWith(provider).options).toEqual({ raw: true, think: true, stop: ['</s>'] })
  })

  it('returns a prefix hash only when it asks for thinking', () => {
    const provider = customProvider({ thinking: {} })

    expect(provider.chatRequest(messages, { id: 'm' }, key).thinking).toEqual({ prefixHash: expect.any(String) })
    expect(provider.chatRequest(messages, { id: 'm' }, key, { thinking: false })).not.toHaveProperty('thinking')
    expect(customProvider({}).chatRequest(messages, { id: 'm' }, key)).not.toHaveProperty('thinking')
  })

  it('gives a different prefix hash when an earlier message changes', () => {
    const provider = builtInProvider('openrouter')
    const edited: ChatMessage[] = [{ role: 'user', content: 'Search the web for older info.' }, messages[1]]

    expect(provider.chatRequest(edited, { id: 'm' }, key).thinking?.prefixHash)
      .not.toBe(provider.chatRequest(messages, { id: 'm' }, key).thinking?.prefixHash)
  })
})

describe('thinking send-back', () => {
  const openAiThinker = customProvider({ thinking: {} })
  const anthropicThinker = customProvider({ apiFormat: 'anthropic', thinking: {} })
  const user = (content: string): ChatMessage => ({ role: 'user', content })
  // The prefix hash that the request which sent `sent` gives its reply.
  const prefixHash = (provider: Provider, sent: ChatMessage[]) => provider.chatRequest(sent, { id: 'm' }, key).thinking?.prefixHash ?? ''

  it('sends each OpenAI replay kind in its assistant-message fields', () => {
    const details = [{ type: 'reasoning.text', text: 'Plan B', signature: 'sig', index: 0 }]
    const a1: ChatMessage = { role: 'agent', content: 'A1', thinking: { text: 'Plan A', replay: { kind: 'field', field: 'reasoning_content' } } }
    const beforeA2 = [user('Q1'), a1, user('Q2')]
    const a2: ChatMessage = {
      role: 'agent',
      content: 'A2',
      thinking: { text: 'Plan B', replay: { kind: 'reasoningDetails', details, prefixHash: prefixHash(openAiThinker, beforeA2) } },
    }
    const beforeA3 = [...beforeA2, a2, user('Q3')]
    const a3: ChatMessage = {
      role: 'agent',
      content: 'A3',
      thinking: { text: 'Plan C', replay: { kind: 'copilot', opaque: 'op', prefixHash: prefixHash(openAiThinker, beforeA3) } },
    }

    expect(sentMessages(openAiThinker, [...beforeA3, a3, user('Q4')])).toEqual([
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'A1', reasoning_content: 'Plan A' },
      { role: 'user', content: 'Q2' },
      { role: 'assistant', content: 'A2', reasoning_details: details },
      { role: 'user', content: 'Q3' },
      { role: 'assistant', content: 'A3', reasoning_text: 'Plan C', reasoning_opaque: 'op' },
      { role: 'user', content: 'Q4' },
    ])
  })

  it('sends Anthropic blocks unchanged, before the answer text', () => {
    const blocks: AnthropicThinkingBlock[] = [
      { type: 'thinking', thinking: 'Plan', signature: 'sig' },
      { type: 'redacted_thinking', data: 'hidden' },
    ]
    const a1: ChatMessage = {
      role: 'agent',
      content: 'A1',
      thinking: { text: 'Plan', replay: { kind: 'anthropicBlocks', blocks, prefixHash: prefixHash(anthropicThinker, [user('Q1')]) } },
    }

    expect(sentMessages(anthropicThinker, [user('Q1'), a1, user('Q2')])).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Q1', cache_control: CACHE }] },
      { role: 'assistant', content: [...blocks, { type: 'text', text: 'A1' }] },
      { role: 'user', content: [{ type: 'text', text: 'Q2', cache_control: CACHE }] },
    ])
  })

  it('still sends a signed replay after its user message lost its cache breakpoint', () => {
    const blocks: AnthropicThinkingBlock[] = [{ type: 'thinking', thinking: 'Plan', signature: 'sig' }]
    const details = [{ type: 'reasoning.text', text: 'Plan', signature: 'sig', index: 0 }]
    const openAiMarker = customProvider({ cacheBreakpoints: true, thinking: {} })
    const cases: Array<[Provider, (prefixHash: string) => ThinkingReplay, unknown]> = [
      [anthropicThinker, (prefixHash) => ({ kind: 'anthropicBlocks', blocks, prefixHash }), { role: 'assistant', content: [...blocks, { type: 'text', text: 'A1' }] }],
      [openAiMarker, (prefixHash) => ({ kind: 'reasoningDetails', details, prefixHash }), { role: 'assistant', content: 'A1', reasoning_details: details }],
    ]

    for (const [provider, replay, sentReply] of cases) {
      // Made by the request that marked Q1 as a cache breakpoint.
      const a1: ChatMessage = { role: 'agent', content: 'A1', thinking: { text: 'Plan', replay: replay(prefixHash(provider, [user('Q1')])) } }
      const sent = sentMessages(provider, [user('Q1'), a1, user('Q2'), { role: 'agent', content: 'A2' }, user('Q3')])

      expect(sent.slice(0, 2)).toEqual([{ role: 'user', content: 'Q1' }, sentReply])
    }
  })

  it('sends a replay of the other format as text only', () => {
    const fieldReply: ChatMessage = { role: 'agent', content: 'A1', thinking: { text: 'Plan', replay: { kind: 'field', field: 'reasoning' } } }
    const blocksReply: ChatMessage = {
      role: 'agent',
      content: 'A1',
      thinking: {
        text: 'Plan',
        replay: { kind: 'anthropicBlocks', blocks: [{ type: 'thinking', thinking: 'Plan', signature: 'sig' }], prefixHash: prefixHash(openAiThinker, [user('Q1')]) },
      },
    }

    expect(sentMessages(anthropicThinker, [user('Q1'), fieldReply])).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Q1', cache_control: CACHE }] },
      { role: 'assistant', content: 'A1' },
    ])
    expect(sentMessages(openAiThinker, [user('Q1'), blocksReply])).toEqual([{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }])
  })

  it('sends thinking only in a request that asks for thinking', () => {
    const reply: ChatMessage = { role: 'agent', content: 'A1', thinking: { text: 'Plan', replay: { kind: 'field', field: 'reasoning_content' } } }
    const textOnly = [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }]

    expect(sentMessages(openAiThinker, [user('Q1'), reply], { thinking: false })).toEqual(textOnly)
    expect(sentMessages(customProvider({}), [user('Q1'), reply])).toEqual(textOnly)
  })

  it('sends no earlier thinking to a model that is known not to think', () => {
    const reply: ChatMessage = { role: 'agent', content: 'A1', thinking: { text: 'Plan', replay: { kind: 'field', field: 'reasoning_content' } } }
    const cases = [
      { model: { id: 'm', thinking: false }, sentReply: { role: 'assistant', content: 'A1' } },
      { model: { id: 'm' }, sentReply: { role: 'assistant', content: 'A1', reasoning_content: 'Plan' } },
    ]

    for (const { model, sentReply } of cases) {
      expect(requestBody(openAiThinker.chatRequest([user('Q1'), reply], model, key).request).messages)
        .toEqual([{ role: 'user', content: 'Q1' }, sentReply])
    }
  })

  describe('signed replay prefixes', () => {
    // A reply with a signed replay, made by the request that sent `sent`.
    const reply = (sent: ChatMessage[], content: string): ChatMessage => ({
      role: 'agent',
      content,
      thinking: { text: `${content} plan`, replay: { kind: 'copilot', opaque: `${content} opaque`, prefixHash: prefixHash(openAiThinker, sent) } },
    })
    // The opaque value that each assistant message sends, or null.
    const sentOpaques = (sent: ChatMessage[]) => sentMessages(openAiThinker, sent)
      .filter((message) => message.role === 'assistant')
      .map((message) => message.reasoning_opaque ?? null)

    it('drops a replay whose earlier messages changed, and sends the later ones made after the edit', () => {
      const a1 = reply([user('Q1')], 'A1')
      // Q1 was edited before A2 was made, so that request already left out A1's replay.
      const a2 = reply([user('Q1 edited'), a1, user('Q2')], 'A2')

      expect(sentOpaques([user('Q1'), a1, user('Q2'), a2, user('Q3')])).toEqual(['A1 opaque', null])
      expect(sentOpaques([user('Q1 edited'), a1, user('Q2'), a2, user('Q3')])).toEqual([null, 'A2 opaque'])
    })

    it('sends the replays made after an edit between two sent replays', () => {
      const a1 = reply([user('Q1')], 'A1')
      const a2 = reply([user('Q1'), a1, user('Q2')], 'A2')
      // Q2 was edited before A3 was made: that request sent A1's replay but not A2's.
      const a3 = reply([user('Q1'), a1, user('Q2 edited'), a2, user('Q3')], 'A3')
      const a4 = reply([user('Q1'), a1, user('Q2 edited'), a2, user('Q3'), a3, user('Q4')], 'A4')

      expect(sentOpaques([user('Q1'), a1, user('Q2 edited'), a2, user('Q3'), a3, user('Q4'), a4, user('Q5')]))
        .toEqual(['A1 opaque', null, 'A3 opaque', 'A4 opaque'])
    })

    it('sends the replays on both sides of a reply that has no replay', () => {
      const a1 = reply([user('Q1')], 'A1')
      // A2 was cancelled, made with Thinking off, or made by another model.
      const a2: ChatMessage = { role: 'agent', content: 'A2' }
      const a3 = reply([user('Q1'), a1, user('Q2'), a2, user('Q3')], 'A3')

      expect(sentOpaques([user('Q1'), a1, user('Q2'), a2, user('Q3'), a3, user('Q4')])).toEqual(['A1 opaque', null, 'A3 opaque'])
    })

    it('sends a replay made after a message with an image, until the image changes', () => {
      const withImage = (data: string): ChatMessage => ({
        role: 'user',
        content: [{ type: 'text', text: 'Q1' }, { type: 'image', mediaType: 'image/png', data }],
      })
      const a1 = reply([withImage('AAAA')], 'A1')

      expect(sentOpaques([withImage('AAAA'), a1, user('Q2')])).toEqual(['A1 opaque'])
      expect(sentOpaques([withImage('BBBB'), a1, user('Q2')])).toEqual([null])
    })
  })

  describe('tool rounds', () => {
    const thinkingBlocks = (plan: string): AnthropicThinkingBlock[] => [{ type: 'thinking', thinking: plan, signature: `${plan} signature` }]
    const details = (plan: string) => [{ type: 'reasoning.text', text: plan, signature: `${plan} signature`, index: 0 }]
    const openAiReplay = (plan: string, prefixHash: string): ThinkingReplay => ({ kind: 'reasoningDetails', details: details(plan), prefixHash })
    // The requests of one reply with two tool rounds, and of the next turn.
    // The replay of each round was made by the request before it.
    function requests(provider: Provider, replay: (plan: string, prefixHash: string) => ThinkingReplay) {
      const withRound = (before: ChatMessage[], plan: string, content: string, filter: string): ChatMessage[] => [
        ...before,
        { role: 'agent', content, thinking: { text: plan, replay: replay(plan, prefixHash(provider, before)) }, toolCalls: [toolCall(`call_${filter}`, filter)] },
        { role: 'tool', results: [{ callId: `call_${filter}`, content: `${filter} models`, isError: false }] },
      ]
      const round2 = withRound([user('Q1')], 'Plan 1', 'Let me look.', 'gemini')
      const round3 = withRound(round2, 'Plan 2', '', 'mistral')
      const nextTurn: ChatMessage[] = [...round3, { role: 'agent', content: 'A1' }, user('Q2')]
      return { round2, round3, nextTurn }
    }
    // The OpenAI-format messages of `nextTurn`, with the replay fields that
    // each tool round adds.
    const openAiNextTurn = (round1Replay: Record<string, unknown>, round2Replay: Record<string, unknown>) => [
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'Let me look.', tool_calls: [openAiToolCall('call_gemini', 'gemini')], ...round1Replay },
      { role: 'tool', tool_call_id: 'call_gemini', content: 'gemini models' },
      { role: 'assistant', content: '', tool_calls: [openAiToolCall('call_mistral', 'mistral')], ...round2Replay },
      { role: 'tool', tool_call_id: 'call_mistral', content: 'mistral models' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'Q2' },
    ]

    it('sends the OpenAI replay fields with the tool calls of each round, and each request starts with the bytes of the request before it', () => {
      const { round2, round3, nextTurn } = requests(openAiThinker, openAiReplay)
      const sent = [round2, round3, nextTurn].map((messages) => JSON.stringify(sentMessages(openAiThinker, messages)))

      expect(JSON.parse(sent[2])).toStrictEqual(openAiNextTurn({ reasoning_details: details('Plan 1') }, { reasoning_details: details('Plan 2') }))
      expect(sent[1].startsWith(sent[0].slice(0, -1))).toBe(true)
      expect(sent[2].startsWith(sent[1].slice(0, -1))).toBe(true)
    })

    it('sends the Anthropic thinking blocks of each round before its text and tool_use blocks, in every later request', () => {
      const { round3, nextTurn } = requests(anthropicThinker, (plan, prefixHash) => ({ kind: 'anthropicBlocks', blocks: thinkingBlocks(plan), prefixHash }))

      for (const messages of [round3, nextTurn]) {
        const sent = sentMessages(anthropicThinker, messages)

        expect([sent[1], sent[3]]).toStrictEqual([
          { role: 'assistant', content: [...thinkingBlocks('Plan 1'), { type: 'text', text: 'Let me look.' }, anthropicToolUse('call_gemini', 'gemini')] },
          { role: 'assistant', content: [...thinkingBlocks('Plan 2'), anthropicToolUse('call_mistral', 'mistral')] },
        ])
      }
    })

    it('keeps the tool calls and results in a request that asks for no thinking', () => {
      const { nextTurn } = requests(openAiThinker, openAiReplay)

      expect(sentMessages(openAiThinker, nextTurn, { thinking: false })).toStrictEqual(openAiNextTurn({}, {}))
    })
  })
})

describe('tool calls and results', () => {
  const twoResults: ChatMessage = {
    role: 'tool',
    results: [{ callId: 'call_1', content: '1 model', isError: false }, { callId: 'call_2', content: 'Bad filter.', isError: true }],
  }

  it('sends OpenAI tool calls with JSON arguments and empty text, and one tool message per result', () => {
    expect(sentMessages(customProvider({}), [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: '', toolCalls: [toolCall('call_1', 'gemini'), toolCall('call_2', 'mistral')] },
      twoResults,
      { role: 'agent', content: 'A1' },
      { role: 'user', content: 'Q2' },
    ])).toStrictEqual([
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: '', tool_calls: [openAiToolCall('call_1', 'gemini'), openAiToolCall('call_2', 'mistral')] },
      { role: 'tool', tool_call_id: 'call_1', content: '1 model' },
      { role: 'tool', tool_call_id: 'call_2', content: 'Bad filter.' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'Q2' },
    ])
  })

  it('sends Anthropic tool_use blocks and one tool_result message, with an error flag only on errors and a marked last result', () => {
    expect(sentMessages(customProvider({ apiFormat: 'anthropic' }), [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'Let me look.', toolCalls: [toolCall('call_1', 'gemini'), toolCall('call_2', 'mistral')] },
      twoResults,
      { role: 'agent', content: 'A1' },
      { role: 'user', content: 'Q2' },
    ])).toStrictEqual([
      { role: 'user', content: 'Q1' },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Let me look.' }, anthropicToolUse('call_1', 'gemini'), anthropicToolUse('call_2', 'mistral')],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: '1 model' },
          { type: 'tool_result', tool_use_id: 'call_2', content: 'Bad filter.', is_error: true, cache_control: CACHE },
        ],
      },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: [{ type: 'text', text: 'Q2', cache_control: CACHE }] },
    ])
  })

  it('sends an OpenAI-format call id to Anthropic with each invalid char as _, in the call and its result', () => {
    const id = 'functions.model_list:0'
    const sent = sentMessages(customProvider({ apiFormat: 'anthropic' }), [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'Let me look.', toolCalls: [toolCall(id, 'gemini')] },
      { role: 'tool', results: [{ callId: id, content: '1 model', isError: false }] },
    ]) as Array<{ content: Array<Record<string, unknown>> }>

    expect(sent[1].content[1].id).toBe('functions_model_list_0')
    expect(sent[2].content[0].tool_use_id).toBe('functions_model_list_0')
  })

  it('sends no blank Anthropic text block, and puts a user message right after the results in the results message', () => {
    expect(sentMessages(customProvider({ apiFormat: 'anthropic' }), [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: '\n', toolCalls: [toolCall('call_1', 'gemini')] },
      { role: 'tool', results: [{ callId: 'call_1', content: '1 model', isError: false }] },
      { role: 'user', content: 'Q2' },
    ])).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'Q1', cache_control: CACHE }] },
      { role: 'assistant', content: [anthropicToolUse('call_1', 'gemini')] },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '1 model' }, { type: 'text', text: 'Q2', cache_control: CACHE }],
      },
    ])
  })
})

describe('provider models', () => {
  it('names fetched models from name, then display_name, then the id', () => {
    const models = customProvider({}).parseModels({
      data: [
        { id: 'a', name: 'Model A', display_name: 'ignored' },
        { id: 'b', display_name: 'Model B' },
        { id: 'c' },
        { id: 'd', name: '  ', display_name: 'Model D' },
        { id: '' },
        { name: 'no id' },
        'not a model',
      ],
    })

    expect(models).toEqual([
      { id: 'a', name: 'Model A', provider: 'local' },
      { id: 'b', name: 'Model B', provider: 'local' },
      { id: 'c', name: 'c', provider: 'local' },
      { id: 'd', name: 'Model D', provider: 'local' },
    ])
    expect(customProvider({}).parseModels({ models: [{ id: 'a' }] })).toEqual([])
  })

  it('lists config models first, once each, with config names winning', () => {
    const provider = customProvider({
      models: [{ id: 'm1', name: 'Model One' }, { id: 'm2' }, { id: 'm1', name: 'Duplicate' }],
    })
    const fetched = provider.parseModels({
      data: [
        { id: 'm3', name: 'Model Three' },
        { id: 'm1', name: 'Server One' },
        { id: 'm2', name: 'Server Two' },
        { id: 'm3', name: 'Duplicate' },
      ],
    })

    expect(provider.mergeModels(fetched)).toEqual([
      { id: 'm1', name: 'Model One', provider: 'local' },
      { id: 'm2', name: 'Server Two', provider: 'local' },
      { id: 'm3', name: 'Model Three', provider: 'local' },
    ])
    expect(provider.configModels()).toEqual([
      { id: 'm1', name: 'Model One', provider: 'local' },
      { id: 'm2', name: 'm2', provider: 'local' },
    ])
  })

  it('reads the readable name at the config path, trimmed, and keeps the fetched one for a config model', () => {
    const provider = customProvider({
      models: [{ id: 'listed', name: 'Listed' }],
      modelReadableName: { path: 'model_spec.name' },
    })
    const fetched = provider.parseModels({
      data: [
        { id: 'listed', model_spec: { name: 'Listed Readable' } },
        { id: 'spaced', model_spec: { name: '  Spaced  ' } },
        { id: 'blank', model_spec: { name: '   ' } },
        { id: 'number', model_spec: { name: 7 } },
        { id: 'missing' },
      ],
    })

    // toStrictEqual: an unknown readable name leaves the key out.
    expect(provider.mergeModels(fetched)).toStrictEqual([
      { id: 'listed', name: 'Listed', provider: 'local', readableName: 'Listed Readable' },
      { id: 'spaced', name: 'spaced', provider: 'local', readableName: 'Spaced' },
      { id: 'blank', name: 'blank', provider: 'local' },
      { id: 'number', name: 'number', provider: 'local' },
      { id: 'missing', name: 'missing', provider: 'local' },
    ])
    expect(customProvider({}).parseModels({ data: [{ id: 'a', model_spec: { name: 'A' } }] }))
      .toStrictEqual([{ id: 'a', name: 'a', provider: 'local' }])
  })

  // `YYYY-MM-DD` in UTC. A date before 2000 is a placeholder (the epoch),
  // and a time in ms read as seconds is past 9999: both are unknown.
  it('reads the release date at the config path as a UTC date, from Unix seconds', () => {
    const provider = customProvider({ modelReleased: { path: 'created', format: 'unixSeconds' } })
    const created = [1763424000, 1763510399, 946684800, 946684799, 0, 1763424000000, '1763424000', null, undefined]
    const models = provider.parseModels({ data: created.map((value, index) => ({ id: `m${index}`, created: value })) })

    expect(models.map((model) => model.released)).toStrictEqual(['2025-11-18', '2025-11-18', '2000-01-01', undefined, undefined, undefined, undefined, undefined, undefined])
    expect(Object.hasOwn(models[3], 'released')).toBe(false)
  })

  it('reads the release date at the config path as a UTC date, from an RFC 3339 text', () => {
    const provider = customProvider({ modelReleased: { path: 'meta.created_at', format: 'rfc3339' } })
    const createdAt = [
      '2025-02-19T00:00:00Z',
      // 2025-02-20T04:00Z.
      '2025-02-19T20:00:00-08:00',
      '2025-02-19t23:59:59.123456z',
      // 2025-02-18T23:00Z.
      '2025-02-19 01:00:00+02:00',
      '2025-02-19',
      '1970-01-01T00:00:00Z',
      '2025-13-01T00:00:00Z',
      'Feb 19, 2025',
      '2025-02-19T00:00Z',
      1739923200,
    ]
    const models = provider.parseModels({ data: createdAt.map((value, index) => ({ id: `m${index}`, meta: { created_at: value } })) })

    expect(models.map((model) => model.released)).toStrictEqual([
      '2025-02-19', '2025-02-20', '2025-02-19', '2025-02-18', '2025-02-19', undefined, undefined, undefined, undefined, undefined,
    ])
  })

  it('reads the facts and the table price of each model of the Anthropic Models API', () => {
    const anthropic = builtInProvider('anthropic')
    // The shape of the List Models example, cut to the fields that Dez reads.
    // https://platform.claude.com/docs/en/api/models/list
    const entry = (id: string, displayName: string, adaptive: boolean, maxInputTokens: number, createdAt: string) => ({
      id,
      type: 'model',
      display_name: displayName,
      created_at: createdAt,
      max_input_tokens: maxInputTokens,
      max_tokens: 64_000,
      capabilities: {
        image_input: { supported: true },
        thinking: { supported: true, types: { adaptive: { supported: adaptive }, enabled: { supported: true }, disabled: { supported: !adaptive } } },
      },
    })
    const data = [
      entry('claude-opus-5-5', 'Claude Opus 5.5', true, 1_000_000, '2026-09-21T00:00:00Z'),
      entry('claude-haiku-4-5-20251001', 'Claude Haiku 4.5', false, 200_000, '2025-10-15T00:00:00Z'),
      entry('claude-opus-6', 'Claude Opus 6', true, 1_000_000, '2027-01-01T00:00:00Z'),
    ]
    const models = anthropic.parseModels({ data, has_more: false })
    const priced = anthropic.withPrices(models, new Map(data.map((model) => [model.id, model])), new Map())

    expect(priced).toStrictEqual([
      {
        id: 'claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'anthropic', released: '2026-09-21', imageInput: true, thinking: true, contextWindow: 1_000_000,
        price: { unit: 'token', input: 4, output: 20, cachedInput: 0.2, cacheWrite: 5 },
      },
      {
        id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', provider: 'anthropic', released: '2025-10-15', imageInput: true, thinking: false, contextWindow: 200_000,
        price: { unit: 'token', input: 1, output: 5, cachedInput: 0.1, cacheWrite: 1.25 },
      },
      // A model that is newer than the table has an unknown price.
      { id: 'claude-opus-6', name: 'Claude Opus 6', provider: 'anthropic', released: '2027-01-01', imageInput: true, thinking: true, contextWindow: 1_000_000 },
    ])
    expect(modelToggles(anthropic.config, priced[1]).thinking).toBe(false)
    expect(modelToggles(anthropic.config, priced[0]).thinking).toBe(true)
  })

  it('keeps the fetched release date for a config model, and has none with no config path', () => {
    const provider = customProvider({ models: [{ id: 'listed', name: 'Listed' }], modelReleased: { path: 'created', format: 'unixSeconds' } })

    expect(provider.mergeModels(provider.parseModels({ data: [{ id: 'listed', created: 1763424000 }] })))
      .toStrictEqual([{ id: 'listed', name: 'Listed', provider: 'local', released: '2025-11-18' }])
    expect(customProvider({}).parseModels({ data: [{ id: 'a', created: 1763424000 }] })).toStrictEqual([{ id: 'a', name: 'a', provider: 'local' }])
  })

  // OpenRouter gives a model that is no chat model a window of 0, and a
  // router model a null.
  it('reads the context window and the two image limits as the smallest positive whole number at their config paths', () => {
    const provider = customProvider({
      modelContextWindow: { paths: ['context_length', 'top_provider.context_length'] },
      modelImageLimit: { paths: ['caps.maxImages'] },
      modelMessageImageLimit: { paths: ['caps.imagesPerMessage'] },
    })
    const models = provider.parseModels({
      data: [
        { id: 'both', context_length: 256000, top_provider: { context_length: 32768 }, caps: { maxImages: 10, imagesPerMessage: 4 } },
        { id: 'first', context_length: 200000, top_provider: { context_length: null } },
        { id: 'second', context_length: 0, top_provider: { context_length: 8192 } },
        { id: 'zero', context_length: 0, top_provider: { context_length: null }, caps: { maxImages: 0, imagesPerMessage: 0 } },
        { id: 'text', context_length: '200000', caps: { maxImages: '10', imagesPerMessage: '4' } },
        { id: 'fraction', context_length: 1.5, caps: { maxImages: -1, imagesPerMessage: 0.5 } },
        { id: 'missing' },
      ],
    })

    // toStrictEqual: an unknown count leaves the key out.
    expect(models).toStrictEqual([
      { id: 'both', name: 'both', provider: 'local', contextWindow: 32768, imageLimit: 10, messageImageLimit: 4 },
      { id: 'first', name: 'first', provider: 'local', contextWindow: 200000 },
      { id: 'second', name: 'second', provider: 'local', contextWindow: 8192 },
      ...['zero', 'text', 'fraction', 'missing'].map((id) => ({ id, name: id, provider: 'local' })),
    ])
  })

  // A config model's window is for a server that tells none, or a wrong
  // one (the window of another plan).
  it('gives a config model its own context window over the fetched one, and the fetched image limits', () => {
    const provider = customProvider({
      models: [{ id: 'set', name: 'Set', contextWindow: 262144 }, { id: 'unset', name: 'Unset' }],
      modelContextWindow: { paths: ['window'] },
      modelImageLimit: { paths: ['images'] },
      modelMessageImageLimit: { paths: ['imagesPerMessage'] },
    })

    expect(provider.mergeModels(provider.parseModels({ data: [{ id: 'set', window: 1048576, images: 5, imagesPerMessage: 2 }, { id: 'unset', window: 8192 }] }))).toStrictEqual([
      { id: 'set', name: 'Set', provider: 'local', contextWindow: 262144, imageLimit: 5, messageImageLimit: 2 },
      { id: 'unset', name: 'Unset', provider: 'local', contextWindow: 8192 },
    ])
    expect(provider.mergeModels([])).toStrictEqual([
      { id: 'set', name: 'Set', provider: 'local', contextWindow: 262144 },
      { id: 'unset', name: 'Unset', provider: 'local' },
    ])
  })

  // The image, audio, video, tool, and thinking flags share one reader;
  // each has its own config path and list value.
  const capabilities = [
    { pathField: 'modelImageInput', flag: 'imageInput', listValue: 'image', otherListValue: 'tools' },
    { pathField: 'modelAudioInput', flag: 'audioInput', listValue: 'audio', otherListValue: 'image' },
    { pathField: 'modelVideoInput', flag: 'videoInput', listValue: 'video', otherListValue: 'audio' },
    { pathField: 'modelToolCalling', flag: 'toolCalling', listValue: 'tools', otherListValue: 'image' },
    { pathField: 'modelThinking', flag: 'thinking', listValue: 'reasoning', otherListValue: 'tools' },
  ] as const

  it.each(capabilities)('reads $flag at the config path: a boolean, or a list that holds "$listValue"', ({ pathField, flag, listValue, otherListValue }) => {
    const provider = customProvider({ [pathField]: { path: 'caps.input' } })
    const models = provider.parseModels({
      data: [
        { id: 'yes', caps: { input: true } },
        { id: 'no', caps: { input: false } },
        { id: 'list-yes', caps: { input: ['text', listValue] } },
        { id: 'list-no', caps: { input: ['text', otherListValue] } },
        { id: 'string', caps: { input: listValue } },
        { id: 'number', caps: { input: 1 } },
        { id: 'null', caps: { input: null } },
        { id: 'missing', caps: {} },
        { id: 'not-object', caps: listValue },
        { id: 'no-caps' },
      ],
    })

    // toStrictEqual: an unknown flag leaves the key out.
    expect(models).toStrictEqual([
      { id: 'yes', name: 'yes', provider: 'local', [flag]: true },
      { id: 'no', name: 'no', provider: 'local', [flag]: false },
      { id: 'list-yes', name: 'list-yes', provider: 'local', [flag]: true },
      { id: 'list-no', name: 'list-no', provider: 'local', [flag]: false },
      ...['string', 'number', 'null', 'missing', 'not-object', 'no-caps']
        .map((id) => ({ id, name: id, provider: 'local' })),
    ])
  })

  it.each(capabilities)('gives $flag the config\'s `missing` flag only when the entry has no value at the path', ({ pathField, flag, listValue }) => {
    const flags = (missing: boolean) => customProvider({ [pathField]: { path: 'caps.input', missing } })
      .parseModels({
        data: [
          { id: 'missing', caps: {} },
          { id: 'no-caps' },
          { id: 'not-object', caps: listValue },
          { id: 'reported', caps: { input: !missing } },
          { id: 'list', caps: { input: [listValue] } },
          { id: 'null', caps: { input: null } },
        ],
      })
      .map((model) => model[flag])

    expect(flags(false)).toEqual([false, false, false, true, true, undefined])
    expect(flags(true)).toEqual([true, true, true, false, true, undefined])
  })

  it('reads no capability flag when the config has no path', () => {
    const entry = {
      id: 'm',
      vision: true,
      architecture: { input_modalities: ['image'] },
      supported_parameters: ['tools', 'reasoning'],
      capabilities: { supports: { vision: true, tool_calls: true } },
    }

    expect(customProvider({}).parseModels({ data: [entry] })).toStrictEqual([{ id: 'm', name: 'm', provider: 'local' }])
  })

  it.each(capabilities)('lets a config $flag win over the fetched one, and keeps unknown flags out', ({ pathField, flag }) => {
    const provider = customProvider({
      [pathField]: { path: 'flag' },
      models: [{ id: 'off', [flag]: false }, { id: 'fetched' }, { id: 'on', [flag]: true }, { id: 'unknown' }],
    })
    const fetched = provider.parseModels({
      data: [{ id: 'off', flag: true }, { id: 'fetched', flag: true }, { id: 'unknown' }, { id: 'extra', flag: false }],
    })

    expect(provider.mergeModels(fetched)).toStrictEqual([
      { id: 'off', name: 'off', provider: 'local', [flag]: false },
      { id: 'fetched', name: 'fetched', provider: 'local', [flag]: true },
      { id: 'on', name: 'on', provider: 'local', [flag]: true },
      { id: 'unknown', name: 'unknown', provider: 'local' },
      { id: 'extra', name: 'extra', provider: 'local', [flag]: false },
    ])
  })

  it('merges the image and tool flags of one model separately', () => {
    const provider = customProvider({
      modelImageInput: { path: 'vision' },
      modelToolCalling: { path: 'tools' },
      models: [{ id: 'm', toolCalling: false }],
    })
    const fetched = provider.parseModels({ data: [{ id: 'm', vision: true, tools: true }] })

    expect(provider.mergeModels(fetched)).toStrictEqual([
      { id: 'm', name: 'm', provider: 'local', imageInput: true, toolCalling: false },
    ])
  })

  it('lists a fetchedOnly config model only while the server lists it, in the server\'s place, with the config facts winning, and none with no outputs', () => {
    const provider = customProvider({
      modelToolCalling: { path: 'tools' },
      models: [
        { id: 'always' },
        { id: 'fixed', name: 'Fixed', fetchedOnly: true, toolCalling: true },
        { id: 'gone', fetchedOnly: true, toolCalling: true },
        { id: 'hidden', fetchedOnly: true, outputs: [] },
        // The first entry of an id counts, as for the other config models.
        { id: 'fixed', toolCalling: false },
      ],
    })
    const fetched = provider.parseModels({
      data: [{ id: 'first', tools: true }, { id: 'fixed', name: 'Server Fixed', tools: false }, { id: 'hidden', tools: true }, { id: 'last' }],
    })

    expect(provider.mergeModels(fetched)).toStrictEqual([
      { id: 'always', name: 'always', provider: 'local' },
      { id: 'first', name: 'first', provider: 'local', toolCalling: true },
      { id: 'fixed', name: 'Fixed', provider: 'local', toolCalling: true },
      { id: 'last', name: 'last', provider: 'local' },
    ])
    expect(provider.configModels()).toStrictEqual([{ id: 'always', name: 'always', provider: 'local' }])
  })

  // The two routes of GLM 5.3 Flash in TrustedRouter's list (2026-11-21,
  // abridged). The Fortanix route's entry tells no tools and no reasoning,
  // but the route calls tools and thinks (builtins.ts).
  describe('TrustedRouter\'s Fortanix route of GLM 5.3 Flash', () => {
    const trustedRouter = builtInProvider('trustedrouter')
    const zai = {
      id: 'z-ai/glm-5.3-flash',
      name: 'Z.ai: GLM 5.3 Flash',
      architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
      supported_parameters: ['tools', 'tool_choice', 'max_tokens', 'reasoning', 'reasoning_effort'],
      pricing: { prompt: '0.000000026375', completion: '0.00000007385' },
      context_length: 200000,
      trustedrouter: { supports_chat: true, route_kind: 'model' },
    }
    const fortanix = {
      id: 'fortanix/glm-5.3-flash',
      name: 'GLM 5.3 Flash (Fortanix)',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      supported_parameters: ['max_tokens'],
      reasoning: null,
      pricing: { prompt: '0.00000001', completion: '0.00000001' },
      context_length: 1048576,
      top_provider: { context_length: 1048576 },
      trustedrouter: { supports_chat: true, route_kind: 'model', capabilities: { reasoning_effort: null, tools: false, vision: false } },
    }
    const listed = (entries: unknown[]): ModelInfo[] => {
      const data = { data: entries }
      const merged = trustedRouter.mergeModels(trustedRouter.parseModels(data))
      return trustedRouter.withPrices(merged, trustedRouter.modelEntries(merged, data), new Map())
    }

    it('gives the route tools and thinking, in its place in the list, with the facts and the price of its entry', () => {
      const models = listed([zai, fortanix, { ...zai, id: 'z-ai/glm-5.2' }])

      expect(models.map((model) => model.id)).toStrictEqual(['z-ai/glm-5.3-flash', 'fortanix/glm-5.3-flash', 'z-ai/glm-5.2'])
      expect(models[1]).toStrictEqual({
        id: 'fortanix/glm-5.3-flash',
        name: 'GLM 5.3 Flash (Fortanix)',
        provider: 'trustedrouter',
        imageInput: false,
        toolCalling: true,
        thinking: true,
        outputs: ['text'],
        request: 'chat',
        price: { unit: 'token', input: 0.01, output: 0.01 },
        contextWindow: 1048576,
      })
      // The rows of the provider settings popup: the same as the Z.ai route.
      expect(modelToggles(trustedRouter.config, models[1])).toStrictEqual({ thinking: true, tools: true, settings: [] })
      expect(modelToggles(trustedRouter.config, models[0])).toStrictEqual(modelToggles(trustedRouter.config, models[1]))
    })

    it('does not list the route when the list drops it', () => {
      expect(listed([zai]).map((model) => model.id)).toStrictEqual(['z-ai/glm-5.3-flash'])
      expect(trustedRouter.configModels()).toStrictEqual([])
    })
  })

  it('leaves out a model that its entry tells is not available, and, with a Thinking toggle, the thinking copy of a listed model that thinks', () => {
    const entries = [
      { id: 'thinks', thinks: true },
      { id: 'thinks:thinking', thinks: true },
      // The copy is the only way to make this model think.
      { id: 'plain', thinks: false },
      { id: 'plain:thinking', thinks: true },
      { id: 'orphan:thinking', thinks: true },
      { id: 'paused', available: false },
      { id: 'unknown', available: null },
      { id: 'paused-thinker', thinks: true, available: false },
      { id: 'paused-thinker:thinking', thinks: true },
      { id: 'named', thinks: true },
      { id: 'named:thinking', thinks: true },
    ]
    const provider = (fields: Record<string, unknown>) => customProvider({
      models: [{ id: 'named:thinking' }],
      modelThinking: { path: 'thinks' },
      modelAvailable: { path: 'available' },
      thinkingCopySuffix: ':thinking',
      ...fields,
    })
    const listed = (fields: Record<string, unknown>) => {
      const candidate = provider(fields)
      return candidate.mergeModels(candidate.parseModels({ data: entries })).map((model) => model.id)
    }

    expect(listed({ thinking: {} })).toStrictEqual(['named:thinking', 'thinks', 'plain', 'plain:thinking', 'orphan:thinking', 'unknown', 'paused-thinker:thinking', 'named'])
    // With no Thinking toggle, a copy is the only way to make any model think.
    expect(listed({})).toStrictEqual(['named:thinking', 'thinks', 'thinks:thinking', 'plain', 'plain:thinking', 'orphan:thinking', 'unknown', 'paused-thinker:thinking', 'named'])
    // The diagnostics report reads the parsed list: it still shows the entry.
    expect(provider({}).parseModels({ data: entries }).find((model) => model.id === 'paused')?.outputs).toStrictEqual([])
  })

  // A cut of NanoGPT's detailed list (2026-12-07), with no `description`
  // and no `sampling_parameters`.
  describe('NanoGPT\'s model list', () => {
    const nanogpt = builtInProvider('nanogpt')
    const listed = (provider: Provider): ModelInfo[] => provider.mergeModels(provider.parseModels(nanogptCatalog))

    it('lists each model that takes requests, in list order, with the facts of its entry', () => {
      const models = listed(nanogpt)

      // `microsoft/wizardlm-2-8x22b` tells `available: false`, and
      // `qwen/qwen3.8-27b:thinking` is the thinking copy of a model that
      // thinks, which the Thinking toggle replaces.
      expect(models.map((model) => model.id)).toStrictEqual([
        'qwen/qwen3.8-27b',
        'TEE/qwen3.8-27b',
        'stepfun/step-3.7-flash:thinking',
        'anthropic/claude-haiku-5.5',
        'anthropic/claude-haiku-4.5',
        'anthropic/claude-haiku-4.5:thinking',
        'google/gemini-3.1-flash-lite',
        'Qwen3.5-27B-Claude-4.6-Opus-Reasoning-Distilled-Derestricted',
        'qwen/qwen3.8-omni-flash',
      ])
      expect(models.find((model) => model.id === 'anthropic/claude-haiku-5.5')).toStrictEqual({
        id: 'anthropic/claude-haiku-5.5',
        name: 'Claude Haiku 5.5',
        provider: 'nanogpt',
        released: '2026-10-07',
        imageInput: true,
        audioInput: false,
        videoInput: false,
        toolCalling: true,
        thinking: true,
        outputs: ['text'],
        request: 'chat',
        contextWindow: 1000000,
        cacheMarks: true,
      })
    })

    it('keeps the thinking copy of a model that thinks only for a config with no Thinking toggle', () => {
      const withoutThinking = new Provider({ ...nanogpt.config, thinking: undefined }, { builtIn: true })

      expect(listed(nanogpt).map((model) => model.id))
        .toStrictEqual(listed(withoutThinking).map((model) => model.id).filter((id) => id !== 'qwen/qwen3.8-27b:thinking'))
    })

    // Checked live (2026-12-07): Qwen3.8 Omni Flash read an audio clip and a
    // video clip, and Gemini 3.1 Flash Lite a video clip, but NanoGPT
    // refused its audio clip, although its entry tells `audio_input: true`.
    it('offers a clip only to a model whose entry tells that it reads that kind, unless the config corrects the entry', () => {
      const models = listed(nanogpt)
      const { chatClips } = nanogpt.info(new Set())
      const reads = (id: string) => {
        const model = models.find((listedModel) => listedModel.id === id)!
        return { audio: takesChatClip(model, chatClips, 'audio'), video: takesChatClip(model, chatClips, 'video') }
      }

      expect(reads('qwen/qwen3.8-omni-flash')).toStrictEqual({ audio: true, video: true })
      expect(reads('google/gemini-3.1-flash-lite')).toStrictEqual({ audio: false, video: true })
      expect(reads('qwen/qwen3.8-27b')).toStrictEqual({ audio: false, video: true })
      expect(reads('anthropic/claude-haiku-5.5')).toStrictEqual({ audio: false, video: false })
    })

    // A request with a mark is a pay-as-you-go request, also for a model of
    // the subscription. Gemini has cache prices but caches on its own, and
    // the fine-tune is a Qwen model of the subscription with "Claude" in its
    // name.
    it('gives the cache marks only to a Claude model that the subscription does not hold', () => {
      const marks = (provider: Provider, data: unknown) => Object.fromEntries(provider.parseModels(data).map((model) => [model.id, model.cacheMarks]))
      const haiku = nanogptCatalog.data.find((entry) => entry.id === 'anthropic/claude-haiku-5.5')!

      expect(marks(nanogpt, nanogptCatalog)).toStrictEqual({
        'qwen/qwen3.8-27b': false,
        'qwen/qwen3.8-27b:thinking': false,
        'TEE/qwen3.8-27b': false,
        'stepfun/step-3.7-flash:thinking': false,
        'anthropic/claude-haiku-5.5': true,
        'anthropic/claude-haiku-4.5': true,
        'anthropic/claude-haiku-4.5:thinking': true,
        'microsoft/wizardlm-2-8x22b': false,
        'google/gemini-3.1-flash-lite': false,
        'Qwen3.5-27B-Claude-4.6-Opus-Reasoning-Distilled-Derestricted': false,
        'qwen/qwen3.8-omni-flash': false,
      })
      expect(marks(nanogpt, { data: [{ ...haiku, subscription: { ...haiku.subscription, included: true } }] })).toStrictEqual({ 'anthropic/claude-haiku-5.5': false })
      // A config model with no fetched entry follows the rule by its id.
      const configured = new Provider({ ...nanogpt.config, models: [{ id: 'anthropic/claude-new' }, { id: 'qwen/new' }] }, { builtIn: true })
      expect(configured.mergeModels([]).map((model) => model.cacheMarks)).toStrictEqual([true, false])
      // With no rule, no model has the field: every model gets the marks.
      expect(marks(customProvider({ cacheBreakpoints: true }), nanogptCatalog)['anthropic/claude-haiku-5.5']).toBeUndefined()
    })

    // The counts of two live replies of Claude Haiku 5.5 (2026-12-07), the
    // first with a cache write and the second with a cache read of the same
    // system prompt, and the `usage.cost` of each.
    it('prices each model from its entry, with the cache prices per 1K tokens, so that Dez counts what NanoGPT charged', () => {
      const models = listed(nanogpt)
      const priced = nanogpt.withPrices(models, nanogpt.modelEntries(models, nanogptCatalog), new Map())
      const price = (id: string) => priced.find((model) => model.id === id)?.price
      const otherRates = 'base rate, some requests have other rates'

      // A prompt over 100,000 tokens has other rates.
      expect(price('anthropic/claude-haiku-5.5')).toStrictEqual({ unit: 'token', input: 0.1, output: 0.5, cachedInput: 0.01, cacheWrite: 0.125, note: otherRates })
      expect(price('anthropic/claude-haiku-4.5')).toStrictEqual({ unit: 'token', input: 1, output: 5, cachedInput: 0.1, cacheWrite: 1.25 })
      // A request with a video has other rates.
      expect(price('qwen/qwen3.8-27b')).toStrictEqual({ unit: 'token', input: 0.15, output: 0.7, cachedInput: 0.04, note: otherRates })
      expect(chatRequestCost({ inputTokens: 14436, outputTokens: 20, cacheWriteTokens: 14415 }, price('anthropic/claude-haiku-5.5'))).toBe(0.001813975)
      expect(chatRequestCost({ inputTokens: 14436, outputTokens: 20, cachedInputTokens: 14415 }, price('anthropic/claude-haiku-5.5'))).toBe(0.00015625)
    })
  })

  it('lists the toggles that the entry says the model does not take: a false flag, or a list without the first name of the body path', () => {
    const toggle = (key: string, bodyPath: string, path?: string) =>
      ({ key, label: key, type: 'boolean', default: true, bodyPath, ...(path && { modelSupport: { path } }) })
    const provider = customProvider({
      settings: [toggle('flagged', 'extra.flagged', 'caps.flagged'), toggle('listed', 'search.depth', 'fields'), toggle('free', 'free')],
    })
    const models = provider.parseModels({
      data: [
        { id: 'takes-both', caps: { flagged: true }, fields: ['search', 'free'] },
        { id: 'takes-none', caps: { flagged: false }, fields: ['depth', 'search.depth'] },
        { id: 'no-flag', fields: ['search'] },
        { id: 'empty-list', caps: { flagged: true }, fields: [] },
        { id: 'unknown' },
      ],
    })

    // toStrictEqual: a model with no such toggle has no `unsupportedSettings`.
    expect(models).toStrictEqual([
      { id: 'takes-both', name: 'takes-both', provider: 'local' },
      { id: 'takes-none', name: 'takes-none', provider: 'local', unsupportedSettings: ['flagged', 'listed'] },
      { id: 'no-flag', name: 'no-flag', provider: 'local' },
      { id: 'empty-list', name: 'empty-list', provider: 'local', unsupportedSettings: ['listed'] },
      { id: 'unknown', name: 'unknown', provider: 'local' },
    ])
  })

  it('gives a config model the unsupported toggles of its fetched entry, in an array of its own', () => {
    const provider = customProvider({
      settings: [{ key: 'search', label: 'Search', type: 'boolean', default: true, bodyPath: 'search', modelSupport: { path: 'search' } }],
      models: [{ id: 'm', name: 'Config' }, { id: 'config-only' }],
    })
    const fetched = provider.parseModels({ data: [{ id: 'm', search: false }] })
    const merged = provider.mergeModels(fetched)

    expect(merged).toStrictEqual([
      { id: 'm', name: 'Config', provider: 'local', unsupportedSettings: ['search'] },
      { id: 'config-only', name: 'config-only', provider: 'local' },
    ])
    expect(merged[0].unsupportedSettings).not.toBe(fetched[0].unsupportedSettings)
  })

  it('lets a config outputs list and request kind win over the fetched ones, and keeps unknown ones out', () => {
    const provider = customProvider({
      models: [
        { id: 'config', outputs: ['video', 'image'], request: 'none' },
        { id: 'fetched' },
        { id: 'request-only', request: 'imageEdit' },
        { id: 'unknown' },
      ],
    })
    const fetched = [
      providerModel('local', 'config', 'config', { outputs: ['text'], request: 'chat' }),
      providerModel('local', 'fetched', 'fetched', { outputs: ['image'], request: 'image' }),
      providerModel('local', 'request-only', 'request-only', { outputs: ['image'], request: 'image' }),
      providerModel('local', 'unknown', 'unknown'),
      providerModel('local', 'extra', 'extra', { outputs: ['audio', 'text'] }),
    ]

    // Outputs come in table order, whatever order the config lists them in.
    expect(provider.mergeModels(fetched)).toStrictEqual([
      { id: 'config', name: 'config', provider: 'local', outputs: ['image', 'video'], request: 'none' },
      { id: 'fetched', name: 'fetched', provider: 'local', outputs: ['image'], request: 'image' },
      { id: 'request-only', name: 'request-only', provider: 'local', outputs: ['image'], request: 'imageEdit' },
      { id: 'unknown', name: 'unknown', provider: 'local' },
      { id: 'extra', name: 'extra', provider: 'local', outputs: ['text', 'audio'] },
    ])
  })

  const listed = (id: string, fields: Record<string, unknown> = {}) => ({ id, name: id, provider: 'local', ...fields })

  it('reads the outputs and request kind from the types at the modelOutputs path', () => {
    const provider = customProvider({
      modelOutputs: {
        path: 'arch.out',
        values: {
          text: { outputs: ['text'], request: 'chat' },
          image: { outputs: ['image'] },
          gen: { outputs: ['image'], request: 'image' },
          edit: { outputs: ['image'], request: 'imageEdit' },
          video: { outputs: ['video'] },
          // The request kind comes from a second value of the entry.
          film: { outputs: ['video'], requestBy: { path: 'spec.kind', values: { fromText: 'video' } } },
          sound: { outputs: ['audio'], request: 'tts', requestBy: { path: 'spec.kind', values: { song: 'music' } } },
          // A JSON key is a text: `true` names the boolean value.
          voice: { outputs: ['audio'], request: 'music', requestBy: { path: 'spec.changer', values: { true: 'none' } } },
          priced: { outputs: ['image'], requiredPath: 'price.image' },
          // Its request wins over chat, and only its outputs count.
          only: { outputs: ['image'], request: 'image', exclusive: true },
          embed: { outputs: [] },
        },
      },
    })
    const models = provider.parseModels({
      data: [
        { id: 'string', arch: { out: 'video' } },
        { id: 'chat-wins', arch: { out: ['image', 'text'] } },
        { id: 'exclusive-wins', arch: { out: ['text', 'only', 'video'] } },
        { id: 'first-kind', arch: { out: ['video', 'edit', 'gen'] } },
        { id: 'union', arch: { out: ['video', 'image', 'video'] } },
        { id: 'skips-unknown', arch: { out: ['speech', 7, 'gen'] } },
        { id: 'makes-nothing', arch: { out: ['embed'] } },
        { id: 'unknown-only', arch: { out: ['speech'] } },
        { id: 'empty-list', arch: { out: [] } },
        { id: 'inherited', arch: { out: 'constructor' } },
        { id: 'number', arch: { out: 1 } },
        { id: 'missing', arch: {} },
        { id: 'required-value', arch: { out: ['text', 'priced'] }, price: { image: '0.00003' } },
        { id: 'required-missing', arch: { out: ['text', 'priced'] }, price: {} },
        { id: 'required-null', arch: { out: ['priced'] }, price: { image: null } },
        { id: 'by-value', arch: { out: 'film' }, spec: { kind: 'fromText' } },
        { id: 'by-other-value', arch: { out: 'film' }, spec: { kind: 'fromImage' } },
        { id: 'by-no-value', arch: { out: 'film' } },
        { id: 'value-beats-request', arch: { out: 'sound' }, spec: { kind: 'song' } },
        { id: 'request-for-other-value', arch: { out: 'sound' }, spec: { kind: 'constructor' } },
        { id: 'by-true', arch: { out: 'voice' }, spec: { changer: true } },
        { id: 'by-false', arch: { out: 'voice' }, spec: { changer: false } },
      ],
    })

    // toStrictEqual: with no known type, both keys stay out (a chat model).
    expect(models).toStrictEqual([
      listed('string', { outputs: ['video'], request: 'none' }),
      listed('chat-wins', { outputs: ['text', 'image'], request: 'chat' }),
      listed('exclusive-wins', { outputs: ['image'], request: 'image' }),
      listed('first-kind', { outputs: ['image', 'video'], request: 'imageEdit' }),
      listed('union', { outputs: ['image', 'video'], request: 'none' }),
      listed('skips-unknown', { outputs: ['image'], request: 'image' }),
      // Still in the parsed list, so the diagnostics report shows it.
      listed('makes-nothing', { outputs: [], request: 'none' }),
      ...['unknown-only', 'empty-list', 'inherited', 'number', 'missing'].map((id) => listed(id)),
      // A type counts only with a value at its `requiredPath`.
      listed('required-value', { outputs: ['text', 'image'], request: 'chat' }),
      listed('required-missing', { outputs: ['text'], request: 'chat' }),
      listed('required-null'),
      // `requestBy` names the kind by the entry's value at its path; any
      // other value gets the type's `request`, else `none`.
      listed('by-value', { outputs: ['video'], request: 'video' }),
      listed('by-other-value', { outputs: ['video'], request: 'none' }),
      listed('by-no-value', { outputs: ['video'], request: 'none' }),
      listed('value-beats-request', { outputs: ['audio'], request: 'music' }),
      listed('request-for-other-value', { outputs: ['audio'], request: 'tts' }),
      listed('by-true', { outputs: ['audio'], request: 'none' }),
      listed('by-false', { outputs: ['audio'], request: 'music' }),
    ])
  })

  it('leaves out the fetched models that make nothing, but always lists config models', () => {
    const provider = customProvider({
      modelOutputs: { path: 'type', values: { text: { outputs: ['text'], request: 'chat' }, embed: { outputs: [] } } },
      models: [{ id: 'config-embed' }, { id: 'config-says-text', outputs: ['text'], request: 'chat' }],
    })
    const fetched = provider.parseModels({
      data: [
        { id: 'chat', type: 'text' },
        { id: 'embed', type: 'embed' },
        { id: 'config-embed', type: 'embed' },
        { id: 'config-says-text', type: 'embed' },
        { id: 'unknown' },
      ],
    })

    expect(provider.mergeModels(fetched)).toStrictEqual([
      listed('config-embed', { outputs: [], request: 'none' }),
      listed('config-says-text', { outputs: ['text'], request: 'chat' }),
      listed('chat', { outputs: ['text'], request: 'chat' }),
      listed('unknown'),
    ])
  })

  it('gives each listed model its first /models entry, else its config entry, and no entry to a model it left out', () => {
    const provider = customProvider({
      modelOutputs: { path: 'type', values: { text: { outputs: ['text'], request: 'chat' }, embed: { outputs: [] } } },
      models: [{ id: 'both', name: 'Config Both' }, { id: 'config-only', outputs: ['image'], request: 'image' }, { id: 'config-only', name: 'Duplicate' }],
    })
    const data = {
      data: [
        { id: 'both', type: 'text', pricing: { input: 1 } },
        { id: 'fetched', type: 'text', context_length: 8192 },
        { id: 'fetched', type: 'text', context_length: 1 },
        { id: 'embed', type: 'embed' },
        { name: 'no id' },
      ],
    }
    const models = provider.mergeModels(provider.parseModels(data))

    expect([...provider.modelEntries(models, data)]).toStrictEqual([
      ['both', { id: 'both', type: 'text', pricing: { input: 1 } }],
      ['config-only', { id: 'config-only', outputs: ['image'], request: 'image' }],
      ['fetched', { id: 'fetched', type: 'text', context_length: 8192 }],
    ])
    // A provider that does not fetch models lists its config models only.
    expect([...provider.modelEntries(provider.configModels())]).toStrictEqual([
      ['both', { id: 'both', name: 'Config Both' }],
      ['config-only', { id: 'config-only', outputs: ['image'], request: 'image' }],
    ])
  })

  // Entry shapes as each API reports them: Venice and OpenRouter /models
  // (checked live 2026-11-07, 2026-11-08, and 2026-11-10), Copilot from VS
  // Code's Copilot Chat types and a logged Copilot /models entry.
  it('reads the image, tool, and thinking flags and the unsupported toggles of the built-ins from their /models entry shapes', () => {
    const flags = (id: string, data: unknown[]) =>
      builtInProvider(id).parseModels({ data })
        .map(({ imageInput, toolCalling, thinking, unsupportedSettings }) => [imageInput, toolCalling, thinking, unsupportedSettings])

    expect(flags('venice', [
      {
        id: 'grok-4-20',
        model_spec: { capabilities: { supportsVision: true, supportsFunctionCalling: true, supportsReasoning: true, supportsWebSearch: true, supportsXSearch: true } },
      },
      {
        id: 'grok-build-0-1',
        model_spec: { capabilities: { supportsVision: false, supportsFunctionCalling: false, supportsReasoning: false, supportsWebSearch: true, supportsXSearch: false } },
      },
      // A media entry has no `capabilities`: nothing is known.
      { id: 'wan-video', type: 'video', model_spec: {} },
    ])).toEqual([[true, true, true, undefined], [false, false, false, ['xSearch']], [undefined, undefined, undefined, undefined]])
    expect(flags('openrouter', [
      { id: 'o1', architecture: { input_modalities: ['text', 'image', 'file'] }, supported_parameters: ['max_tokens', 'reasoning', 'tool_choice', 'tools'] },
      { id: 'o2', architecture: { input_modalities: ['text'] }, supported_parameters: ['max_tokens', 'temperature'] },
      // Some router models report an empty list.
      { id: 'o3', architecture: { input_modalities: ['text'] }, supported_parameters: [] },
    ])).toEqual([[true, true, true, undefined], [false, false, false, undefined], [false, false, false, undefined]])
    // As in VS Code, a Copilot model without `tool_calls` cannot call tools.
    // The list does not tell which models think.
    expect(flags('copilot', [
      { id: 'c1', capabilities: { supports: { vision: true, tool_calls: true, streaming: true } } },
      { id: 'c2', capabilities: { supports: { streaming: true } } },
    ])).toEqual([[true, true, undefined, undefined], [undefined, false, undefined, undefined]])
  })

  // Venice's capability names as its /models entries report them (see
  // `gemini-3-8-flash`); OpenRouter's input modalities as its docs tell.
  it('reads the audio and video input flags of Venice and OpenRouter from their /models entry shapes', () => {
    const flags = (id: string, data: unknown[]) =>
      builtInProvider(id).parseModels({ data }).map(({ audioInput, videoInput }) => [audioInput, videoInput])

    expect(flags('venice', [
      { id: 'gemini-3-8-flash', model_spec: { capabilities: { supportsVision: true, supportsAudioInput: true, supportsVideoInput: true } } },
      { id: 'glm', model_spec: { capabilities: { supportsVision: true, supportsAudioInput: false, supportsVideoInput: false } } },
      { id: 'wan-video', type: 'video', model_spec: {} },
    ])).toEqual([[true, true], [false, false], [undefined, undefined]])
    expect(flags('openrouter', [
      { id: 'o1', architecture: { input_modalities: ['text', 'image', 'audio', 'video'] } },
      { id: 'o2', architecture: { input_modalities: ['text', 'audio'] } },
      { id: 'o3', architecture: { input_modalities: ['text', 'image'] } },
    ])).toEqual([[true, true], [true, false], [false, false]])
  })

  // Type values as each API reports them: Venice and OpenRouter /models
  // (checked live 2026-11-09), Copilot from VS Code's Copilot Chat and a
  // third-party client that logs the live API.
  it('reads the outputs and request kinds of the built-ins from their /models entry shapes', () => {
    const kinds = (id: string, data: unknown[]) => {
      const provider = builtInProvider(id)
      return provider.mergeModels(provider.parseModels({ data })).map((model) => [model.id, model.outputs, model.request])
    }

    expect(kinds('venice', [
      { id: 'text', type: 'text' },
      { id: 'gen', type: 'image' },
      { id: 'edit', type: 'inpaint' },
      { id: 'upscaler', type: 'upscale' },
      { id: 'video', type: 'video' },
      { id: 'speech', type: 'tts' },
      { id: 'song', type: 'music' },
      { id: 'voice-changer', type: 'music', model_spec: { voice_changer: true } },
      { id: 'text-to-video', type: 'video', model_spec: { constraints: { model_type: 'text-to-video' } } },
      { id: 'image-to-video', type: 'video', model_spec: { constraints: { model_type: 'image-to-video' } } },
      { id: 'video-to-video', type: 'video', model_spec: { constraints: { model_type: 'video' } } },
      { id: 'speech-to-text', type: 'asr' },
      { id: 'embed', type: 'embedding' },
    ])).toEqual([
      ['text', ['text'], 'chat'],
      ['gen', ['image'], 'image'],
      ['edit', ['image'], 'imageEdit'],
      ['upscaler', ['image'], 'upscale'],
      ['video', ['video'], 'none'],
      ['speech', ['audio'], 'tts'],
      ['song', ['audio'], 'music'],
      // It says the speech of an audio clip in another voice.
      ['voice-changer', ['audio'], 'voiceChange'],
      // `model_type` tells what a video model needs: a text, an image, or
      // a video.
      ['text-to-video', ['video'], 'video'],
      ['image-to-video', ['video'], 'imageToVideo'],
      ['video-to-video', ['video'], 'videoToVideo'],
      ['speech-to-text', ['text'], 'transcription'],
    ])
    // OpenRouter: an image+text model is a chat model that also makes
    // images; an image-only model takes the image API; a router lists
    // "image" but has no image price, so it is a text model; speech and
    // video models take the media API; a model that writes text and audio
    // answers through chat, and it makes audio only when an `audioOutputs`
    // entry tells how to ask it for audio.
    expect(kinds('openrouter', [
      { id: 'text', architecture: { output_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000002' } },
      { id: 'text-image', architecture: { output_modalities: ['image', 'text'] }, pricing: { image_output: '0.00003' } },
      { id: 'image', architecture: { output_modalities: ['image'] }, pricing: { image_output: '0.00003' } },
      { id: 'router', architecture: { output_modalities: ['text', 'image'] }, pricing: { prompt: '-1', completion: '-1' } },
      { id: 'speech', architecture: { output_modalities: ['speech'] } },
      { id: 'video', architecture: { output_modalities: ['video'] } },
      { id: 'google/lyria-3-clip-preview', architecture: { output_modalities: ['text', 'audio'] } },
      { id: 'text-audio', architecture: { output_modalities: ['text', 'audio'] } },
      { id: 'speech-to-text', architecture: { output_modalities: ['transcription'] } },
      { id: 'rerank', architecture: { output_modalities: ['rerank'] } },
    ])).toEqual([
      ['text', ['text'], 'chat'],
      ['text-image', ['text', 'image'], 'chat'],
      ['image', ['image'], 'image'],
      ['router', ['text'], 'chat'],
      ['speech', ['audio'], 'tts'],
      ['video', ['video'], 'video'],
      ['google/lyria-3-clip-preview', ['text', 'audio'], 'chat'],
      ['text-audio', ['text'], 'chat'],
      ['speech-to-text', ['text'], 'transcription'],
    ])
    // TrustedRouter (checked live 2026-11-20): image, speech, transcription,
    // and video models take the media API; a model that writes images and
    // text is an image model, in either order and with or without a chat
    // route (the two Gemini image models); embedding and decision models
    // are left out; and an entry with no chat route takes no request.
    expect(kinds('trustedrouter', [
      { id: 'text', architecture: { output_modalities: ['text'] } },
      { id: 'image-text', architecture: { output_modalities: ['image', 'text'] }, trustedrouter: { supports_chat: false } },
      { id: 'text-image', architecture: { output_modalities: ['text', 'image'] }, trustedrouter: { supports_chat: true } },
      { id: 'image', architecture: { output_modalities: ['image'] } },
      { id: 'speech', architecture: { output_modalities: ['speech'] } },
      { id: 'speech-to-text', architecture: { output_modalities: ['transcription'] } },
      { id: 'video', architecture: { output_modalities: ['video'] } },
      { id: 'embed', architecture: { output_modalities: ['embeddings'] } },
      { id: 'decide', architecture: { output_modalities: ['decision'] } },
      // An entry with "text" but no chat route (an embedding model).
      { id: 'embed-text', architecture: { output_modalities: ['text'] }, trustedrouter: { supports_chat: false } },
      { id: 'chat-text', architecture: { output_modalities: ['text'] }, trustedrouter: { supports_chat: true } },
    ])).toEqual([
      ['text', ['text'], 'chat'],
      ['image-text', ['image'], 'image'],
      ['text-image', ['image'], 'image'],
      ['image', ['image'], 'image'],
      ['speech', ['audio'], 'tts'],
      ['speech-to-text', ['text'], 'transcription'],
      ['video', ['video'], 'video'],
      ['embed-text', ['text'], 'none'],
      ['chat-text', ['text'], 'chat'],
    ])
    expect(kinds('copilot', [
      { id: 'chat', capabilities: { type: 'chat' } },
      { id: 'completion', capabilities: { type: 'completion' } },
      { id: 'image', capabilities: { type: 'image' } },
      { id: 'new-type', capabilities: { type: 'new-type' } },
    ])).toEqual([
      ['chat', ['text'], 'chat'],
      ['image', ['image'], 'none'],
      ['new-type', undefined, undefined],
    ])
    // APIMart (checked live 2026-11-24, abridged): only the chat models of
    // the `chat` category take a chat request, the `image` and `video`
    // models make an image or a video from a prompt, and the music and
    // speech-to-text models that Dez knows (of the `audio` and the `chat`
    // category) make music and write down a clip; the embedding,
    // moderation, and Responses-only models of the chat category are
    // hidden, and so are the image models with endpoints of their own
    // (Midjourney), the other audio models, and the `unknown` models.
    const apimart = (id: string, category: string, supported_endpoint_types: string[], capability_tags?: string[]) =>
      ({ id, object: 'model', created: 1626777600, owned_by: 'custom', supported_endpoint_types, category, capability_tags })
    expect(kinds('apimart', [
      apimart('claude-haiku-5-5', 'chat', ['anthropic', 'openai'], ['Text', 'File']),
      apimart('gpt-5-nano', 'chat', ['openai'], ['推理', '工具', '文件', '多模态', '400K', 'File']),
      apimart('text-embedding-3-small', 'chat', ['openai'], ['推理', '工具', '文件', '32K', 'Embedding']),
      apimart('omni-moderation-latest', 'chat', ['openai'], ['Text', 'Omni']),
      apimart('gpt-4o-transcribe', 'chat', ['openai'], ['Text', 'Vision', 'Audio', 'Omni']),
      apimart('o3-pro', 'chat', ['openai-response'], ['推理', '工具', '文件', '多模态', '200K']),
      apimart('dall-e-3', 'image', ['image-generation', 'openai'], ['工具', '文件', '多模态', '2K']),
      apimart('midjourney', 'image', ['image-generation'], ['Text to Image']),
      apimart('apimart-zoe', 'video', ['openai'], ['Text to Video', 'Image to Video', 'Video to Video']),
      apimart('suno', 'audio', ['openai'], ['Text to Audio', 'Audio to Audio']),
      apimart('tts-1', 'audio', ['openai'], ['Text to Audio']),
      apimart('whisper-1', 'audio', ['openai'], ['Audio']),
      apimart('deepseek-v3.1', 'unknown', ['openai']),
    ])).toEqual([
      ['claude-haiku-5-5', ['text'], 'chat'],
      ['gpt-5-nano', ['text'], 'chat'],
      ['gpt-4o-transcribe', ['text'], 'transcription'],
      ['dall-e-3', ['image'], 'image'],
      ['apimart-zoe', ['video'], 'video'],
      ['suno', ['audio'], 'music'],
      ['whisper-1', ['text'], 'transcription'],
    ])
  })

  it('builds no model-list request when fetchModels is off', () => {
    expect(customProvider({ fetchModels: false }).modelListRequest(key)).toBeNull()
  })

  it('adds the model list query to the format\'s list URL, after its own query', () => {
    const modelListQuery = { type: 'all', 'a b': 'c&d' }

    expect(customProvider({ modelListQuery }).modelListRequest(null)?.url)
      .toBe('http://localhost:8080/v1/models?type=all&a+b=c%26d')
    expect(customProvider({ modelListQuery, apiFormat: 'anthropic', baseUrl: 'https://api.anthropic.com' }).modelListRequest(null)?.url)
      .toBe('https://api.anthropic.com/v1/models?limit=1000&type=all&a+b=c%26d')
    expect(customProvider({ modelListQuery: {} }).modelListRequest(null)?.url).toBe('http://localhost:8080/v1/models')
  })
})

describe('media model data', () => {
  const openRouterLike = customProvider({ mediaApi: { format: 'openrouter' }, headers: { 'X-Title': 'Dez' } })
  const veniceLike = customProvider({ mediaApi: { format: 'venice' } })

  it('asks for the model lists of the media API, with the key and the time limit of a model list', () => {
    const request = (url: string) => ({ method: 'GET', url, headers: { 'X-Title': 'Dez', Authorization: 'Bearer sk-test' }, timeoutMs: 20_000 })

    expect(openRouterLike.mediaModelListRequests(key)).toStrictEqual([
      request('http://localhost:8080/v1/images/models'),
      request('http://localhost:8080/v1/videos/models'),
    ])
  })

  it('asks for no media model list when the media API has none, or there is no media API', () => {
    expect([veniceLike, customProvider({})].map((provider) => provider.mediaModelListRequests(key))).toStrictEqual([[], []])
  })

  it('keeps the first entry of each id of the media model lists, in list order', () => {
    const first = { id: 'a', supported_durations: [1] }

    expect(openRouterLike.mediaModelEntries([
      { data: [first, { id: 'b' }, { name: 'no id' }] },
      'Not found',
      { data: [{ id: 'a', supported_durations: [9] }, { id: 'c' }] },
    ])).toStrictEqual(new Map<string, unknown>([['a', first], ['b', { id: 'b' }], ['c', { id: 'c' }]]))
  })

  // Entry shapes of the live image list (2026-11-11), with short lists. The
  // Recraft vector models list only `svg`.
  it('gives an OpenRouter image model its parameters, its reference images, and the type that Dez cannot store, from its entry of the image list', () => {
    const flux = providerModel('local', 'flux', 'Flux', { request: 'image' })
    const vector = providerModel('local', 'vector', 'Vector', { request: 'image' })
    const scanner = providerModel('local', 'scanner', 'Scanner', { request: 'image' })
    const textOnly = providerModel('local', 'text-only', 'Text Only', { request: 'image' })
    const mediaEntries = new Map<string, unknown>([
      ['flux', { id: 'flux', supported_parameters: { resolution: { type: 'enum', values: ['768', '1k'] }, input_references: { type: 'range', min: 0, max: 4 }, seed: { type: 'boolean' } } }],
      ['vector', { id: 'vector', supported_parameters: { output_format: { type: 'enum', values: ['svg'] }, input_references: { type: 'range', min: 1, max: 1 } } }],
      ['scanner', { id: 'scanner', supported_parameters: { output_format: { type: 'enum', values: ['tiff'] }, input_references: { type: 'range', min: 1, max: 1 } } }],
      ['text-only', { id: 'text-only', supported_parameters: { aspect_ratio: { type: 'enum', values: ['1:1'] } } }],
    ])

    expect(openRouterLike.withClipData([flux, vector, scanner, textOnly], new Map(), mediaEntries)).toStrictEqual([
      { ...flux, parameters: [{ name: 'resolution', label: 'Resolution', options: ['768', '1k'] }], images: { maxImages: 4 } },
      { ...vector, parameters: [{ name: 'output_format', label: 'Format', options: ['svg'] }], images: { maxImages: 1, minImages: 1 } },
      { ...scanner, images: { maxImages: 1, minImages: 1 }, unstoredOutput: 'TIFF' },
      { ...textOnly, parameters: [{ name: 'aspect_ratio', label: 'Aspect ratio', options: ['1:1'] }] },
    ])
  })

  it('gives each clip model its parameters from its two entries, and leaves other models as they are', () => {
    const chat = providerModel('local', 'chat', 'Chat', { request: 'chat' })
    const image = providerModel('local', 'image', 'Image', { request: 'image' })
    const speech = providerModel('local', 'speech', 'Speech', { request: 'tts' })
    const video = providerModel('local', 'video', 'Video', { request: 'video' })
    const unlisted = providerModel('local', 'unlisted', 'Unlisted', { request: 'video' })
    const entries = new Map<string, unknown>([
      // A chat model with voices takes no voice: Dez sends it chat requests.
      ['chat', { id: 'chat', supported_voices: ['af_alloy'] }],
      ['speech', { id: 'speech', supported_voices: ['af_alloy', 'af_bella'] }],
      ['video', { id: 'video' }],
    ])
    const mediaEntries = new Map<string, unknown>([['video', { id: 'video', supported_durations: [4, 1], supported_frame_images: ['first_frame'] }]])

    expect(openRouterLike.withClipData([chat, image, speech, video, unlisted], entries, mediaEntries)).toStrictEqual([
      chat,
      image,
      { ...speech, parameters: [{ name: 'voice', label: 'Voice', options: ['af_alloy', 'af_bella'], default: 'af_alloy', custom: true }] },
      {
        ...video,
        parameters: [
          { name: 'duration', label: 'Length (seconds)', options: [1, 4], default: 1 },
          { name: 'images_as', label: 'Images as', options: ['frames', 'references'], default: 'frames' },
        ],
        images: { maxImages: 1, whenParameter: { name: 'images_as', value: 'references', rules: { maxImages: 16, references: {} } } },
      },
      // A model that the lists do not have gets no `parameters` field.
      unlisted,
    ])
  })

  // The upscale parameters are rules of the request (mediaFormats.ts), so
  // a config model with no entry gets them too.
  it('gives an upscale model with no entry the parameters of the upscale request, and none to an image model with no entry or to an upscale model of a media API with no upscale request', () => {
    const image = providerModel('local', 'image', 'Image', { request: 'image' })
    const upscale = providerModel('local', 'upscale', 'Upscale', { request: 'upscale' })
    const names = (models: ModelInfo[]) => models.map((model) => [model.id, model.parameters?.map((parameter) => parameter.name)])

    expect([
      names(veniceLike.withClipData([image, upscale], new Map(), new Map())),
      names(openRouterLike.withClipData([image, upscale], new Map(), new Map())),
    ]).toStrictEqual([
      [['image', undefined], ['upscale', ['scale', 'creativity']]],
      [['image', undefined], ['upscale', undefined]],
    ])
  })

  it('gives no parameters for a provider with no media API', () => {
    const speech = providerModel('local', 'speech', 'Speech', { request: 'tts' })

    expect(customProvider({}).withClipData([speech], new Map([['speech', { id: 'speech', supported_voices: ['af_alloy'] }]]), new Map()))
      .toStrictEqual([speech])
  })

  it('gives each clip model the rules of its text from its entry, also a model with no parameters', () => {
    const chat = providerModel('local', 'chat', 'Chat', { request: 'chat' })
    const song = providerModel('local', 'song', 'Song', { request: 'music' })
    const sound = providerModel('local', 'sound', 'Sound', { request: 'music' })
    const lyrics = { supports_lyrics: true, lyrics_required: true, min_prompt_length: 10, prompt_character_limit: 300 }
    const entries = new Map<string, unknown>([
      // A chat model takes no clip text: Dez sends it chat requests.
      ['chat', { id: 'chat', model_spec: lyrics }],
      ['song', { id: 'song', model_spec: lyrics }],
      ['sound', { id: 'sound', model_spec: { supports_loop: true } }],
    ])

    expect(veniceLike.withClipData([chat, song, sound], entries, new Map())).toStrictEqual([
      chat,
      { ...song, text: { minPromptLength: 10, maxPromptLength: 300, lyrics: { required: true } } },
      // An entry that tells nothing of the text gives no `text` field.
      { ...sound, parameters: [{ name: 'loop', label: 'Loop' }] },
    ])
  })

  it('gives each edit and video model the rules of its input images from its entries, and no `images` field to a model that takes none', () => {
    const speech = providerModel('local', 'speech', 'Speech', { request: 'tts' })
    const edit = providerModel('local', 'edit', 'Edit', { request: 'imageEdit' })
    const fromText = providerModel('local', 'from-text', 'From Text', { request: 'video' })
    const fromImage = providerModel('local', 'from-image', 'From Image', { request: 'imageToVideo' })
    const frames = providerModel('local', 'frames', 'Frames', { request: 'video' })
    const entries = new Map<string, unknown>([['edit', { id: 'edit', model_spec: { constraints: { maxInputImages: 6 } } }]])
    const mediaEntries = new Map<string, unknown>([
      ['from-text', { id: 'from-text', supported_frame_images: null }],
      ['frames', { id: 'frames', supported_frame_images: ['first_frame', 'last_frame'] }],
    ])

    const imageRules = (models: ModelInfo[]) => models.map((model) => [model.id, 'images' in model ? model.images : 'no field'])

    expect([
      imageRules(veniceLike.withClipData([speech, edit, fromText, fromImage], entries, new Map())),
      imageRules(openRouterLike.withClipData([speech, edit, fromText, frames], entries, mediaEntries)),
    ]).toStrictEqual([
      [['speech', 'no field'], ['edit', { maxImages: 6 }], ['from-text', 'no field'], ['from-image', { maxImages: 2 }]],
      [
        ['speech', 'no field'],
        ['edit', 'no field'],
        // Every OpenRouter video model takes references (mediaFormats.ts).
        ['from-text', { maxImages: 16, references: {} }],
        ['frames', { maxImages: 2, whenParameter: { name: 'images_as', value: 'references', rules: { maxImages: 16, references: {} } } }],
      ],
    ])
  })

  it('gives a chat model the token price of its entry, and a media model the list price of the defaults of its parameters', () => {
    const usd = (value: number) => ({ usd: value, diem: value })
    const chat = providerModel('venice', 'chat', 'Chat', { request: 'chat' })
    const song = providerModel('venice', 'song', 'Song', { request: 'music', parameters: [{ name: 'duration_seconds', label: 'Length', options: [60, 90], default: 90 }] })
    const embedder = providerModel('venice', 'embedder', 'Embedder', { request: 'none' })
    const unlisted = providerModel('venice', 'unlisted', 'Unlisted', { request: 'chat' })
    const tiers = { 60: { ...usd(0.03), min_seconds: 60, max_seconds: 60 }, 90: { ...usd(0.04), min_seconds: 61, max_seconds: 90 } }
    const entries = new Map<string, unknown>([
      ['chat', { id: 'chat', model_spec: { pricing: { input: usd(0.1), output: usd(0.5) } } }],
      ['song', { id: 'song', model_spec: { pricing: { durations: tiers } } }],
      ['embedder', { id: 'embedder', model_spec: { pricing: { input: usd(0.1), output: usd(0) } } }],
    ])

    expect(venice.withPrices([chat, song, embedder, unlisted], entries, new Map())).toStrictEqual([
      { ...chat, price: { unit: 'token', input: 0.1, output: 0.5 } },
      { ...song, price: { unit: 'clip', usd: 0.04, note: '90 s' } },
      embedder,
      unlisted,
    ])
  })

  it('gives no price for a provider whose config tells no token prices and that has no media API', () => {
    const chat = providerModel('local', 'chat', 'Chat', { request: 'chat' })
    const speech = providerModel('local', 'speech', 'Speech', { request: 'tts' })
    const pricing = { prompt: '0.000001', completion: '0.000002' }
    const entries = new Map<string, unknown>([['chat', { id: 'chat', pricing }], ['speech', { id: 'speech', pricing }]])

    expect(customProvider({}).withPrices([chat, speech], entries, new Map())).toStrictEqual([chat, speech])
  })

  it('gives a chat model the price of the first row of the price table that finds its id, when its entry tells none', () => {
    const provider = customProvider({
      modelTokenPrices: { input: 'pricing.prompt', output: 'pricing.completion', perTokens: 1 },
      tokenPrices: [
        { match: '^m-5(-\\d{8})?$', input: 5, output: 25, cachedInput: 0.5, cacheWrite: 6.25 },
        { match: '^M-', input: 1, output: 2, note: 'old rate' },
      ],
    })
    const models = ['m-5', 'm-5-20250101', 'm-5-5', 'listed-m-5'].map((id) => providerModel('local', id, id, { request: 'chat' }))
    const speech = providerModel('local', 'm-5-tts', 'Speech', { request: 'tts' })
    const entries = new Map<string, unknown>([['listed-m-5', { id: 'listed-m-5', pricing: { prompt: '0.000003', completion: '0.000004' } }]])

    expect(provider.withPrices([...models, speech], entries, new Map()).map((model) => [model.id, model.price])).toStrictEqual([
      ['m-5', { unit: 'token', input: 5, output: 25, cachedInput: 0.5, cacheWrite: 6.25 }],
      ['m-5-20250101', { unit: 'token', input: 5, output: 25, cachedInput: 0.5, cacheWrite: 6.25 }],
      // No row ends the version `-5` with `-5`, so only the later row with
      // no end finds it, read with no case.
      ['m-5-5', { unit: 'token', input: 1, output: 2, note: 'old rate' }],
      // The price of the entry wins over the table.
      ['listed-m-5', { unit: 'token', input: 3, output: 4 }],
      ['m-5-tts', undefined],
    ])
  })

  describe('the price request of a model', () => {
    const apimart = builtInProvider('apimart')
    const NOTE = "APIMart's public price (an account can pay less)"
    // Cut from APIMart's answers (2026-11-24).
    const answer = (pricing: Record<string, unknown>) => ({ success: true, data: { model_name: 'm', pricing: { tier_count: 1, group: 'default', price_factor: 0.8, ...pricing } } })
    const limits = (maxInputTokens: number) => ({ max_input_tokens: maxInputTokens, max_output_tokens: 128_000, supports_cache_read: true, supports_cache_write: true })

    it('is a GET of the price URL with the model id as its query, with no key and no config header', () => {
      const provider = customProvider({
        headers: { 'x-secret': 'static' },
        modelPriceRequest: { url: 'https://h/api/pricing/model', query: 'model', prices: { input: 'in', output: 'out', perTokens: 1 } },
      })

      expect(provider.modelPriceRequest('org/m 1')).toStrictEqual({
        method: 'GET',
        url: 'https://h/api/pricing/model?model=org%2Fm+1',
        headers: { Accept: 'application/json' },
        timeoutMs: expect.any(Number) as number,
      })
      expect(customProvider({}).modelPriceRequest('m')).toBeNull()
    })

    it('reads the effective rates of APIMart\'s answer, the cache write rate under either name, the note of other rates, and the window', () => {
      const sonnet = answer({
        rates: { input: 2, cached_input: 0.2, cache_write_5m: 2.5, cache_write_1h: 4, output: 10 },
        effective_rates: { input: 1.6, cached_input: 0.16, cache_write_5m: 2, cache_write_1h: 3.2, output: 8 },
        limits: limits(1_000_000),
      })
      const haiku = answer({
        tier_count: 2,
        effective_rates: { input: 0.08, cached_input: 0.008, cache_write_5m: 0.1, cache_write_1h: 0.16, output: 0.4 },
        tiers: [
          { up_to_input_tokens: 100_000, input: 0.1, cached_input: 0.01, cache_write_5m: 0.125, cache_write_1h: 0.2, output: 0.5 },
          { input: 0.5, cached_input: 0.05, cache_write_5m: 0.625, cache_write_1h: 1, output: 2.5 },
        ],
        limits: limits(1_000_000),
      })
      const gemini = answer({ effective_rates: { input: 0.4, output: 2.4 }, limits: limits(1_048_576) })
      // `cache_write` with no 1 hour rate; the explicit cached rate is
      // lower than `cached_input`, which the price takes.
      const qwen = answer({
        effective_rates: { input: 1.3714288, cached_input: 0.1714288, explicit_cached_input: 0.1142856, cache_write: 1.7142856, output: 4.1142856 },
        limits: limits(983_616),
      })
      const chat = { id: 'm', outputs: ['text' as const] }

      expect(apimart.loadedPrice(sonnet, chat)).toStrictEqual({
        price: { unit: 'token', input: 1.6, output: 8, cachedInput: 0.16, cacheWrite: 2, note: NOTE },
        contextWindow: 1_000_000,
      })
      expect(apimart.loadedPrice(haiku, chat)).toStrictEqual({
        price: { unit: 'token', input: 0.08, output: 0.4, cachedInput: 0.008, cacheWrite: 0.1, note: `base rate, some requests have other rates; ${NOTE}` },
        contextWindow: 1_000_000,
      })
      expect(apimart.loadedPrice(gemini, chat)).toStrictEqual({ price: { unit: 'token', input: 0.4, output: 2.4, note: NOTE }, contextWindow: 1_048_576 })
      expect(apimart.loadedPrice(qwen, chat)).toStrictEqual({
        price: { unit: 'token', input: 1.3714288, output: 4.1142856, cachedInput: 0.1714288, cacheWrite: 1.7142856, note: NOTE },
        contextWindow: 983_616,
      })
      expect(apimart.loadedPrice({ success: false, error: { code: 'model_not_found' } }, chat)).toStrictEqual({})
      expect(apimart.loadedPrice('not JSON of an object', chat)).toStrictEqual({})
    })

    it('gives no window for a model whose config tells one', () => {
      const provider = customProvider({
        models: [{ id: 'm', contextWindow: 8000 }],
        modelPriceRequest: { url: 'https://h/price', query: 'id', prices: { input: 'in', output: 'out', perTokens: 1 }, contextWindow: { paths: ['window'] } },
      })
      const data = { in: 0.000001, out: 0.000002, window: 200_000 }

      expect(provider.loadedPrice(data, { id: 'm' })).toStrictEqual({ price: { unit: 'token', input: 1, output: 2 } })
      expect(provider.loadedPrice(data, { id: 'other' })).toStrictEqual({ price: { unit: 'token', input: 1, output: 2 }, contextWindow: 200_000 })
    })
  })

  describe('a refusal of the count of the images', () => {
    const refusal = JSON.stringify({
      details: { _errors: [], end_image_url: { _errors: ['This model does not support end_image_url'] } },
      error: 'Invalid request parameters',
    })
    const refused = (provider: Provider, status: number, body: string) => providerStatusError(provider, { status, headers: {} }, body)

    it('tells how many images the model takes, after a refusal that tells it', () => {
      const error = veniceLike.imageCountRefusal('imageToVideo', refused(veniceLike, 400, refusal), 2)

      expect(error).toBeInstanceOf(TooManyImagesError)
      expect([error?.maxImages, error?.sentImages, error?.message]).toStrictEqual([1, 2, 'The model takes only 1 image, and the request had 2.'])
    })

    it.each([
      ['a request that had no more images than the model takes', veniceLike, refused(veniceLike, 400, refusal), 1],
      ['another refusal', veniceLike, refused(veniceLike, 400, '{"error":"Invalid request parameters"}'), 2],
      ['an error that is not a refusal', veniceLike, new Error('Network down'), 2],
      ['a format that tells no such refusal', openRouterLike, refused(openRouterLike, 400, refusal), 2],
    ])('is null for %s', (_name, provider, error, imageCount) => {
      expect(provider.imageCountRefusal('imageToVideo', error, imageCount)).toBeNull()
    })
  })

  it('gives the size rules of the input images of a request: of the model when it has its own, else of the API\'s request for an edit and an upscale', () => {
    const size = { minShortSide: 300, minAspectRatio: 0.4, maxAspectRatio: 2.5 }
    const model = { images: { maxImages: 2, size } }
    const noSize = { images: { maxImages: 2 } }

    expect([
      veniceLike.inputImageSize('imageToVideo', model),
      veniceLike.inputImageSize('video', model),
      // A model whose list tells the rules of its images (NanoGPT).
      veniceLike.inputImageSize('imageEdit', model),
      veniceLike.inputImageSize('imageEdit', noSize),
      // No upper limit: a smaller copy would lose detail.
      veniceLike.inputImageSize('upscale', null),
      // An image request with no input image, and a clip of a model that
      // the model cache does not know or that tells no rules.
      veniceLike.inputImageSize('image', noSize),
      veniceLike.inputImageSize('imageToVideo', null),
      veniceLike.inputImageSize('imageToVideo', noSize),
      // The OpenRouter docs tell no rule, and a provider with no media
      // API has none.
      openRouterLike.inputImageSize('imageEdit', null),
      customProvider({}).inputImageSize('imageEdit', null),
    ]).toStrictEqual([size, size, size, { minShortSide: 256, maxPixels: 33_177_600 }, { minShortSide: 256 }, undefined, undefined, undefined, undefined, undefined])
  })

  it('merges the body parts of the config into the media requests of the kind and the models that they name, in list order', () => {
    const provider = customProvider({
      mediaApi: {
        format: 'openrouter',
        modelRequestBodies: [
          { request: 'tts', modelIdPrefix: 'heygen/', body: { response_format: 'pcm' } },
          { request: 'tts', modelIdPrefix: 'heygen/heygen-voice-2', body: { response_format: 'wav', provider: { sort: 'price' } } },
          { request: 'video', modelIdPrefix: 'heygen/', body: { resolution: '480p' } },
        ],
      },
    })
    const speech = (modelId: string) => provider.clipRequest('tts', modelId, { prompt: 'Hi', images: [], values: { voice: 'nadine' } }).body

    expect([speech('heygen/heygen-voice-1'), speech('heygen/heygen-voice-2'), speech('hexgrad/kokoro-82m'), speech('other/heygen/voice')]).toStrictEqual([
      { voice: 'nadine', model: 'heygen/heygen-voice-1', input: 'Hi', response_format: 'pcm' },
      { voice: 'nadine', model: 'heygen/heygen-voice-2', input: 'Hi', response_format: 'wav', provider: { sort: 'price' } },
      { voice: 'nadine', model: 'hexgrad/kokoro-82m', input: 'Hi', response_format: 'mp3' },
      { voice: 'nadine', model: 'other/heygen/voice', input: 'Hi', response_format: 'mp3' },
    ])
  })

  // A form holds only text and file fields. A switch that is off goes as no
  // field, as the parameter values of a Venice voice change do.
  it('sets the top-level scalars of the body parts of a form request as text fields before its file', async () => {
    const bytes = Uint8Array.from([1, 2, 3])
    const file = { name: 'file', file: { bytes, mediaType: 'audio/wav', fileName: 'clip.wav' } }
    const venice = customProvider({
      mediaApi: {
        format: 'venice',
        modelRequestBodies: [{
          request: 'voiceChange',
          modelIdPrefix: 'changer',
          body: { voice: 'ana', pitch: 2, keep_timing: true, remove_background_noise: false, style: null, options: { level: 1 }, tags: ['x'] },
        }],
      },
    })
    const openRouter = customProvider({
      mediaApi: { format: 'openrouter', modelRequestBodies: [{ request: 'transcription', modelIdPrefix: 'openai/whisper', body: { language: 'de' } }] },
    })
    const transcription = openRouter.textRequest('transcription', 'openai/whisper-1', {
      prompt: '',
      images: [],
      clips: [{ kind: 'audio', use: 'source', mediaType: 'audio/wav', bytes }],
      values: {},
    }, key)
    const formBytes = typeof transcription.body === 'object' ? base64ToBytes(transcription.body.base64) : new Uint8Array()
    const form = await new Response(formBytes, { headers: { 'Content-Type': transcription.headers?.['Content-Type'] ?? '' } }).formData()

    expect(venice.clipRequest('voiceChange', 'changer-1', {
      prompt: '',
      images: [],
      clips: [{ kind: 'audio', use: 'source', mediaType: 'audio/wav', bytes }],
      values: { voice: 'bob', similarity: 0.5, remove_background_noise: true },
    }).form).toStrictEqual([
      { name: 'model', value: 'changer-1' },
      { name: 'similarity', value: '0.5' },
      { name: 'voice', value: 'ana' },
      { name: 'pitch', value: '2' },
      { name: 'keep_timing', value: 'true' },
      file,
    ])
    expect([...form.entries()].map(([name, value]) => [name, typeof value === 'string' ? value : 'a file']))
      .toStrictEqual([['model', 'openai/whisper-1'], ['language', 'de'], ['file', 'a file']])
  })

  // The ids of the OpenRouter model list of 2026-11-10. Its guide names
  // the models that make only PCM; no field of an entry does.
  it('asks the OpenRouter speech models that make only raw PCM for PCM, and the others for mp3', () => {
    const format = (modelId: string) => builtInProvider('openrouter').clipRequest('tts', modelId, { prompt: 'Hi', images: [], values: {} }).body?.response_format
    const pcmOnly = [
      'heygen/heygen-voice-1',
      'heygen/heygen-voice-1-turbo',
      'heygen/heygen-voice-1-turbo:free',
      'google/gemini-3.8-flash-lite-tts',
      'google/gemini-3.8-flash-tts',
      'google/gemini-3.1-flash-tts-preview',
    ]
    const others = ['minimax/speech-2.8-hd', 'hexgrad/kokoro-82m', 'elevenlabs/eleven-v3', 'x-ai/grok-voice-tts-1.0']

    expect([pcmOnly.map(format), others.map(format)]).toStrictEqual([pcmOnly.map(() => 'pcm'), others.map(() => 'mp3')])
  })

  it('asks for the price of a clip with the headers and the time limit of a model list, and reads it', () => {
    const quote = veniceLike.clipQuote('video', 'wan', { duration: '5s', aspect_ratio: '16:9' }, undefined, key)
    const priceRequest = quote && 'request' in quote ? quote : null

    expect(priceRequest?.request).toStrictEqual({
      method: 'POST',
      url: 'http://localhost:8080/v1/video/quote',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-test' },
      body: JSON.stringify({ duration: '5s', aspect_ratio: '16:9', model: 'wan' }),
      timeoutMs: 20_000,
    })
    expect([priceRequest?.readsInputs, priceRequest?.usd({ quote: 0.07 })]).toStrictEqual([false, 0.07])
  })

  // Its price is the price of those inputs only, so no cache may keep it.
  it('marks a price request that reads the inputs of the request', () => {
    const quote = veniceLike.clipQuote('voiceChange', 'changer', {}, undefined, key, { prompt: '', clips: [{ kind: 'audio', use: 'source', seconds: 12 }] })
    const priceRequest = quote && 'request' in quote ? quote : null

    expect([priceRequest?.readsInputs, priceRequest?.request]).toStrictEqual([true, {
      method: 'POST',
      url: 'http://localhost:8080/v1/audio/voice-changer/quote',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-test' },
      body: JSON.stringify({ model: 'changer', duration_seconds: 12 }),
      timeoutMs: 20_000,
    }])
  })

  it('has no price request for a kind or a provider whose media API gives none', () => {
    expect([
      veniceLike.clipQuote('tts', 'tts-kokoro', {}, undefined, key),
      openRouterLike.clipQuote('video', 'm', { duration: 1 }, undefined, key),
      customProvider({}).clipQuote('video', 'm', { duration: 1 }, undefined, key),
    ]).toStrictEqual([null, null, null])
  })

  // A server reads the form by the boundary of the Content-Type header, so
  // the header and the bytes must agree.
  it('sends a transcription as a multipart form whose bytes a server reads back to the model and the clip, with the key', async () => {
    const bytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 13, 10, 0xff])
    const request = veniceLike.textRequest('transcription', 'openai/whisper-large-v3', {
      prompt: 'Write it down',
      images: [],
      clips: [{ kind: 'audio', use: 'source', mediaType: 'audio/wav', bytes }],
      values: {},
    }, key)
    const contentType = request.headers?.['Content-Type'] ?? ''
    const bytesSent = typeof request.body === 'object' ? base64ToBytes(request.body.base64) : new Uint8Array()
    const form = await new Response(bytesSent, { headers: { 'Content-Type': contentType } }).formData()
    const file = form.get('file') as File

    expect({ method: request.method, url: request.url, authorization: request.headers?.Authorization }).toStrictEqual({
      method: 'POST',
      url: 'http://localhost:8080/v1/audio/transcriptions',
      authorization: 'Bearer sk-test',
    })
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/)
    expect([form.get('model'), form.get('response_format'), file.name, file.type, new Uint8Array(await file.arrayBuffer())])
      .toStrictEqual(['openai/whisper-large-v3', 'json', 'clip.wav', 'audio/wav', bytes])
  })
})

describe('provider info', () => {
  it('needs a stored key for built-ins but not for custom providers', () => {
    const noKeys = new Set<string>()

    expect(builtInProvider('openrouter').info(noKeys)).toMatchObject({ builtIn: true, hasKey: false, configured: false })
    expect(builtInProvider('openrouter').info(new Set(['openrouter']))).toMatchObject({ hasKey: true, configured: true })
    expect(customProvider({}).info(noKeys)).toMatchObject({ builtIn: false, hasKey: false, configured: true })
    expect(customProvider({}).info(new Set(['local']))).toMatchObject({ hasKey: true, configured: true })
  })

  it('supports thinking when the config has a thinking object, even an empty one', () => {
    const noKeys = new Set<string>()

    expect(customProvider({}).info(noKeys).supportsThinking).toBe(false)
    expect(customProvider({ thinking: {} }).info(noKeys).supportsThinking).toBe(true)
  })

  it('gives the chat clip rules only to a provider of a format that sends clips', () => {
    const noKeys = new Set<string>()
    const chatClips = { audioFormats: ['mp3' as const], videoTypes: ['video/mp4' as const] }

    expect(customProvider({ chatClips }).info(noKeys).chatClips).toStrictEqual(chatClips)
    expect(customProvider({ apiFormat: 'anthropic', chatClips }).info(noKeys)).not.toHaveProperty('chatClips')
    expect(customProvider({}).info(noKeys)).not.toHaveProperty('chatClips')
    expect(builtInProvider('venice').info(noKeys).chatClips?.maxVideos).toBe(3)
  })
})
