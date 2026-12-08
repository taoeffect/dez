import type { ThinkingReplay } from '../chat/types'
import { toolJsonSchema } from '../tools/registry'
import type { ToolCall, ToolDefinition, ToolResult } from '../tools/types'
import type { JsonObject } from '../../utils/json'
import type { Secret } from '../../utils/secret'
import { AnthropicStreamParser } from './anthropicSse'
import { trimTrailingSlashes, type ApiFormatId, type ProviderConfig } from './config'
import { OpenAiStreamParser } from './openaiSse'
import { ThinkingPrefixHasher } from './thinking'
import type { ChatMessage, ChatPart, ChatRequestContext, ModelInfo, SseStreamParser } from './types'

// Anthropic requires `max_tokens` on every /v1/messages request; current
// Claude 4.x models accept this value.
const DEFAULT_ANTHROPIC_MAX_TOKENS = 32000

// A chat request body, and the prefix hash (thinking.ts) of its system
// prompt, tools, and messages: a signed replay of the reply keeps it. The
// hasher that makes it also checks the replays of later requests, so the two
// always agree.
export interface ChatBody {
  body: Record<string, unknown>
  prefixHash: string
}

// Everything that differs between the wire formats a provider can speak.
export interface ApiFormat {
  chatUrl(baseUrl: string): string
  modelsUrl(baseUrl: string): string
  // Sent on every request, with or without a key.
  headers: Record<string, string>
  // Sent only when a key is stored.
  authHeaders(secret: Secret<string>): Record<string, string>
  // `model`: the id of the request's model, and whether it takes the cache
  // marks (`ModelInfo.cacheMarks`).
  chatBody(messages: ChatMessage[], model: Pick<ModelInfo, 'id' | 'cacheMarks'>, config: ProviderConfig, context: ChatRequestContext): ChatBody
  // Merged into the chat body when the Thinking toggle is on and the config
  // sets no `thinking.enabledBody`.
  thinkingBody: JsonObject
  // `thinking`: the provider supports thinking, so the parser splits the
  // reasoning from the answer text. Without it, reasoning fields are ignored
  // and the answer text is passed on as it comes.
  createStreamParser(thinking: boolean): SseStreamParser
  // The format has wire parts for audio and video clips, so a chat request
  // can carry the clips that `ProviderConfig.chatClips` lets it.
  sendsClips: boolean
}

// A message as the provider gets it.
type WireMessage = Record<string, unknown>

// The wire message of an agent message: its text and its tool calls (an
// empty list when it has none).
type AgentMessage = (content: string, toolCalls: readonly ToolCall[]) => WireMessage

// The agent wire message with its round's thinking sent back, or undefined
// when the format has no shape for the replay's kind: the replay came from
// the other format (a custom provider's format was changed).
type ReplayMessage = (message: WireMessage, text: string, replay: ThinkingReplay) => WireMessage | undefined

// The wire messages of the results of one group of tool calls.
type ToolResultMessages = (results: readonly ToolResult[]) => WireMessage[]

// The wire block of one image or clip of a user message.
type AttachmentBlock = (part: Exclude<ChatPart, { type: 'text' }>) => Record<string, unknown>

// The entry of one Dez tool in the request's `tools` array.
type WireTool = (tool: ToolDefinition) => Record<string, unknown>

// The shapes of the things that both formats send but write differently.
interface WireShapes {
  agentMessage: AgentMessage
  replayMessage: ReplayMessage
  toolResults: ToolResultMessages
  attachmentBlock: AttachmentBlock
  tool: WireTool
}

// What both formats build the same way, before each one puts it in its own
// body: the wire messages, the wire tools (absent when the request offers
// none), and the prefix hash of the request.
interface WireChat {
  messages: WireMessage[]
  tools?: Record<string, unknown>[]
  prefixHash: string
}

// The parts and the blocks that each one becomes, the same at every build:
// the prefix hash of a signed replay covers the messages before it.
function wireContent(content: string | ChatPart[], attachmentBlock: AttachmentBlock): unknown {
  return typeof content === 'string'
    ? content
    : content.map((part) => part.type === 'text' ? { type: 'text', text: part.text } : attachmentBlock(part))
}

// Both formats send the same message list; only the shapes above and the
// extras differ. A message carries thinking only when the request asks for
// thinking (Provider.chatRequest).
//
// A signed replay (every kind except `field`) is sent only while the request
// before it hashes to its `prefixHash`, the hash of what the provider signed
// it with: the provider refuses it once anything before it changed. No other
// rule is needed. Anthropic's "drop no block in the middle" rule follows from
// this check, because a dropped block changes the prefix of every later
// block. And a plain agent message is the same bytes whether its replay was
// dropped as stale or it never had one (cancelled, Thinking off, another
// model), so a later replay that matches is still the one that the provider
// signed. A `field` replay is plain text that nothing checks, so an edit
// before it only costs cache hits. Each round of a reply that called tools
// is its own agent message with its own replay, so the replay of a later
// round covers the calls and results before it.
//
// The provider reads the tools and the system prompt before the messages, so
// the prefix starts with them, in fixed places (null when absent): a signed
// replay goes back only with the same system prompt and tools.
function wireChat(messages: ChatMessage[], context: ChatRequestContext, shapes: WireShapes): WireChat {
  const tools = context.tools?.length ? context.tools.map(shapes.tool) : undefined
  const prefix = new ThinkingPrefixHasher()
  prefix.add(context.system ?? null)
  prefix.add(tools ?? null)

  const wireMessages = messages.flatMap((message) => {
    const sent = message.role === 'user'
      ? [{ role: 'user', content: wireContent(message.content, shapes.attachmentBlock) }]
      : message.role === 'agent'
        ? [agentWireMessage(message, prefix, shapes)]
        : shapes.toolResults(message.results)
    for (const wireMessage of sent) prefix.add(wireMessage)
    return sent
  })

  return { messages: wireMessages, ...(tools && { tools }), prefixHash: prefix.digest() }
}

// `prefix` holds the messages before this one.
function agentWireMessage(message: Extract<ChatMessage, { role: 'agent' }>, prefix: ThinkingPrefixHasher, shapes: WireShapes): WireMessage {
  const plain = shapes.agentMessage(message.content, message.toolCalls ?? [])
  const { thinking } = message
  if (!thinking?.replay) return plain
  if (thinking.replay.kind !== 'field' && prefix.digest() !== thinking.replay.prefixHash) return plain
  return shapes.replayMessage(plain, thinking.text, thinking.replay) ?? plain
}

// Empty text with tool calls stays `""`: strict servers refuse a `null`
// content.
const openAiAgentMessage: AgentMessage = (content, toolCalls) => ({
  role: 'assistant',
  content,
  ...(toolCalls.length > 0 && {
    tool_calls: toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    })),
  }),
})

const openAiReplayMessage: ReplayMessage = (message, text, replay) => {
  switch (replay.kind) {
    case 'field':
      return { ...message, [replay.field]: text }
    case 'reasoningDetails':
      return { ...message, reasoning_details: replay.details }
    case 'copilot':
      return { ...message, reasoning_text: text, reasoning_opaque: replay.opaque }
    case 'anthropicBlocks':
      return undefined
  }
}

// One `tool` message per result. The format has no error flag: the result
// text says what failed.
const openAiToolResults: ToolResultMessages = (results) =>
  results.map((result) => ({ role: 'tool', tool_call_id: result.callId, content: result.content }))

// Anthropic takes tool call ids that match `^[a-zA-Z0-9_-]+$`. A call that an
// OpenAI-format provider made can hold other characters (Kimi:
// `functions.model_list:0`); each one becomes `_`, the same in the call and
// in its result.
function anthropicToolId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_')
}

// A message with no tool calls keeps the plain string of the time before
// tools (saved prefix hashes depend on it). With calls, the text goes only
// when it has visible text: Anthropic refuses a blank text block.
const anthropicAgentMessage: AgentMessage = (content, toolCalls) => toolCalls.length === 0
  ? { role: 'assistant', content }
  : {
      role: 'assistant',
      content: [
        ...(content.trim() === '' ? [] : [{ type: 'text', text: content }]),
        ...toolCalls.map((call) => ({ type: 'tool_use', id: anthropicToolId(call.id), name: call.name, input: call.arguments })),
      ],
    }

// The blocks go back unchanged and in stream order, before the answer text
// and the tool calls.
const anthropicReplayMessage: ReplayMessage = (message, _text, replay) => replay.kind === 'anthropicBlocks'
  ? { ...message, content: [...replay.blocks, ...contentBlocks(message)] }
  : undefined

// One user message with every result of the group, in call order.
const anthropicToolResults: ToolResultMessages = (results) => [{
  role: 'user',
  content: results.map((result) => ({
    type: 'tool_result',
    tool_use_id: anthropicToolId(result.callId),
    content: result.content,
    ...(result.isError && { is_error: true }),
  })),
}]

// An image as a base64 data URL in an `image_url` part (checked live on
// Venice). An audio clip goes as base64 in an `input_audio` part with the
// name of its format, and a video clip as a base64 data URL in a
// `video_url` part, as the chat completions docs of Venice and OpenRouter
// tell.
const openAiAttachmentBlock: AttachmentBlock = (part) => {
  switch (part.type) {
    case 'image':
      return { type: 'image_url', image_url: { url: `data:${part.mediaType};base64,${part.data}` } }
    case 'audio':
      return { type: 'input_audio', input_audio: { data: part.data, format: part.format } }
    case 'video':
      return { type: 'video_url', video_url: { url: `data:${part.mediaType};base64,${part.data}` } }
  }
}

// The format has no clip part (`sendsClips`), so no request to it holds
// one: `ProviderInfo.chatClips` is missing for its providers.
const anthropicAttachmentBlock: AttachmentBlock = (part) => {
  if (part.type !== 'image') throw new Error(`The Anthropic format sends no ${part.type} clip.`)
  return { type: 'image', source: { type: 'base64', media_type: part.mediaType, data: part.data } }
}

// Both entries take the same JSON schema (toolJsonSchema), with a fixed key
// order, so the tools array is the same bytes in every request.
const openAiTool: WireTool = (tool) => ({
  type: 'function',
  function: { name: tool.name, description: tool.description, parameters: toolJsonSchema(tool) },
})

const anthropicTool: WireTool = (tool) => ({
  name: tool.name,
  description: tool.description,
  input_schema: toolJsonSchema(tool),
})

const openAiShapes: WireShapes = {
  agentMessage: openAiAgentMessage,
  replayMessage: openAiReplayMessage,
  toolResults: openAiToolResults,
  attachmentBlock: openAiAttachmentBlock,
  tool: openAiTool,
}
const anthropicShapes: WireShapes = {
  agentMessage: anthropicAgentMessage,
  replayMessage: anthropicReplayMessage,
  toolResults: anthropicToolResults,
  attachmentBlock: anthropicAttachmentBlock,
  tool: anthropicTool,
}

// Anthropic caches a prompt prefix only up to a block marked with
// `cache_control` (a cache breakpoint). A mark on the last user message
// stores the whole conversation for the next request. A mark on the user
// message before it is where the previous request stored it, so this
// request reads that entry even when it adds more than the 20 blocks that a
// cache read looks back (each image is one block). The provider reads the
// tools and the system prompt before the messages, so the marks cover them
// too. The marks are added after the prefix hash: a user message loses its
// mark two turns later, and that must not drop a signed replay. Anthropic
// does not compare the marks when it matches a prefix, and a string content
// is the same prompt as one text block. The results of a tool round count as
// a user message: Anthropic's are one, and the OpenAI format's are one `tool`
// message per result, of which the last one gets the mark. `mark` gives the
// message with its mark, or null when the message has nothing to take one;
// such a message gets no mark.
// https://platform.claude.com/docs/en/build-with-claude/prompt-caching
function withCacheBreakpoints(messages: WireMessage[], mark: (message: WireMessage) => WireMessage | null): WireMessage[] {
  const marked = new Map<number, WireMessage>()
  for (let index = messages.length - 1; index >= 0 && marked.size < 2; index--) {
    const { role } = messages[index]
    const turnEnd = role === 'user' || (role === 'tool' && messages[index + 1]?.role !== 'tool')
    const markedMessage = turnEnd ? mark(messages[index]) : null
    if (markedMessage) marked.set(index, markedMessage)
  }
  return messages.map((message, index) => marked.get(index) ?? message)
}

const CACHE_MARK = { type: 'ephemeral' }

// The message with the mark on the block that `pick` gives (a string content
// becomes one text block), or null when `pick` gives -1.
function withMarkedBlock(message: WireMessage, pick: (blocks: WireMessage[]) => number): WireMessage | null {
  const blocks = contentBlocks(message)
  const marked = pick(blocks)
  if (marked < 0) return null
  return { ...message, content: withMarkAt(blocks, marked) }
}

// `items` with the cache mark on the item at `index`; with no mark for an
// index out of the list.
function withMarkAt(items: readonly WireMessage[], index: number): WireMessage[] {
  return items.map((item, at) => at === index ? { ...item, cache_control: CACHE_MARK } : item)
}

function contentBlocks(message: WireMessage): WireMessage[] {
  return typeof message.content === 'string'
    ? [{ type: 'text', text: message.content }]
    : message.content as WireMessage[]
}

// The OpenAI format marks a model only when the config's rule picks it
// (`ProviderConfig.modelCacheMarks`): a model that the model cache does not
// have has no `cacheMarks`, so it gets no marks.
function takesCacheMarks(config: ProviderConfig, model: Pick<ModelInfo, 'cacheMarks'>): boolean {
  return config.modelCacheMarks === undefined || model.cacheMarks === true
}

// Anthropic roles alternate, and the results of a tool round must start the
// user message after the calls, so a user message right after a results
// message joins it, after the results. The prefix hash covers the messages
// before the join: every request builds them the same way.
function withResultsJoined(messages: WireMessage[]): WireMessage[] {
  const joined: WireMessage[] = []
  for (const message of messages) {
    const previous = joined[joined.length - 1]
    if (message.role === 'user' && previous?.role === 'user' && contentBlocks(previous)[0]?.type === 'tool_result') {
      joined[joined.length - 1] = { role: 'user', content: [...contentBlocks(previous), ...contentBlocks(message)] }
    } else {
      joined.push(message)
    }
  }
  return joined
}

// OpenAI SDK style: the base URL already includes the version, e.g.
// http://localhost:11434/v1.
const openAiFormat: ApiFormat = {
  chatUrl: (baseUrl) => `${trimTrailingSlashes(baseUrl)}/chat/completions`,
  modelsUrl: (baseUrl) => `${trimTrailingSlashes(baseUrl)}/models`,
  headers: {},
  authHeaders: (secret) => ({ Authorization: `Bearer ${secret.reveal()}` }),
  // The system prompt is the first message. Tools go in `tools`, as
  // functions.
  chatBody: (messages, model, config, context) => {
    const chat = wireChat(messages, context, openAiShapes)
    const marks = takesCacheMarks(config, model)
    // Venice drops a mark on an `image_url` part (checked live), so the
    // mark goes on the last text part. A tool message takes its mark where
    // the config says (ProviderConfig.toolMessageCacheMark).
    const conversation = marks && config.cacheBreakpoints
      ? withCacheBreakpoints(chat.messages, (message) => message.role === 'tool' && config.toolMessageCacheMark === 'message'
        ? { ...message, cache_control: CACHE_MARK }
        : withMarkedBlock(message, (blocks) => blocks.findLastIndex((block) => block.type === 'text')))
      : chat.messages
    // A marked system prompt is the content of the system message, as one
    // text part.
    const { system, tools } = marks && config.prefixCacheMark
      ? withPrefixCacheMark(context.system, chat.tools)
      : { system: context.system, tools: chat.tools }
    const body: Record<string, unknown> = {
      model: model.id,
      messages: system === undefined ? conversation : [{ role: 'system', content: system }, ...conversation],
      stream: true,
    }
    if (tools) body.tools = tools
    if (config.promptCacheKey && context.conversationId) body.prompt_cache_key = context.conversationId
    return { body, prefixHash: chat.prefixHash }
  },
  // A generic field such as `reasoning_effort` gives a 400 on Ollama, Groq
  // and GitHub Copilot models that do not think, and most OpenAI-compatible
  // models that do think, think without one.
  thinkingBody: {},
  createStreamParser: (thinking) => new OpenAiStreamParser(thinking),
  sendsClips: true,
}

// Anthropic SDK style base URLs have no version (https://api.anthropic.com),
// but users often paste one that ends in `/v1`; strip it so the versioned
// paths below are not doubled.
function anthropicApiRoot(baseUrl: string): string {
  return trimTrailingSlashes(baseUrl).replace(/\/v1$/, '')
}

// The system prompt and the tools of a request with a mark at the end of
// their fixed start (`ProviderConfig.prefixCacheMark`): the system prompt
// becomes one text block with the mark, or, with no system text, the last
// tool gets it. An empty text block cannot hold a mark, so an empty system
// prompt stays a string. As the marks of the messages, the mark comes after
// the prefix hash, and it is in the same place in every request, so the
// start stays the same bytes.
// https://platform.claude.com/docs/en/build-with-claude/prompt-caching
function withPrefixCacheMark(system: string | undefined, tools: Record<string, unknown>[] | undefined): { system: string | WireMessage[] | undefined, tools: Record<string, unknown>[] | undefined } {
  if (system) return { system: [{ type: 'text', text: system, cache_control: CACHE_MARK }], tools }
  return { system, tools: tools && withMarkAt(tools, tools.length - 1) }
}

const anthropicFormat: ApiFormat = {
  chatUrl: (baseUrl) => `${anthropicApiRoot(baseUrl)}/v1/messages`,
  // The model list is paged, 20 models by default; 1000 is Anthropic's
  // largest page, so one request gets every model.
  modelsUrl: (baseUrl) => `${anthropicApiRoot(baseUrl)}/v1/models?limit=1000`,
  // Required by the Anthropic API on every request, the model list included.
  headers: { 'anthropic-version': '2023-06-01' },
  authHeaders: (secret) => ({ 'x-api-key': secret.reveal() }),
  // The system prompt is the top-level `system` field; Anthropic has no
  // system role.
  chatBody: (messages, model, config, context) => {
    const chat = wireChat(messages, context, anthropicShapes)
    const { system, tools } = config.prefixCacheMark
      ? withPrefixCacheMark(context.system, chat.tools)
      : { system: context.system, tools: chat.tools }
    const body: Record<string, unknown> = {
      model: model.id,
      ...(system !== undefined && { system }),
      messages: withCacheBreakpoints(withResultsJoined(chat.messages), (message) => withMarkedBlock(message, (blocks) => blocks.length - 1)),
      stream: true,
    }
    if (tools) body.tools = tools
    body.max_tokens = config.maxOutputTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS
    return { body, prefixHash: chat.prefixHash }
  },
  // Claude 4.7+ and 5.x send no thinking text without `display`, and
  // `adaptive` lets each model decide how much to think. Claude 4.5 models
  // refuse `adaptive`; a config can set its own `enabledBody` for them.
  thinkingBody: { thinking: { type: 'adaptive', display: 'summarized' } },
  createStreamParser: (thinking) => new AnthropicStreamParser(thinking),
  sendsClips: false,
}

export const API_FORMATS: Record<ApiFormatId, ApiFormat> = {
  openai: openAiFormat,
  anthropic: anthropicFormat,
}
