import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ConversationData } from '../../src/model/persistence/types'
import { startApp, type RunningApp } from './harness/app'
import { consoleErrors, pointerClick, promptButtons, promptMessage, resetConsoleErrors, screenshotOnFailure, typeKeys, waitFor, waitForValue } from './harness/dom'
import { appFilePath, conversationFilePath, filesIn, savedTextCount, seedAppState, writeTestFile } from './harness/fixtures'
import { menuRecord, recordAssetMenus, recordTabMenus, resetMenuRecord, resetTabMenuRecord, tabMenuRecord } from './harness/menus'
import { fakeOpener, openPathError, type FakeOpener } from './harness/opener'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { activeTabId, focusEditor, newTab, sbpCall } from './harness/thread'

// The context menu of a tab, driven through the real app.
//
// A right-click on a tab asks for the menu of that tab, also when it is
// not the active tab, and switches no tab. WebDriver cannot drive the
// native menu (`harness/menus.ts`), so the spec calls what its items call:
// Reveal in File Manager saves the conversation first, then shows its
// file; Open Work Folder makes the work folder of the conversation when it
// is missing, then opens it with the real opener plugin and its real
// scope, and a fake `xdg-open` records each path that it opens
// (`harness/opener.ts`); Delete… asks first, and deletes the file and the
// work folder of the conversation, and closes its tab
// (`src/controller/tabs.ts`, `src/controller/utils.ts`).
// `src/controller/menu.test.ts` covers the items of the menu, and that
// they are disabled for a tab with no text.
//
// One app session serves the whole file. Each test makes its own tabs.

describe('tab menu', () => {
  let app: RunningApp
  let browser: E2EBrowser
  let opener: FakeOpener

  async function tabIds (): Promise<string[]> {
    const tabs = await sbpCall(browser, 'dez.model/tabs/list') as Array<{ id: string }>
    return tabs.map((tab) => tab.id)
  }

  // The conversation of the tab `tabId`; null while the tab has no text.
  async function conversation (tabId: string): Promise<ConversationData | null> {
    return await sbpCall(browser, 'dez.model/tabs/conversationData', tabId) as ConversationData | null
  }

  // A new active tab with `text` in its message, once its file holds the
  // text (in its title and in its message). Gives the tab and its
  // conversation.
  async function savedTab (text: string): Promise<{ tabId: string, data: ConversationData }> {
    await newTab(browser)
    await focusEditor(browser)
    await typeKeys(browser, text)
    const tabId = await activeTabId(browser)
    const data = await conversation(tabId)
    if (!data) throw new Error('savedTab: the tab has no conversation')
    await waitForValue(browser, 'the saved text', async () => await savedTextCount(app.home, data.id, text) > 0, true)
    return { tabId, data }
  }

  // Starts the question of Delete…, as its menu item does. The call is not
  // awaited: it waits for the answer.
  async function startDelete (data: ConversationData): Promise<void> {
    await browser.execute((id: string, title: string) => {
      const sbp = Reflect.get(window, 'sbp') as (selector: string, ...args: unknown[]) => unknown
      void sbp('dez.controller/deleteConversation', id, { confirmTitle: title })
    }, data.id, data.title)
  }

  // A right click on the tab `index` (from 1), as the events of the page
  // that WebKitGTK gives for one: the press, the context menu, and the
  // release, each of the right button. A real right click fires no `click`,
  // so the check that no tab switches covers each handler of the tab that a
  // right click reaches. Not `pointerRightClickAt`: WebKitWebDriver sends
  // its release as one of the left button (its doc comment), and that
  // click switches to the tab.
  async function contextClickTab (index: number): Promise<void> {
    await browser.execute((nth: number) => {
      const tab = document.querySelector(`.tab-strip > .tab:nth-child(${nth})`)
      if (!tab) throw new Error(`contextClickTab: no tab ${nth}`)
      const box = tab.getBoundingClientRect()
      const at = { bubbles: true, cancelable: true, button: 2, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }
      const pointer = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true }
      tab.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 2 }))
      tab.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 2 }))
      tab.dispatchEvent(new MouseEvent('contextmenu', { ...at, buttons: 2 }))
      tab.dispatchEvent(new PointerEvent('pointerup', { ...pointer, buttons: 0 }))
      tab.dispatchEvent(new MouseEvent('mouseup', { ...at, buttons: 0 }))
    }, index)
  }

  beforeAll(async () => {
    opener = await fakeOpener()
    app = await startApp({ env: opener.env })
    try {
      await seedAppState(app.home)
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
    await recordAssetMenus(browser)
    await recordTabMenus(browser)
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
    await resetMenuRecord(browser)
    await resetTabMenuRecord(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    if (ctx.task.result?.state === 'fail') return
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    if (browser) await destroySession(browser)
    await app?.stop()
    await opener?.remove()
  })

  it('asks for the menu of the tab under a right-click, also of a tab that is not active, and switches no tab', async () => {
    await newTab(browser)
    const tabs = await tabIds()
    const active = await activeTabId(browser)
    expect(tabs.at(-1)).toBe(active)

    await contextClickTab(1)
    await waitForValue(browser, 'the menu of the first tab', () => tabMenuRecord(browser), { tabs: [tabs[0]], reveals: [] })
    // The page canceled the menu of the webview.
    expect((await menuRecord(browser)).canceled).toStrictEqual([true])
    expect(await activeTabId(browser)).toBe(active)
    expect(await tabIds()).toStrictEqual(tabs)
  })

  it('reveals the file of the conversation of the tab, with the text that it holds at the time of the click', async () => {
    const { tabId, data } = await savedTab('Words to reveal')
    // More text, which the debounced save has not written yet.
    await typeKeys(browser, ' and more')

    await sbpCall(browser, 'dez.controller/revealConversation', tabId)
    const file = conversationFilePath(app.home, data.id)
    expect(await tabMenuRecord(browser)).toStrictEqual({ tabs: [], reveals: [file] })
    expect(await fs.promises.readFile(file, 'utf8')).toContain('Words to reveal and more')
  })

  it('opens the work folder of the conversation of the tab, which Dez makes first, and the opener takes no path below or above it', async () => {
    const { data } = await savedTab('Words with a work folder')
    const workFolder = appFilePath(app.home, 'work', data.id)
    expect(fs.existsSync(workFolder)).toBe(false)

    await sbpCall(browser, 'dez.controller/openAppFolder', { conversation: data.id })
    expect(fs.statSync(workFolder).isDirectory()).toBe(true)
    await waitForValue(browser, 'the opened folders', opener.openedPaths, [workFolder])

    // Each path is there, so only the scope refuses it.
    await writeTestFile(path.join(workFolder, 'data-1.csv'), Buffer.from('a,b\n1,2\n'))
    fs.mkdirSync(path.join(workFolder, 'frames'))
    for (const refused of [appFilePath(app.home, 'work'), path.join(workFolder, 'data-1.csv'), path.join(workFolder, 'frames')]) {
      expect(await openPathError(browser, refused), refused).toMatch(/^Not allowed to open path /)
    }
    expect(await opener.openedPaths()).toStrictEqual([workFolder])
  })

  it('deletes the conversation of the tab after a question: Cancel keeps it, Delete deletes its file and its work folder and closes its tab', async () => {
    const { tabId, data } = await savedTab('Words to delete')
    const file = conversationFilePath(app.home, data.id)
    const workFolder = appFilePath(app.home, 'work', data.id)
    await writeTestFile(`${workFolder}/data-1.csv`, Buffer.from('a,b\n1,2\n'))

    await startDelete(data)
    await waitForValue(browser, 'the question', async () => (await promptMessage(browser))?.startsWith('Delete the conversation "Words to delete"?'), true)
    expect(await promptButtons(browser)).toStrictEqual(['Cancel', 'Delete'])
    await pointerClick(browser, '.confirm-btn--cancel')
    await waitForValue(browser, 'no question after Cancel', () => promptMessage(browser), null)
    expect(await tabIds()).toContain(tabId)
    expect(fs.existsSync(file)).toBe(true)
    expect(await filesIn(workFolder)).toStrictEqual(['data-1.csv'])

    await startDelete(data)
    await waitForValue(browser, 'the question again', async () => (await promptMessage(browser)) !== null, true)
    await pointerClick(browser, '.confirm-btn--confirm')
    await waitForValue(browser, 'the tab after Delete', async () => (await tabIds()).includes(tabId), false)
    await waitForValue(browser, 'the file after Delete', async () => fs.existsSync(file), false)
    await waitForValue(browser, 'the work folder after Delete', async () => fs.existsSync(workFolder), false)
  })
})
