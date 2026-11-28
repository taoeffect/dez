import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { appManifestText, MANIFEST_FILE, type AppManifest } from '../../src/model/tools/appManifest'
import { appSizeText } from '../../src/model/tools/appsTool'
import { startApp, type RunningApp } from './harness/app'
import { seedApp } from './harness/apps'
import { consoleErrors, pointerClickAt, promptMessage, resetConsoleErrors, screenshotOnFailure, waitFor, waitForValue, type Point } from './harness/dom'
import { appFilePath, filesIn, seedAppState, writeTestFile } from './harness/fixtures'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { sbpCall } from './harness/thread'

// Settings › Apps: the list of the apps of the user and of the built-in
// apps, Open Folder, and the trash. Open Folder runs the real opener
// plugin with its real scope: a fake `xdg-open`, first on the PATH of the
// app, records each path that the plugin opens (the `open` crate tries
// `xdg-open` first on Linux), and no file manager opens.

const NOTES: AppManifest = { name: 'notes', description: 'Keeps notes.', kind: 'ui' }
const SUM: AppManifest = { name: 'sum', description: 'Adds numbers.', kind: 'script' }
const NOTES_PAGE = `<!doctype html>\n<p>${'Notes '.repeat(500)}</p>\n`
const SUM_CODE = 'export default () => 1\n'

/** One row of the list, as the page shows it. */
interface ShownRow {
  group: string
  name: string
  kind: string | null
  description: string | null
  problem: boolean
  size: string
  trash: boolean
}

describe('Settings › Apps', () => {
  let app: RunningApp
  let browser: E2EBrowser
  let fakeBin: string
  let openedLog: string
  let appsDir: string
  let builtInDir: string

  const rowPart = (name: string, part: string): string => `.apps-settings li.app-row[data-app="${name}"] ${part}`

  async function shownRows (): Promise<ShownRow[]> {
    return browser.execute(() => Array.from(document.querySelectorAll<HTMLElement>('.apps-settings li.app-row'), (row) => ({
      group: row.closest<HTMLElement>('[data-group]')?.dataset.group ?? '',
      name: row.dataset.app ?? '',
      kind: row.querySelector('.app-kind')?.textContent?.trim() ?? null,
      description: row.querySelector('.app-description')?.textContent?.trim() ?? null,
      problem: row.querySelector('.app-problem') !== null,
      size: row.querySelector('.app-size')?.textContent?.trim() ?? '',
      trash: row.querySelector('.app-trash') !== null,
    })))
  }

  // The group titles, in their order.
  async function groupTitles (): Promise<string[]> {
    return browser.execute(() => Array.from(document.querySelectorAll('.apps-settings [data-group] h3'), (title) => title.textContent?.trim() ?? ''))
  }

  // The center of an element of the list, after a scroll that brings it
  // into the view of Settings.
  async function partPoint (selector: string): Promise<Point> {
    return browser.execute((sel: string) => new Promise<Point>((resolve, reject) => {
      const element = document.querySelector(sel)
      if (!element) {
        reject(new Error(`partPoint: element not found: ${sel}`))
        return
      }
      element.scrollIntoView({ block: 'center' })
      requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect()
        resolve({ x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) })
      })
    }), selector)
  }

  async function clickPart (selector: string): Promise<void> {
    await pointerClickAt(browser, await partPoint(selector))
  }

  // The app of the row whose element has the focus; the tag of the focused
  // element when it is in no row.
  async function focusedPlace (): Promise<string> {
    return browser.execute(() => {
      const focused = document.activeElement
      const row = focused?.closest<HTMLElement>('li.app-row')
      if (row) return `${row.dataset.app ?? ''} ${focused?.className ?? ''}`
      return focused?.tagName.toLowerCase() ?? 'none'
    })
  }

  async function openedPaths (): Promise<string[]> {
    return fs.existsSync(openedLog) ? fs.readFileSync(openedLog, 'utf8').split('\n').filter((line) => line !== '') : []
  }

  // A call of the opener plugin with `target`, as the page of Dez can make
  // one: the scope of the capabilities decides. Gives the error text, or
  // null when the plugin opened the path.
  async function openPathError (target: string): Promise<string | null> {
    return browser.execute(async (wanted: string) => {
      const internals = Reflect.get(window, '__TAURI_INTERNALS__') as {
        invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>
      }
      try {
        await internals.invoke('plugin:opener|open_path', { path: wanted })
        return null
      } catch (error) {
        return String(error)
      }
    }, target)
  }

  beforeAll(async () => {
    fakeBin = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dez-e2e-opener-'))
    openedLog = path.join(fakeBin, 'opened.txt')
    fs.writeFileSync(path.join(fakeBin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${openedLog}'\n`, { mode: 0o755 })
    app = await startApp({ env: { PATH: `${fakeBin}:${process.env.PATH ?? ''}` } })
    try {
      await seedAppState(app.home)
      appsDir = appFilePath(app.home, 'apps')
      builtInDir = path.join(path.dirname(app.binary), 'builtin-apps')
      await seedApp(appsDir, NOTES, { 'index.html': NOTES_PAGE })
      await seedApp(appsDir, SUM, { 'main.ts': SUM_CODE })
      // An app whose manifest is gone, and one whose manifest is no JSON.
      await writeTestFile(path.join(appsDir, 'bare', 'main.ts'), Buffer.from(SUM_CODE))
      await writeTestFile(path.join(appsDir, 'odd', MANIFEST_FILE), Buffer.from('{ not json'))
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
    await sbpCall(browser, 'dez.model/settings/open', 'apps')
    await waitFor(browser, '.apps-settings li.app-row', 10_000)
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await destroySession(browser)
    await app?.stop()
    await fs.promises.rm(fakeBin, { recursive: true, force: true })
  })

  it('lists the apps of the user, then the built-in apps, each with its kind, description, and size; only an app of the user has a trash', async () => {
    const builtIns = (await filesIn(builtInDir)).filter((name) => fs.statSync(path.join(builtInDir, name)).isDirectory())
    expect(builtIns.length).toBeGreaterThan(0)
    const sizeOf = (manifest: AppManifest, file: string): string =>
      appSizeText({ bytes: Buffer.byteLength(appManifestText(manifest)) + Buffer.byteLength(file), more: false })

    expect(await groupTitles()).toStrictEqual(['Your apps', 'Built-in apps'])
    const rows = await shownRows()
    expect(rows.filter((row) => row.group === 'own')).toStrictEqual([
      { group: 'own', name: 'bare', kind: null, description: null, problem: true, size: appSizeText({ bytes: SUM_CODE.length, more: false }), trash: true },
      { group: 'own', name: 'notes', kind: 'UI', description: NOTES.description, problem: false, size: sizeOf(NOTES, NOTES_PAGE), trash: true },
      { group: 'own', name: 'odd', kind: null, description: null, problem: true, size: appSizeText({ bytes: '{ not json'.length, more: false }), trash: true },
      { group: 'own', name: 'sum', kind: 'Script', description: SUM.description, problem: false, size: sizeOf(SUM, SUM_CODE), trash: true },
    ])
    const builtInRows = rows.filter((row) => row.group === 'built-in')
    expect(builtInRows.map((row) => row.name)).toStrictEqual(builtIns)
    for (const row of builtInRows) {
      const manifest = JSON.parse(fs.readFileSync(path.join(builtInDir, row.name, MANIFEST_FILE), 'utf8')) as AppManifest
      expect(manifest.description).not.toBe('')
      expect(row).toMatchObject({ kind: 'Script', description: manifest.description, problem: false, trash: false })
    }
  })

  it('opens the folder of an app of the user and of a built-in app, and the opener takes no other path', async () => {
    await clickPart(rowPart('notes', '.app-open'))
    await waitForValue(browser, 'the opened folders', openedPaths, [path.join(appsDir, 'notes')])
    await clickPart(rowPart('dez-beats', '.app-open'))
    await waitForValue(browser, 'the opened folders', openedPaths, [path.join(appsDir, 'notes'), path.join(builtInDir, 'dez-beats')])

    // The scope of the opener: the Dez folder and the folder of each app,
    // and nothing below or beside them. A link in the folder of the apps
    // goes to its target, which is outside the scope. Each path is there,
    // so only the scope refuses it.
    const outside = path.join(app.home, 'outside')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(appsDir, 'escape'))
    fs.mkdirSync(appFilePath(app.home, 'assets'), { recursive: true })
    for (const refused of [
      appFilePath(app.home, 'assets'),
      path.join(appsDir, 'notes', 'index.html'),
      path.join(appsDir, 'escape'),
      outside,
      path.join(builtInDir, 'dez-beats', MANIFEST_FILE),
      path.dirname(builtInDir),
    ]) {
      expect(fs.existsSync(refused), refused).toBe(true)
      expect(await openPathError(refused), refused).toMatch(/^Not allowed to open path /)
    }
    expect(await openedPaths()).toStrictEqual([path.join(appsDir, 'notes'), path.join(builtInDir, 'dez-beats')])
  })

  it('deletes an app of the user only after a Yes, and keeps the focus in the list', async () => {
    const own = async (): Promise<string[]> => (await shownRows()).filter((row) => row.group === 'own').map((row) => row.name)

    // "No" deletes nothing.
    await clickPart(rowPart('notes', '.app-trash'))
    await waitForValue(browser, 'the prompt names the app', async () => (await promptMessage(browser))?.includes('notes') ?? false, true)
    await clickPart('.confirm-btn--cancel')
    await waitForValue(browser, 'the prompt after No', () => promptMessage(browser), null)
    expect(await filesIn(appsDir)).toContain('notes')
    expect(await own()).toStrictEqual(['bare', 'notes', 'odd', 'sum'])

    // "Yes" deletes the folder, and the row. The focus goes to the trash
    // of the row that takes its place.
    await clickPart(rowPart('notes', '.app-trash'))
    await waitForValue(browser, 'the prompt again', async () => (await promptMessage(browser)) !== null, true)
    await clickPart('.confirm-btn--confirm')
    await waitForValue(browser, 'the apps after the delete', own, ['bare', 'odd', 'sum'])
    expect(await filesIn(appsDir)).not.toContain('notes')
    await waitForValue(browser, 'the focus after the delete', focusedPlace, 'odd app-trash')

    // The last row: the focus goes to the row before it.
    await clickPart(rowPart('sum', '.app-trash'))
    await waitForValue(browser, 'the prompt of the last row', async () => (await promptMessage(browser)) !== null, true)
    await clickPart('.confirm-btn--confirm')
    await waitForValue(browser, 'the apps after the delete of the last row', own, ['bare', 'odd'])
    await waitForValue(browser, 'the focus after the delete of the last row', focusedPlace, 'odd app-trash')

    // An app that is gone before the delete: the list shows it no more.
    fs.rmSync(path.join(appsDir, 'bare'), { recursive: true })
    await clickPart(rowPart('bare', '.app-trash'))
    await waitForValue(browser, 'the prompt of a gone app', async () => (await promptMessage(browser)) !== null, true)
    await clickPart('.confirm-btn--confirm')
    await waitForValue(browser, 'the apps after the delete of a gone app', own, ['odd'])

    // The last app of the user: the group tells that it has no app, and
    // the focus goes to its title.
    await clickPart(rowPart('odd', '.app-trash'))
    await waitForValue(browser, 'the prompt of the last app', async () => (await promptMessage(browser)) !== null, true)
    await clickPart('.confirm-btn--confirm')
    await waitForValue(browser, 'the apps after the last delete', own, [])
    await waitFor(browser, '.apps-settings [data-group="own"] .apps-empty')
    await waitForValue(browser, 'the focus after the last delete', focusedPlace, 'h3')
    expect((await filesIn(appsDir)).filter((name) => name !== 'escape')).toStrictEqual([])
  })

  it('gives the focus to Try Again when the list fails after a delete', async () => {
    await seedApp(appsDir, SUM, { 'main.ts': SUM_CODE })
    // The list loads each time the section opens.
    await sbpCall(browser, 'dez.model/settings/setSection', 'general')
    await sbpCall(browser, 'dez.model/settings/setSection', 'apps')
    await waitFor(browser, rowPart('sum', '.app-trash'))

    // The text of the focused element of the failed block; the tag of the
    // focused element when it is not in that block.
    const focusedInFailure = async (): Promise<string> => browser.execute(() => {
      const focused = document.activeElement
      if (focused?.closest('.apps-failed')) return focused.textContent?.trim() ?? ''
      return focused?.tagName.toLowerCase() ?? 'none'
    })

    // With no read permission on the folder of the apps, Dez can delete an
    // app in it, but cannot list the apps.
    const mode = fs.statSync(appsDir).mode & 0o777
    fs.chmodSync(appsDir, 0o300)
    try {
      await clickPart(rowPart('sum', '.app-trash'))
      await waitForValue(browser, 'the prompt', async () => (await promptMessage(browser)) !== null, true)
      await clickPart('.confirm-btn--confirm')
      await waitFor(browser, '.apps-settings .apps-failed')
      expect(fs.existsSync(path.join(appsDir, 'sum'))).toBe(false)
      await waitForValue(browser, 'the focus after the failed list', focusedInFailure, 'Try Again')
    } finally {
      fs.chmodSync(appsDir, mode)
    }
    expect(await consoleErrors(browser)).toStrictEqual([expect.stringContaining('Dez could not list the apps')])
    await resetConsoleErrors(browser)

    await clickPart('.apps-settings .apps-failed button')
    await waitFor(browser, '.apps-settings [data-group="own"] .apps-empty')
  })
})
