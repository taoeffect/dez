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
// The stream writes each token into the store at once. The editor gets the
// tokens that came before a frame in that frame, as one update. The editor
// writes its whole doc back to the store only when the store does not hold
// a change yet (a write-back; src/view/editor/streamWrites.ts):
// - a token into the last section gets no write-back, and is saved;
// - an edit of the user gets one, also while the reply streams, and the
//   tokens after it get none again;
// - after the user starts a new message after the reply (Shift+Enter),
//   the tokens go to the doc end, into that message, and the tokens of
//   each frame get a write-back: the doc is the truth;
// - a token that the doc does not hold as it came (a carriage return) gets
//   one too;
// - a key or the end of the reply before the frame of a token loses no
//   token, and the frame then adds none a second time.
// At the end the store, the doc, and the saved file hold every token and
// every typed character.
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

  // Waits until the store and the doc both hold `texts`, one section each.
  async function waitForTexts (texts: string[]): Promise<void> {
    await waitForValue(browser, 'section texts of the store', async () => (await threadSections(browser)).map((section) => section.text), texts)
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

  // Waits until the store holds `texts`, one section each. The doc can be
  // a frame behind.
  async function waitForStoreTexts (texts: string[]): Promise<void> {
    await waitForValue(browser, 'section texts of the store', async () => (await threadSections(browser)).map((section) => section.text), texts)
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

  it('keeps every token and every typed character of a reply that the user edits while it streams', async () => {
    const request = await startReply('Question')
    // The first tokens can get a write-back: the editor learns a tick after
    // the stream start which section streams.
    writeChatFrame(request.reply, { content: 'Alpha' })
    await waitForTexts(['Question', 'Alpha'])

    expect(await writeBacksOfToken(request, ' beta', ['Question', 'Alpha beta']), 'write-backs of a token').toBe(0)
    expect(await writeBacksOfToken(request, ' gamma', ['Question', 'Alpha beta gamma']), 'write-backs of the next token').toBe(0)
    // No write-back, but the save still comes.
    await waitForSaved('Alpha beta gamma')

    // The user types at the end of the reply, in it, and in the message
    // before it. Each key is a write-back; the tokens after it are not.
    await browser.keys([Key.Control, Key.End])
    await typeKeys(browser, '!')
    await waitForTexts(['Question', 'Alpha beta gamma!'])
    expect(await takeWriteBacks(browser), 'write-backs of a key').toBeGreaterThan(0)
    expect(await writeBacksOfToken(request, ' delta', ['Question', 'Alpha beta gamma! delta']), 'write-backs after a key at the end').toBe(0)

    await setCaret(browser, await docPos(browser, 'beta'))
    await typeKeys(browser, 'X')
    await waitForTexts(['Question', 'Alpha Xbeta gamma! delta'])
    await setCaret(browser, await docPos(browser, 'Question', 'Question'.length))
    await typeKeys(browser, '?')
    await waitForTexts(['Question?', 'Alpha Xbeta gamma! delta'])
    expect(await writeBacksOfToken(request, ' epsilon', ['Question?', 'Alpha Xbeta gamma! delta epsilon']), 'write-backs after keys in the text').toBe(0)

    // A new message after the reply: the doc end is now in it, so the
    // tokens go there, and the store takes them from the doc.
    await browser.keys([Key.Control, Key.End])
    await browser.keys([Key.Shift, Key.Enter])
    await typeKeys(browser, 'Next')
    await waitForTexts(['Question?', 'Alpha Xbeta gamma! delta epsilon', 'Next'])
    expect(await writeBacksOfToken(request, ' zeta', ['Question?', 'Alpha Xbeta gamma! delta epsilon', 'Next zeta']), 'write-backs of a token into the new message').toBeGreaterThan(0)
    await browser.keys([Key.Control, Key.End])
    await typeKeys(browser, '.')
    expect(await writeBacksOfToken(request, ' eta', ['Question?', 'Alpha Xbeta gamma! delta epsilon', 'Next zeta. eta']), 'write-backs of the next token into the new message').toBeGreaterThan(0)

    endReply(request)
    // The reply ends with the message of the user after it: no empty
    // section comes after that one.
    await waitForThread(browser, [
      { role: 'user', text: 'Question?' },
      { role: 'agent', text: 'Alpha Xbeta gamma! delta epsilon' },
      { role: 'user', text: 'Next zeta. eta' },
    ])
    await waitForTexts(['Question?', 'Alpha Xbeta gamma! delta epsilon', 'Next zeta. eta'])
    await waitForSaved('Question?')
    await waitForSaved('Alpha Xbeta gamma! delta epsilon')
    await waitForSaved('Next zeta. eta')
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
  // here, so the key surely comes between the tokens and their frame.
  it('keeps the tokens that wait for their frame when the user types before it', async () => {
    const request = await startReply('Frames')
    writeChatFrame(request.reply, { content: 'one' })
    await waitForTexts(['Frames', 'one'])

    await holdFrames(browser)
    try {
      writeChatFrame(request.reply, { content: ' two' })
      writeChatFrame(request.reply, { content: ' three' })
      await waitForStoreTexts(['Frames', 'one two three'])
      expect(await editorDoc(browser), 'doc before the frame').toBe(`Frames${SECTION_BREAK}one`)

      // The write-back of the key takes the doc: it must hold the tokens.
      await setCaret(browser, await docPos(browser, 'Frames', 'Frames'.length))
      await typeKeys(browser, '?')
      await waitForTexts(['Frames?', 'one two three'])
    } finally {
      await releaseFrames(browser)
    }

    // The frame of the tokens found nothing to add.
    expect(await editorDoc(browser), 'doc after the frame').toBe(`Frames?${SECTION_BREAK}one two three`)
    expect(await writeBacksOfToken(request, ' four', ['Frames?', 'one two three four']), 'write-backs of the next token').toBe(0)

    endReply(request)
    await waitForThread(browser, [
      { role: 'user', text: 'Frames?' },
      { role: 'agent', text: 'one two three four' },
      { role: 'user', text: '' },
    ])
    await waitForTexts(['Frames?', 'one two three four', ''])
    await waitForSaved('one two three four')
  })

  // The editor takes its new doc from the store at the end of a reply. The
  // tokens that still wait for their frame are in that doc already.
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
