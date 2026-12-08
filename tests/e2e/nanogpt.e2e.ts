import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { click, consoleErrors, resetConsoleErrors, screenshotOnFailure, waitForValue } from './harness/dom'
import { filesIn, newFileIn, storedFileName } from './harness/fixtures'
import { generatedImagesDir, solidPng } from './harness/images'
import { largeVideoClip, MP4_VIDEO, shownPlayers, silentWav, tempClipTag } from './harness/media'
import { expectSendRefused, startMockProviderApp, takeRequest, type MockProviderApp } from './harness/mockProviderApp'
import { answerHeld, mockModelKey, requestForm, type HeldRequest } from './harness/mockServer'
import {
  CHAT_PATH, IMAGE_MODEL, IMAGE_PATH, LYRICS, LYRICS_COST, LYRICS_PATH, lyricsDone, lyricsStatusPath, lyricsSubmitted, mediaFields, MODEL_LISTS, NANO,
  NANO_API_KEY, nanoConfig, RESTYLE, sendThinkingReply, SPEECH, SPEECH_PATH, TRANSCRIBE_PATH, VIDEO_SUBMIT_PATH, videoContentPath, videoDone, videoRunning,
  videoStatusPath, videoSubmitted, WHISPER,
} from './harness/nanogptMock'
import { changeParameterField, closePopup, openPopup, popupOpen, popupView, type ParameterRow } from './harness/parameterPopup'
import type { E2EBrowser } from './harness/session'
import { activeTabId, closeToasts, newTab, openSeededConversation, openToasts, pickModel, pillThinking, pressRolePill, sbpCall, submit, threadSections, waitForThread } from './harness/thread'

// NanoGPT, driven through the real app against a mock of its API
// (`mediaApi: { format: 'nanogpt' }`, `harness/nanogptMock.ts`):
// - a Claude reply with thinking shows the thinking once (the stream
//   gives it twice: in pieces, then whole with its signature), and the
//   cost of the tab is the cost that the stream tells;
// - a video model shows the rows of its list: a row that shows only while
//   a switch is on, and the mark of a required row; a send with no value
//   of a required row is refused;
// - a video request is one POST with the values of the rows and the clip
//   that the message names; the app asks for the state of the job with a
//   GET, downloads the clip of the done job with no key, and shows a
//   player, at the cost of the done job;
// - fetch links: a clip within the 4 MB of an input file goes as a data
//   URL, also when it has a working link; a clip over it goes by its link;
//   a clip over it with no link, with a link that ended, or with a link
//   that ends within an hour is refused before any request; the link is
//   in no toast and in no chat request;
// - a lyrics model writes its song as the reply (a job on `/api/tts`);
// - a transcription sends the clip as a form file to `/api/transcribe`;
// - a speech model sends the text to `/api/v1/audio/speech`, and saves
//   the clip of the answer;
// - an image model sends its request to `/v1/images/generations` (no
//   `/api`), and stores the image of the answer.
//
// Not here: the model that writes down the lyrics of a song
// (`recognize-song`) takes only MP3 or M4A clips, and the clips of the
// e2e tests must be in a format that the CI GStreamer decodes (no MP3).
//
// One app session serves the whole file; each test starts in a new tab. The
// values of the model parameters are kept per model, not per tab: they stay
// from test to test.

// The runs of the video jobs and of the lyrics job, and the end of the
// links of the done video jobs (about 31 hours after the job, as live).
const RESTYLE_RUN = 'vid_restyle'
const LARGE_RUN = 'vid_large'
const LYRICS_RUN = 'lyrics_run'
const CONTENT_EXPIRES = Math.floor(Date.now() / 1000) + 31 * 60 * 60

// A fake link of a clip that another provider made, which no request
// reaches.
const FETCH_URL = 'https://files.example/share/clip-token'
const fetchExpires = (fromNowMs: number) => new Date(Date.now() + fromNowMs).toISOString()
const HOUR_MS = 60 * 60 * 1000

// The image of the image answer.
const MADE_PNG = solidPng(24, 16, [40, 160, 60])

// The text of the refusal of a video clip over the 4 MB of an input file
// of NanoGPT, with the sentence of a clip whose link cannot go.
const tooLargeText = (size: string, linkEnded: boolean) => `The video clip @a is ${size}, and ${RESTYLE.name} takes video clips of at most 3.8 MB.`
  + (linkEnded ? ` ${RESTYLE.name} takes a larger clip by its web address, but that of @a has ended, or ends within an hour.` : '')
  + ' Ask the chat model to make its file smaller (a cut, a smaller picture, or a lower bit rate) with the video tool (`video ffmpeg`), then name the new clip.'

describe('NanoGPT', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  let largeClip: Buffer
  const tabCost = async () => sbpCall(browser, 'dez.model/tabs/costNumbers', await activeTabId(browser))

  beforeAll(async () => {
    setup = await startMockProviderApp(NANO, nanoConfig, {
      heldPaths: [
        CHAT_PATH,
        VIDEO_SUBMIT_PATH,
        videoStatusPath(RESTYLE_RUN),
        videoStatusPath(LARGE_RUN),
        videoContentPath(RESTYLE_RUN, CONTENT_EXPIRES),
        videoContentPath(LARGE_RUN, CONTENT_EXPIRES),
        LYRICS_PATH,
        lyricsStatusPath(LYRICS_RUN),
        TRANSCRIBE_PATH,
        SPEECH_PATH,
        IMAGE_PATH,
      ],
      jsonAnswers: MODEL_LISTS,
    })
    browser = setup.browser
    largeClip = largeVideoClip(setup.app, path.join(setup.app.home, 'clips', 'large.mp4'))
    expect(largeClip.length).toBeGreaterThan(4_000_000)
  })

  beforeEach(async () => {
    await newTab(browser)
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    // A test that fails can leave the popup open.
    if (await popupOpen(browser)) await closePopup(browser)
    await setup.mock.dropOpenReplies(browser)
  })

  afterAll(async () => {
    await setup?.stop()
  })

  // Picks the video model, and gives its required row "Style" the value
  // "Anime". Each test that sends to the video model calls it, so that the
  // test also passes alone (`-t`), or after a failure of an earlier test.
  const storeAnimeStyle = async () => {
    await pickModel(browser, NANO.name, RESTYLE.name)
    await openPopup(browser)
    await changeParameterField(browser, 'style', 'Anime', 'option')
    await waitForValue(browser, 'style row with a value', async () => (await popupView(browser)).rows.at(-1), { name: 'style', label: 'Style', required: true, options: ['Default', 'Anime', 'Film'], picked: 'Anime' })
    await closePopup(browser)
  }

  // Opens a new conversation whose reply holds the video `clip` as `@a`,
  // with the fetch link `fetch`, and the message `message`; picks the
  // video model, and sends the message. Gives the thread before the reply.
  const sendRestyle = async (id: string, clip: Buffer, fetch: { fetchUrl?: string, fetchExpires?: string }, message = 'Restyle @a') => {
    const tag = await tempClipTag(setup.app.home, 'video', 'a', `${id}.mp4`, clip, fetch)
    const thread: Array<{ role: 'user' | 'agent', text: string }> = [
      { role: 'user', text: 'Make a clip' },
      { role: 'agent', text: tag },
      { role: 'user', text: message },
    ]
    await openSeededConversation(browser, setup.app.home, id, thread)
    await pickModel(browser, NANO.name, RESTYLE.name)
    await submit(browser, '')
    return thread
  }

  // Answers the held video submit `submit` with the job `runId`, then the
  // two asks for its state (running, then done at `cost`), then the
  // download of its clip with `MP4_VIDEO`. Checks that each ask for the
  // state carries the key, and that the download does not.
  const runVideoJob = async (submitRequest: HeldRequest, runId: string, cost: number) => {
    answerHeld(submitRequest.reply, 'application/json', videoSubmitted(runId, 0.2))
    const running = await takeRequest(setup, videoStatusPath(runId))
    expect([running.method, running.headers.authorization]).toStrictEqual(['GET', `Bearer ${NANO_API_KEY}`])
    answerHeld(running.reply, 'application/json', videoRunning(runId))
    const done = await takeRequest(setup, videoStatusPath(runId))
    const contentPath = videoContentPath(runId, CONTENT_EXPIRES)
    answerHeld(done.reply, 'application/json', videoDone(runId, contentPath, cost))
    // The clip URL is signed: the key must not go with it.
    const download = await takeRequest(setup, contentPath)
    expect([download.method, download.headers.authorization]).toStrictEqual(['GET', undefined])
    answerHeld(download.reply, 'video/mp4', MP4_VIDEO)
  }

  it('shows the thinking of a Claude reply once, and counts the cost that the stream tells', async () => {
    const thinking = 'The user says hello. I greet them back.'
    await pickModel(browser, NANO.name, NANO.modelName)
    await submit(browser, 'Hello')

    const request = await takeRequest(setup, CHAT_PATH)
    expect(request.headers.authorization).toBe(`Bearer ${NANO_API_KEY}`)
    expect(JSON.parse(request.body)).toMatchObject({ model: NANO.modelId, stream: true, reasoning: { enabled: true }, stream_options: { include_usage: true } })
    sendThinkingReply(request.reply, {
      thinking: ['The user says hello.', ' I greet them back.'],
      text: ['Hi', ' there.'],
      usage: { promptTokens: 12, completionTokens: 40, cacheWrite: 3000, cacheRead: 0, usd: 0.000397 },
    })

    await waitForThread(browser, [
      { role: 'user', text: 'Hello' },
      { role: 'agent', text: 'Hi there.' },
      { role: 'user', text: '' },
    ])
    await pressRolePill(browser, 1, '.dez-role-separator__disclosure')
    await waitForValue(browser, 'open thinking panel', async () => (await pillThinking(browser, 1))?.panelText ?? null, thinking)
    expect(await tabCost()).toEqual({ cost: { usd: 0.000397, requests: 1, unpriced: 0 } })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  // Keep this test before the tests that call `storeAnimeStyle`: it needs
  // no stored value of "Style".
  it('shows the rows of a video model, with a row that shows only while its switch is on and the mark of a required row, and refuses a send with no value of the required row', async () => {
    await pickModel(browser, NANO.name, RESTYLE.name)
    await openPopup(browser)
    const captionsOn: ParameterRow[] = [
      { name: 'captions', label: 'Captions', on: true },
      { name: 'caption_style', label: 'Caption style', options: ['Bold', 'Plain'], picked: 'Bold' },
      { name: 'style', label: 'Style', required: true, options: ['Default', 'Anime', 'Film'], picked: 'Default' },
    ]
    await waitForValue(browser, 'popup of the video model', () => popupView(browser), { headers: ['Model Parameters'], rows: captionsOn, hint: null, reset: true })
    await click(browser, '.provider-settings-popup [data-parameter="captions"]')
    await waitForValue(browser, 'rows with the captions off', async () => (await popupView(browser)).rows, [
      { name: 'captions', label: 'Captions', on: false },
      { name: 'style', label: 'Style', required: true, options: ['Default', 'Anime', 'Film'], picked: 'Default' },
    ])
    await click(browser, '.provider-settings-popup [data-parameter="captions"]')
    await waitForValue(browser, 'rows with the captions on again', async () => (await popupView(browser)).rows, captionsOn)
    await closePopup(browser)

    const tag = await tempClipTag(setup.app.home, 'video', 'a', 'no-style.mp4', MP4_VIDEO)
    const thread: Array<{ role: 'user' | 'agent', text: string }> = [
      { role: 'user', text: 'Make a clip' },
      { role: 'agent', text: tag },
      { role: 'user', text: 'Restyle @a' },
    ]
    await openSeededConversation(browser, setup.app.home, 'nano-no-style', thread)
    await pickModel(browser, NANO.name, RESTYLE.name)
    await submit(browser, '')
    await expectSendRefused(setup, `${RESTYLE.name} needs a value of "Style". Set it under "Model Parameters" in the settings popup (the gear button next to the model picker), then send again.`, thread)
  })

  it('sends a video clip within the limit as a data URL also when it has a link, asks for the state of the job, and shows the clip of the done job at its cost', async () => {
    await storeAnimeStyle()
    const thread = await sendRestyle('nano-restyle', MP4_VIDEO, { fetchUrl: FETCH_URL, fetchExpires: fetchExpires(2 * HOUR_MS) })

    const request = await takeRequest(setup, VIDEO_SUBMIT_PATH)
    expect(request.headers.authorization).toBe(`Bearer ${NANO_API_KEY}`)
    expect(mediaFields(request)).toStrictEqual({ videoDataUrl: { dataType: 'video/mp4', bytes: MP4_VIDEO.length } })
    const fields = Object.entries(JSON.parse(request.body) as Record<string, unknown>).filter(([name]) => name !== 'videoDataUrl')
    expect(Object.fromEntries(fields)).toStrictEqual({ captions: true, caption_style: 'bold', style: 'anime', model: RESTYLE.id, prompt: 'Restyle @a' })
    await runVideoJob(request, RESTYLE_RUN, 0.18)

    await waitForValue(browser, 'sections after the reply', async () => (await threadSections(browser)).length, 5)
    const reply = (await threadSections(browser))[3].text
    expect(reply).toMatch(new RegExp(String.raw`^<dez:video id="b" type="video/mp4" src="[^"]+\.mp4" expires="[^"]+" model="${mockModelKey(NANO, RESTYLE.id)}" job="${RESTYLE_RUN}"/>$`))
    await waitForThread(browser, [...thread, { role: 'agent', text: reply }, { role: 'user', text: '' }])
    await waitForValue(browser, 'player of the video', async () => (await shownPlayers(browser)).filter((player) => player.id === 'b'), [
      { kind: 'video', id: 'b', available: true, source: 'blob', seconds: 2, picture: { width: 48, height: 36 }, clock: 'Not saved', save: 'save' },
    ])
    // The cost of the done job, not the hold of the submit ($0.2).
    expect(await tabCost()).toEqual({ cost: { usd: 0.18, requests: 1, unpriced: 0 } })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('sends a video clip over the limit by its link, saves the clip of the job, and sends the link in no chat request', async () => {
    await storeAnimeStyle()
    const thread = await sendRestyle('nano-large-link', largeClip, { fetchUrl: FETCH_URL, fetchExpires: fetchExpires(2 * HOUR_MS) })

    const request = await takeRequest(setup, VIDEO_SUBMIT_PATH)
    expect(mediaFields(request)).toStrictEqual({ videoUrl: { link: FETCH_URL } })
    await runVideoJob(request, LARGE_RUN, 0.2)
    await waitForValue(browser, 'sections after the reply', async () => (await threadSections(browser)).length, 5)
    const reply = (await threadSections(browser))[3].text
    expect(reply).toMatch(new RegExp(String.raw`^<dez:video id="b" type="video/mp4" src="[^"]+\.mp4" expires="[^"]+" model="${mockModelKey(NANO, RESTYLE.id)}" job="${LARGE_RUN}"/>$`))
    await waitForThread(browser, [...thread, { role: 'agent', text: reply }, { role: 'user', text: '' }])
    expect(await tabCost()).toEqual({ cost: { usd: 0.2, requests: 1, unpriced: 0 } })

    // The chat request holds the request form of each tag: no link.
    await pickModel(browser, NANO.name, NANO.modelName)
    await submit(browser, 'Which clip is longer, @a or @b?')
    const chat = await takeRequest(setup, CHAT_PATH)
    expect(chat.body).toContain('<dez:video id=\\"a\\" type=\\"video/mp4\\"/>')
    expect(chat.body).not.toContain(FETCH_URL)
    expect(chat.body).not.toContain('fetch-')
    sendThinkingReply(chat.reply, { thinking: ['Both are 2 s.'], text: ['They are the same length.'], usage: { promptTokens: 30, completionTokens: 8, cacheWrite: 0, cacheRead: 0, usd: 0.000007 } })
    await waitForValue(browser, 'sections after the chat reply', async () => (await threadSections(browser)).length, 7)
    expect(await openToasts(browser)).toStrictEqual([])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('refuses a video clip over the limit with no link, or with a link that ended or ends within an hour, before any request', async () => {
    await storeAnimeStyle()
    const size = `${(largeClip.length / 1024 ** 2).toFixed(1)} MB`
    for (const [id, fetch, linkEnded] of [
      ['nano-large-plain', {}, false],
      ['nano-large-ended', { fetchUrl: FETCH_URL, fetchExpires: fetchExpires(-HOUR_MS) }, true],
      ['nano-large-ends-soon', { fetchUrl: FETCH_URL, fetchExpires: fetchExpires(HOUR_MS / 2) }, true],
    ] as const) {
      await resetConsoleErrors(browser)
      const thread = await sendRestyle(id, largeClip, fetch)
      // The toast tells the rule and the fix, and holds no link.
      await waitForValue(browser, `error toast of ${id}`, () => openToasts(browser, 'error'), [{ title: 'Request failed', message: tooLargeText(size, linkEnded) }])
      await waitForValue(browser, `thread of ${id} after the refusal`, () => threadSections(browser), thread)
      expect(setup.mock.hasWaitingRequest()).toBe(false)
      await closeToasts(browser)
    }
  })

  it('writes the song of a lyrics model as the reply, from its job on the speech route, at the cost of the submit', async () => {
    const prompt = 'A short song about rain'
    await pickModel(browser, NANO.name, LYRICS.name)
    await submit(browser, prompt)

    const request = await takeRequest(setup, LYRICS_PATH, { model: LYRICS.id, prompt })
    answerHeld(request.reply, 'application/json', lyricsSubmitted(LYRICS_RUN))
    const poll = await takeRequest(setup, lyricsStatusPath(LYRICS_RUN))
    expect(poll.method).toBe('GET')
    answerHeld(poll.reply, 'application/json', lyricsDone('Rain', 'Drops on the window\nSing me to sleep'))

    await waitForThread(browser, [
      { role: 'user', text: prompt },
      { role: 'agent', text: 'Rain\n\nDrops on the window\nSing me to sleep' },
      { role: 'user', text: '' },
    ])
    expect(await tabCost()).toEqual({ cost: { usd: LYRICS_COST, requests: 1, unpriced: 0 } })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('sends the named audio clip to a transcription model as a form file, and writes the transcript as the reply at the cost of the answer', async () => {
    const speech = silentWav(2)
    const tag = await tempClipTag(setup.app.home, 'audio', 'a', 'speech.wav', speech)
    await openSeededConversation(browser, setup.app.home, 'nano-transcribe', [
      { role: 'user', text: 'Make a clip' },
      { role: 'agent', text: tag },
      { role: 'user', text: 'Write down @a' },
    ])
    await pickModel(browser, NANO.name, WHISPER.name)
    await submit(browser, '')

    const request = await takeRequest(setup, TRANSCRIBE_PATH)
    expect(request.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
    // The file has a neutral name: NanoGPT tells it back in its answer.
    expect(await requestForm(request)).toStrictEqual([
      { name: 'model', value: WHISPER.id },
      { name: 'audio', fileName: 'clip.wav', type: 'audio/wav', bytes: speech },
    ])
    // The live form of the answer (2026-12-08), with some fields cut.
    answerHeld(request.reply, 'application/json', JSON.stringify({ transcription: ' Hello from Ben.', metadata: { fileName: 'clip.wav', chargedDuration: 0.1, cost: 0.0001, currency: 'USD', model: WHISPER.id } }))

    await waitForThread(browser, [
      { role: 'user', text: 'Make a clip' },
      { role: 'agent', text: tag },
      { role: 'user', text: 'Write down @a' },
      { role: 'agent', text: 'Hello from Ben.' },
      { role: 'user', text: '' },
    ])
    expect(await tabCost()).toEqual({ cost: { usd: 0.0001, requests: 1, unpriced: 0 } })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('sends the text to a speech model with the voice of its row, and shows the clip of the answer', async () => {
    const text = 'Good morning'
    await pickModel(browser, NANO.name, SPEECH.name)
    await submit(browser, text)

    const request = await takeRequest(setup, SPEECH_PATH, { voice: 'Aria', model: SPEECH.id, input: text })
    answerHeld(request.reply, 'audio/wav', silentWav(2))
    await waitForValue(browser, 'sections after the reply', async () => (await threadSections(browser)).length, 3)
    const reply = (await threadSections(browser))[1].text
    expect(reply).toMatch(new RegExp(String.raw`^<dez:audio id="a" type="audio/wav" src="[^"]+\.wav" expires="[^"]+" model="${mockModelKey(NANO, SPEECH.id)}"/>$`))
    await waitForValue(browser, 'player of the clip', async () => (await shownPlayers(browser)).map((player) => [player.kind, player.id, player.available]), [['audio', 'a', true]])
    // $0.17 for 1000 characters.
    expect(await tabCost()).toEqual({ cost: { usd: 0.00204, requests: 1, unpriced: 0 } })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('sends an image request to the route beside the API, and stores the image of the answer at its cost', async () => {
    const prompt = 'Draw a green box'
    const before = await filesIn(generatedImagesDir(setup.app.home))
    await pickModel(browser, NANO.name, IMAGE_MODEL.name)
    await submit(browser, prompt)

    const request = await takeRequest(setup, IMAGE_PATH, { quality: 'medium', model: IMAGE_MODEL.id, prompt })
    // The live form of the answer (2026-12-08), with some fields cut. Its
    // cost is not the list price ($0.01), so that the test tells the two
    // apart.
    answerHeld(request.reply, 'application/json', JSON.stringify({ created: 1796700000, data: [{ b64_json: MADE_PNG.toString('base64') }], cost: 0.0085, paymentSource: 'USD', remainingBalance: 5 }))
    const name = await newFileIn(browser, generatedImagesDir(setup.app.home), before)
    expect(name).toMatch(storedFileName('png'))
    const file = path.join(generatedImagesDir(setup.app.home), name)
    expect(await fs.promises.readFile(file)).toEqual(MADE_PNG)
    await waitForThread(browser, [
      { role: 'user', text: prompt },
      { role: 'agent', text: `![id=a|model=${mockModelKey(NANO, IMAGE_MODEL.id)}](${file})` },
      { role: 'user', text: '' },
    ])
    expect(await tabCost()).toEqual({ cost: { usd: 0.0085, requests: 1, unpriced: 0 } })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })
})
