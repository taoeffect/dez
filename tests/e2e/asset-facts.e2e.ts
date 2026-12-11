import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { toolBlockText } from '../../src/model/chat/toolBlocks'
import type { ShownPicture } from '../../src/model/chat/shownPictures'
import { earlierReplyTexts } from '../../src/view/earlierReplyLabel'
import { startApp, type RunningApp } from './harness/app'
import { consoleErrors, elementCenter, movePointer, pointerClickAt, resetConsoleErrors, screenshotOnFailure, waitFor, waitForValue, type Point } from './harness/dom'
import { appFilePath, mediaTempDir, seedAppState, writeTestFile } from './harness/fixtures'
import { shownFontCards, storedFontTag } from './harness/fonts'
import { shownImages, solidPng } from './harness/images'
import { NOT_A_CLIP, WEBM_VIDEO, clipTag, problemCards, shownPlayers, silentWav, startClipServer, type ClipServer } from './harness/media'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { assetModelLabels, assetPartPoint, closeToasts, editorSelection, focusEditor, focusedArea, openSeededConversation, setCaret } from './harness/thread'
import { pressToolChip, toolPanelPictures } from './harness/toolChips'

// The facts of an asset in its hover toolbar, driven through the real app:
// next to the id badge, an image shows its pixels, its format, and the size
// of its file; a clip shows its length, its format, and the size of its
// file. A fact that Dez does not know is left out: a clip that plays from
// its URL has no file size here, and a clip that this computer cannot play
// has no length. A missing image and a clip whose file is gone show no
// facts. After the facts, the toolbar names the model that made the asset,
// and then tells when a job of an earlier reply made it. A picture that a
// tool showed its model, in the panel of its chip, has a toolbar with its
// facts and a magnifier only: it is no asset. A click on the id badge
// copies the mention of the asset (`@` and the id), and a toast at the
// bottom left tells it.
//
// One app session serves the whole file.

const HOUR_MS = 60 * 60 * 1000
// 16044 bytes: 2 s at 8000 one-byte samples a second, and the header.
const TONE = silentWav(2)
const PNG = solidPng(40, 24, [40, 120, 220])
const SHEET_PNG = solidPng(64, 16, [40, 90, 220])
// Wider than the toolbar of an image, which then stays on the image.
const WIDE_PNG = solidPng(240, 120, [200, 80, 60])
const FONT_FILE = 'NotoSansHebrew-Regular.ttf'
const FONT_NAME = 'Noto Sans Hebrew Regular'

describe('asset facts', () => {
  let app: RunningApp
  let browser: E2EBrowser
  let clips: ClipServer

  // The items of the toolbar of each asset (`.dez-image` or
  // `.media-player`), in doc order, as `<class>` or `<class>: <text>` for
  // the facts: those of each pill of an image's toolbar (its info, then its
  // actions). The tooltip of a player's badge is no item: it takes no room.
  async function toolbars (asset: string): Promise<string[][]> {
    return browser.execute((selector: string) => Array.from(
      document.querySelectorAll(`.cm-content ${selector}`),
      (element) => Array.from(
        element.querySelectorAll('.dez-image__overlay, .media-player__overlay'),
        (toolbar) => Array.from(toolbar.children, (item) => {
          const name = item.classList[0] ?? item.localName
          return name.endsWith('__facts') ? `${name}: ${item.textContent ?? ''}` : name
        }),
      ).flat().filter((item) => !item.startsWith('media-player__tooltip')),
    ), asset)
  }

  // Whether the facts of the asset at `index` show in its toolbar while the
  // pointer is on the asset: the toolbar is fully opaque, and the facts are
  // inside it and in the asset's box.
  async function factsShown (asset: string, index: number): Promise<boolean> {
    return browser.execute((selector: string, at: number) => {
      const element = document.querySelectorAll(`.cm-content ${selector}`)[at]
      const toolbar = element?.querySelector('.dez-image__overlay, .media-player__overlay')
      const facts = toolbar?.querySelector('.dez-image__facts, .media-player__facts')?.getBoundingClientRect()
      const box = element?.getBoundingClientRect()
      if (!toolbar || !facts || !box) return false
      const bar = toolbar.getBoundingClientRect()
      const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left && inner.right <= outer.right
        && inner.top >= outer.top && inner.bottom <= outer.bottom
      return getComputedStyle(toolbar).opacity === '1' && facts.width > 0 && inside(facts, bar) && inside(bar, box)
    }, asset, index)
  }

  // The model tooltip that shows (of an image, a CodeMirror tooltip, or of
  // a player): its title, its lines, and whether each line is on a row of
  // its own.
  async function modelTooltips (): Promise<Array<{ title: string, lines: string[], rows: boolean }>> {
    return browser.execute(() => {
      const read = (tip: Element, titleClass: string, lineClass: string) => {
        const lines = Array.from(tip.querySelectorAll(lineClass))
        const tops = lines.map((line) => line.getBoundingClientRect().top)
        return {
          title: tip.querySelector(titleClass)?.textContent ?? '',
          lines: lines.map((line) => line.textContent ?? ''),
          rows: tops.every((top, index) => index === 0 || top > tops[index - 1]),
        }
      }
      return [
        ...Array.from(document.querySelectorAll('.cm-tooltip.dez-image-tooltip'), (tip) => read(tip, '.dez-image-tooltip__title', '.dez-image-tooltip__line')),
        ...Array.from(document.querySelectorAll('.cm-content .media-player__tooltip[data-open]'), (tip) => read(tip, '.media-player__tooltip-title', '.media-player__tooltip-line')),
      ]
    })
  }

  // The notice tooltip that shows (of an image, a CodeMirror tooltip, or
  // of a player): its title and its text.
  async function noticeTooltips (): Promise<Array<{ title: string, text: string }>> {
    return browser.execute(() => [
      ...Array.from(document.querySelectorAll('.cm-tooltip.dez-image-tooltip'), (tip) => ({
        title: tip.querySelector('.dez-image-tooltip__title')?.textContent ?? '',
        text: tip.querySelector('.dez-image-tooltip__text')?.textContent ?? '',
      })),
      ...Array.from(document.querySelectorAll('.cm-content .media-player__tooltip[data-open]'), (tip) => ({
        title: tip.querySelector('.media-player__tooltip-title')?.textContent ?? '',
        text: tip.querySelector('.media-player__tooltip-text')?.textContent ?? '',
      })),
    ])
  }

  // The look of the id badge `id` of the first asset `asset` of the editor:
  // whether it has a fill and a bevel (an inset shadow), its pointer, and
  // its size.
  async function idLook (asset: string, id: string): Promise<{ filled: boolean, bevel: boolean, cursor: string, width: number, height: number }> {
    return browser.execute((wantedAsset: string, wantedId: string) => {
      const badge = document.querySelector(`.cm-content ${wantedAsset} ${wantedId}`)
      if (!badge) throw new Error(`idLook: no ${wantedId} in ${wantedAsset}`)
      const style = getComputedStyle(badge)
      const { width, height } = badge.getBoundingClientRect()
      return { filled: style.backgroundColor !== 'rgba(0, 0, 0, 0)', bevel: style.boxShadow !== 'none', cursor: style.cursor, width, height }
    }, asset, id)
  }

  // Whether the toolbar pill of the id badge `id` of the first asset
  // `asset` shows, fully opaque and in its place.
  async function idShown (asset: string, id: string): Promise<boolean> {
    return browser.execute((wantedAsset: string, wantedId: string) => {
      const pill = document.querySelector(`.cm-content ${wantedAsset} ${wantedId}`)?.closest('.dez-image__overlay, .media-player__overlay')
      return pill != null && getComputedStyle(pill).opacity === '1' && getComputedStyle(pill).transform === 'none'
    }, asset, id)
  }

  // WebDriver cannot read the system clipboard: the page's clipboard writes
  // go into a list in its place, until `restoreClipboard`.
  async function recordClipboard (): Promise<void> {
    await browser.execute(() => {
      const copies: string[] = []
      Reflect.set(window, '__e2eCopies', copies)
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => { copies.push(text) } })
    })
  }

  async function recordedCopies (): Promise<string[]> {
    return browser.execute(() => [...Reflect.get(window, '__e2eCopies') as string[]])
  }

  async function restoreClipboard (): Promise<void> {
    await browser.execute(() => {
      Reflect.deleteProperty(navigator.clipboard, 'writeText')
      Reflect.deleteProperty(window, '__e2eCopies')
    })
  }

  // The toasts that show (not those that close): the pocket of each, its
  // variant, and its text.
  async function shownToasts (): Promise<Array<{ pocket: string, variant: string, message: string }>> {
    return browser.execute(() => Array.from(document.querySelectorAll('.toast-card:not(.toast-card--closing)'), (card) => ({
      pocket: /toast-pocket--(\S+)/.exec(card.closest('.toast-pocket')?.className ?? '')?.[1] ?? '',
      variant: ['default', 'success', 'warning', 'error'].find((variant) => card.classList.contains(`toast-card--${variant}`)) ?? '',
      message: card.querySelector('.toast-message')?.textContent ?? '',
    })))
  }

  beforeAll(async () => {
    clips = await startClipServer({ 'tone.wav': { type: 'audio/wav', bytes: TONE } })
    app = await startApp()
    try {
      await seedAppState(app.home)
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
  })

  afterAll(async () => {
    if (browser) await destroySession(browser)
    await app?.stop()
    await clips?.stop()
  })

  it('shows the pixels, the format, and the file size of an image between its id and its buttons, and no facts or magnifier for a missing image', async () => {
    const stored = await writeTestFile(appFilePath(app.home, 'assets', 'images', 'facts.png'), PNG)
    const missing = appFilePath(app.home, 'assets', 'images', 'facts-missing.png')
    await openSeededConversation(browser, app.home, 'asset-facts-images', [{ role: 'user', text: `Images:\n![id=a](${stored})\n![id=b](${missing})\nEnd.` }])
    await waitForValue(browser, 'shown images', () => shownImages(browser), [{ alt: 'facts.png', width: 40, height: 24 }])
    await waitFor(browser, '.cm-content .dez-image-missing')

    // The file size comes in after the image loaded.
    expect(PNG.length).toBeLessThan(1024)
    await waitForValue(browser, 'image toolbars', () => toolbars('.dez-image'), [
      ['dez-image__id', `dez-image__facts: 40 × 24 · PNG · ${PNG.length} B`, 'dez-image__zoom', 'dez-image__trash'],
      ['dez-image__id', 'dez-image__trash'],
    ])

    // The image is narrower than its toolbar: the info goes under the
    // actions and hangs out on the right; the facts are still in it.
    await movePointer(browser, await elementCenter(browser, '.cm-content .dez-image__img'))
    await waitForValue(browser, 'toolbar of the image in place', () => browser.execute(() => {
      const info = document.querySelector('.cm-content .dez-image__info')
      return info !== null && getComputedStyle(info).opacity === '1' && getComputedStyle(info).transform === 'none'
    }), true)
    expect(await browser.execute(() => {
      const facts = document.querySelector('.cm-content .dez-image__facts')?.getBoundingClientRect()
      const info = document.querySelector('.cm-content .dez-image__info')?.getBoundingClientRect()
      return facts !== undefined && info !== undefined && facts.width > 0
        && facts.left >= info.left && facts.right <= info.right
    })).toBe(true)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('shows the length, the format, and the file size of a clip after its id, each when known, and no facts for a clip that is gone', async () => {
    const expires = new Date(Date.now() + HOUR_MS).toISOString()
    const url = clips.clipUrl('tone.wav')
    // The temp copies are new files, so the cleanup of old ones leaves them.
    const temp = await writeTestFile(path.join(mediaTempDir(app.home), 'facts-copy.wav'), TONE)
    const saved = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'video', 'facts-saved.webm'), WEBM_VIDEO)
    const unplayable = await writeTestFile(path.join(mediaTempDir(app.home), 'facts-text.webm'), NOT_A_CLIP)
    const gone = path.join(mediaTempDir(app.home), 'facts-gone.wav')
    // The two clips that do not play come first. The editor draws only the
    // lines near its view, and the box of a video is tall until its load
    // fails: after the clips that play, the video that cannot play is below
    // the view, where the editor does not draw it. Here its low card and
    // the card of the clip that is gone leave room for all five players.
    const reply = [
      clipTag('video', { id: 'a', type: 'video/webm', src: unplayable, expires }),
      clipTag('audio', { id: 'b', type: 'audio/wav', src: gone, expires }),
      clipTag('audio', { id: 'c', type: 'audio/wav', src: url, url, expires }),
      clipTag('audio', { id: 'd', type: 'audio/wav', src: temp, expires }),
      clipTag('video', { id: 'e', type: 'video/webm', src: saved }),
    ].join('\n\n')
    await openSeededConversation(browser, app.home, 'asset-facts-clips', [
      { role: 'user', text: 'Make clips' },
      { role: 'agent', text: reply },
      { role: 'user', text: 'Thanks' },
    ])
    const playing = { available: true, seconds: 2 }
    const notPlaying = { available: false, seconds: null }
    await waitForValue(browser, 'players', async () => (await shownPlayers(browser)).map(({ available, seconds }) => ({ available, seconds })), [
      notPlaying, notPlaying, playing, playing, playing,
    ])
    expect((await problemCards(browser)).map((card) => card.cause)).toStrictEqual(['cannot-play', 'gone'])

    expect(WEBM_VIDEO.length).toBeLessThan(1024)
    await waitForValue(browser, 'player toolbars', () => toolbars('.media-player'), [
      // The computer cannot play it, so it has no length.
      ['media-player__id', `media-player__facts: WebM · ${NOT_A_CLIP.length} B`],
      ['media-player__id'],
      // From its URL: no file here, so no file size.
      ['media-player__id', 'media-player__facts: 0:02 · WAV'],
      ['media-player__id', 'media-player__facts: 0:02 · WAV · 16 KB'],
      ['media-player__id', `media-player__facts: 0:02 · WebM · ${WEBM_VIDEO.length} B`],
    ])

    // Over the picture of a video and beside an audio card, the facts show
    // in the toolbar while the pointer is on the player.
    for (const [index, part] of [[4, '.media-player__video'], [3, '.media-player__time']] as const) {
      await movePointer(browser, await assetPartPoint(browser, '.media-player', index, part))
      await waitForValue(browser, `facts of player ${index} shown`, () => factsShown('.media-player', index), true)
    }

    // Only the two clips that do not play gave errors, in either order: the
    // media error of the file that cannot play and the failed play copy of
    // it, and the failed read of the file that is gone.
    expect([...await consoleErrors(browser)].sort()).toStrictEqual([
      expect.stringMatching(/^Failed to make the play copy of a clip: ffmpeg ended with the error code -?\d+\./),
      expect.stringMatching(/^\[MediaPlayer\] The clip did not load; media error code: [34]$/),
      '[MediaPlayer] The file of the clip could not be read',
    ])
  })

  // A seeded reply holds the marks as a reply of Dez writes them.
  it('names the model that made an image or a clip after the facts, with the model, its provider, and its key in a tooltip', async () => {
    const pasted = await writeTestFile(appFilePath(app.home, 'assets', 'images', 'model-pasted.png'), PNG)
    const made = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'images', 'model-made.png'), PNG)
    const clip = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'video', 'model-made.webm'), WEBM_VIDEO)
    const reply = [
      `![id=b|model=studio/paint](${made})`,
      clipTag('video', { id: 'c', type: 'video/webm', src: clip, model: 'studio/films' }),
      // No mark: the model of the reply made it.
      `![id=d](${made})`,
    ].join('\n\n')
    await openSeededConversation(browser, app.home, 'asset-facts-models', [
      { role: 'user', text: `Draw it as ![id=a](${pasted})` },
      { role: 'agent', text: reply, model: { providerId: 'chat', modelId: 'writer' } },
      { role: 'user', text: 'Thanks' },
    ])
    await waitForValue(browser, 'shown images', async () => (await shownImages(browser)).length, 3)

    const imageFacts = `dez-image__facts: 40 × 24 · PNG · ${PNG.length} B`
    await waitForValue(browser, 'image toolbars', () => toolbars('.dez-image'), [
      // An image of the user names no model.
      ['dez-image__id', imageFacts, 'dez-image__zoom', 'dez-image__trash'],
      ['dez-image__id', imageFacts, 'dez-image__model', 'dez-image__zoom', 'dez-image__trash'],
      ['dez-image__id', imageFacts, 'dez-image__model', 'dez-image__zoom', 'dez-image__trash'],
    ])
    await waitForValue(browser, 'player toolbar', () => toolbars('.media-player'), [
      ['media-player__id', `media-player__facts: 0:02 · WebM · ${WEBM_VIDEO.length} B`, 'media-player__model'],
    ])
    // No provider of this app has these models, so a label shows the id of
    // its model.
    expect(await assetModelLabels(browser)).toStrictEqual([
      { name: 'paint', label: 'Made by paint, Provider: Unknown provider' },
      { name: 'films', label: 'Made by films, Provider: Unknown provider' },
      { name: 'writer', label: 'Made by writer, Provider: Unknown provider' },
    ])

    await movePointer(browser, await assetPartPoint(browser, '.dez-image', 1, '.dez-image__img'))
    await movePointer(browser, await assetPartPoint(browser, '.dez-image', 1, '.dez-image__model'))
    await waitForValue(browser, 'tooltip of the image label', modelTooltips, [
      { title: 'Model that made this image', lines: ['paint', 'Unknown provider', 'studio/paint'], rows: true },
    ])
    await movePointer(browser, await assetPartPoint(browser, '.media-player', 0, '.media-player__card'))
    await movePointer(browser, await assetPartPoint(browser, '.media-player', 0, '.media-player__model'))
    await waitForValue(browser, 'tooltip of the player label', modelTooltips, [
      { title: 'Model that made this video clip', lines: ['films', 'Unknown provider', 'studio/films'], rows: true },
    ])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  // A seeded reply holds the marks as Dez writes the output of a job of an
  // earlier reply.
  it('labels an image or a clip that a job of an earlier reply made after its model, with the job in a tooltip', async () => {
    const made = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'images', 'earlier-made.png'), PNG)
    const clip = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'video', 'earlier-made.webm'), WEBM_VIDEO)
    const reply = [
      `![id=a|tool=model_invoke|model=studio/paint|made-by=j-abcd|earlier-reply=yes](${made})`,
      clipTag('video', { id: 'b', type: 'video/webm', src: clip, model: 'studio/films', madeBy: 'j-efgh', earlierReply: 'yes' }),
      // A job of this reply made it: no label.
      `![id=c|tool=model_invoke|model=studio/paint|made-by=j-ijkl](${made})`,
    ].join('\n\n')
    await openSeededConversation(browser, app.home, 'asset-facts-earlier', [
      { role: 'user', text: 'Draw it' },
      { role: 'agent', text: reply, model: { providerId: 'chat', modelId: 'writer' } },
      { role: 'user', text: 'Thanks' },
    ])
    await waitForValue(browser, 'shown images', async () => (await shownImages(browser)).length, 2)

    const imageFacts = `dez-image__facts: 40 × 24 · PNG · ${PNG.length} B`
    await waitForValue(browser, 'image toolbars', () => toolbars('.dez-image'), [
      ['dez-image__id', imageFacts, 'dez-image__model', 'dez-image__earlier', 'dez-image__zoom', 'dez-image__trash'],
      ['dez-image__id', imageFacts, 'dez-image__model', 'dez-image__zoom', 'dez-image__trash'],
    ])
    await waitForValue(browser, 'player toolbar', () => toolbars('.media-player'), [
      ['media-player__id', `media-player__facts: 0:02 · WebM · ${WEBM_VIDEO.length} B`, 'media-player__model', 'media-player__earlier'],
    ])
    const image = earlierReplyTexts('j-abcd', 'image')
    const video = earlierReplyTexts('j-efgh', 'video')
    expect(await browser.execute(() => Array.from(
      document.querySelectorAll('.cm-content :is(.dez-image__earlier, .media-player__earlier)'),
      (label) => ({ name: label.textContent?.trim() ?? '', label: label.getAttribute('aria-label') }),
    ))).toStrictEqual([
      { name: image.name, label: image.ariaLabel },
      { name: video.name, label: video.ariaLabel },
    ])

    await movePointer(browser, await assetPartPoint(browser, '.dez-image', 0, '.dez-image__img'))
    await movePointer(browser, await assetPartPoint(browser, '.dez-image', 0, '.dez-image__earlier'))
    await waitForValue(browser, 'tooltip of the image label', noticeTooltips, [{ title: image.title, text: image.text }])
    await movePointer(browser, await assetPartPoint(browser, '.media-player', 0, '.media-player__card'))
    await movePointer(browser, await assetPartPoint(browser, '.media-player', 0, '.media-player__earlier'))
    await waitForValue(browser, 'tooltip of the player label', noticeTooltips, [{ title: video.title, text: video.text }])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('shows the facts and a magnifier of a picture that a tool showed its model in the panel of its chip, and no toolbar for a copy that is gone', async () => {
    const sheet: ShownPicture = { file: 'facts-sheet.png', label: 'The frame sheet of the video clip @a.', width: 64, height: 16, bytes: SHEET_PNG.length }
    const gone: ShownPicture = { file: 'facts-gone.png', label: 'The sound picture of the video clip @a.', width: 64, height: 16, bytes: SHEET_PNG.length }
    await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'views', sheet.file), SHEET_PNG)
    const block = toolBlockText({ id: 'call_view', name: 'asset_view', status: 'success', arguments: { assets: '@a' }, result: 'Showed the pictures.', pictures: [sheet, gone] })
    await openSeededConversation(browser, app.home, 'asset-facts-pictures', [
      { role: 'user', text: 'Look at @a' },
      { role: 'agent', text: `${block}\n\nIt is blue.` },
      { role: 'user', text: 'Thanks' },
    ])
    await pressToolChip(browser, 0)
    await waitForValue(browser, 'pictures in the panel', () => toolPanelPictures(browser, 0), [
      { label: sheet.label, size: '64x16' },
      { label: gone.label, size: 'missing' },
    ])
    // No id, no model, and no trash: each request sends the same bytes.
    await waitForValue(browser, 'picture toolbars', () => toolbars('.dez-image'), [
      [`dez-image__facts: 64 × 16 · PNG · ${SHEET_PNG.length} B`, 'dez-image__zoom'],
      [],
    ])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('copies the mention of an image, a font, or a clip on a click on its id, and tells it in a toast at the bottom left for 3 seconds', async () => {
    const expires = new Date(Date.now() + HOUR_MS).toISOString()
    const image = await writeTestFile(appFilePath(app.home, 'assets', 'images', 'copy-id.png'), WIDE_PNG)
    const clip = await writeTestFile(path.join(mediaTempDir(app.home), 'copy-id.wav'), TONE)
    const font = await storedFontTag(app.home, 'c', FONT_FILE, 'copy-id.ttf', FONT_NAME)
    await openSeededConversation(browser, app.home, 'asset-facts-copy-id', [
      { role: 'user', text: `Assets:\n![id=a](${image})\n${font}` },
      { role: 'agent', text: clipTag('audio', { id: 'b', type: 'audio/wav', src: clip, expires }) },
      { role: 'user', text: 'Thanks' },
    ])
    await waitForValue(browser, 'shown images', async () => (await shownImages(browser)).map((shown) => shown.alt), ['copy-id.png'])
    // A sample that comes in adds a magnifier to the toolbar of the card.
    await waitForValue(browser, 'font cards', async () => (await shownFontCards(browser)).map((card) => ({ id: card.id, settled: card.state !== 'pending' })), [{ id: 'c', settled: true }])
    await waitForValue(browser, 'players', async () => (await shownPlayers(browser)).map(({ id, available }) => ({ id, available })), [{ id: 'b', available: true }])
    await focusEditor(browser)
    await setCaret(browser, 3)
    const selection = await editorSelection(browser)
    await closeToasts(browser)
    await recordClipboard()
    try {
      // [what, its asset, the part that the pointer goes on first, its id badge, its mention]
      const assets: Array<[string, string, string, string, string]> = [
        ['image', '.dez-image', '.dez-image__img', '.dez-image__id', '@a'],
        ['font card', '.dez-font', '.dez-font__sample', '.dez-image__id', '@c'],
        ['player', '.media-player', '.media-player__card', '.media-player__id', '@b'],
      ]
      const copies: string[] = []
      let idPoint: Point = { x: 0, y: 0 }
      for (const [label, asset, part, id, mention] of assets) {
        await movePointer(browser, await assetPartPoint(browser, asset, 0, part))
        await waitForValue(browser, `id of the ${label} shown`, () => idShown(asset, id), true)
        const rest = await idLook(asset, id)
        expect(rest).toMatchObject({ filled: false, bevel: false, cursor: 'pointer' })

        // On hover the id is a light raised face, with no change of size.
        idPoint = await assetPartPoint(browser, asset, 0, id)
        await movePointer(browser, idPoint)
        await waitForValue(browser, `hover look of the id of the ${label}`, () => idLook(asset, id), { ...rest, filled: true, bevel: true })

        await pointerClickAt(browser, idPoint)
        copies.push(mention)
        await waitForValue(browser, `clipboard after a click on the id of the ${label}`, recordedCopies, copies)
        // The toast of the last copy is gone: one toast shows.
        await waitForValue(browser, `toast after a click on the id of the ${label}`, shownToasts, [
          { pocket: 'bottom-left', variant: 'success', message: `Copied ${mention} to clipboard.` },
        ])
        expect(await focusedArea(browser)).toBe('editor')
        expect(await editorSelection(browser)).toStrictEqual(selection)
      }

      // Two fast clicks copy twice and show one toast, which goes after 3
      // seconds.
      const clickedAt = Date.now()
      await pointerClickAt(browser, idPoint, 2)
      copies.push('@b', '@b')
      await waitForValue(browser, 'clipboard after two fast clicks', recordedCopies, copies)
      expect(await shownToasts()).toStrictEqual([{ pocket: 'bottom-left', variant: 'success', message: 'Copied @b to clipboard.' }])
      await waitForValue(browser, 'toasts after 3 seconds', shownToasts, [])
      expect(Date.now() - clickedAt).toBeGreaterThanOrEqual(3000)
      expect(await focusedArea(browser)).toBe('editor')
      expect(await editorSelection(browser)).toStrictEqual(selection)
    } finally {
      await restoreClipboard()
    }
    expect(await consoleErrors(browser)).toStrictEqual([])
  })
})
