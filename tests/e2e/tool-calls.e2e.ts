import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { toolBlockText } from '../../src/model/chat/toolBlocks'
import type { LiveTimes } from '../../src/model/streams/types'
import { jobsWaitResults } from '../../src/model/tools/jobs'
import { unknownToolText } from '../../src/model/tools/registry'
import { longDuration, longLiveDuration, shortDuration } from '../../src/utils/durationText'
import { anthropicChatBody, anthropicMarkedUser, openAiChatBody } from './harness/chatBody'
import { consoleErrors, pointerClick, pointerClickAt, resetConsoleErrors, screenshotOnFailure, typeKeys, waitForValue } from './harness/dom'
import { appFilePath, conversationFilePath, filesIn, makeConversation, seedConversation, workDir, writeTestFile } from './harness/fixtures'
import { decodedImage, generatedImagesDir, pasteImageReference, pngDataUrl, referencePath, shownImages, STRIPE_COLORS, STRIPES_PNG, STRIPES_SVG, WEBKIT_SVG_SIZES } from './harness/images'
import { WAV_SAMPLE_RATE, monoWav, shownPlayers } from './harness/media'
import { startedJob } from './harness/jobs'
import { evalCall, withoutRunTime } from './harness/jsEval'
import { startMockProviderApp, type MockProviderApp } from './harness/mockProviderApp'
import { mockChatPath, mockModelKey, openAiToolCall, replyText, sendAnthropicReply, sendChatReply, sendToolCalls, startEventStream, toolResult, toolResultTime, writeAnthropicEvent, writeChatFrame, type MockProvider } from './harness/mockServer'
import type { E2EBrowser } from './harness/session'
import { activeConversationId, activeTabId, activeTabStreaming, busyDotsShown, docPos, editorCaret, editorDoc, editorSelection, endedReply, focusEditor, focusedArea, misplacedLines, newTab, openSeededConversation, pickModel, sbpCall, setCaret, submit, threadSections, waitForThread, type ThreadSection } from './harness/thread'
import { modelListBlock, panelField, panelFieldWordPoint, parameterFieldName, parameterRowPlaces, pressToolChip, sendCopyToPanelField, toolChipTimes, toolChips, toolPanel, type ToolChipTimeView, type ToolChipView, type ToolPanelView } from './harness/toolChips'

// Tool calls, driven through the real app against a mock server in this
// process: a model of each API format calls the `model_list` tool, the app
// runs it, writes the call as a block into the reply, shows the block as a
// chip whose panel shows the parameters and the result, and sends the call
// and its result back in the next request. The busy dots under the editor
// show for the whole reply: while its text streams and while the next round
// waits. Every request holds Dez's system prompt and tools, and a later
// request starts with the same bytes as the one before it (the prompt
// cache). A relaunch reads the saved call back from the conversation file.
// A Stop while the round after a call waits keeps the call, and the next
// request sends it with its result. A
// `model_info` call gives the facts of the mock model as Dez knows them,
// and a call with no arguments gives those of the reply's model, also after
// the user chose another model for the tab. A block of a call that the
// round limit of an older Dez stopped shows as a "not run" chip, and goes
// back with its result.
// The `image` tool's `crop` and `scale` calls make new images from a pasted
// one: the images go into the reply after the calls, and the requests name
// them by their ids, with no path. A pasted SVG goes as the same PNG copy
// in each request of a reply, and its crop is a PNG. An `audio` call cuts a
// part of a saved clip into a new saved WAV clip, in the same way; a call
// with no part gives the length of the clip, and a part after its end gives
// an error that tells that length. A block
// of a tool that Dez does not have shows as an old/unrecognized tool chip,
// and goes back with its result. A long result scrolls in its field under
// the wheel. The user selects and copies a parameter value in the panel,
// but cannot change it, and each value shows whole, on the line of its
// name. Backspace and Delete next to a chip never join its block to
// other text. Chips that follow each other are close together, with or
// without a blank line between them in the text, and a chip is as far from
// text on the next line as from text after a blank line; a blank line
// between two chips has a height only while the caret is on it. The chip of
// a call that runs a second or more counts its time, and in a group only
// the call that runs looks busy; the final chip, and each later request,
// also after a relaunch, tell the time that the block keeps.
//
// One app session serves the whole file. The relaunch test reopens the tab
// of the OpenAI test, so it runs right after it. The time test relaunches
// the app, so it runs last.

const TOOLER: MockProvider = { id: 'tooler', name: 'Tool Mock', modelId: 'tool-model', modelName: 'Tool Model' }
const CLAUDE: MockProvider = { id: 'claude', name: 'Claude Mock', modelId: 'claude-model', modelName: 'Claude Model', apiFormat: 'anthropic' }

const [RED, GREEN, BLUE] = STRIPE_COLORS

// Two seconds of silence, 16-bit mono at 8 kHz: the clip of the `audio`
// test. Silence, so a run makes no sound.
const SONG_WAV = monoWav(Buffer.alloc(2 * WAV_SAMPLE_RATE * 2), 2)

// The `model_list` results for the filters of the tests. The mock providers
// are the only configured ones: built-ins have no key in the test HOME. Their
// models do not say what they make, how Dez asks them, or when they came
// out, so they are chat models of unknown type and date: Dez sends them
// text and images.
const LIST_COLUMNS = '(full id | name | provider | type | inputs | released | price). Letters: t text, i image, a audio, v video; ? unknown, - none.'
const TOOLER_LIST = `1 model matches "tool" ${LIST_COLUMNS}\n${mockModelKey(TOOLER)} | ${TOOLER.modelName} | ${TOOLER.name} | ? | t,i | ? | ?`
const CLAUDE_LIST = `1 model matches "claude" ${LIST_COLUMNS}\n${mockModelKey(CLAUDE)} | ${CLAUDE.modelName} | ${CLAUDE.name} | ? | t,i | ? | ?`

const EPHEMERAL = { type: 'ephemeral' }

/** A `model_list` call in an OpenAI-format assistant message. */
function openAiModelListCall (id: string, filter: string): Record<string, unknown> {
  return { id, type: 'function', function: { name: 'model_list', arguments: JSON.stringify({ filter }) } }
}

// Each message of an OpenAI-format request body as JSON text, in the key
// order of the body as sent, and the tools. JSON.parse keeps the key order,
// so equal texts mean equal bytes.
function sentParts (body: string): { messages: string[], tools: string } {
  const parsed = JSON.parse(body) as { messages: unknown[], tools?: unknown }
  return { messages: parsed.messages.map((message) => JSON.stringify(message)), tools: JSON.stringify(parsed.tools) }
}

// The provider's prompt cache reads a later request only up to its first
// byte that differs from the earlier one, so the later request must start
// with every message of the earlier one, the system message first, and send
// the same tools.
function expectSentPrefix (earlierBody: string, laterBody: string): void {
  const earlier = sentParts(earlierBody)
  const later = sentParts(laterBody)
  expect(later.tools).toBe(earlier.tools)
  expect(later.messages.slice(0, earlier.messages.length)).toEqual(earlier.messages)
}

/** One line of the editor, in viewport px. */
interface LineBox {
  /** The text of the line; for the line of a chip, the chip's summary. */
  text: string
  /** The box of the line; for the line of a chip, of the chip that the
   *  user sees. */
  top: number
  bottom: number
}

/** The parts of an OpenAI-format request message that a spec reads. */
interface SentMessage {
  role: string
  content?: unknown
  tool_call_id?: string
  tool_calls?: Array<{ id: string, function: { name: string } }>
}

/** A `model_list` chip that succeeded, with its panel closed. */
function closedChip (summary: string): ToolChipView {
  return {
    state: 'success',
    label: `Tool call model_list, ${summary}`,
    unrecognized: null,
    name: 'model_list',
    summary,
    stateWord: null,
    spinner: false,
    expanded: 'false',
    title: 'Show tool call',
    open: false,
  }
}

describe('tool calls', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  // The tab of the OpenAI test, for the relaunch test.
  let openAiTab: { conversationId: string, sections: ThreadSection[], lastBody: string } | null = null

  /** The lines of the editor, top to bottom. */
  async function lineBoxes (): Promise<LineBox[]> {
    return browser.execute(() => Array.from(document.querySelectorAll<HTMLElement>('.cm-content > .cm-line'), (line) => {
      const chip = line.querySelector('.dez-tool-call__chip')
      const { top, bottom } = (chip ?? line).getBoundingClientRect()
      return { text: chip?.querySelector('.dez-tool-call__summary')?.textContent ?? line.textContent ?? '', top, bottom }
    }))
  }

  // Opens a conversation in which a model made the saved audio clip `a`
  // (SONG_WAV), and chooses the mock model. Gives the folder of the
  // generated audio, the file of the clip, and its tag.
  async function openSongConversation (id: string): Promise<{ audioDir: string, songPath: string, songTag: string }> {
    const audioDir = appFilePath(setup.app.home, 'assets', 'generated', 'audio')
    const songPath = await writeTestFile(path.join(audioDir, 'song.wav'), SONG_WAV)
    const songTag = `<dez:audio id="a" type="audio/wav" src="${songPath}"/>`
    await openSeededConversation(browser, setup.app.home, id, [{ role: 'user', text: 'Make a song.' }, { role: 'agent', text: songTag }, { role: 'user', text: '' }])
    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    return { audioDir, songPath, songTag }
  }

  beforeAll(async () => {
    setup = await startMockProviderApp(TOOLER, {}, { moreProviders: [{ provider: CLAUDE }] })
    browser = setup.browser
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    await setup.mock.dropOpenReplies(browser)
    if (ctx.task.result?.state === 'fail') return
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await setup?.stop()
  })

  it('runs a model_list call of an OpenAI-format model, shows it as a chip with a panel, and sends the call and its result back', async () => {
    const question = 'Which tool models are there?'
    await submit(browser, question)
    const first = await setup.mock.waitForRequest(browser)
    expect(first.path).toBe(mockChatPath(TOOLER))
    expect(JSON.parse(first.body)).toEqual(openAiChatBody(TOOLER, [{ role: 'user', content: question }]))

    // Text, then the call in pieces: its id and name, then its arguments in
    // two parts. The busy dots show while the text streams, as the reply
    // runs.
    startEventStream(first.reply)
    writeChatFrame(first.reply, { content: 'Let me look.' })
    await waitForValue(browser, 'text of the reply', async () => (await threadSections(browser))[1]?.text, 'Let me look.')
    await waitForValue(browser, 'busy dots while the text streams', () => busyDotsShown(browser), true)
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'model_list', arguments: '' } }] })
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, function: { arguments: '{"filter":' } }] })
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, function: { arguments: '"tool"}' } }] }, 'tool_calls')
    first.reply.end('data: [DONE]\n\n')

    // The app runs the call, puts its block after the text, and sends the
    // next round of the same reply.
    const second = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(second.body)).toEqual(openAiChatBody(TOOLER, [
      { role: 'user', content: question },
      { role: 'assistant', content: 'Let me look.', tool_calls: [openAiModelListCall('call_1', 'tool')] },
      { role: 'tool', tool_call_id: 'call_1', content: TOOLER_LIST },
    ]))
    expectSentPrefix(first.body, second.body)
    const block = modelListBlock('call_1', 'tool', TOOLER_LIST)
    await waitForValue(browser, 'reply while the next round waits', () => threadSections(browser), [
      { role: 'user', text: question },
      { role: 'agent', text: `Let me look.\n${block}\n` },
    ])
    await waitForValue(browser, 'chip while the next round waits', () => toolChips(browser), [closedChip('"tool"')])
    expect(await activeTabStreaming(browser)).toBe(true)
    await waitForValue(browser, 'busy dots while the next round waits', () => busyDotsShown(browser), true)

    await sendChatReply(second.reply, TOOLER.modelName)
    const sections = [
      { role: 'user', text: question },
      { role: 'agent', text: `Let me look.\n${block}\n${replyText(TOOLER.modelName)}` },
      { role: 'user', text: '' },
    ]
    await waitForThread(browser, sections)
    await waitForValue(browser, 'busy dots after the reply', () => busyDotsShown(browser), false)
    await waitForValue(browser, 'chip after the reply', () => toolChips(browser), [closedChip('"tool"')])

    // A press on the chip opens its panel, and keeps the caret and the focus
    // in the editor.
    const openChip = { ...closedChip('"tool"'), expanded: 'true', title: 'Hide tool call', open: true }
    const caret = await editorCaret(browser)
    await pointerClick(browser, '.cm-content .dez-tool-call__chip')
    await waitForValue(browser, 'open chip', () => toolChips(browser), [openChip])
    expect(await toolPanel(browser, 0)).toEqual({ parameters: [['filter', 'tool']], result: TOOLER_LIST, failed: false })
    expect(await editorCaret(browser)).toBe(caret)
    expect(await focusedArea(browser)).toBe('editor')
    await pointerClick(browser, '.cm-content .dez-tool-call__chip')
    await waitForValue(browser, 'chip closed by a press', () => toolChips(browser), [closedChip('"tool"')])
    expect(await toolPanel(browser, 0)).toBeNull()

    // Enter and Space toggle the focused chip, which keeps the focus; the
    // keys do not reach the doc.
    await browser.execute(() => document.querySelector<HTMLElement>('.cm-content .dez-tool-call__chip')?.focus())
    await browser.keys(Key.Enter)
    await waitForValue(browser, 'chip opened by Enter', () => toolChips(browser), [openChip])
    await browser.keys(Key.Space)
    await waitForValue(browser, 'chip closed by Space', () => toolChips(browser), [closedChip('"tool"')])
    expect(await browser.execute(() => document.activeElement?.matches('.dez-tool-call__chip') ?? false)).toBe(true)
    expect(await threadSections(browser)).toEqual(sections)

    const conversationId = await activeConversationId(browser)
    const file = conversationFilePath(setup.app.home, conversationId)
    await waitForValue(browser, 'saved call', async () => (await fs.promises.readFile(file, 'utf8').catch(() => '')).includes(sections[1].text), true)
    openAiTab = { conversationId, sections, lastBody: second.body }
  })

  it('shows the saved call again after a relaunch, and sends it back with the same bytes', async () => {
    if (!openAiTab) throw new Error('The OpenAI test saved no tool call')
    const { conversationId, sections, lastBody } = openAiTab
    browser = await setup.relaunch()
    // A new page: the record that beforeEach started is gone.
    await resetConsoleErrors(browser)

    await waitForValue(browser, 'restored active tab', () => activeConversationId(browser), conversationId)
    await waitForValue(browser, 'restored thread', () => threadSections(browser), sections)
    // The open state is view state, so the panel starts closed.
    await waitForValue(browser, 'restored chip', () => toolChips(browser), [closedChip('"tool"')])

    await submit(browser, 'And again?')
    const request = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(request.body)).toEqual(openAiChatBody(TOOLER, [
      { role: 'user', content: sections[0].text },
      { role: 'assistant', content: 'Let me look.', tool_calls: [openAiModelListCall('call_1', 'tool')] },
      { role: 'tool', tool_call_id: 'call_1', content: TOOLER_LIST },
      { role: 'assistant', content: replyText(TOOLER.modelName) },
      { role: 'user', content: 'And again?' },
    ]))
    expectSentPrefix(lastBody, request.body)
    await sendChatReply(request.reply, 'again')
    await waitForThread(browser, [
      ...sections.slice(0, 2),
      { role: 'user', text: 'And again?' },
      { role: 'agent', text: replyText('again') },
      { role: 'user', text: '' },
    ])
  })

  it('runs a model_list call of an Anthropic-format model, and sends the call and its result back as tool_use and tool_result blocks', async () => {
    await newTab(browser)
    await pickModel(browser, CLAUDE.name, CLAUDE.modelName)
    const question = 'Which Claude models are there?'
    await submit(browser, question)
    const first = await setup.mock.waitForRequest(browser)
    expect(first.path).toBe(mockChatPath(CLAUDE))
    expect(JSON.parse(first.body)).toEqual(anthropicChatBody(CLAUDE, [anthropicMarkedUser(question)]))

    // A text block, then a tool_use block whose input comes in two parts.
    startEventStream(first.reply)
    writeAnthropicEvent(first.reply, {
      type: 'message_start',
      message: { id: 'msg_tool', type: 'message', role: 'assistant', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } },
    })
    writeAnthropicEvent(first.reply, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    writeAnthropicEvent(first.reply, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checking.' } })
    writeAnthropicEvent(first.reply, { type: 'content_block_stop', index: 0 })
    writeAnthropicEvent(first.reply, { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_01', name: 'model_list', input: {} } })
    writeAnthropicEvent(first.reply, { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"filter":' } })
    writeAnthropicEvent(first.reply, { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"claude"}' } })
    writeAnthropicEvent(first.reply, { type: 'content_block_stop', index: 1 })
    writeAnthropicEvent(first.reply, { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } })
    writeAnthropicEvent(first.reply, { type: 'message_stop' })
    first.reply.end()

    // The results message is a user message, so it gets the cache mark of
    // the last user message.
    const second = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(second.body)).toEqual(anthropicChatBody(CLAUDE, [
      anthropicMarkedUser(question),
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 'toolu_01', name: 'model_list', input: { filter: 'claude' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: CLAUDE_LIST, cache_control: EPHEMERAL }] },
    ]))

    sendAnthropicReply(second.reply, CLAUDE.modelName)
    await waitForThread(browser, [
      { role: 'user', text: question },
      { role: 'agent', text: `Checking.\n${modelListBlock('toolu_01', 'claude', CLAUDE_LIST)}\n${replyText(CLAUDE.modelName)}` },
      { role: 'user', text: '' },
    ])
    await waitForValue(browser, 'chip', () => toolChips(browser), [closedChip('"claude"')])
  })

  it('keeps the call when Stop ends the reply while the next round waits, and sends it back with its result', async () => {
    await newTab(browser)
    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    const question = 'List the tool models.'
    await submit(browser, question)
    const first = await setup.mock.waitForRequest(browser)

    // A call with no text before it.
    startEventStream(first.reply)
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, id: 'call_stop', type: 'function', function: { name: 'model_list', arguments: '{"filter":"tool"}' } }] }, 'tool_calls')
    first.reply.end('data: [DONE]\n\n')

    const second = await setup.mock.waitForRequest(browser)
    await waitForValue(browser, 'chip while the next round waits', () => toolChips(browser), [closedChip('"tool"')])
    expect(await activeTabStreaming(browser)).toBe(true)

    await pointerClick(browser, '.submit-button')
    const block = modelListBlock('call_stop', 'tool', TOOLER_LIST)
    await waitForThread(browser, [
      { role: 'user', text: question },
      { role: 'agent', text: `${block}\n` },
      { role: 'user', text: '' },
    ])
    await waitForValue(browser, 'request closed by the app', async () => second.closed, true)
    expect(await toolChips(browser)).toEqual([closedChip('"tool"')])

    // The call ended before the stop, so it goes back with its result.
    await submit(browser, 'Go on.')
    const third = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(third.body)).toEqual(openAiChatBody(TOOLER, [
      { role: 'user', content: question },
      { role: 'assistant', content: '', tool_calls: [openAiModelListCall('call_stop', 'tool')] },
      { role: 'tool', tool_call_id: 'call_stop', content: TOOLER_LIST },
      { role: 'user', content: 'Go on.' },
    ]))
    expectSentPrefix(second.body, third.body)
    await sendChatReply(third.reply, 'go on')
    await waitForThread(browser, [
      { role: 'user', text: question },
      { role: 'agent', text: `${block}\n` },
      { role: 'user', text: 'Go on.' },
      { role: 'agent', text: replyText('go on') },
      { role: 'user', text: '' },
    ])
  })

  // A saved conversation of an older Dez, which ended a reply after 40
  // tool rounds: the calls of the round past that limit did not run.
  it('shows a call that the round limit of an older Dez stopped as "not run", and sends the call back with its result', async () => {
    const oldResult = 'Not run: the reply reached the limit of 40 tool rounds.'
    const ran = modelListBlock('call_ran', 'tool', TOOLER_LIST)
    const stopped = `<dez:tool id="call_past_limit" name="model_list" status="error" filter="tool">\n${oldResult}\n</dez:tool>`
    const question = 'List the tool models with no end.'
    const reply = `${ran}\n\n${stopped}`
    await openSeededConversation(browser, setup.app.home, 'old-round-limit', [{ role: 'user', text: question }, { role: 'agent', text: reply }, { role: 'user', text: '' }])

    // Nothing failed, so the chip and its result are not marked as an error.
    const notRunChip = { ...closedChip('"tool"'), state: 'notRun', label: 'Tool call model_list, "tool", not run', stateWord: 'not run' }
    await waitForValue(browser, 'chips of the old reply', () => toolChips(browser), [closedChip('"tool"'), notRunChip])
    await pressToolChip(browser, 1)
    await waitForValue(browser, 'panel of the call that did not run', () => toolPanel(browser, 1), {
      parameters: [['filter', 'tool']],
      result: oldResult,
      failed: false,
    })

    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    await submit(browser, 'Go on.')
    const request = await setup.mock.waitForRequest(browser)
    expect([toolResult(request, 'call_ran'), toolResult(request, 'call_past_limit')]).toStrictEqual([TOOLER_LIST, oldResult])
    await sendChatReply(request.reply, TOOLER.modelName)
    await waitForThread(browser, [
      { role: 'user', text: question },
      { role: 'agent', text: reply },
      { role: 'user', text: 'Go on.' },
      { role: 'agent', text: replyText(TOOLER.modelName) },
      { role: 'user', text: '' },
    ])
  })

  it('runs a model_info call: the result holds the facts of the model as Dez knows them, and the panel shows it', async () => {
    await newTab(browser)
    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    const question = 'Tell me about the tool model.'
    await submit(browser, question)
    const first = await setup.mock.waitForRequest(browser)
    const model = mockModelKey(TOOLER)
    const call = { id: 'call_info', type: 'function', function: { name: 'model_info', arguments: JSON.stringify({ model }) } }
    startEventStream(first.reply)
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, ...call }] }, 'tool_calls')
    first.reply.end('data: [DONE]\n\n')

    const second = await setup.mock.waitForRequest(browser)
    const sent = JSON.parse(second.body) as { messages: Array<{ content: unknown }> }
    const result = sent.messages.at(-1)?.content
    if (typeof result !== 'string') throw new Error('The second request has no tool result text')
    expect(JSON.parse(second.body)).toEqual(openAiChatBody(TOOLER, [
      { role: 'user', content: question },
      { role: 'assistant', content: '', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'call_info', content: result },
    ]))
    // The mock model's config tells only its id and name, so every fact is
    // the value that Dez acts on when it does not know; the Tools toggle is
    // the user's value. The mock provider's config has no `thinking`, so
    // Dez asks for no thinking: the model does not think, and the fact is
    // known. The window and the image limit of a request are the ones of
    // a model of no known family. It has no price list either. The usage
    // texts are not wording that a test pins.
    expect(JSON.parse(result)).toStrictEqual({
      id: model,
      name: TOOLER.modelName,
      provider: { id: TOOLER.id, name: TOOLER.name },
      dez: {
        request: 'chat',
        outputs: ['text'],
        inputs: ['text', 'image'],
        imageInput: true,
        toolCalling: true,
        thinking: false,
        contextWindow: 200_000,
        images: { maxImagesPerRequest: 20 },
        unknown: ['request', 'outputs', 'released', 'imageInput', 'toolCalling', 'contextWindow'],
        toggles: [{ key: 'tools', label: 'Tools', on: true }],
        cost: { error: `${TOOLER.name} gives no price for this model.` },
      },
      usage: expect.any(Array),
      providerEntry: { id: TOOLER.modelId, name: TOOLER.modelName },
    })

    await sendChatReply(second.reply, TOOLER.modelName)
    await waitForThread(browser, [
      { role: 'user', text: question },
      { role: 'agent', text: `<dez:tool id="call_info" name="model_info" model="${model}">\n${result}\n</dez:tool>\n${replyText(TOOLER.modelName)}` },
      { role: 'user', text: '' },
    ])
    await pointerClick(browser, '.cm-content .dez-tool-call__chip')
    await waitForValue(browser, 'model_info panel', () => toolPanel(browser, 0), { parameters: [['model', model]], result, failed: false })
  })

  it('runs a model_info call with no arguments: the result is about the model of the reply, also after the user chose another model for the tab', async () => {
    await newTab(browser)
    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    const question = 'Tell me about yourself.'
    await submit(browser, question)
    const first = await setup.mock.waitForRequest(browser)
    // The tab's model changes while the reply runs; the reply keeps its own.
    await pickModel(browser, CLAUDE.name, CLAUDE.modelName)
    const call = { id: 'call_own', type: 'function', function: { name: 'model_info', arguments: '{}' } }
    startEventStream(first.reply)
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, ...call }] }, 'tool_calls')
    first.reply.end('data: [DONE]\n\n')

    const second = await setup.mock.waitForRequest(browser)
    expect(second.path).toBe(mockChatPath(TOOLER))
    const sent = JSON.parse(second.body) as { messages: Array<{ content: unknown }> }
    const result = sent.messages.at(-1)?.content
    if (typeof result !== 'string') throw new Error('The second request has no tool result text')
    expect(JSON.parse(second.body)).toEqual(openAiChatBody(TOOLER, [
      { role: 'user', content: question },
      { role: 'assistant', content: '', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'call_own', content: result },
    ]))
    expect(JSON.parse(result)).toMatchObject({
      id: mockModelKey(TOOLER),
      name: TOOLER.modelName,
      provider: { id: TOOLER.id, name: TOOLER.name },
      providerEntry: { id: TOOLER.modelId, name: TOOLER.modelName },
    })

    await sendChatReply(second.reply, TOOLER.modelName)
    await waitForThread(browser, [
      { role: 'user', text: question },
      { role: 'agent', text: `<dez:tool id="call_own" name="model_info">\n${result}\n</dez:tool>\n${replyText(TOOLER.modelName)}` },
      { role: 'user', text: '' },
    ])
    await pointerClick(browser, '.cm-content .dez-tool-call__chip')
    await waitForValue(browser, 'model_info panel', () => toolPanel(browser, 0), { parameters: [], result, failed: false })
  })

  it('runs image crop and scale calls: the new images go into the reply after the calls, and the requests name them by their ids', async () => {
    await newTab(browser)
    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    await focusEditor(browser)
    await typeKeys(browser, 'Crop ')
    await pasteImageReference(browser, STRIPES_PNG, 'a')
    const message = (await threadSections(browser))[0].text
    await submit(browser, '')
    const first = await setup.mock.waitForRequest(browser)
    const withImage = { role: 'user', content: [{ type: 'text', text: 'Crop ![id=a](image)' }, { type: 'image_url', image_url: { url: pngDataUrl(STRIPES_PNG) } }] }
    expect(JSON.parse(first.body)).toEqual(openAiChatBody(TOOLER, [withImage]))

    // The green stripe (columns 30 to 59), then that new image at twice its
    // size: the second call of the group names the image of the first.
    const cropParameters = JSON.stringify({ image: 'a', x: 30, y: 0, width: 30, height: 20 })
    const scaleParameters = JSON.stringify({ image: 'b', width: 60 })
    const cropCall = { id: 'call_crop', type: 'function', function: { name: 'image', arguments: JSON.stringify({ command: 'crop', parameters: cropParameters }) } }
    const scaleCall = { id: 'call_scale', type: 'function', function: { name: 'image', arguments: JSON.stringify({ command: 'scale', parameters: scaleParameters }) } }
    startEventStream(first.reply)
    writeChatFrame(first.reply, { content: 'Cropping.' })
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, ...cropCall }, { index: 1, ...scaleCall }] }, 'tool_calls')
    first.reply.end('data: [DONE]\n\n')

    // The results name the new images by their ids and give their sizes.
    // The references of the images come after the request of this round,
    // so the request ends with the results.
    const cropResult = 'Made the image @b from @a. The image @b is 30x20 pixels.'
    const scaleResult = 'Made the image @c from @b. The image @c is 60x40 pixels.'
    const round = [
      { role: 'assistant', content: 'Cropping.', tool_calls: [cropCall, scaleCall] },
      { role: 'tool', tool_call_id: 'call_crop', content: cropResult },
      { role: 'tool', tool_call_id: 'call_scale', content: scaleResult },
    ]
    const second = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(second.body)).toEqual(openAiChatBody(TOOLER, [withImage, ...round]))
    expectSentPrefix(first.body, second.body)
    await sendChatReply(second.reply, TOOLER.modelName)

    // The new images are files of the generated images, written into the
    // reply after the calls with the name of the tool that made them. The
    // text of the next round starts a new paragraph after them.
    await waitForValue(browser, 'sections after the reply', async () => (await threadSections(browser)).length, 3)
    const reply = (await threadSections(browser))[1].text
    const [croppedPath = '', scaledPath = ''] = [...reply.matchAll(/!\[id=[bc]\|tool=image\]\(([^)]+)\)/g)].map((match) => match[1])
    const blockOf = (id: string, command: string, parameters: string, result: string) =>
      `<dez:tool id="${id}" name="image" command="${command}" parameters="${parameters.replaceAll('"', '&quot;')}">\n${result}\n</dez:tool>`
    const blocks = `${blockOf('call_crop', 'crop', cropParameters, cropResult)}\n${blockOf('call_scale', 'scale', scaleParameters, scaleResult)}`
    const generatedDir = generatedImagesDir(setup.app.home)
    expect([path.dirname(croppedPath), path.dirname(scaledPath)]).toStrictEqual([generatedDir, generatedDir])
    const sections = [
      { role: 'user', text: message },
      {
        role: 'agent',
        text: `Cropping.\n${blocks}\n\n![id=b|tool=image](${croppedPath})\n\n![id=c|tool=image](${scaledPath})\n\n${replyText(TOOLER.modelName)}`,
      },
    ]
    await waitForThread(browser, [...sections, { role: 'user', text: '' }])
    const pastedPath = referencePath(message)
    await waitForValue(browser, 'shown images', () => shownImages(browser), [
      { alt: path.basename(pastedPath), width: 90, height: 20 },
      { alt: path.basename(croppedPath), width: 30, height: 20 },
      { alt: path.basename(scaledPath), width: 60, height: 40 },
    ])
    const green = [[...GREEN, 255], [...GREEN, 255], [...GREEN, 255]]
    expect(await decodedImage(browser, pngDataUrl(await fs.promises.readFile(croppedPath)), [5, 15, 25])).toEqual({ width: 30, height: 20, pixels: green })
    const scaled = await fs.promises.readFile(scaledPath)
    expect(await decodedImage(browser, pngDataUrl(scaled), [10, 30, 50])).toEqual({ width: 60, height: 40, pixels: green })
    expect(await fs.promises.readFile(pastedPath)).toEqual(STRIPES_PNG)

    // A later request names the new images only in the results of their
    // calls: the message after the results holds no reference of them. The
    // first message keeps its image, and a mention of an id sends its
    // image.
    await submit(browser, 'Is @c green?')
    const third = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(third.body)).toEqual(openAiChatBody(TOOLER, [
      withImage,
      ...round,
      { role: 'assistant', content: replyText(TOOLER.modelName) },
      { role: 'user', content: [{ type: 'text', text: 'Is @c' }, { type: 'image_url', image_url: { url: pngDataUrl(scaled) } }, { type: 'text', text: ' green?' }] },
    ]))
    expectSentPrefix(second.body, third.body)
    expect(third.body).not.toContain(setup.app.home)
    await sendChatReply(third.reply, 'green')
    await waitForThread(browser, [...sections, { role: 'user', text: 'Is @c green?' }, { role: 'agent', text: replyText('green') }, { role: 'user', text: '' }])
  })

  // No provider is known to take SVG images.
  it('sends a pasted SVG as the same PNG copy in each request of a reply, and its image crop call makes a PNG', async () => {
    await newTab(browser)
    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    await focusEditor(browser)
    await typeKeys(browser, 'Crop ')
    await pasteImageReference(browser, STRIPES_SVG, 'a', 'image/svg+xml')
    const message = (await threadSections(browser))[0].text
    const pastedPath = referencePath(message)
    expect(path.extname(pastedPath)).toBe('.svg')
    expect(await fs.promises.readFile(pastedPath)).toEqual(STRIPES_SVG)
    await waitForValue(browser, 'loaded SVG', async () => ((await shownImages(browser))[0]?.width ?? 0) > 0, true)
    const [shown] = await shownImages(browser)
    expect(shown.alt).toBe(path.basename(pastedPath))
    const svgSize = { width: shown.width, height: shown.height }
    expect(WEBKIT_SVG_SIZES).toContainEqual(svgSize)
    const stripe = svgSize.width / 3

    await submit(browser, '')
    const first = await setup.mock.waitForRequest(browser)
    const sent = JSON.parse(first.body) as { messages: Array<{ content: Array<{ type: string, image_url?: { url: string } }> }> }
    const copy = sent.messages.at(-1)?.content[1]?.image_url?.url ?? ''
    expect(copy.startsWith('data:image/png;base64,')).toBe(true)
    expect(await decodedImage(browser, copy, [stripe / 2, stripe * 1.5, stripe * 2.5])).toEqual({
      ...svgSize,
      pixels: [[...RED, 255], [...GREEN, 255], [...BLUE, 255]],
    })

    // The green stripe.
    const made = { width: stripe, height: svgSize.height }
    const call = {
      id: 'call_crop_svg',
      type: 'function',
      function: { name: 'image', arguments: JSON.stringify({ command: 'crop', parameters: JSON.stringify({ image: 'a', x: stripe, y: 0, ...made }) }) },
    }
    startEventStream(first.reply)
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, ...call }] }, 'tool_calls')
    first.reply.end('data: [DONE]\n\n')

    // The next request starts with the bytes of the first one, so the copy
    // of the second drawing is the same file.
    const second = await setup.mock.waitForRequest(browser)
    expectSentPrefix(first.body, second.body)
    expect((JSON.parse(second.body) as { messages: unknown[] }).messages.at(-1)).toEqual({
      role: 'tool',
      tool_call_id: 'call_crop_svg',
      content: `Made the image @b from @a. The image @b is ${made.width}x${made.height} pixels.`,
    })
    await sendChatReply(second.reply, TOOLER.modelName)

    await waitForValue(browser, 'sections after the reply', async () => (await threadSections(browser)).length, 3)
    const reply = (await threadSections(browser))[1].text
    const madePath = referencePath(reply)
    expect(path.extname(madePath)).toBe('.png')
    expect(await decodedImage(browser, pngDataUrl(await fs.promises.readFile(madePath)), [made.width / 10, made.width / 2, made.width * 9 / 10])).toEqual({
      ...made,
      pixels: [[...GREEN, 255], [...GREEN, 255], [...GREEN, 255]],
    })
    expect(await fs.promises.readFile(pastedPath)).toEqual(STRIPES_SVG)
  })

  it('runs an audio clip call: the cut is a new saved WAV clip in the reply after the call, and the requests name it by its id', async () => {
    const { audioDir, songPath, songTag } = await openSongConversation('audio-cut')
    await submit(browser, 'Cut it.')
    const first = await setup.mock.waitForRequest(browser)
    const before = [
      { role: 'user', content: 'Make a song.' },
      { role: 'assistant', content: '<dez:audio id="a" type="audio/wav"/>' },
      { role: 'user', content: 'Cut it.' },
    ]
    expect(JSON.parse(first.body)).toEqual(openAiChatBody(TOOLER, before))

    const parameters = JSON.stringify({ clip: 'a', start: 0.5, end: 1 })
    const call = { id: 'call_cut', type: 'function', function: { name: 'audio', arguments: JSON.stringify({ command: 'clip', parameters }) } }
    startEventStream(first.reply)
    writeChatFrame(first.reply, { tool_calls: [{ index: 0, ...call }] }, 'tool_calls')
    first.reply.end('data: [DONE]\n\n')

    // The tag of the new clip comes after the request of this round, so the
    // request ends with the result.
    const result = 'Made the audio clip @b from @a, from second 0.5 to second 1. The audio clip @b is 0.5 seconds long.'
    const round = [
      { role: 'assistant', content: '', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'call_cut', content: result },
    ]
    const second = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(second.body)).toEqual(openAiChatBody(TOOLER, [...before, ...round]))
    expectSentPrefix(first.body, second.body)
    await sendChatReply(second.reply, TOOLER.modelName)

    // The new clip is a saved file of the generated audio, written into the
    // reply after the call with the name of the tool that made it.
    await waitForValue(browser, 'sections after the reply', async () => (await threadSections(browser)).length, 5)
    const reply = (await threadSections(browser))[3].text
    const madePath = /<dez:audio id="b" type="audio\/wav" src="([^"]+)"/.exec(reply)?.[1] ?? ''
    expect(path.dirname(madePath)).toBe(audioDir)
    expect(path.basename(madePath)).toMatch(/^[0-9a-f-]{36}\.wav$/)
    const block = `<dez:tool id="call_cut" name="audio" command="clip" parameters="${parameters.replaceAll('"', '&quot;')}">\n${result}\n</dez:tool>`
    const sections = [
      { role: 'user', text: 'Make a song.' },
      { role: 'agent', text: songTag },
      { role: 'user', text: 'Cut it.' },
      { role: 'agent', text: `${block}\n\n<dez:audio id="b" type="audio/wav" src="${madePath}" tool="audio"/>\n\n${replyText(TOOLER.modelName)}` },
    ]
    await waitForThread(browser, [...sections, { role: 'user', text: '' }])
    await waitForValue(browser, 'players', async () => (await shownPlayers(browser)).map(({ id, available, seconds, save }) => ({ id, available, seconds, save })), [
      { id: 'a', available: true, seconds: 2, save: 'saved' },
      { id: 'b', available: true, seconds: 0.5, save: 'saved' },
    ])

    // A 16-bit WAV file at the rate of the cut (48 kHz), with the channel
    // of the clip: half a second of it.
    const made = await fs.promises.readFile(madePath)
    expect({
      riff: made.toString('ascii', 0, 4),
      channels: made.readUInt16LE(22),
      rate: made.readUInt32LE(24),
      bits: made.readUInt16LE(34),
      dataBytes: made.readUInt32LE(40),
      length: made.length,
    }).toStrictEqual({ riff: 'RIFF', channels: 1, rate: 48000, bits: 16, dataBytes: 48000, length: 44 + 48000 })
    expect(await fs.promises.readFile(songPath)).toEqual(SONG_WAV)

    // A later request names the new clip only in the result of its call:
    // the message after the result holds no tag of it.
    await submit(browser, 'Thanks.')
    const third = await setup.mock.waitForRequest(browser)
    expect(JSON.parse(third.body)).toEqual(openAiChatBody(TOOLER, [
      ...before,
      ...round,
      { role: 'assistant', content: replyText(TOOLER.modelName) },
      { role: 'user', content: 'Thanks.' },
    ]))
    expect(third.body).not.toContain(setup.app.home)
    await sendChatReply(third.reply, 'welcome')
    await waitForThread(browser, [...sections, { role: 'user', text: 'Thanks.' }, { role: 'agent', text: replyText('welcome') }, { role: 'user', text: '' }])
  })

  // Dez reads both facts from the progress output of the real ffmpeg: the
  // length of a clip, and that a part holds no audio.
  it('answers an audio clip call with no part with the length of the clip, and a part after its end with an error that tells the length', async () => {
    const { audioDir } = await openSongConversation('audio-length')
    const filesBefore = await filesIn(audioDir)
    await submit(browser, 'How long is it?')
    const first = await setup.mock.waitForRequest(browser)
    const clipCall = (id: string, parameters: Record<string, unknown>) => openAiToolCall(id, 'audio', { command: 'clip', parameters: JSON.stringify(parameters) })
    sendToolCalls(first.reply, [clipCall('call_length', { clip: 'a' }), clipCall('call_after', { clip: 'a', start: 5 })])

    const second = await setup.mock.waitForRequest(browser)
    expect([toolResult(second, 'call_length'), toolResult(second, 'call_after')]).toStrictEqual([
      'The audio clip @a is 2 seconds long. Give a start, an end, or both to make a new clip from a part of it.',
      'The audio clip @a is 2 seconds long, so "start" must be less than 2.',
    ])
    await sendChatReply(second.reply, TOOLER.modelName)
    await waitForValue(browser, 'sections after the reply', async () => (await threadSections(browser)).length, 5)

    // No call made a clip, and each run deleted its work folder.
    expect((await threadSections(browser))[3].text).not.toContain('<dez:audio')
    expect(await filesIn(audioDir)).toStrictEqual(filesBefore)
    expect(await filesIn(workDir(setup.app.home))).toStrictEqual([])
    // Dez logs the call that it refused.
    expect(await consoleErrors(browser)).toStrictEqual([expect.stringContaining('The tool audio failed:')])
    await resetConsoleErrors(browser)
  })

  it('shows a block of a tool that Dez does not have as an old/unrecognized tool chip, and sends the call back with its result', async () => {
    const oldResult = 'Made the image @b from @a. The image @b is 10x10 pixels.'
    const oldBlock = `<dez:tool id="call_old" name="crop_scale_image" image="a" width="10" height="10">\n${oldResult}\n</dez:tool>`
    const refusal = unknownToolText('web_search')
    const refusedBlock = `<dez:tool id="call_web" name="web_search" status="error" query="cats">\n${refusal}\n</dez:tool>`
    const reply = `${oldBlock}\n${refusedBlock}\nDone.`
    await seedConversation(setup.app.home, makeConversation({
      id: 'unrecognized-tools',
      title: 'Unrecognized tools',
      sections: [
        { role: 'user', nodes: [{ kind: 'text', text: 'Crop it and look it up.' }] },
        { role: 'agent', nodes: [{ kind: 'text', text: reply }] },
        { role: 'user', nodes: [{ kind: 'text', text: '' }] },
      ],
    }))
    await sbpCall(browser, 'dez.model/tabs/openConversation', 'unrecognized-tools')
    const sections = [{ role: 'user', text: 'Crop it and look it up.' }, { role: 'agent', text: reply }]
    await waitForThread(browser, [...sections, { role: 'user', text: '' }])

    // The chip names the tool after the words, with no argument summary; a
    // refused call keeps its state word.
    const unrecognized = 'old/unrecognized tool:'
    await waitForValue(browser, 'chips of the old and the made-up tool', () => toolChips(browser), [
      { ...closedChip(''), label: 'Tool call, old/unrecognized tool: crop_scale_image', unrecognized, name: 'crop_scale_image', summary: null },
      { ...closedChip(''), state: 'error', label: 'Tool call, old/unrecognized tool: web_search, failed', unrecognized, name: 'web_search', summary: null, stateWord: 'failed' },
    ])
    await pointerClick(browser, '.cm-content .dez-tool-call__chip')
    await waitForValue(browser, 'panel of the old tool', () => toolPanel(browser, 0), {
      parameters: [['image', 'a'], ['width', '10'], ['height', '10']],
      result: oldResult,
      failed: false,
    })
    // The panel of the refused call shows its result as a failure.
    await pressToolChip(browser, 1)
    await waitForValue(browser, 'panel of the refused call', () => toolPanel(browser, 1), {
      parameters: [['query', 'cats']],
      result: refusal,
      failed: true,
    })

    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    await submit(browser, 'Go on.')
    const request = await setup.mock.waitForRequest(browser)
    // The mock's copy of the app's request; the expects below check the
    // parts that this cast names.
    const sent = JSON.parse(request.body) as { messages: SentMessage[] }
    expect(sent.messages.flatMap((message) => message.tool_calls ?? []).map((call) => [call.id, call.function.name])).toEqual([['call_old', 'crop_scale_image'], ['call_web', 'web_search']])
    expect(sent.messages.filter((message) => message.role === 'tool').map((message) => [message.tool_call_id, message.content])).toEqual([['call_old', oldResult], ['call_web', refusal]])
    await sendChatReply(request.reply, TOOLER.modelName)
    await waitForThread(browser, [...sections, { role: 'user', text: 'Go on.' }, { role: 'agent', text: replyText(TOOLER.modelName) }, { role: 'user', text: '' }])
  })

  it('scrolls a result that is taller than its field under the wheel, not the doc', async () => {
    // Text after the block makes the doc taller than the window, so a wheel
    // that the field does not take would scroll the doc.
    const result = Array.from({ length: 120 }, (_, index) => `result line ${index + 1}`).join('\n')
    const after = Array.from({ length: 80 }, (_, index) => `after ${index + 1}`).join('\n')
    await seedConversation(setup.app.home, makeConversation({
      id: 'long-result',
      title: 'Long result',
      sections: [
        { role: 'user', nodes: [{ kind: 'text', text: 'All models?' }] },
        { role: 'agent', nodes: [{ kind: 'text', text: `${modelListBlock('call_long', 'x', result)}\n${after}` }] },
      ],
    }))
    await sbpCall(browser, 'dez.model/tabs/openConversation', 'long-result')
    await waitForValue(browser, 'chip of the long result', () => toolChips(browser), [closedChip('"x"')])
    await pointerClick(browser, '.cm-content .dez-tool-call__chip')
    await waitForValue(browser, 'long result in the panel', async () => (await toolPanel(browser, 0))?.result, result)

    const scrollTops = async (): Promise<{ field: number, doc: number }> => browser.execute(() => ({
      field: document.querySelector('.cm-content .dez-tool-call__result')?.scrollTop ?? -1,
      doc: document.querySelector('.cm-scroller')?.scrollTop ?? -1,
    }))
    const field = await browser.execute(() => {
      const box = document.querySelector('.cm-content .dez-tool-call__result')
      if (!box) throw new Error('no result field')
      box.scrollIntoView({ block: 'center' })
      const rect = box.getBoundingClientRect()
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
    })
    const before = await scrollTops()
    expect(before.field).toBe(0)
    await browser.action('wheel').scroll({ x: field.x, y: field.y, deltaY: 300 }).perform()
    await waitForValue(browser, 'result field scrolled', async () => (await scrollTops()).field > 0, true)
    expect((await scrollTops()).doc).toBe(before.doc)
  })

  // Each parameter value is a read-only field, as the result: the user
  // selects and copies a value, a text or the JSON text of any other value,
  // with the mouse and with Select All, and cannot change it. The press and
  // the keys stay in the field: the caret of the editor stays.
  it('selects and copies a parameter value, and keeps it as it is', async () => {
    const prompt = 'A red fox sleeps in the snow.\nThe sky is pink at dawn.'
    const block = toolBlockText({ id: 'call_values', name: 'model_invoke', status: 'success', arguments: { model: 'studio/paint', prompt, timeout_seconds: 300 }, result: 'The fox is drawn.' })
    const sections: Array<{ role: 'user' | 'agent', text: string }> = [{ role: 'user', text: 'Draw a fox.' }, { role: 'agent', text: block }, { role: 'user', text: '' }]
    await openSeededConversation(browser, setup.app.home, 'parameter-values', sections)
    const panel: ToolPanelView = { parameters: [['model', 'studio/paint'], ['prompt', prompt], ['timeout_seconds', '300']], result: 'The fox is drawn.', failed: false }
    await pressToolChip(browser, 0)
    await waitForValue(browser, 'open panel', () => toolPanel(browser, 0), panel)
    const selection = await editorSelection(browser)
    const promptField = parameterFieldName('prompt')

    await pointerClickAt(browser, await panelFieldWordPoint(browser, 0, promptField, 'sleeps'), 2)
    expect(await panelField(browser, 0, promptField)).toStrictEqual({ text: prompt, selected: 'sleeps', focused: true })
    await sbpCall(browser, 'dez.editor/runKeyBinding', 'selectAll', 'selectAll')
    expect(await panelField(browser, 0, promptField)).toStrictEqual({ text: prompt, selected: prompt, focused: true })
    expect(await sendCopyToPanelField(browser, 0, promptField)).toStrictEqual({ canceled: false, text: '' })
    await typeKeys(browser, 'wolf')
    await browser.keys([Key.Backspace])
    expect(await panelField(browser, 0, promptField)).toStrictEqual({ text: prompt, selected: prompt, focused: true })

    const timeoutField = parameterFieldName('timeout_seconds')
    await pointerClickAt(browser, await panelFieldWordPoint(browser, 0, timeoutField, '300'), 2)
    expect(await panelField(browser, 0, timeoutField)).toStrictEqual({ text: '300', selected: '300', focused: true })
    expect(await toolPanel(browser, 0)).toStrictEqual(panel)
    expect(await threadSections(browser)).toStrictEqual(sections)
    expect(await editorSelection(browser)).toStrictEqual(selection)
  })

  // A value keeps the look of a plain text row: its first line on the line
  // of its name, and the whole value, with no scroll of its own, also for a
  // value of many lines and an empty one.
  it('shows each parameter value whole, with its first line on the line of its name', async () => {
    const prompt = 'A red fox sleeps in the snow.\nThe sky is pink at dawn.\nNo people.'
    const invoke = toolBlockText({ id: 'call_rows', name: 'model_invoke', status: 'success', arguments: { model: 'studio/paint', prompt, timeout_seconds: 300 }, result: 'The fox is drawn.' })
    const list = modelListBlock('call_rows_empty', '', 'No model matches.')
    await openSeededConversation(browser, setup.app.home, 'parameter-rows', [{ role: 'user', text: 'Draw a fox.' }, { role: 'agent', text: `${invoke}\n${list}` }, { role: 'user', text: '' }])
    await pressToolChip(browser, 0)
    await pressToolChip(browser, 1)
    await waitForValue(browser, 'open panels', async () => [await toolPanel(browser, 0), await toolPanel(browser, 1)].every((shown) => shown !== null), true)

    const rows = async (index: number): Promise<Array<{ name: string, onNameLine: boolean, lines: number, scrolls: boolean }> | undefined> =>
      (await parameterRowPlaces(browser, index))?.map(({ name, offset, lines, scrolls }) => ({ name, onNameLine: Math.abs(offset) <= 1, lines, scrolls }))
    expect(await rows(0)).toStrictEqual([{ name: 'model', onNameLine: true, lines: 1, scrolls: false }, { name: 'prompt', onNameLine: true, lines: 3, scrolls: false }, { name: 'timeout_seconds', onNameLine: true, lines: 1, scrolls: false }])
    expect(await rows(1)).toStrictEqual([{ name: 'filter', onNameLine: true, lines: 1, scrolls: false }])
    expect(await misplacedLines(browser)).toStrictEqual([])
  })

  it('keeps each chip on its own lines under Backspace before it, Delete after it, and section merges', async () => {
    const first = modelListBlock('call_keys_a', 'a', 'one')
    const ending = modelListBlock('call_keys_b', 'b', 'two')
    const alone = modelListBlock('call_keys_c', 'c', 'three')
    const reply = `before\n${first}\nafter\n${ending}`
    await seedConversation(setup.app.home, makeConversation({
      id: 'chip-keys',
      title: 'Chip keys',
      sections: [
        { role: 'user', nodes: [{ kind: 'text', text: 'Ask' }] },
        { role: 'agent', nodes: [{ kind: 'text', text: reply }] },
        { role: 'user', nodes: [{ kind: 'text', text: 'next' }] },
        { role: 'agent', nodes: [{ kind: 'text', text: alone }] },
        { role: 'user', nodes: [{ kind: 'text', text: 'last' }] },
      ],
    }))
    await sbpCall(browser, 'dez.model/tabs/openConversation', 'chip-keys')
    await waitForValue(browser, 'chips', async () => (await toolChips(browser)).length, 3)
    const doc = await editorDoc(browser)
    const docAndCaret = async (): Promise<{ doc: string, caret: number }> => ({ doc: await editorDoc(browser), caret: await editorCaret(browser) })
    const from = await docPos(browser, first)
    const to = from + first.length
    await focusEditor(browser)

    // ArrowLeft from after the chip puts the caret at its start. Backspace
    // there and Delete at the chip end go over the line break.
    await setCaret(browser, to)
    await browser.keys(Key.ArrowLeft)
    await waitForValue(browser, 'caret after ArrowLeft', docAndCaret, { doc, caret: from })
    await browser.keys(Key.Backspace)
    await waitForValue(browser, 'after Backspace at the chip start', docAndCaret, { doc, caret: from - 1 })
    await setCaret(browser, to)
    await browser.keys(Key.Delete)
    await waitForValue(browser, 'after Delete at the chip end', docAndCaret, { doc, caret: to + 1 })

    // Section merges keep a line break at the chip.
    await setCaret(browser, await docPos(browser, 'next'))
    await browser.keys(Key.Backspace)
    await waitForValue(browser, 'sections after Backspace at the next section', () => threadSections(browser), [
      { role: 'user', text: 'Ask' },
      { role: 'agent', text: `${reply}\nnext` },
      { role: 'agent', text: alone },
      { role: 'user', text: 'last' },
    ])
    expect(await editorCaret(browser)).toBe(await docPos(browser, 'next'))
    const aloneTo = (await docPos(browser, alone)) + alone.length
    await setCaret(browser, aloneTo)
    await browser.keys(Key.Delete)
    await waitForValue(browser, 'sections after Delete at the chip end', () => threadSections(browser), [
      { role: 'user', text: 'Ask' },
      { role: 'agent', text: `${reply}\nnext` },
      { role: 'agent', text: `${alone}\nlast` },
    ])
    expect(await editorCaret(browser)).toBe(aloneTo)
    expect((await toolChips(browser)).length).toBe(3)
  })

  it('puts chips that follow each other close together, and a chip as far from text on the next line as from text after a blank line', async () => {
    const chip = (name: string): string => modelListBlock(`call_gap_${name}`, name, name)
    await seedConversation(setup.app.home, makeConversation({
      id: 'chip-gaps',
      title: 'Chip gaps',
      sections: [
        { role: 'user', nodes: [{ kind: 'text', text: 'Ask' }] },
        // As a reply writes it: text, a group of two calls, a group of one
        // call after a blank line, and text, with no blank line next to the
        // text.
        { role: 'agent', nodes: [{ kind: 'text', text: ['text above', chip('a'), chip('b'), '', chip('c'), 'text below'].join('\n') }] },
        { role: 'user', nodes: [{ kind: 'text', text: 'Again' }] },
        { role: 'agent', nodes: [{ kind: 'text', text: ['apart above', '', chip('d'), '', 'apart below'].join('\n') }] },
        { role: 'user', nodes: [{ kind: 'text', text: 'last' }] },
      ],
    }))
    await sbpCall(browser, 'dez.model/tabs/openConversation', 'chip-gaps')
    await waitForValue(browser, 'chips', async () => (await toolChips(browser)).length, 4)

    const boxes = await lineBoxes()
    const box = (text: string): LineBox => {
      const found = boxes.find((line) => line.text === text)
      if (!found) throw new Error(`no line "${text}" in ${JSON.stringify(boxes)}`)
      return found
    }
    const gap = (above: string, below: string): number => box(below).top - box(above).bottom
    const lineHeight = box('text above').bottom - box('text above').top

    // The blank line between the two groups takes no height.
    expect(gap('"a"', '"b"')).toBeGreaterThan(0)
    expect(gap('"a"', '"b"')).toBeLessThan(lineHeight)
    expect(gap('"b"', '"c"')).toBeCloseTo(gap('"a"', '"b"'), 1)
    // A chip with text on the next line is as far from it as a chip with a
    // blank line between: more than a line.
    expect(gap('apart above', '"d"')).toBeGreaterThan(lineHeight)
    expect(gap('text above', '"a"')).toBeCloseTo(gap('apart above', '"d"'), 1)
    expect(gap('"c"', 'text below')).toBeCloseTo(gap('"d"', 'apart below'), 1)
    expect(gap('"d"', 'apart below')).toBeCloseTo(gap('apart above', '"d"'), 1)
  })

  it('gives a blank line between two chips a height only while the caret is on it, and keeps the chips under the keys there', async () => {
    const first = modelListBlock('call_caret_a', 'a', 'one')
    const second = modelListBlock('call_caret_b', 'b', 'two')
    await seedConversation(setup.app.home, makeConversation({
      id: 'chip-gap-caret',
      title: 'Chip gap caret',
      sections: [
        { role: 'user', nodes: [{ kind: 'text', text: 'Ask' }] },
        { role: 'agent', nodes: [{ kind: 'text', text: `text above\n${first}\n\n${second}` }] },
        { role: 'user', nodes: [{ kind: 'text', text: 'last' }] },
      ],
    }))
    await sbpCall(browser, 'dez.model/tabs/openConversation', 'chip-gap-caret')
    await waitForValue(browser, 'chips', async () => (await toolChips(browser)).length, 2)
    const apart = await editorDoc(browser)
    const together = apart.replace(`${first}\n\n`, `${first}\n`)
    const firstEnd = apart.indexOf(first) + first.length

    /** The height of the line after the first chip, the doc, the caret,
     *  and how many chips there are. */
    const view = async (): Promise<{ lineAfterFirstChip: number, doc: string, caret: number, chips: number }> => {
      const boxes = await lineBoxes()
      const line = boxes[boxes.findIndex(({ text }) => text === '"a"') + 1]
      return { lineAfterFirstChip: Math.round(line.bottom - line.top), doc: await editorDoc(browser), caret: await editorCaret(browser), chips: (await toolChips(browser)).length }
    }
    const heights = new Map((await lineBoxes()).map(({ text, top, bottom }) => [text, Math.round(bottom - top)]))
    const lineHeight = heights.get('text above') ?? 0
    const chipHeight = heights.get('"b"') ?? 0
    expect(lineHeight).toBeGreaterThan(0)
    expect(chipHeight).toBeGreaterThan(0)

    // The caret goes onto the blank line, which then has the height of a
    // line of text, and off it. A selection over the line shows no caret.
    await focusEditor(browser)
    await setCaret(browser, firstEnd)
    expect(await view()).toEqual({ lineAfterFirstChip: 0, doc: apart, caret: firstEnd, chips: 2 })
    await browser.keys(Key.ArrowRight)
    await waitForValue(browser, 'caret on the blank line', view, { lineAfterFirstChip: lineHeight, doc: apart, caret: firstEnd + 1, chips: 2 })
    await browser.keys(Key.ArrowRight)
    await waitForValue(browser, 'caret at the second chip', view, { lineAfterFirstChip: 0, doc: apart, caret: firstEnd + 2, chips: 2 })
    await setCaret(browser, 0, apart.length)
    await waitForValue(browser, 'all selected', view, { lineAfterFirstChip: 0, doc: apart, caret: apart.length, chips: 2 })

    // Backspace at the start of the second chip takes the blank line away,
    // and both blocks stay chips. Enter at the end of the first chip puts
    // the caret on a new blank line. Delete at the end of the first chip
    // takes that line away again.
    await setCaret(browser, firstEnd + 2)
    await browser.keys(Key.Backspace)
    await waitForValue(browser, 'after Backspace at the second chip', view, { lineAfterFirstChip: chipHeight, doc: together, caret: firstEnd + 1, chips: 2 })
    await setCaret(browser, firstEnd)
    await browser.keys(Key.Enter)
    await waitForValue(browser, 'after Enter at the first chip', view, { lineAfterFirstChip: lineHeight, doc: apart, caret: firstEnd + 1, chips: 2 })
    await browser.keys(Key.ArrowLeft)
    await waitForValue(browser, 'caret back at the first chip', view, { lineAfterFirstChip: 0, doc: apart, caret: firstEnd, chips: 2 })
    await browser.keys(Key.Delete)
    await waitForValue(browser, 'after Delete at the first chip', view, { lineAfterFirstChip: chipHeight, doc: together, caret: firstEnd, chips: 2 })
  })

  // Two `jobs_wait` calls that wait for jobs that the test ends, then a
  // quick `model_list` call, in one group: Dez runs the `model_list` call
  // first, as it runs `jobs_wait` calls last. Each job is a `js_eval` run of
  // the round before, whose code waits for a file of the test in the work
  // folder of the conversation: a `js_eval` call itself takes at most a
  // second, then its run goes on as a job.
  it('counts the time of a slow call on its chip, keeps it, and tells it to the model in each later request', async () => {
    await newTab(browser)
    await pickModel(browser, TOOLER.name, TOOLER.modelName)
    await submit(browser, 'Wait, then list.')
    const workFolder = appFilePath(setup.app.home, 'work', await activeConversationId(browser))
    const untilFile = (name: string): string => [
      `const file = \`\${dez.workFolder}/${name}\``,
      'for (;;) {',
      '  try {',
      '    await Deno.stat(file)',
      '    break',
      '  } catch {',
      '    await new Promise((resolve) => setTimeout(resolve, 50))',
      '  }',
      '}',
      `return "${name}"`,
    ].join('\n')
    const release = (name: string): Promise<void> => fs.promises.writeFile(path.join(workFolder, name), '')
    const start = await setup.mock.waitForRequest(browser)
    sendToolCalls(start.reply, [evalCall('call_first_job', untilFile('first')), evalCall('call_second_job', untilFile('second'))])
    const first = await setup.mock.waitForRequest(browser)
    const firstJob = startedJob(first, 'call_first_job')
    const secondJob = startedJob(first, 'call_second_job')
    sendToolCalls(first.reply, [
      openAiToolCall('call_first', 'jobs_wait', { jobs: firstJob }),
      openAiToolCall('call_second', 'jobs_wait', { jobs: secondJob }),
      openAiToolCall('call_quick', 'model_list', { filter: 'tool' }),
    ])
    // The chips of the group, after the two chips of the `js_eval` calls.
    const groupTimes = async (): Promise<ToolChipTimeView[]> => (await toolChipTimes(browser)).slice(2)
    const groupChips = async (): Promise<ToolChipView[]> => (await toolChips(browser)).slice(2)
    const running = (seconds: number): ToolChipTimeView => ({ phase: null, lead: 'spinner', time: { text: `${seconds}s`, live: true, title: `Running for ${longLiveDuration(seconds * 1000)}` } })
    const waiting: ToolChipTimeView = { phase: 'waiting', lead: 'spinner', time: null }
    const ran = (ms: number): ToolChipTimeView => ({ phase: null, lead: 'triangle', time: { text: shortDuration(ms), live: false, title: `Ran for ${longDuration(ms)}` } })
    const quick: ToolChipTimeView = { phase: null, lead: 'triangle', time: null }
    await waitForValue(browser, 'first call at 1s', groupTimes, [running(1), waiting, quick])
    // The name of a running chip tells what its lead shows: the call that
    // runs, and a call that waits.
    expect((await groupChips()).slice(0, 2).map(({ label }) => /, (\w+)$/.exec(label ?? '')?.[1] ?? null)).toEqual(['running', 'waiting'])
    // The running wait names the jobs that it waits on in place of its
    // arguments; the call that waits for its turn shows its arguments.
    await waitForValue(browser, 'the jobs of the running wait', async () => (await groupChips()).slice(0, 2).map(({ summary }) => summary), ['waiting on js_eval', `"${secondJob}"`])
    await release('first')

    // A call that ended has its final block at once, while the next call
    // of its group runs: its chip keeps the time that the call took.
    await waitForValue(browser, 'second call at 1s', async () => (await groupTimes())[1], running(1))
    const { calls } = await sbpCall(browser, 'dez.model/streams/liveTimes', await activeTabId(browser)) as LiveTimes
    const firstMs = (calls.call_first.endedAt ?? NaN) - calls.call_first.startedAt
    const [ended, , third] = await groupTimes()
    expect([ended, third]).toEqual([ran(firstMs), quick])
    expect((await groupChips())[0].summary).toBe(`"${firstJob}"`)
    await waitForValue(browser, 'second call at 2s', async () => (await groupTimes())[1], running(2))
    await release('second')

    // The blocks keep the times of the two slow calls, and the next request
    // tells them to the model.
    const second = await setup.mock.waitForRequest(browser)
    const reply = (await threadSections(browser))[1].text
    const blockMs = (callId: string): number | null => {
      const match = new RegExp(`<dez:tool id="${callId}"[^>\\n]* duration-ms="(\\d+)"`).exec(reply)
      return match ? Number(match[1]) : null
    }
    const secondMs = blockMs('call_second') ?? NaN
    expect([blockMs('call_first'), blockMs('call_quick')]).toEqual([firstMs, null])
    expect(secondMs).toBeGreaterThanOrEqual(2000)
    expect(['call_first', 'call_second'].map((id) => withoutRunTime(jobsWaitResults(toolResult(second, id))[0].text))).toEqual(['first', 'second'])
    expect(['call_first', 'call_second', 'call_quick'].map((id) => toolResultTime(second, id))).toEqual([longDuration(firstMs), longDuration(secondMs), null])
    await waitForValue(browser, 'final chips', groupTimes, [ran(firstMs), ran(secondMs), quick])
    // The name of a chip tells the time that its call took.
    expect((await groupChips()).map(({ label }) => /, took (.+)$/.exec(label ?? '')?.[1] ?? null)).toEqual([longDuration(firstMs), longDuration(secondMs), null])

    await sendChatReply(second.reply, TOOLER.modelName)
    const endedText = await endedReply(browser)
    const conversationId = await activeConversationId(browser)
    const file = conversationFilePath(setup.app.home, conversationId)
    await waitForValue(browser, 'saved times', async () => (await fs.promises.readFile(file, 'utf8').catch(() => '')).includes(endedText), true)

    browser = await setup.relaunch()
    // A new page: the record that beforeEach started is gone.
    await resetConsoleErrors(browser)
    await waitForValue(browser, 'restored active tab', () => activeConversationId(browser), conversationId)
    await waitForValue(browser, 'restored chips', groupTimes, [ran(firstMs), ran(secondMs), quick])
    await submit(browser, 'And again?')
    const later = await setup.mock.waitForRequest(browser)
    expectSentPrefix(second.body, later.body)
    await sendChatReply(later.reply, 'again')
    await endedReply(browser, 3)
  })
})
