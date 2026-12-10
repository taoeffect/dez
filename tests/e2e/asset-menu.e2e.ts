import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ShownPicture } from '../../src/model/chat/shownPictures'
import { toolBlockText } from '../../src/model/chat/toolBlocks'
import { startApp, type RunningApp } from './harness/app'
import { consoleErrors, pointerRightClickAt, resetConsoleErrors, screenshotOnFailure, waitFor, waitForValue } from './harness/dom'
import { linkedDropDir } from './harness/drops'
import { appFilePath, mediaTempDir, seedAppState, writeTestFile } from './harness/fixtures'
import { shownImages, solidPng } from './harness/images'
import { NOT_A_CLIP, WEBM_VIDEO, clipTag, problemCards, shownPlayers, silentWav, startClipServer, type ClipServer } from './harness/media'
import { menuRecord, recordAssetMenus, resetMenuRecord, type AssetMenu } from './harness/menus'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { assetPartPoint, editorDoc, editorSelection, focusEditor, focusedArea, hideAssetToolbars, openSeededConversation, setCaret } from './harness/thread'
import { intermediateInvokeBlock, pressToolChip, toolPanelPictures } from './harness/toolChips'

// The asset menu, driven through the real app: a right-click on an image
// (or on its "Image not found" box) or on a player asks
// `dez.controller/menu/popupAsset` for the native menu with "Reveal in File
// Manager", with the asset's file: the stored image, the linked image, the
// saved clip, or the clip's temp copy, also when this computer cannot play
// it. A missing image, a clip that plays from its URL only, and a clip
// whose file is gone give no file (the item is disabled). The menu has
// "Export…" too, with what it copies: the file, or the URL of a clip that
// plays from its URL; an asset whose bytes are gone gives nothing (the item
// is disabled). An image or a clip that the chip of an intermediate call
// hides gives the same menu in the open panel of the chip, and so does the
// copy of a picture that a tool showed its model, with no id. The click
// cancels the webview's own menu, and it leaves the editor's selection,
// focus, and doc alone. Text, and the text of a clock's tooltip, keep the
// webview's own menu.
//
// WebDriver cannot drive a native menu or the save dialog, so an SBP filter
// stops each `popupAsset` call and records its request
// (`src/controller/menu.test.ts` covers the menu that the selector builds,
// and `src/controller/exportAsset.test.ts` the Export). A real right-click
// is sent only where the page cancels the menu: elsewhere the webview opens
// its own menu, which WebDriver cannot close, so the spec sends a
// `contextmenu` event there. The backend's copy of an Export writes only to
// a file that the user picked in the save dialog: the spec checks that it
// refuses any other file.
//
// One app session serves the whole file.

const HOUR_MS = 60 * 60 * 1000
const TONE = silentWav(2)
const PNG = solidPng(40, 24, [40, 120, 220])
const SHEET_PNG = solidPng(64, 16, [40, 90, 220])

/** The editor's main selection, and where the focus is. */
interface EditorState {
  anchor: number
  head: number
  focus: string
  doc: string
}

describe('asset menu', () => {
  let app: RunningApp
  let browser: E2EBrowser
  let clips: ClipServer
  let linkedDir: string

  async function editorState (): Promise<EditorState> {
    return { ...await editorSelection(browser), focus: await focusedArea(browser), doc: await editorDoc(browser) }
  }

  // Right-clicks the element `part` of each asset of `asset`, in doc order,
  // and checks that each click asked for the menu `menus[index]`, canceled
  // the webview's menu, and left the editor as `before` had it. The pointer
  // comes from off the assets, and the click waits until no image toolbar
  // shows: the toolbar of a small image hangs over the line below, and it
  // takes clicks for a moment after the pointer leaves its image. With
  // `corner`, the click is near the top-left corner of the part, where no
  // toolbar is: the toolbar of a small image covers its center, and
  // `pointerRightClickAt` also gives a click there (its doc comment).
  async function expectMenus (asset: string, part: (index: number) => string, menus: AssetMenu[], before: EditorState, corner = false): Promise<void> {
    for (const [index, menu] of menus.entries()) {
      await resetMenuRecord(browser)
      await hideAssetToolbars(browser)
      const center = await assetPartPoint(browser, asset, index, part(index))
      const point = corner ? await browser.execute((wantedAsset: string, at: number, wantedPart: string) => {
        const box = document.querySelectorAll(`.cm-content ${wantedAsset}`)[at]?.querySelector(wantedPart)?.getBoundingClientRect()
        if (!box) throw new Error(`expectMenus: no ${wantedPart} in ${wantedAsset} ${at}`)
        return { x: box.left + 3, y: box.top + 3 }
      }, asset, index, part(index)) : center
      await pointerRightClickAt(browser, point)
      await waitForValue(browser, `menu of ${asset} ${index}`, () => menuRecord(browser), { menus: [menu], canceled: [true] })
      expect(await editorState(), `editor after a right-click on ${asset} ${index}`).toStrictEqual(before)
    }
  }

  beforeAll(async () => {
    clips = await startClipServer({ 'tone.wav': { type: 'audio/wav', bytes: TONE } })
    linkedDir = await linkedDropDir('asset-menu')
    app = await startApp()
    try {
      await seedAppState(app.home)
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
    await recordAssetMenus(browser)
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
    await resetMenuRecord(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
  })

  afterAll(async () => {
    if (browser) await destroySession(browser)
    await app?.stop()
    await clips?.stop()
    if (linkedDir) await fs.promises.rm(linkedDir, { recursive: true, force: true })
  })

  it('pops up the menu with the file of a stored or a linked image, and with no file for a missing image', async () => {
    const stored = await writeTestFile(appFilePath(app.home, 'assets', 'images', 'stored.png'), PNG)
    const missing = appFilePath(app.home, 'assets', 'images', 'missing.png')
    const linked = await writeTestFile(path.join(linkedDir, 'linked.png'), PNG)
    const text = `Images:\n![id=a](${stored})\n![id=b](${missing})\n![id=c](${linked})\nEnd of the images.`
    await openSeededConversation(browser, app.home, 'asset-menu-images', [{ role: 'user', text }])
    await waitForValue(browser, 'shown images', () => shownImages(browser), [
      { alt: 'stored.png', width: 40, height: 24 },
      { alt: 'linked.png', width: 40, height: 24 },
    ])
    await waitFor(browser, '.cm-content .dez-image-missing')

    // A selection in the text: a right-click that moved the caret would end
    // it.
    await focusEditor(browser)
    await setCaret(browser, 0, 'Images'.length)
    const before = await editorState()
    expect(before).toMatchObject({ anchor: 0, head: 6, focus: 'editor' })

    await expectMenus('.dez-image', () => ':scope > *', [
      { file: stored, export: { id: 'a', kind: 'image', source: { kind: 'file', path: stored, linked: false } } },
      { file: null, export: null },
      { file: linked, export: { id: 'c', kind: 'image', source: { kind: 'file', path: linked, linked: true } } },
    ], before, true)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('pops up the menu with the file of a saved clip or a temp copy, and with no file for a clip that has none here', async () => {
    const expires = new Date(Date.now() + HOUR_MS).toISOString()
    const url = clips.clipUrl('tone.wav')
    // The temp copies are new files, so the cleanup of old ones leaves them.
    const temp = await writeTestFile(path.join(mediaTempDir(app.home), 'menu-copy.wav'), TONE)
    const saved = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'video', 'menu-saved.webm'), WEBM_VIDEO)
    const unplayable = await writeTestFile(path.join(mediaTempDir(app.home), 'menu-text.webm'), NOT_A_CLIP)
    const gone = path.join(mediaTempDir(app.home), 'menu-gone.wav')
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
    await openSeededConversation(browser, app.home, 'asset-menu-clips', [
      { role: 'user', text: 'Make clips' },
      { role: 'agent', text: reply },
      { role: 'user', text: 'Thanks' },
    ])
    // The menu of a clip whose file is gone is known only after the read of
    // the file failed, and that of a file that cannot play is known after
    // its media error.
    const playing = { available: true, seconds: 2 }
    const notPlaying = { available: false, seconds: null }
    await waitForValue(browser, 'players', async () => (await shownPlayers(browser)).map(({ available, seconds }) => ({ available, seconds })), [
      notPlaying, notPlaying, playing, playing, playing,
    ])
    expect((await problemCards(browser)).map((card) => card.cause)).toStrictEqual(['cannot-play', 'gone'])

    await focusEditor(browser)
    const doc = await editorDoc(browser)
    await setCaret(browser, doc.length - 'Thanks'.length, doc.length)
    const before = await editorState()
    expect(before.focus).toBe('editor')

    // The card of a clip that does not play, the time of an audio clip, and
    // the picture of a video. The clip that this computer cannot play
    // exports its file; the clip that plays from its URL exports the URL.
    const parts = ['.media-player__unavailable', '.media-player__unavailable', '.media-player__time', '.media-player__time', '.media-player__video']
    const fileExport = (id: string, kind: 'audio' | 'video', file: string): AssetMenu => ({ file, export: { id, kind, source: { kind: 'file', path: file, linked: false } } })
    await expectMenus('.media-player', (index) => parts[index], [
      fileExport('a', 'video', unplayable),
      { file: null, export: null },
      { file: null, export: { id: 'c', kind: 'audio', source: { kind: 'url', url, type: 'audio/wav' } } },
      fileExport('d', 'audio', temp),
      fileExport('e', 'video', saved),
    ], before)

    // Only the two clips that do not play gave errors, in either order: the
    // media error of the file that cannot play and the failed play copy of
    // it, and the failed read of the file that is gone.
    expect([...await consoleErrors(browser)].sort()).toStrictEqual([
      expect.stringMatching(/^Failed to make the play copy of a clip: ffmpeg ended with the error code -?\d+\./),
      expect.stringMatching(/^\[MediaPlayer\] The clip did not load; media error code: [34]$/),
      '[MediaPlayer] The file of the clip could not be read',
    ])
  })

  it('pops up the menu with the file of a hidden image and of a hidden clip in the open panel of their chip', async () => {
    const jobId = 'j-menu'
    const stored = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'images', 'menu-hidden.png'), PNG)
    const saved = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'audio', 'menu-hidden.wav'), TONE)
    const reply = [
      intermediateInvokeBlock('call_menu', jobId),
      `![id=a|tool=model_invoke|hidden=${jobId}](${stored})`,
      `<dez:audio id="b" type="audio/wav" src="${saved}" tool="model_invoke" hidden="${jobId}"/>`,
      'Done',
    ].join('\n\n')
    await openSeededConversation(browser, app.home, 'asset-menu-hidden', [
      { role: 'user', text: 'Make drafts' },
      { role: 'agent', text: reply },
      { role: 'user', text: 'Thanks' },
    ])
    expect(await shownImages(browser)).toStrictEqual([])
    expect(await shownPlayers(browser)).toStrictEqual([])

    await pressToolChip(browser, 0)
    await waitForValue(browser, 'image in the panel', () => shownImages(browser), [{ alt: 'menu-hidden.png', width: 40, height: 24 }])
    await waitForValue(browser, 'player in the panel', async () => (await shownPlayers(browser)).map(({ available, seconds }) => ({ available, seconds })), [{ available: true, seconds: 2 }])

    await focusEditor(browser)
    const doc = await editorDoc(browser)
    await setCaret(browser, doc.length - 'Thanks'.length, doc.length)
    const before = await editorState()
    expect(before.focus).toBe('editor')

    await expectMenus('.dez-image', () => ':scope > *', [
      { file: stored, export: { id: 'a', kind: 'image', source: { kind: 'file', path: stored, linked: false } } },
    ], before, true)
    await expectMenus('.media-player', () => '.media-player__time', [
      { file: saved, export: { id: 'b', kind: 'audio', source: { kind: 'file', path: saved, linked: false } } },
    ], before)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('pops up the menu with the copy of a picture that a tool showed its model, and with no file for a copy that is gone', async () => {
    const sheet: ShownPicture = { file: 'menu-sheet.png', label: 'The frame sheet of the video clip @a.', width: 64, height: 16, bytes: SHEET_PNG.length }
    const gone: ShownPicture = { file: 'menu-gone.png', label: 'The sound picture of the video clip @a.', width: 64, height: 16, bytes: SHEET_PNG.length }
    const copy = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'views', sheet.file), SHEET_PNG)
    const block = toolBlockText({ id: 'call_view', name: 'asset_view', status: 'success', arguments: { assets: '@a' }, result: 'Showed the pictures.', pictures: [sheet, gone] })
    await openSeededConversation(browser, app.home, 'asset-menu-pictures', [
      { role: 'user', text: 'Look at @a' },
      { role: 'agent', text: `${block}\n\nIt is blue.` },
      { role: 'user', text: 'Thanks' },
    ])
    await pressToolChip(browser, 0)
    await waitForValue(browser, 'pictures in the panel', () => toolPanelPictures(browser, 0), [
      { label: sheet.label, size: '64x16' },
      { label: gone.label, size: 'missing' },
    ])

    await focusEditor(browser)
    const doc = await editorDoc(browser)
    await setCaret(browser, doc.length - 'Thanks'.length, doc.length)
    const before = await editorState()
    expect(before.focus).toBe('editor')

    await expectMenus('.dez-image', () => ':scope > *', [
      { file: copy, export: { id: null, kind: 'image', source: { kind: 'file', path: copy, linked: false } } },
      { file: null, export: null },
    ], before, true)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('leaves the webview\'s menu on text and on the text of a clock\'s tooltip', async () => {
    const expires = new Date(Date.now() + HOUR_MS).toISOString()
    const temp = await writeTestFile(path.join(mediaTempDir(app.home), 'menu-tooltip.wav'), TONE)
    await openSeededConversation(browser, app.home, 'asset-menu-text', [
      { role: 'user', text: 'Plain words' },
      { role: 'agent', text: clipTag('audio', { id: 'a', type: 'audio/wav', src: temp, expires }) },
      { role: 'user', text: '' },
    ])
    await waitFor(browser, '.cm-content .media-player .media-player__tooltip--selectable .media-player__tooltip-text')

    // Whether a `contextmenu` event on each place was not canceled, so that
    // the webview's own menu would open. The tooltip is in the DOM also
    // while it is closed.
    const notCanceled = await browser.execute(() => {
      const line = Array.from(document.querySelectorAll('.cm-content .cm-line')).find((el) => el.textContent === 'Plain words')
      const tooltipText = document.querySelector('.cm-content .media-player__tooltip--selectable .media-player__tooltip-text')
      return [line, tooltipText].map((target) => {
        if (!target) throw new Error('no line or no tooltip text')
        return target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
      })
    })
    expect(notCanceled).toStrictEqual([true, true])
    expect(await menuRecord(browser)).toStrictEqual({ menus: [], canceled: [false, false] })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  // The webview can call the command of an Export with any path. Only the
  // save dialog of the Export adds a path to the fs scope, and the
  // command checks that scope.
  it('copies no file to a place that the user did not pick in the save dialog', async () => {
    const stored = await writeTestFile(appFilePath(app.home, 'assets', 'images', 'export-source.png'), PNG)
    const targets = [path.join(app.home, 'exported.png'), path.join(linkedDir, 'exported.png')]
    for (const target of targets) {
      const error = await browser.execute(async (source: string, to: string) => {
        const sbp = Reflect.get(window, 'sbp') as (selector: string, ...args: unknown[]) => Promise<unknown>
        try {
          await sbp('dez.native/exportFile', source, to)
          return null
        } catch (err) {
          return String(err)
        }
      }, stored, target)
      expect(error, target).toBe('Dez can export only to a file that the user picked in the save dialog')
      expect(fs.existsSync(target), target).toBe(false)
    }
  })

  // macOS selects the word next to the pointer at a context click, before
  // its `contextmenu` event; that selection starts with `selectstart`.
  // Linux makes no such selection, so the spec sends the event.
  it('cancels the selection that a context click starts on an image or a player, but not in a clock\'s tooltip', async () => {
    const expires = new Date(Date.now() + HOUR_MS).toISOString()
    const stored = await writeTestFile(appFilePath(app.home, 'assets', 'images', 'select.png'), PNG)
    const temp = await writeTestFile(path.join(mediaTempDir(app.home), 'menu-select.wav'), TONE)
    await openSeededConversation(browser, app.home, 'asset-menu-select', [
      { role: 'user', text: `See ![id=a](${stored})` },
      { role: 'agent', text: clipTag('audio', { id: 'b', type: 'audio/wav', src: temp, expires }) },
      { role: 'user', text: '' },
    ])
    await waitForValue(browser, 'shown images', () => shownImages(browser), [{ alt: 'select.png', width: 40, height: 24 }])
    await waitFor(browser, '.cm-content .media-player .media-player__tooltip--selectable .media-player__tooltip-text')

    // The targets: the image, the player's time, and the text of the
    // clock's tooltip, which can be selected. A `selectstart` event on text
    // targets the text node.
    const notCanceled = await browser.execute(() => {
      const image = document.querySelector('.cm-content .dez-image__img')
      const time = document.querySelector('.cm-content .media-player__time')
      const tooltipText = document.querySelector('.cm-content .media-player__tooltip--selectable .media-player__tooltip-text')?.firstChild
      return [image, time, tooltipText].map((target) => {
        if (!target) throw new Error('no image, no time, or no tooltip text')
        return target.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))
      })
    })
    expect(notCanceled).toStrictEqual([false, false, true])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })
})
