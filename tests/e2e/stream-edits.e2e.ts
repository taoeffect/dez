import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { consoleErrors, holdFrames, releaseFrames, resetConsoleErrors, screenshotOnFailure, typeKeys, waitForValue } from './harness/dom'
import { savedTextCount } from './harness/fixtures'
import { startMockProviderApp } from './harness/mockProviderApp'
import { startEventStream, writeChatFrame, type HeldRequest, type HoldingChatMock, type MockProvider } from './harness/mockServer'
import type { E2EBrowser } from './harness/session'
import { activeConversationId, countWriteBacks, docPos, editorDoc, newTab, setCaret, submit, takeWriteBacks, threadSections, waitForThread } from './harness/thread'

// The text of a reply that streams, in the store, in the editor, and in the
// saved file, through the real app against a mock server in this process.
//
// The conversation is read-only while its reply runs
// (src/view/editor/replyLock.ts). The stream writes each token into the
// store at once. The editor gets the tokens that came before a frame in
// that frame, as one update. The editor writes its whole doc back to the
// store only when the store does not hold a change yet (a write-back;
// src/view/editor/streamWrites.ts):
// - a token into the last section gets no write-back, and is saved;
// - a key during the reply changes neither the doc nor the store, and
//   gets no write-back;
// - a token that the doc does not hold as it came (a carriage return) gets
//   one;
// - a write-back (a blur of the editor) or the end of the reply before the
//   frame of a token loses no token, and the frame then adds none a
//   second time.
// After the reply, the user can type again. The store, the doc, and the
// saved file hold every token and every typed character.
//
// The mock holds each reply open, and the test sends each token. One app
// session serves the whole file; each test starts in a new tab.

const PROVIDER: MockProvider = { id: 'edits', name: 'Edits Mock', modelId: 'edits-model', modelName: 'Edits Model' }

// What is between two sections in the doc: the line of the separator
// (`SECTION_SEP`, src/view/thread/cmEditor.ts).
const SECTION_BREAK = '\n\u001E\n'

describe('edits of a reply that streams', () => {
  let browser: E2EBrowser
  let mock: HoldingChatMock
  let home: string
  let stopApp: (() => Promise<void>) | undefined

  // Submits `text`, and starts the reply, which stays open.
  async function startReply (text: string): Promise<HeldRequest> {
    await submit(browser, text)
    const request = await mock.waitForRequest(browser)
    startEventStream(request.reply)
    return request
  }

  // Waits until the store holds `texts`, one section each. The doc can be
  // a frame behind.
  async function waitForStoreTexts (texts: string[]): Promise<void> {
    await waitForValue(browser, 'section texts of the store', async () => (await threadSections(browser)).map((section) => section.text), texts)
  }

  // Waits until the store and the doc both hold `texts`, one section each.
  async function waitForTexts (texts: string[]): Promise<void> {
    await waitForStoreTexts(texts)
    await waitForValue(browser, 'doc', () => editorDoc(browser), texts.join(SECTION_BREAK))
  }

  // Sends `token`, waits until the store and the doc hold `texts`, and
  // gives the count of the write-backs that the token caused.
  async function writeBacksOfToken (request: HeldRequest, token: string, texts: string[]): Promise<number> {
    await takeWriteBacks(browser)
    writeChatFrame(request.reply, { content: token })
    await waitForTexts(texts)
    return takeWriteBacks(browser)
  }

  function endReply (request: HeldRequest): void {
    writeChatFrame(request.reply, { content: '' }, 'stop')
    request.reply.end('data: [DONE]\n\n')
  }

  // Waits until the saved file of the active conversation holds `text`.
  // The save of a change comes a second after the last change.
  async function waitForSaved (text: string): Promise<void> {
    const id = await activeConversationId(browser)
    await waitForValue(browser, `saved text ${JSON.stringify(text)}`, async () => await savedTextCount(home, id, text) > 0, true)
  }

  beforeAll(async () => {
    const setup = await startMockProviderApp(PROVIDER)
    ;({ browser, mock, stop: stopApp } = setup)
    home = setup.app.home
    await countWriteBacks(browser)
  })

  beforeEach(async () => {
    // A new tab gets the last used model, which startMockProviderApp picked.
    await newTab(browser)
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    await mock.dropOpenReplies(browser)
    if (ctx.task.result?.state === 'fail') return
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await stopApp?.()
  })

  it('changes nothing for the keys of the user while a reply streams, and takes them after it', async () => {
    const request = await startReply('Question')
    // The first tokens can get a write-back: the editor learns a tick after
    // the stream start which section streams.
    writeChatFrame(request.reply, { content: 'Alpha' })
    await waitForTexts(['Question', 'Alpha'])

    expect(await writeBacksOfToken(request, ' beta', ['Question', 'Alpha beta']), 'write-backs of a token').toBe(0)
    expect(await writeBacksOfToken(request, ' gamma', ['Question', 'Alpha beta gamma']), 'write-backs of the next token').toBe(0)
    // No write-back, but the save still comes.
    await waitForSaved('Alpha beta gamma')

    // The user types at the end of the reply and in it, deletes a
    // character, starts a new message, joins the reply to the message
    // before it, and undoes.
    await browser.keys([Key.Control, Key.End])
    await typeKeys(browser, '!')
    await setCaret(browser, await docPos(browser, 'beta'))
    await typeKeys(browser, 'X')
    await browser.keys([Key.Backspace])
    await browser.keys([Key.Control, Key.End])
    await browser.keys([Key.Shift, Key.Enter])
    await setCaret(browser, await docPos(browser, 'Alpha'))
    await browser.keys([Key.Backspace])
    await browser.keys([Key.Control, 'z'])
    expect(await takeWriteBacks(browser), 'write-backs of the keys').toBe(0)
    // The next token shows that the doc and the store hold only the tokens.
    expect(await writeBacksOfToken(request, ' delta', ['Question', 'Alpha beta gamma delta']), 'write-backs of a token after the keys').toBe(0)

    endReply(request)
    await waitForThread(browser, [
      { role: 'user', text: 'Question' },
      { role: 'agent', text: 'Alpha beta gamma delta' },
      { role: 'user', text: '' },
    ])
    await browser.keys([Key.Control, Key.End])
    await typeKeys(browser, 'Next')
    await waitForTexts(['Question', 'Alpha beta gamma delta', 'Next'])
    await waitForSaved('Alpha beta gamma delta')
    await waitForSaved('Next')
  })

  // CodeMirror makes each carriage return of a text a line break, so the
  // doc and the store would hold two texts.
  it('writes a token with a carriage return back to the store', async () => {
    const request = await startReply('Line breaks')
    writeChatFrame(request.reply, { content: 'one' })
    await waitForTexts(['Line breaks', 'one'])

    expect(await writeBacksOfToken(request, '\r\ntwo', ['Line breaks', 'one\ntwo']), 'write-backs of the token').toBeGreaterThan(0)
    expect(await writeBacksOfToken(request, ' three', ['Line breaks', 'one\ntwo three']), 'write-backs of the next token').toBe(0)

    endReply(request)
    await waitForThread(browser, [
      { role: 'user', text: 'Line breaks' },
      { role: 'agent', text: 'one\ntwo three' },
      { role: 'user', text: '' },
    ])
    await waitForTexts(['Line breaks', 'one\ntwo three', ''])
    await waitForSaved('one\ntwo three')
  })

  // The tokens wait for a frame of the page. The page holds its frames
  // here, so the blur surely comes between the tokens and their frame.
  it('keeps the tokens that wait for their frame when the editor writes its doc back before it', async () => {
    const request = await startReply('Frames')
    writeChatFrame(request.reply, { content: 'one' })
    await waitForTexts(['Frames', 'one'])

    await holdFrames(browser)
    try {
      writeChatFrame(request.reply, { content: ' two' })
      writeChatFrame(request.reply, { content: ' three' })
      await waitForStoreTexts(['Frames', 'one two three'])
      expect(await editorDoc(browser), 'doc before the frame').toBe(`Frames${SECTION_BREAK}one`)

      // The write-back of the blur takes the doc: it must hold the tokens.
      await takeWriteBacks(browser)
      await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur())
      expect(await takeWriteBacks(browser), 'write-backs of the blur').toBeGreaterThan(0)
      await waitForTexts(['Frames', 'one two three'])
    } finally {
      await releaseFrames(browser)
    }

    // The frame of the tokens found nothing to add.
    expect(await editorDoc(browser), 'doc after the frame').toBe(`Frames${SECTION_BREAK}one two three`)
    expect(await writeBacksOfToken(request, ' four', ['Frames', 'one two three four']), 'write-backs of the next token').toBe(0)

    endReply(request)
    await waitForThread(browser, [
      { role: 'user', text: 'Frames' },
      { role: 'agent', text: 'one two three four' },
      { role: 'user', text: '' },
    ])
    await waitForTexts(['Frames', 'one two three four', ''])
    await waitForSaved('one two three four')
  })

  // The editor takes the text of the store at the end of a reply. The
  // tokens that still wait for their frame are in that text already.
  it('shows each token once when the reply ends before the frame of its last tokens', async () => {
    const request = await startReply('End')
    writeChatFrame(request.reply, { content: 'one' })
    await waitForTexts(['End', 'one'])

    await holdFrames(browser)
    try {
      writeChatFrame(request.reply, { content: ' two' })
      writeChatFrame(request.reply, { content: ' three' })
      await waitForStoreTexts(['End', 'one two three'])
      endReply(request)
      // No `waitForThread` here: it waits for a frame.
      await waitForTexts(['End', 'one two three', ''])
    } finally {
      await releaseFrames(browser)
    }

    await waitForThread(browser, [
      { role: 'user', text: 'End' },
      { role: 'agent', text: 'one two three' },
      { role: 'user', text: '' },
    ])
    expect(await editorDoc(browser), 'doc after the frame').toBe(`End${SECTION_BREAK}one two three${SECTION_BREAK}`)
    await waitForSaved('one two three')
  })
})
