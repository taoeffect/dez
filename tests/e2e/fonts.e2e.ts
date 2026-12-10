import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { ASSET_INFO_COLUMNS } from '../../src/model/tools/assetInfo'
import { fontNotViewedText } from '../../src/model/tools/assetView'
import { byteSizeText } from '../../src/utils/byteSize'
import { consoleErrors, elementCenter, movePointer, pointerClick, pointerClickAt, pointerRightClickAt, promptMessage, resetConsoleErrors, screenshotOnFailure, typeKeys, waitForValue } from './harness/dom'
import { dropFiles, dropPoint, linkedDropDir, nativeDrop } from './harness/drops'
import { appFilePath, filesIn, newFileIn, storedFileName, writeTestFile } from './harness/fixtures'
import { fontPreviewPath, fontTag, shippedFont, shownFontCards, storedFontPath, storedFontTag, type ShownFontCard } from './harness/fonts'
import { assetInView, flashedAssets, pressMention, recordFlashes } from './harness/mentions'
import { menuRecord, recordAssetMenus, resetMenuRecord } from './harness/menus'
import { startMockProviderApp, takeRequest, type MockProviderApp } from './harness/mockProviderApp'
import { mockChatPath, mockModelKey, openAiToolCall, requestMessages, sendChatReply, sendToolCalls, toolResult, type MockProvider } from './harness/mockServer'
import type { E2EBrowser } from './harness/session'
import { activeConversationId, assetPartPoint, closeToasts, editorCaret, editorDoc, endedReply, focusEditor, hideAssetToolbars, newTab, openSeededConversation, openToasts, pickModel, scrollEditorToEnd, setCaret, showAssetToolbar, submit } from './harness/thread'
import { zoomFocus, zoomPhase } from './harness/zoom'

// The fonts of a conversation, driven through the real app, with real
// fonts that Dez ships as the fonts of the user:
// - a drop of a font file (HTML5 and native) stores a copy of it in
//   `assets/fonts` and puts a font tag with a new id and the name that the
//   font tells (not the name of its file) at the drop point; a native drop
//   copies a font from a folder where an image would be linked. A file with
//   the name of a font whose bytes are no font gets a warning and no tag. A
//   font is no data file: nothing goes into the work folder;
// - the card of a font shows its id, its name, the facts of its file, and
//   a sample line that the real built-in app dez-font-preview draws in
//   Deno;
// - the magnifier of the card shows the specimen of the font in the zoom,
//   over the conversation view, and Escape gives the keyboard back to the
//   editor; the zoom of a font whose tag has no name has plain labels, and
//   "Font" only as its heading;
// - the trash asks first, then deletes the tag, the font file, and the kept
//   preview of the font in the cache folder;
// - a request sends the tag with its id, its type, and its name, and no
//   path; `asset_info` tells the facts of the font, and `asset_view` and
//   `model_invoke` refuse a font id with a text that tells the model what
//   to do;
// - a mention chip of a font shows its card in the preview box; a press
//   on the chip scrolls the card into view and flashes it; a selection
//   over the card gives it the selected look;
// - a context click on the card asks for the asset menu, whose Export
//   copies the font file.
// No request holds a path of the test HOME (`takeRequest` checks each one).
//
// One app session serves the whole file. Each test has its own tab. After
// a right-click, each later pointer event of the session tells a held
// right button (`pointerRightClickAt`), and no hover preview shows: the
// context click is the last test.

const PROVIDER: MockProvider = { id: 'fonts', name: 'Fonts Mock', modelId: 'fonts-model', modelName: 'Fonts Model' }

// A small font whose preview the real dez-font-preview draws, and the name
// that its own tables tell.
const HEBREW_FILE = 'NotoSansHebrew-Regular.ttf'
const HEBREW_NAME = 'Noto Sans Hebrew Regular'
const HEBREW = shippedFont(HEBREW_FILE)
// An OpenType font, for the native drop.
const MONTSERRAT_FILE = 'Montserrat-Black.otf'
const MONTSERRAT_NAME = 'Montserrat Black'
const MONTSERRAT = shippedFont(MONTSERRAT_FILE)

// The warning of a dropped file with the name of a font whose bytes are no
// font (`showNotAFontToast`, src/view/editor/imageInsert.ts).
const NOT_A_FONT = {
  title: 'Font not added',
  message: 'Dez cannot add Notes.ttf: the file is no TrueType or OpenType font. '
    + 'Dez takes one font in a ttf or otf file, not a font collection (ttc) or a web font (woff, woff2). '
    + 'Save the font as a ttf or otf file with a font app, and add it again.',
}

// Lines enough that CM does not draw what is above them while the end of
// the doc is in view.
const FILLER = Array.from({ length: 150 }, (_, line) => `Line ${line + 1}.`).join('\n')

describe('fonts', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  let home: string
  let fontsDir: string
  // The folder of the font of the native drop, out of every temp folder,
  // where a dropped image would be linked.
  let linkedDir: string

  async function docAndCaret (): Promise<{ doc: string, caret: number }> {
    return { doc: await editorDoc(browser), caret: await editorCaret(browser) }
  }

  // The card of a stored font with the tag fields `id` and `name`, whose
  // file is `bytes`, once its preview is drawn.
  function readyCard (id: string, name: string, extension: string, bytes: Buffer): ShownFontCard {
    return { id, state: 'ready', name, facts: `${extension} · ${byteSizeText(bytes.length)}`, sample: `Sample of the font ${name}`, zoom: true, trash: true }
  }

  // Opens the conversation `name` in a new tab: a message with the font
  // `HEBREW` as the stored font `<name>.ttf` with the id `a`, between two
  // lines of text. Waits until its card is drawn, and gives the path of the
  // font file and the text of its tag.
  async function openFont (name: string): Promise<{ file: string, tag: string }> {
    const tag = await storedFontTag(home, 'a', HEBREW_FILE, `${name}.ttf`, HEBREW_NAME)
    await openSeededConversation(browser, home, name, [{ role: 'user', text: `My font:\n${tag}\nIt has Hebrew letters.` }])
    await waitForValue(browser, 'the card of the font', () => shownFontCards(browser), [readyCard('a', HEBREW_NAME, 'TTF', HEBREW)])
    return { file: storedFontPath(home, `${name}.ttf`), tag }
  }

  // Opens the zoom of the first font card from its magnifier.
  async function zoomFirstFont (): Promise<void> {
    await showAssetToolbar(browser, '.dez-font', 0, '.dez-font__sample')
    await pointerClickAt(browser, await assetPartPoint(browser, '.dez-font', 0, '.dez-image__zoom'))
    await waitForValue(browser, 'the zoom of the font', () => zoomPhase(browser), 'open')
  }

  // The layer of the zoom as the page draws it: its role and label, whether
  // it is in the editor's root, the heading of its paper, and its specimen.
  async function shownZoom () {
    return browser.execute(() => {
      const layer = document.querySelector('.dez-image-zoom')
      const specimen = layer?.querySelector('.dez-image-zoom__specimen')
      return {
        role: layer?.getAttribute('role') ?? null,
        label: layer?.getAttribute('aria-label') ?? null,
        inEditorRoot: layer?.parentElement?.classList.contains('cm-editor') === true,
        name: layer?.querySelector('.dez-image-zoom__font-name')?.textContent ?? null,
        specimen: { role: specimen?.getAttribute('role') ?? null, label: specimen?.getAttribute('aria-label') ?? null },
      }
    })
  }

  beforeAll(async () => {
    setup = await startMockProviderApp(PROVIDER)
    browser = setup.browser
    home = setup.app.home
    fontsDir = appFilePath(home, 'assets', 'fonts')
    await recordAssetMenus(browser)
    linkedDir = await linkedDropDir('fonts')
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
    await closeToasts(browser)
    await resetMenuRecord(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    await setup.mock.dropOpenReplies(browser)
    if (ctx.task.result?.state === 'fail') return
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await setup?.stop()
    if (linkedDir) await fs.promises.rm(linkedDir, { recursive: true, force: true })
  })

  it('stores a dropped font and puts its tag with the name that the font tells, and refuses a file that is no font', async () => {
    await newTab(browser)
    await focusEditor(browser)
    await typeKeys(browser, 'Use this, or this')
    await waitForValue(browser, 'typed text', () => editorDoc(browser), 'Use this, or this')

    // An HTML5 drop of a file that only has the name of a font, and of a
    // font whose file name is not its name.
    const before = await filesIn(fontsDir)
    const accepted = await dropFiles(browser, await dropPoint(browser, 'Use this'.length), [
      { name: 'Notes.ttf', type: '', base64: Buffer.from('no font here\n').toString('base64') },
      { name: 'My Hebrew.ttf', type: 'font/ttf', base64: HEBREW.toString('base64') },
    ])
    expect(accepted).toEqual({ dragover: true, drop: true })
    const hebrewName = await newFileIn(browser, fontsDir, before)
    expect(hebrewName).toMatch(storedFileName('ttf'))
    expect(await fs.promises.readFile(path.join(fontsDir, hebrewName))).toEqual(HEBREW)
    // The tag gets a line of its own.
    const hebrewTag = fontTag({ id: 'a', type: 'font/ttf', src: path.join(fontsDir, hebrewName), name: HEBREW_NAME })
    const firstDoc = `Use this\n${hebrewTag}\n, or this`
    await waitForValue(browser, 'dropped font', docAndCaret, { doc: firstDoc, caret: `Use this\n${hebrewTag}`.length })
    await waitForValue(browser, 'the warning of the file that is no font', () => openToasts(browser, 'warning'), [NOT_A_FONT])

    // A native drop copies a font from a folder where an image would be
    // linked: a font tag names only a stored font.
    const source = await writeTestFile(path.join(linkedDir, MONTSERRAT_FILE), MONTSERRAT)
    await nativeDrop(browser, await dropPoint(browser, firstDoc.length), [source])
    const montserratName = await newFileIn(browser, fontsDir, [...before, hebrewName])
    expect(montserratName).toMatch(storedFileName('otf'))
    expect(await fs.promises.readFile(path.join(fontsDir, montserratName))).toEqual(MONTSERRAT)
    const doc = `${firstDoc}\n${fontTag({ id: 'b', type: 'font/otf', src: path.join(fontsDir, montserratName), name: MONTSERRAT_NAME })}`
    await waitForValue(browser, 'native-dropped font', docAndCaret, { doc, caret: doc.length })
    expect(await fs.promises.readFile(source)).toEqual(MONTSERRAT)

    // The card of each font, with the sample that the real dez-font-preview
    // drew, and the facts of its stored file.
    await waitForValue(browser, 'the cards of the fonts', () => shownFontCards(browser), [
      readyCard('a', HEBREW_NAME, 'TTF', HEBREW),
      readyCard('b', MONTSERRAT_NAME, 'OTF', MONTSERRAT),
    ])
    // A font is no data file.
    expect(await filesIn(appFilePath(home, 'work', await activeConversationId(browser)))).toEqual([])
  })

  it('shows the specimen of a font in the zoom over the conversation view from the magnifier of its card, and gives the keyboard back on Escape', async () => {
    await openFont('fonts-zoom')
    await zoomFirstFont()

    expect(await shownZoom()).toStrictEqual({
      role: 'dialog',
      label: `Zoom of font ${HEBREW_NAME}`,
      inEditorRoot: true,
      name: HEBREW_NAME,
      specimen: { role: 'img', label: `Specimen of the font ${HEBREW_NAME}` },
    })
    expect(await zoomFocus(browser)).toBe('layer')

    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the zoom after Escape', () => zoomPhase(browser), 'none')
    expect(await zoomFocus(browser)).toBe('editor')
  })

  it('gives the zoom of a font whose tag has no name plain labels, with "Font" only as its heading', async () => {
    const tag = await storedFontTag(home, 'a', HEBREW_FILE, 'fonts-zoom-no-name.ttf')
    await openSeededConversation(browser, home, 'fonts-zoom-no-name', [{ role: 'user', text: `My font:\n${tag}` }])
    await waitForValue(browser, 'the card of the font', () => shownFontCards(browser), [{ ...readyCard('a', 'Font', 'TTF', HEBREW), sample: 'Sample of the font' }])
    await zoomFirstFont()

    expect(await shownZoom()).toStrictEqual({
      role: 'dialog',
      label: 'Zoom of the font',
      inEditorRoot: true,
      name: 'Font',
      specimen: { role: 'img', label: 'Specimen of the font' },
    })

    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the zoom after Escape', () => zoomPhase(browser), 'none')
  })

  it('deletes the tag, the file, and the kept preview of a font from the trash of its card, after a prompt', async () => {
    const { file } = await openFont('fonts-trash')
    const preview = fontPreviewPath(home, 'fonts-trash.ttf')
    await waitForValue(browser, 'the kept preview', async () => fs.existsSync(preview), true)

    await showAssetToolbar(browser, '.dez-font', 0, '.dez-font__sample')
    await pointerClickAt(browser, await assetPartPoint(browser, '.dez-font', 0, '.dez-image__trash'))
    await waitForValue(browser, 'prompt', () => promptMessage(browser), 'Are you sure you want to delete this font?')
    await pointerClick(browser, '.confirm-btn--confirm')

    await waitForValue(browser, 'the doc after the delete', () => editorDoc(browser), 'My font:\nIt has Hebrew letters.')
    await waitForValue(browser, 'the font file', async () => fs.existsSync(file), false)
    await waitForValue(browser, 'the kept preview', async () => fs.existsSync(preview), false)
    expect(await shownFontCards(browser)).toEqual([])
  })

  it('sends a font as its tag with no path, tells its facts with asset_info, and refuses it in asset_view and model_invoke', async () => {
    const tag = await storedFontTag(home, 'a', HEBREW_FILE, 'fonts-request.ttf', HEBREW_NAME)
    await openSeededConversation(browser, home, 'fonts-request', [{ role: 'user', text: `Use this font:\n${tag}\nWhat is it?` }])
    await pickModel(browser, PROVIDER.name, PROVIDER.modelName)
    await submit(browser, '')

    const first = await takeRequest(setup, mockChatPath(PROVIDER))
    expect(requestMessages(first)).toStrictEqual([
      { role: 'user', content: `Use this font:\n${fontTag({ id: 'a', type: 'font/ttf', name: HEBREW_NAME })}\nWhat is it?` },
    ])
    sendToolCalls(first.reply, [
      openAiToolCall('call_info', 'asset_info', { assets: '@a' }),
      openAiToolCall('call_view', 'asset_view', { assets: '@a' }),
      openAiToolCall('call_ask', 'model_invoke', { model: mockModelKey(PROVIDER), prompt: 'Describe @a' }),
    ])

    const second = await takeRequest(setup, mockChatPath(PROVIDER))
    expect(toolResult(second, 'call_info')).toBe(`${ASSET_INFO_COLUMNS}\n`
      + `@a | font | TTF | ${HEBREW_NAME} | family "Noto Sans Hebrew" | style "Regular" | 151 glyphs | ${byteSizeText(HEBREW.length)} | shown | from the user`)
    expect(toolResult(second, 'call_view')).toBe(fontNotViewedText(['a']))
    expect(toolResult(second, 'call_ask')).toBe('`prompt` names the font @a, and no model takes a font file. Dez sent no request. '
      + 'To tell the model of a font, write its name without the @ (asset_info gives the name, the family, and the style). '
      + 'To show the model its letters, draw a text in it into an image with js_eval (give the font id in `inputs`), and name that image with its @id.')
    await sendChatReply(second.reply, PROVIDER.modelName)
    await endedReply(browser)

    // Each refused call logs its error.
    const errors = await consoleErrors(browser)
    expect(errors).toHaveLength(2)
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining('The tool asset_view failed:'),
      expect.stringContaining('The tool model_invoke failed:'),
    ]))
    await resetConsoleErrors(browser)
  })

  it('shows the card of a font in the preview box of its mention chip, jumps to the card on a press, and gives it the selected look', async () => {
    const tag = await storedFontTag(home, 'a', HEBREW_FILE, 'fonts-mention.ttf', HEBREW_NAME)
    await openSeededConversation(browser, home, 'fonts-mention', [
      { role: 'user', text: `The font:\n${tag}` },
      { role: 'agent', text: FILLER },
      { role: 'user', text: 'Use @a here' },
    ])
    await scrollEditorToEnd(browser)
    expect(await assetInView(browser, 'a')).toBe(false)

    await movePointer(browser, await elementCenter(browser, '.cm-content .dez-mention'))
    await waitForValue(
      browser,
      'the card in the preview box',
      async () => (await shownFontCards(browser, '.dez-asset-preview[data-shown]')).map(({ id, state }) => ({ id, state })),
      [{ id: 'a', state: 'ready' }],
    )

    await recordFlashes(browser)
    await pressMention(browser, 0)
    await waitForValue(browser, 'the card in view', () => assetInView(browser, 'a'), true)
    await waitForValue(browser, 'the flash of the card', () => flashedAssets(browser), ['font a'])

    const selectedCards = (): Promise<number> => browser.execute(() => document.querySelectorAll('.cm-content .dez-font[data-selected]').length)
    await setCaret(browser, 0, (await editorDoc(browser)).length)
    await waitForValue(browser, 'the selected card', selectedCards, 1)
    await setCaret(browser, 0)
    await waitForValue(browser, 'no selected card', selectedCards, 0)
  })

  // The last test: see the header.
  it('asks for the asset menu of a font on a context click on its card, with Export of its file', async () => {
    const { file } = await openFont('fonts-menu')
    // The click comes from off the card, once no toolbar shows.
    await hideAssetToolbars(browser)

    await pointerRightClickAt(browser, await assetPartPoint(browser, '.dez-font', 0, '.dez-font__sample'))
    await waitForValue(browser, 'the menu of the font', () => menuRecord(browser), {
      menus: [{ file, export: { id: 'a', kind: 'font', source: { kind: 'file', path: file, linked: false } } }],
      canceled: [true],
    })
  })
})
