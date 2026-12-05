import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { consoleErrors, resetConsoleErrors, screenshotOnFailure, typeKeys, waitForValue } from './harness/dom'
import { appFilePath, writeTestFile } from './harness/fixtures'
import { clipTag, playClip, playingClip, shownPlayers, silentWav } from './harness/media'
import { startMockProviderApp, type MockProviderApp } from './harness/mockProviderApp'
import { startEventStream, writeChatFrame, type HeldRequest, type HoldingChatMock, type MockProvider } from './harness/mockServer'
import type { E2EBrowser } from './harness/session'
import { countDrawnAssets, editorCaret, editorDoc, newTab, openSeededConversation, pickModel, sbpCall, submit, takeDrawnAssets, threadSections, waitForThread, type ThreadSection } from './harness/thread'

// The end of a reply in the tab that the user looks at, through the real
// app against a mock server in this process. The editor keeps its state
// there: one update gives it the text and the section models of the store
// (src/view/editor/streamEnd.ts). So:
// - a clip that plays goes on in the same player, when the reply ends on
//   its own, and when the user stops it before its first token (the
//   section of the reply then goes out of the doc);
// - the undo history starts anew: an Undo right after the reply changes
//   nothing, and the next one takes back only what the user typed after
//   the reply.
//
// The mock holds each reply open, and the test sends each token. One app
// session serves the whole file.

const PROVIDER: MockProvider = { id: 'ends', name: 'Ends Mock', modelId: 'ends-model', modelName: 'Ends Model' }

// What is between two sections in the doc: the line of the separator
// (`SECTION_SEP`, src/view/thread/cmEditor.ts).
const SECTION_BREAK = '\n\u001E\n'

// Much longer than a test runs, so the clip does not end by itself.
const CLIP_SECONDS = 300

// A section of a seeded conversation (`openSeededConversation`).
interface SeededSection { role: 'user' | 'agent', text: string }

describe('the end of a reply', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  let mock: HoldingChatMock

  // Writes a saved audio clip of `CLIP_SECONDS` named `name`, and gives its
  // tag with the id `a`.
  async function longClipTag (name: string): Promise<string> {
    const src = await writeTestFile(appFilePath(setup.app.home, 'assets', 'generated', 'audio', name), silentWav(CLIP_SECONDS))
    return clipTag('audio', { id: 'a', type: 'audio/wav', src })
  }

  // Opens the seeded conversation `id`, whose one clip has the id `a`,
  // picks the model (the tab of a seeded conversation has none), and
  // starts the clip.
  async function openAndPlay (id: string, sections: SeededSection[]): Promise<void> {
    await openSeededConversation(browser, setup.app.home, id, sections)
    await pickModel(browser, PROVIDER.name, PROVIDER.modelName)
    await waitForValue(browser, 'player with its clip', async () => (await shownPlayers(browser)).map(({ id: clip, seconds }) => ({ clip, seconds })), [{ clip: 'a', seconds: CLIP_SECONDS }])
    await playClip(browser, 'a')
  }

  // The clip that `openAndPlay` started plays in the player that it had
  // then, and the page drew no player since the last `takeDrawnAssets`.
  // Gives the play position.
  async function expectSamePlayerPlays (): Promise<number> {
    const clip = await playingClip(browser)
    expect(clip, 'the clip that played').toMatchObject({ shown: true, paused: false })
    expect(await takeDrawnAssets(browser), 'new players').toBe(0)
    return clip.seconds
  }

  async function waitForPlayPast (seconds: number): Promise<void> {
    await waitForValue(browser, `play position past ${seconds} s`, async () => (await playingClip(browser)).seconds > seconds, true)
  }

  // Submits the message of the user, with `text` at its end, and gives the
  // request, which stays open.
  async function heldRequest (text: string): Promise<HeldRequest> {
    await submit(browser, text)
    return mock.waitForRequest(browser)
  }

  // Starts the reply of `request` with `answer`, which stays open.
  async function startReply (request: HeldRequest, answer: string): Promise<void> {
    startEventStream(request.reply)
    writeChatFrame(request.reply, { content: answer })
    await waitForValue(browser, 'reply so far', async () => (await threadSections(browser)).at(-1), { role: 'agent', text: answer })
  }

  function endReply (request: HeldRequest): void {
    writeChatFrame(request.reply, { content: '' }, 'stop')
    request.reply.end('data: [DONE]\n\n')
  }

  // Waits until the store holds `thread` with no stream, and the editor
  // holds the same text: the update of the end of the reply ran.
  async function waitForEnd (thread: ThreadSection[]): Promise<string> {
    await waitForThread(browser, thread)
    const doc = thread.map((section) => section.text).join(SECTION_BREAK)
    await waitForValue(browser, 'doc after the reply', () => editorDoc(browser), doc)
    return doc
  }

  beforeAll(async () => {
    setup = await startMockProviderApp(PROVIDER)
    ;({ browser, mock } = setup)
    await countDrawnAssets(browser)
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    await mock.dropOpenReplies(browser)
    if (ctx.task.result?.state === 'fail') return
    // A stop is not an error.
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await setup?.stop()
  })

  it('goes on with a clip that plays when a reply ends', async () => {
    const tag = await longClipTag('reply-end-finished.wav')
    const before: SeededSection[] = [{ role: 'user', text: 'Make a clip' }, { role: 'agent', text: tag }]
    await openAndPlay('reply-end-finished', [...before, { role: 'user', text: '' }])

    const request = await heldRequest('Go on')
    await startReply(request, 'The clip plays.')
    await takeDrawnAssets(browser)
    const atEnd = await expectSamePlayerPlays()

    endReply(request)
    const thread: ThreadSection[] = [...before, { role: 'user', text: 'Go on' }, { role: 'agent', text: 'The clip plays.' }, { role: 'user', text: '' }]
    const doc = await waitForEnd(thread)
    expect(await editorCaret(browser), 'caret').toBe(doc.length)

    await expectSamePlayerPlays()
    await waitForPlayPast(atEnd)
  })

  // The stop takes the empty section of the reply out of the doc, next to
  // the message with the clip.
  it('goes on with a clip that plays when the user stops a reply before its first token', async () => {
    const message = `${await longClipTag('reply-end-stopped.wav')}\nWhat is this clip?`
    await openAndPlay('reply-end-stopped', [{ role: 'user', text: message }])

    const request = await heldRequest('')
    await waitForValue(browser, 'doc with the section of the reply', () => editorDoc(browser), `${message}${SECTION_BREAK}`)
    await takeDrawnAssets(browser)
    const atStop = await expectSamePlayerPlays()

    await browser.keys([Key.Escape])
    const doc = await waitForEnd([{ role: 'user', text: message }])
    await waitForValue(browser, 'request closed by the app', async () => request.closed, true)
    expect(await editorCaret(browser), 'caret').toBe(doc.length)

    await expectSamePlayerPlays()
    await waitForPlayPast(atStop)
  })

  // Without the new history, the first Undo would take text of the reply
  // out of the doc: the stream writes are undo steps while the reply runs.
  it('starts the undo history anew at the end of a reply', async () => {
    await newTab(browser)
    const request = await heldRequest('Question')
    await startReply(request, 'Answer')
    endReply(request)
    const thread: ThreadSection[] = [{ role: 'user', text: 'Question' }, { role: 'agent', text: 'Answer' }, { role: 'user', text: '' }]
    const doc = await waitForEnd(thread)

    await sbpCall(browser, 'dez.editor/runKeyBinding', 'undo')
    expect(await editorDoc(browser), 'doc after an Undo right after the reply').toBe(doc)
    expect(await threadSections(browser)).toEqual(thread)

    await typeKeys(browser, '!')
    await waitForValue(browser, 'typed text', () => threadSections(browser), [...thread.slice(0, 2), { role: 'user', text: '!' }])
    await sbpCall(browser, 'dez.editor/runKeyBinding', 'undo')
    await waitForValue(browser, 'thread after the Undo of the typed text', () => threadSections(browser), thread)
    expect(await editorDoc(browser), 'doc after the Undo of the typed text').toBe(doc)

    await sbpCall(browser, 'dez.editor/runKeyBinding', 'undo')
    expect(await editorDoc(browser), 'doc after one more Undo').toBe(doc)
    expect(await threadSections(browser)).toEqual(thread)
  })
})
