import fs from 'node:fs'
import type { EditorView } from '@codemirror/view'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { STORED_FILE_FOLDERS } from '../../src/model/chat/unusedFiles'
import { DEZ_DISCUSSIONS_URL } from '../../src/utils/dezLinks'
import bundledPrograms from '../../src-tauri/binaries/manifest.json'
import bundledFonts from '../../src-tauri/fonts/manifest.json'
import { libraries as shippedLibraries } from '../../src-tauri/libs/manifest.json'
import { startApp, type RunningApp } from './harness/app'
import { clearOpenedUrls, consoleErrors, movePointer, openedUrls, pointerClick, pointerClickAt, pointerDrag, resetConsoleErrors, screenshotOnFailure, stopOpenUrl, waitFor, waitForValue, type Point } from './harness/dom'
import { seedAppState } from './harness/fixtures'
import { FIND_FIELD, findDropdownOpen, openFindWithQuery } from './harness/find'
import { menuRecord, recordAssetMenus, resetMenuRecord } from './harness/menus'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { focusEditor, focusedArea, sbpCall } from './harness/thread'
import { zoomFocus, zoomPhase } from './harness/zoom'

// The Help panel: the `?` button at the right end of the bottom bar and
// Help › Dez Help open it. No spec can click a native menu item, so the
// menu item is tested through the selector that it calls.
//
// The Fonts page shows a card for each font that Dez ships, with a sample
// line that the real built-in app dez-font-preview draws in Deno, and the
// magnifier of a card shows the specimen of its font in the zoom over the
// panel.
//
// The spec stops every `dez.controller/openUrl` call (`stopOpenUrl`), so no
// real browser opens, and records the asset menus that the page asks for
// (`recordAssetMenus`), so no native menu opens.

// The nav buttons, in their order.
const NAV = {
  General: '.help-nav-btn:nth-child(1)',
  Tips: '.help-nav-btn:nth-child(2)',
  Assets: '.help-nav-btn:nth-child(3)',
  Fonts: '.help-nav-btn:nth-child(4)',
  Apps: '.help-nav-btn:nth-child(5)',
  Providers: '.help-nav-btn:nth-child(6)',
  Support: '.help-nav-btn:nth-child(7)',
  ThankYou: '.help-nav-btn:nth-child(8)',
}

/** What the card of a shipped font on the Fonts page shows. */
interface ShippedCard {
  state: string | null
  name: string
  details: string
  id: boolean
  trash: boolean
  zoom: boolean
}

describe('Help panel', () => {
  let app: RunningApp
  let browser: E2EBrowser

  async function helpOpen (): Promise<boolean> {
    return browser.execute(() => document.querySelector('.help-overlay') !== null)
  }

  // The label of the active nav button and the class of the shown page.
  async function shownPage (): Promise<{ nav: string, page: string } | null> {
    return browser.execute(() => {
      const nav = document.querySelector('.help-nav-btn--active')?.textContent?.trim()
      const page = document.querySelector('.help-page')
      if (nav === undefined || !page) return null
      return { nav, page: [...page.classList].find((name) => name.startsWith('help-page--')) ?? '' }
    })
  }

  // The keys that the General page names, in text order.
  async function generalKeys (): Promise<string[]> {
    return browser.execute(() => [...document.querySelectorAll('.help-page--general kbd')].map((kbd) => kbd.textContent ?? ''))
  }

  async function openWithButton (): Promise<void> {
    await pointerClick(browser, '.help-button')
    await waitFor(browser, '.help-overlay')
  }

  // Clicks the link with the text `label` in the shown page `page`. A page
  // can have more than one link, and it can be longer than the panel: a
  // click needs its link in view.
  async function clickPageLink (page: string, label: string): Promise<void> {
    const link = await browser.execute((page, label) => {
      const link = [...document.querySelectorAll(`${page} .help-link`)].find((button) => button.textContent?.trim() === label)
      if (!link) throw new Error(`no ${label} link in ${page}`)
      link.scrollIntoView({ block: 'center' })
      const box = link.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }, page, label)
    await pointerClickAt(browser, link)
  }

  // The folders of this computer that the `code` elements of `selector`
  // show, in text order. The app of this spec has its own home folder, with
  // the cache folder in it (`startApp`), so every folder shows with `~`.
  async function shownFolders (selector: string): Promise<string[]> {
    return browser.execute((selector) => [...document.querySelectorAll(selector)].map((code) => code.textContent ?? '').filter((text) => text.startsWith('~/')), selector)
  }

  // Scrolls the card of the shipped font `file` to the middle of the panel,
  // and gives what it shows; null while CM has not drawn it. The page draws
  // the cards in a small editor view with one line for each font (its file
  // name; shippedFontCards.ts), and CM draws only the lines near the view
  // of the panel: a far card has no DOM. The height map of the view gives
  // the place of a line that is not drawn.
  async function shippedCard (file: string): Promise<ShippedCard | null> {
    return browser.execute((wanted: string) => {
      const content = document.querySelector('.shipped-fonts .cm-content')
      const scroller = document.querySelector('.help-content')
      if (!content || !scroller) throw new Error('shippedCard: no Fonts page')
      const view = Reflect.get(Reflect.get(content, 'cmTile'), 'root').view as EditorView
      const { doc } = view.state
      const line = Array.from({ length: doc.lines }, (_, index) => doc.line(index + 1)).find(({ text }) => text === wanted)
      if (!line) throw new Error(`shippedCard: no line of ${wanted}`)
      const block = view.lineBlockAt(line.from)
      const box = scroller.getBoundingClientRect()
      scroller.scrollTop += view.documentTop + block.top + block.height / 2 - (box.top + box.height / 2)
      const entry = Array.from(content.querySelectorAll('.dez-help-font'))
        .find((candidate) => candidate.querySelector('.dez-help-font__details')?.textContent?.startsWith(`${wanted} · `))
      if (!entry) return null
      return {
        state: entry.querySelector('.dez-font__card')?.getAttribute('data-state') ?? null,
        name: entry.querySelector('.dez-help-font__name')?.textContent ?? '',
        details: entry.querySelector('.dez-help-font__details')?.textContent ?? '',
        id: entry.querySelector('.dez-image__id') !== null,
        trash: entry.querySelector('.dez-image__trash') !== null,
        zoom: entry.querySelector('.dez-image__zoom') !== null,
      }
    }, file)
  }

  // The center of the part `part` of the card of the shipped font `file`,
  // which `shippedCard` drew.
  async function shippedCardPart (file: string, part: string): Promise<Point> {
    return browser.execute((wanted: string, wantedPart: string) => {
      const entry = Array.from(document.querySelectorAll('.shipped-fonts .dez-help-font'))
        .find((candidate) => candidate.querySelector('.dez-help-font__details')?.textContent?.startsWith(`${wanted} · `))
      const box = entry?.querySelector(wantedPart)?.getBoundingClientRect()
      if (!box) throw new Error(`shippedCardPart: no ${wantedPart} in the card of ${wanted}`)
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }, file, part)
  }

  // Opens the zoom of the shipped font `file` with the magnifier of its
  // card, which `shippedCard` drew, and waits until the zoom shows it. The
  // magnifier shows only while the pointer is on the card.
  async function zoomShippedFont (file: string): Promise<void> {
    await movePointer(browser, await shippedCardPart(file, '.dez-font__sample'))
    await waitForValue(browser, 'the toolbar of the card', () => browser.execute((wanted: string) => {
      const toolbar = Array.from(document.querySelectorAll('.shipped-fonts .dez-help-font'))
        .find((candidate) => candidate.querySelector('.dez-help-font__details')?.textContent?.startsWith(`${wanted} · `))
        ?.querySelector('.dez-image__actions')
      return toolbar != null && getComputedStyle(toolbar).opacity === '1' && getComputedStyle(toolbar).transform === 'none'
    }, file), true)
    await pointerClickAt(browser, await shippedCardPart(file, '.dez-image__zoom'))
    await waitForValue(browser, 'the zoom of the font', () => zoomPhase(browser), 'open')
  }

  beforeAll(async () => {
    app = await startApp()
    try {
      // Seed app_state.json (checkForUpdates: false) BEFORE the session so
      // startup never fires the update checker's network fetch/toast.
      await seedAppState(app.home)
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
    await stopOpenUrl(browser)
    await recordAssetMenus(browser)
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
    await clearOpenedUrls(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    if (await helpOpen()) await sbpCall(browser, 'dez.model/settings/helpClose')
    if (ctx.task.result?.state === 'fail') return
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await destroySession(browser)
    await app?.stop()
  })

  it('opens from the ? button on General, keeps the editor focus, switches pages, and closes on Esc', async () => {
    // The seed leaves `incognitoOption` off: no incognito mask next to the
    // ? button. The store default is off too, so first wait for a seeded
    // value that is not its default: then the check reads the loaded file.
    await waitForValue(browser, 'seeded settings', async () => (await sbpCall(browser, 'dez.model/settings/snapshot') as { checkForUpdates: boolean }).checkForUpdates, false)
    expect(await browser.execute(() => document.querySelector('.bottom-bar-end .incognito-button') !== null)).toBe(false)
    await focusEditor(browser)
    await openWithButton()
    expect(await focusedArea(browser)).toBe('editor')
    expect(await shownPage()).toEqual({ nav: 'General', page: 'help-page--general' })
    // Submit, Stop, New Message, Settings, History: the keys that they have.
    expect(await generalKeys()).toEqual(['Ctrl+Enter', 'Esc', 'Shift+Enter', 'Ctrl+,', 'Ctrl+Shift+H'])

    await pointerClick(browser, NAV.Tips)
    await waitForValue(browser, 'Tips page', shownPage, { nav: 'Tips', page: 'help-page--tips' })
    await pointerClick(browser, NAV.Assets)
    await waitForValue(browser, 'Assets page', shownPage, { nav: 'Assets', page: 'help-page--assets' })
    await pointerClick(browser, NAV.Fonts)
    await waitForValue(browser, 'Fonts page', shownPage, { nav: 'Fonts', page: 'help-page--fonts' })
    await pointerClick(browser, NAV.Apps)
    await waitForValue(browser, 'Apps page', shownPage, { nav: 'Apps', page: 'help-page--apps' })
    await pointerClick(browser, NAV.Providers)
    await waitForValue(browser, 'Providers page', shownPage, { nav: 'Providers', page: 'help-page--providers' })
    await pointerClick(browser, NAV.Support)
    await waitForValue(browser, 'Support page', shownPage, { nav: 'Support', page: 'help-page--support' })
    await pointerClick(browser, NAV.ThankYou)
    await waitForValue(browser, 'Thank You page', shownPage, { nav: 'Thank You', page: 'help-page--thanks' })
    // Each label, also in the bold of the active page, ends inside the
    // padding of its button.
    const labelsPastPadding = await browser.execute(() => [...document.querySelectorAll('.help-nav-btn')].filter((button) => {
      const range = document.createRange()
      range.selectNodeContents(button)
      const box = button.getBoundingClientRect()
      return range.getBoundingClientRect().right > box.right - parseFloat(getComputedStyle(button).paddingRight)
    }).map((button) => button.textContent?.trim() ?? ''))
    expect(labelsPastPadding).toEqual([])

    // Esc with the focus in the editor closes the panel; it does not stop
    // or change anything in the editor.
    await focusEditor(browser)
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'Help open after Esc', helpOpen, false)

    // The panel opens on General each time.
    await openWithButton()
    expect(await shownPage()).toEqual({ nav: 'General', page: 'help-page--general' })
  })

  it('names the keys that the shortcuts have now', async () => {
    expect(await sbpCall(browser, 'dez.model/settings/setShortcut', 'submit', 'Ctrl-j')).toBeNull()
    try {
      await openWithButton()
      expect((await generalKeys())[0]).toBe('Ctrl+J')
    } finally {
      await sbpCall(browser, 'dez.model/settings/setShortcut', 'submit', null)
    }
    await waitForValue(browser, 'Submit key in Help', async () => (await generalKeys())[0], 'Ctrl+Enter')
  })

  it('closes on a click outside the panel', async () => {
    await openWithButton()
    await pointerClickAt(browser, { x: 5, y: 5 })
    await waitForValue(browser, 'Help open after a click outside', helpOpen, false)
  })

  // The browser sends the click of a drag to the nearest parent of the press
  // and the release: the overlay, for a drag out of the panel.
  it('stays open when a text selection ends outside the panel', async () => {
    await openWithButton()
    const { from, belowModal } = await browser.execute(() => {
      const paragraph = document.querySelector('.help-page--general p')?.getBoundingClientRect()
      const modal = document.querySelector('.help-modal')?.getBoundingClientRect()
      if (!paragraph || !modal) throw new Error('no General paragraph or no modal')
      return { from: { x: paragraph.left + 2, y: paragraph.top + 8 }, belowModal: modal.bottom + 20 }
    })
    await pointerDrag(browser, from, from.x + 40, { toY: belowModal })
    expect(await helpOpen()).toBe(true)
    expect(await browser.execute(() => document.getSelection()?.toString().length ?? 0)).toBeGreaterThan(0)
  })

  it('opens the link of Support with the system browser', async () => {
    await openWithButton()
    await pointerClick(browser, NAV.Support)
    await waitFor(browser, '.help-page--support .help-link')
    await pointerClick(browser, '.help-page--support .help-link')
    await waitForValue(browser, 'opened URLs', () => openedUrls(browser), [DEZ_DISCUSSIONS_URL])
    expect(await helpOpen()).toBe(true)
  })

  it('opens Thank You from the fonts link of Fonts, and its links with the system browser', async () => {
    await openWithButton()
    await pointerClick(browser, NAV.Fonts)
    await waitFor(browser, '.help-page--fonts')
    // The link is in the first paragraph of the page.
    await clickPageLink('.help-page--fonts', 'Thank You')
    await waitForValue(browser, 'Thank You page', shownPage, { nav: 'Thank You', page: 'help-page--thanks' })

    // The page can be longer than the panel: a click needs its link in view.
    const clickInView = async (link: string) => {
      await browser.execute((link) => document.querySelector(link)?.scrollIntoView({ block: 'center' }), link)
      await pointerClick(browser, link)
    }
    // The release of the ffmpeg and ffprobe programs that the app holds,
    // then the release of its Deno program.
    const programSources = [bundledPrograms.source, bundledPrograms.deno.source]
    await clickInView('.help-page--thanks .help-link--ffmpeg')
    await clickInView('.help-page--thanks .help-link--deno')
    await waitForValue(browser, 'opened URLs', () => openedUrls(browser), programSources)
    // The project of each library that the app holds, in the order of the
    // manifest.
    const librarySources = Object.values(shippedLibraries).map(({ repository }) => repository)
    for (let i = 1; i <= librarySources.length; i++) {
      await clickInView(`.help-page--thanks li:nth-child(${i}) .help-link--library`)
    }
    await waitForValue(browser, 'opened URLs', () => openedUrls(browser), [...programSources, ...librarySources])
    // The project of each package whose code a library bundles, in the list
    // of its library.
    const bundled = Object.values(shippedLibraries).map((library) => 'bundled' in library ? library.bundled : [])
    const bundledSources = bundled.flatMap((packages) => packages.map(({ repository }) => repository))
    expect(bundledSources.length).toBeGreaterThan(0)
    for (const [index, packages] of bundled.entries()) {
      for (let i = 1; i <= packages.length; i++) {
        await clickInView(`.help-page--thanks li:nth-child(${index + 1}) li:nth-child(${i}) .help-link--bundled`)
      }
    }
    const opened = [...programSources, ...librarySources, ...bundledSources]
    await waitForValue(browser, 'opened URLs', () => openedUrls(browser), opened)
    // The source of the fonts that the app holds: one link for each
    // repository, in the order of the manifest.
    const fontSources = [...new Set(Object.values(bundledFonts.fonts).map(({ repository }) => repository))]
    for (let i = 1; i <= fontSources.length; i++) {
      await clickInView(`.help-page--thanks li:nth-child(${i}) .help-link--font`)
    }
    await waitForValue(browser, 'opened URLs', () => openedUrls(browser), [...opened, ...fontSources])
    expect(await helpOpen()).toBe(true)
  })

  it('opens Assets from the link of General, with the folders of this computer, and scrolls to its end', async () => {
    await openWithButton()
    // The link is in the last paragraph of General.
    await clickPageLink('.help-page--general', 'Assets')
    await waitForValue(browser, 'Assets page', shownPage, { nav: 'Assets', page: 'help-page--assets' })

    // The paths come from a native read after the panel opens.
    await waitForValue(
      browser,
      'the Dez folder, the temp folder, the folder of the run folders, the cache folder, and the folder of the work folders on Assets',
      () => shownFolders('.help-page--assets p code'),
      ['~/.config/dez', '~/.cache/dez/media', '~/.cache/dez/work', '~/.cache/dez', '~/.config/dez/work'],
    )
    // The list has every folder of stored files.
    const listed = await browser.execute(() => [...document.querySelectorAll('.help-page--assets .help-folders code')].map((code) => code.textContent ?? ''))
    expect(listed.sort()).toEqual([...STORED_FILE_FOLDERS].sort())

    // The page is longer than the panel: it scrolls in the panel, down to
    // its last line.
    const end = await browser.execute(() => {
      const content = document.querySelector('.help-content')
      const last = document.querySelector('.help-page--assets > :last-child')
      if (!content || !last) throw new Error('no Assets page')
      content.scrollTop = content.scrollHeight
      return { scrolled: content.scrollTop, lastBottom: last.getBoundingClientRect().bottom, contentBottom: content.getBoundingClientRect().bottom }
    })
    expect(end.scrolled).toBeGreaterThan(0)
    expect(end.lastBottom).toBeLessThanOrEqual(end.contentBottom)
  })

  it('opens Apps from the link of General, with the folders of this computer and every built-in app', async () => {
    await openWithButton()
    await clickPageLink('.help-page--general', 'Apps')
    await waitForValue(browser, 'Apps page', shownPage, { nav: 'Apps', page: 'help-page--apps' })
    // The folder of the apps, and the folder of the run folders of the code
    // that a model runs.
    await waitForValue(browser, 'the folders on Apps', () => shownFolders('.help-page--apps code'), ['~/.config/dez/apps', '~/.cache/dez/work'])
    // The page writes its list of the built-in apps by hand: it must name
    // each app of the folder that the build ships, and no other.
    const listed = await browser.execute(() => [...document.querySelectorAll('.help-page--apps .help-builtin-name')].map((code) => code.textContent ?? ''))
    expect(listed.sort()).toEqual(fs.readdirSync(new URL('../../src-tauri/builtin-apps/', import.meta.url)).sort())
  })

  // Help › Dez Help calls this selector.
  it('opens from the menu action in place of Settings', async () => {
    await sbpCall(browser, 'dez.model/settings/open', 'general')
    await waitFor(browser, '.settings-overlay')
    await sbpCall(browser, 'dez.model/settings/helpOpen')
    await waitFor(browser, '.help-overlay')
    expect(await browser.execute(() => document.querySelector('.settings-overlay') !== null)).toBe(false)
    expect(await shownPage()).toEqual({ nav: 'General', page: 'help-page--general' })
  })

  // A modal covers find: Esc closes the modal first, and find on the next
  // Esc (useKeyboardShortcuts.ts, FindDropdown.vue).
  it('closes before find on Esc in the find field', async () => {
    const findOpen = async (): Promise<boolean> => browser.execute(() => document.querySelector('.find-dropdown') !== null)
    await focusEditor(browser)
    await browser.keys([Key.Control, 'f'])
    await waitForValue(browser, 'find focused', () => focusedArea(browser), 'find')
    await openWithButton()
    expect(await focusedArea(browser)).toBe('find')

    await browser.keys([Key.Escape])
    await waitForValue(browser, 'Help open after Esc', helpOpen, false)
    expect(await findOpen()).toBe(true)
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'find open after the second Esc', findOpen, false)
  })

  it('shows a card with a sample for each font that Dez ships on Fonts, and the specimen of a font in the zoom over the panel', async () => {
    await openWithButton()
    await pointerClick(browser, NAV.Fonts)
    await waitFor(browser, '.shipped-fonts .dez-help-font')

    // The card of each font of the manifest, with the sample that the real
    // dez-font-preview drew. A shipped font has no id and no trash.
    for (const [file, { family, style, scripts }] of Object.entries(bundledFonts.fonts)) {
      await waitForValue(browser, `the card of ${file}`, () => shippedCard(file), {
        state: 'ready',
        name: style === 'Regular' ? family : `${family} ${style}`,
        details: `${file} · ${scripts}`,
        id: false,
        trash: false,
        zoom: true,
      })
    }

    // The zoom covers the Help panel, and Escape closes it before the panel.
    const [file, { family }] = Object.entries(bundledFonts.fonts)[0]
    expect(await shippedCard(file)).not.toBeNull()
    await zoomShippedFont(file)
    expect(await browser.execute(() => {
      const layer = document.querySelector('.dez-image-zoom')
      return {
        overPanel: layer?.closest('.help-modal') != null,
        label: layer?.getAttribute('aria-label') ?? null,
      }
    })).toStrictEqual({ overPanel: true, label: `Zoom of font ${family}` })

    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the zoom after Escape', () => zoomPhase(browser), 'none')
    expect(await helpOpen()).toBe(true)
    expect(await zoomFocus(browser)).toBe('help')
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'Help open after the second Escape', helpOpen, false)
  })

  // A zoom over Help covers no text of the conversation, so Find stays open
  // under it with its query, as under the panel (imageZoom.ts).
  it('leaves the Find of the conversation open under the zoom of a font over the panel', async () => {
    await focusEditor(browser)
    await openFindWithQuery(browser, 'quick fox')
    await openWithButton()
    await pointerClick(browser, NAV.Fonts)
    const [file] = Object.keys(bundledFonts.fonts)
    await waitForValue(browser, `the card of ${file}`, async () => (await shippedCard(file))?.state ?? null, 'ready')
    await zoomShippedFont(file)
    expect(await findDropdownOpen(browser)).toBe(true)

    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the zoom after Escape', () => zoomPhase(browser), 'none')
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'Help open after the second Escape', helpOpen, false)
    expect(await browser.execute((field: string) => document.querySelector<HTMLTextAreaElement>(field)?.value ?? null, FIND_FIELD)).toBe('quick fox')
    await sbpCall(browser, 'dez.editor/closeFind')
  })

  // A shipped font has no file of the user: its card asks for no asset
  // menu. Nothing cancels the event, so a real right-click would open the
  // menu of the webview, which WebDriver cannot close: the spec sends the
  // event of one.
  it('asks for no asset menu on a context click on the card of a shipped font', async () => {
    await openWithButton()
    await pointerClick(browser, NAV.Fonts)
    await waitFor(browser, '.shipped-fonts .dez-font__card')
    await resetMenuRecord(browser)
    await browser.execute(() => {
      document.querySelector('.shipped-fonts .dez-font__card')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    expect((await menuRecord(browser)).menus).toEqual([])
  })
})
