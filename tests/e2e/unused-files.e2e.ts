import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { FONT_PREVIEW_CACHE_FOLDER, fontPreviewCachePath } from '../../src/model/chat/fontPreviews'
import { startApp, type RunningApp } from './harness/app'
import { ageApp, seedApp } from './harness/apps'
import { clickPromptCheckbox, consoleErrors, pointerClick, promptCheckbox, promptMessage, resetConsoleErrors, screenshotOnFailure, waitFor, waitForValue } from './harness/dom'
import { appFilePath, conversationFilePath, makeConversation, mediaTempDir, seedAppState, seedConversation, workDir } from './harness/fixtures'
import { fontTag, storedFontPath } from './harness/fonts'
import { solidPng } from './harness/images'
import { silentWav } from './harness/media'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { activeTabId, closeToasts, newTab, openToasts, sbpCall } from './harness/thread'

// Settings › General › Storage › Unreferenced files and apps, driven
// through the real app. Each of its two buttons scans and shows the
// progress bar, a prompt states the count and the size of what nothing
// uses (and names each app), and a "Yes" deletes them. The prompt has the
// box "Count conversation history as references", checked at each prompt:
// the count and the size follow it. Delete Unreferenced Files scans the
// stored files (pasted, dropped, and generated images and clips, and stored
// fonts) and the cache folder, and never deletes an app. Delete
// Unreferenced Apps scans only the apps.
//
// The seeded stored files, with what must happen to each one:
// - an image that a saved conversation refers to: stays;
// - a clip that a saved conversation's media tag names: stays;
// - an image that only an open tab names, in text that is not on disk:
//   stays;
// - an image and a video that no text names: deleted;
// - an image that no text names, with a new file time: stays (a paste
//   writes its file before its text);
// - a file in an image folder that is not an image: stays;
// - a font that a saved conversation's font tag names: stays;
// - a font that no text names: deleted;
// - an image that only the conversation history of a saved conversation
//   names: stays while the box is checked, deleted when it is not.
// The seeded entries of the cache folder:
// - a temp copy of a clip that a saved conversation's media tag names:
//   stays;
// - the kept preview of the font that a text names, of the preview version
//   of this Dez: stays;
// - a temp copy that no text names, the part file of a download that did
//   not end, a work folder with its files, the kept preview of the font
//   that no text names, and a kept preview of an old version (of the font
//   that a text names): deleted;
// - a work folder with a new file time: stays (a run can be in it).
// The seeded apps (folders of `apps/` in the app folder):
// - an app that a saved conversation shows with its tag: stays;
// - an app that no text names: deleted, with all its files, by Delete
//   Unreferenced Apps only;
// - an app that no text names, with one file that has a new file time:
//   stays (`apps init` writes the files of an app before the block of its
//   call names it);
// - an app that only the conversation history of a saved conversation
//   names: stays while the box is checked, deleted when it is not.
//
// One app session serves the whole file, and the tests run in order.

const HOUR_MS = 60 * 60 * 1000
const UNUSED_IMAGE_BYTES = 300_000
const UNUSED_VIDEO_BYTES = 1_800_000
const UNUSED_COPY_BYTES = 100_000
const PART_BYTES = 50_000
const UNUSED_FONT_BYTES = 120_000
const UNUSED_PREVIEW_BYTES = 20_000
const OLD_PREVIEW_BYTES = 30_000
// The two files of the work folder that no run holds.
const WORK_INPUT_BYTES = 200_000
const WORK_OUTPUT_BYTES = 300_000
// The code file of each seeded app.
const APP_CODE_FILE = 'main.ts'
// The size of that file in the app that no text names. Its manifest adds
// less than 100 B.
const LEFT_APP_BYTES = 150_000
// The image and the app that only the conversation history names, and the
// size of that image and of the code file of that app.
const HISTORY_IMAGE = 'assets/images/image-history.png'
const HISTORY_IMAGE_BYTES = 400_000
const HISTORY_APP = 'history-app'
const HISTORY_APP_BYTES = 60_000
// The label of the box of each prompt.
const BOX_LABEL = 'Count conversation history as references'
// Three stored files, four cache files, and one work folder: 2_920_000 B.
const FILES_PROMPT = 'Are you sure you want to delete 8 unreferenced files? This frees 2.8 MB, and it cannot be undone.'
// The same, and the image that only the history names: 3_320_000 B.
const FILES_PROMPT_ALL = 'Are you sure you want to delete 9 unreferenced files? This frees 3.2 MB, and it cannot be undone.'
// The prompt after a delete with the box checked, and with it unchecked.
const HISTORY_FILE_KEPT_PROMPT = 'The conversation history names the 1 unreferenced file, which takes 391 KB. Dez keeps it while the box is checked: uncheck the box to delete it.'
const HISTORY_FILE_PROMPT = 'Are you sure you want to delete 1 unreferenced file? This frees 391 KB, and it cannot be undone.'
// The app that no text names: a bit more than 150_000 B.
const APPS_PROMPT = 'Are you sure you want to delete 1 unreferenced app (left-app) with all its files? This frees 147 KB, and it cannot be undone.'
// The same, and the app that only the history names: a bit more than
// 210_000 B.
const APPS_PROMPT_ALL = 'Are you sure you want to delete 2 unreferenced apps (left-app, history-app) with all their files? This frees 205 KB, and it cannot be undone.'
const HISTORY_APP_KEPT_PROMPT = 'The conversation history names the 1 unreferenced app (history-app), which takes 59 KB. Dez keeps it while the box is checked: uncheck the box to delete it.'
const HISTORY_APP_PROMPT = 'Are you sure you want to delete 1 unreferenced app (history-app) with all its files? This frees 59 KB, and it cannot be undone.'

const KEPT_FILES = [
  'assets/fonts/font-used.ttf',
  'assets/generated/audio/clip-saved.wav',
  'assets/generated/images/image-tab.png',
  'assets/images/image-saved.png',
  'assets/images/image-young.png',
  'assets/images/notes.txt',
]
const UNUSED_FILES = ['assets/fonts/font-unused.ttf', 'assets/generated/video/video-unused.webm', 'assets/images/image-unused.png']

// The entries of the cache folder that this spec seeds, relative to it.
const USED_PREVIEW = fontPreviewCachePath('font-used.ttf')
const UNUSED_PREVIEW = fontPreviewCachePath('font-unused.ttf')
// A kept preview of an old version, of the font that a text names.
const OLD_PREVIEW = `${FONT_PREVIEW_CACHE_FOLDER}/font-used.ttf.v1.json`
const KEPT_CACHE_ENTRIES = [USED_PREVIEW, 'media/copy-used.webm', 'work/work-young/in.webm']
const UNUSED_CACHE_ENTRIES = [
  UNUSED_PREVIEW,
  OLD_PREVIEW,
  'media/copy-unused.webm',
  'media/download-left.part',
  'work/work-left/in.webm',
  'work/work-left/out.webm',
]

const KEPT_APPS = ['shown-app', 'young-app']
const UNUSED_APPS = ['left-app']

/** One state of the cleanup group. */
interface CleanupState {
  /** The `aria-label` of the progress bar, which tells the kind of the
   *  cleanup that runs, or null with no bar. */
  bar: string | null
  /** The `aria-valuenow` of that bar. */
  percent: string | null
  /** Whether Delete Unreferenced Files is off. */
  filesOff: boolean
  /** Whether Delete Unreferenced Apps is off. */
  appsOff: boolean
}

const IDLE: CleanupState = { bar: null, percent: null, filesOff: false, appsOff: false }
const FILES_BAR = 'Looking for unreferenced files'
const APPS_BAR = 'Looking for unreferenced apps'

describe('Settings: delete unreferenced files and apps', () => {
  let app: RunningApp
  let browser: E2EBrowser
  // The conversation of the tab whose text is only in memory.
  let unsavedConversationId: string

  // Writes the stored file `relative` with a file time of one hour ago.
  function seedStoredFile (relative: string, bytes: Buffer): void {
    const file = appFilePath(app.home, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
    const old = new Date(Date.now() - HOUR_MS)
    fs.utimesSync(file, old, old)
  }

  // Writes the cache file `relative` (in the media folder, the folder of
  // the font previews, or a work folder). Its file time is one hour ago
  // with `old`, else now. The time of a work folder is the last change of
  // its list, so the folder gets the time of its file.
  function seedCacheFile (relative: string, bytes: Buffer, { old }: { old: boolean }): void {
    const file = path.join(path.dirname(mediaTempDir(app.home)), relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
    if (!old) return
    const time = new Date(Date.now() - HOUR_MS)
    fs.utimesSync(file, time, time)
    if (relative.startsWith('work/')) fs.utimesSync(path.dirname(file), time, time)
  }

  // Writes the app `name` with the code file `code`. Its folder and its
  // files get a file time of one hour ago.
  async function seedOldApp (name: string, code: string): Promise<void> {
    const appsDir = appFilePath(app.home, 'apps')
    await seedApp(appsDir, { name, description: `The app ${name}`, kind: 'script' }, { [APP_CODE_FILE]: code })
    await ageApp(appsDir, name, HOUR_MS)
  }

  // The folders of the apps.
  function appFolders (): string[] {
    return fs.readdirSync(appFilePath(app.home, 'apps')).sort()
  }

  // The files of the media folder, of the folder of the font previews, and
  // of the work folders of the cache folder, relative to it.
  function cacheFiles (): string[] {
    const cacheDir = path.dirname(mediaTempDir(app.home))
    const media = fs.readdirSync(mediaTempDir(app.home)).map((name) => `media/${name}`)
    const previews = fs.readdirSync(path.join(cacheDir, FONT_PREVIEW_CACHE_FOLDER)).map((name) => `${FONT_PREVIEW_CACHE_FOLDER}/${name}`)
    const work = fs.readdirSync(workDir(app.home))
      .flatMap((folder) => fs.readdirSync(path.join(workDir(app.home), folder)).map((name) => `work/${folder}/${name}`))
    return [...media, ...previews, ...work].sort()
  }

  // The files of the five stored-file folders that this spec seeds,
  // relative to the app folder.
  function storedFiles (): string[] {
    return ['assets/images', 'assets/generated/images', 'assets/generated/audio', 'assets/generated/video', 'assets/fonts']
      .flatMap((folder) => fs.readdirSync(appFilePath(app.home, folder)).map((name) => `${folder}/${name}`))
      .sort()
  }

  // The state of the group. The page reads it, as the recorder below does.
  async function cleanupState (): Promise<CleanupState> {
    return browser.execute(() => {
      const bar = document.querySelector('.settings-progress')
      return {
        bar: bar?.getAttribute('aria-label') ?? null,
        percent: bar?.getAttribute('aria-valuenow') ?? null,
        filesOff: document.querySelector<HTMLButtonElement>('.unused-files-btn')?.disabled ?? false,
        appsOff: document.querySelector<HTMLButtonElement>('.unused-apps-btn')?.disabled ?? false,
      }
    })
  }

  // Records each state of the group in which the bar shows a new percent,
  // or the label of the other cleanup. The scan of this spec's few files ends
  // between two WebDriver commands, so the page records the steps itself.
  async function recordRunSteps (): Promise<void> {
    await browser.execute(() => {
      const section = document.querySelector('.settings-section')
      if (!section) throw new Error('recordRunSteps: no Settings section')
      const steps: CleanupState[] = []
      Reflect.set(window, '__e2eRunSteps', steps)
      new MutationObserver(() => {
        const bar = section.querySelector('.settings-progress')
        if (!bar) return
        const label = bar.getAttribute('aria-label')
        const percent = bar.getAttribute('aria-valuenow')
        const last = steps.at(-1)
        if (last?.bar === label && last.percent === percent) return
        steps.push({
          bar: label,
          percent,
          filesOff: section.querySelector<HTMLButtonElement>('.unused-files-btn')?.disabled ?? false,
          appsOff: section.querySelector<HTMLButtonElement>('.unused-apps-btn')?.disabled ?? false,
        })
      }).observe(section, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label', 'aria-valuenow'] })
    })
  }

  // Gives the steps that the recorder took since the last call, and
  // forgets them.
  async function takeRunSteps (): Promise<CleanupState[]> {
    return browser.execute(() => (Reflect.get(window, '__e2eRunSteps') as CleanupState[]).splice(0))
  }

  // The steps of a scan of the two conversation files and the one history
  // file: one for the start, and one for each file. Both buttons are off
  // for the whole run.
  function scanSteps (bar: string): CleanupState[] {
    return ['0', '33', '67', '100'].map((percent) => ({ bar, percent, filesOff: true, appsOff: true }))
  }

  // The path of the one conversation history file.
  function historyPath (): string {
    return appFilePath(app.home, 'work', 'with-image', 'conversation-history', 'compaction-001.md')
  }

  beforeAll(async () => {
    app = await startApp()
    try {
      await seedAppState(app.home)
      seedStoredFile('assets/images/image-saved.png', solidPng(4, 4, [200, 0, 0]))
      seedStoredFile('assets/generated/audio/clip-saved.wav', silentWav(1))
      seedStoredFile('assets/generated/images/image-tab.png', solidPng(4, 4, [0, 200, 0]))
      seedStoredFile('assets/images/image-unused.png', Buffer.alloc(UNUSED_IMAGE_BYTES))
      seedStoredFile('assets/generated/video/video-unused.webm', Buffer.alloc(UNUSED_VIDEO_BYTES))
      seedStoredFile('assets/images/image-young.png', solidPng(4, 4, [0, 0, 200]))
      seedStoredFile('assets/images/notes.txt', Buffer.from('notes'))
      seedStoredFile('assets/fonts/font-used.ttf', Buffer.alloc(1000))
      seedStoredFile('assets/fonts/font-unused.ttf', Buffer.alloc(UNUSED_FONT_BYTES))
      seedStoredFile(HISTORY_IMAGE, Buffer.alloc(HISTORY_IMAGE_BYTES))
      seedCacheFile('media/copy-used.webm', Buffer.alloc(10), { old: true })
      seedCacheFile('media/copy-unused.webm', Buffer.alloc(UNUSED_COPY_BYTES), { old: true })
      seedCacheFile('media/download-left.part', Buffer.alloc(PART_BYTES), { old: true })
      seedCacheFile('work/work-left/in.webm', Buffer.alloc(WORK_INPUT_BYTES), { old: true })
      seedCacheFile('work/work-left/out.webm', Buffer.alloc(WORK_OUTPUT_BYTES), { old: true })
      seedCacheFile('work/work-young/in.webm', Buffer.alloc(10), { old: false })
      seedCacheFile(USED_PREVIEW, Buffer.alloc(100), { old: true })
      seedCacheFile(UNUSED_PREVIEW, Buffer.alloc(UNUSED_PREVIEW_BYTES), { old: true })
      seedCacheFile(OLD_PREVIEW, Buffer.alloc(OLD_PREVIEW_BYTES), { old: true })
      await seedOldApp('shown-app', 'export default () => "shown"\n')
      await seedOldApp('left-app', `// ${'x'.repeat(LEFT_APP_BYTES - 4)}\n`)
      await seedOldApp('young-app', 'export default () => "young"\n')
      await seedOldApp(HISTORY_APP, `// ${'x'.repeat(HISTORY_APP_BYTES - 4)}\n`)
      // A history file names a stored file by its name in the list at its
      // end, and an app as any text does.
      fs.mkdirSync(path.dirname(historyPath()), { recursive: true })
      fs.writeFileSync(historyPath(), `# Conversation history 1\n\n## 1. User\n\nDraw a fox with /apps/${HISTORY_APP}/${APP_CODE_FILE}\n\n## Stored files of the assets\n\n@c: ${path.basename(HISTORY_IMAGE)}\n`)
      await seedConversation(app.home, makeConversation({
        id: 'with-image',
        title: 'With image',
        sections: [{
          role: 'user',
          nodes: [{
            kind: 'text',
            text: `Look at ![id=a](${appFilePath(app.home, 'assets/images/image-saved.png')})\n`
              + fontTag({ id: 'b', type: 'font/ttf', src: storedFontPath(app.home, 'font-used.ttf'), name: 'Used' }),
          }],
        }],
      }))
      await seedConversation(app.home, makeConversation({
        id: 'with-clip',
        title: 'With clip',
        sections: [
          { role: 'user', nodes: [{ kind: 'text', text: 'Say hello' }] },
          {
            role: 'agent',
            nodes: [{
              kind: 'text',
              text: `<dez:audio id="a" type="audio/wav" src="${appFilePath(app.home, 'assets/generated/audio/clip-saved.wav')}"/>\n`
                + `<dez:video id="b" type="video/webm" src="${path.join(mediaTempDir(app.home), 'copy-used.webm')}"/>\n`
                + '<dez:app name="shown-app"/>',
            }],
          },
          { role: 'user', nodes: [{ kind: 'text', text: '' }] },
        ],
      }))
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
    await resetConsoleErrors(browser)

    // Text that is only in memory: the store of a tab that is not in view
    // changes, and only the editor of the tab in view saves a conversation.
    const firstTab = await activeTabId(browser)
    unsavedConversationId = (await sbpCall(browser, 'dez.model/tab', firstTab) as { conversationId: string }).conversationId
    await newTab(browser)
    await sbpCall(browser, 'dez.model/tabs/replaceSections', firstTab, [{
      id: 'u1',
      role: 'user',
      content: [{ kind: 'text', text: `Draft with ![id=a](${appFilePath(app.home, 'assets/generated/images/image-tab.png')})` }],
    }])

    await sbpCall(browser, 'dez.model/settings/open', 'general')
    await waitFor(browser, '.unused-files-btn', 10_000)
    await recordRunSteps()
  })

  // The two buttons are at the bottom right of the dialog, where the
  // toasts of an earlier test stack: one of them would catch the click.
  beforeEach(async () => {
    await closeToasts(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
  })

  afterAll(async () => {
    await destroySession(browser)
    await app?.stop()
  })

  it('shows the progress of the scan of the files, then asks with the count and the size of each state of the box, and deletes nothing on a No', async () => {
    // A file time of now, as a paste that just stored its file gives, and
    // as a write of a file of an app gives.
    const now = new Date()
    fs.utimesSync(appFilePath(app.home, 'assets/images/image-young.png'), now, now)
    fs.utimesSync(appFilePath(app.home, 'apps', 'young-app', APP_CODE_FILE), now, now)
    expect(await cleanupState()).toStrictEqual(IDLE)

    await pointerClick(browser, '.unused-files-btn')
    await waitForValue(browser, 'prompt', () => promptMessage(browser), FILES_PROMPT)
    expect(await promptCheckbox(browser)).toStrictEqual({ label: BOX_LABEL, checked: true, focused: false })

    expect(await takeRunSteps()).toStrictEqual(scanSteps(FILES_BAR))
    expect(await cleanupState()).toStrictEqual({ bar: FILES_BAR, percent: '100', filesOff: true, appsOff: true })

    // Tab goes from Yes, which has the focus, round to the box, and Space
    // toggles it.
    await browser.keys(Key.Tab)
    expect(await promptCheckbox(browser)).toStrictEqual({ label: BOX_LABEL, checked: true, focused: true })
    await browser.keys(Key.Space)
    await waitForValue(browser, 'prompt with the box unchecked', () => promptMessage(browser), FILES_PROMPT_ALL)
    expect(await promptCheckbox(browser)).toStrictEqual({ label: BOX_LABEL, checked: false, focused: true })
    await clickPromptCheckbox(browser)
    await waitForValue(browser, 'prompt with the box checked', () => promptMessage(browser), FILES_PROMPT)

    await pointerClick(browser, '.confirm-btn--cancel')
    await waitForValue(browser, 'state after No', cleanupState, IDLE)
    expect(await promptMessage(browser)).toBeNull()
    expect(storedFiles()).toStrictEqual([...KEPT_FILES, ...UNUSED_FILES, HISTORY_IMAGE].sort())
    expect(cacheFiles()).toStrictEqual([...KEPT_CACHE_ENTRIES, ...UNUSED_CACHE_ENTRIES].sort())
    expect(appFolders()).toStrictEqual([...KEPT_APPS, ...UNUSED_APPS, HISTORY_APP].sort())
    expect(await openToasts(browser)).toEqual([])
  })

  it('deletes on a Yes with the box checked only the old files that no conversation, no open tab, and no conversation history names, and the old cache entries that nothing uses, and no app', async () => {
    await pointerClick(browser, '.unused-files-btn')
    await waitForValue(browser, 'prompt', () => promptMessage(browser), FILES_PROMPT)
    await pointerClick(browser, '.confirm-btn--confirm')

    await waitForValue(browser, 'result toast', () => openToasts(browser), [{ title: '', message: 'Deleted 8 unreferenced files (2.8 MB).' }])
    await waitForValue(browser, 'state after the delete', cleanupState, IDLE)
    expect(storedFiles()).toStrictEqual([...KEPT_FILES, HISTORY_IMAGE].sort())
    expect(cacheFiles()).toStrictEqual(KEPT_CACHE_ENTRIES)
    expect(fs.existsSync(path.join(workDir(app.home), 'work-left'))).toBe(false)
    expect(appFolders()).toStrictEqual([...KEPT_APPS, ...UNUSED_APPS, HISTORY_APP].sort())
    // The tab's text was never on disk, so only the texts in memory kept
    // its image.
    expect(fs.existsSync(conversationFilePath(app.home, unsavedConversationId))).toBe(false)
  })

  it('asks again for the file that only the conversation history names, and deletes it on a Yes with the box unchecked', async () => {
    await pointerClick(browser, '.unused-files-btn')
    await waitForValue(browser, 'prompt', () => promptMessage(browser), HISTORY_FILE_KEPT_PROMPT)
    await clickPromptCheckbox(browser)
    await waitForValue(browser, 'prompt with the box unchecked', () => promptMessage(browser), HISTORY_FILE_PROMPT)
    await pointerClick(browser, '.confirm-btn--confirm')

    await waitForValue(browser, 'result toast', () => openToasts(browser), [{ title: '', message: 'Deleted 1 unreferenced file (391 KB).' }])
    await waitForValue(browser, 'state after the delete', cleanupState, IDLE)
    expect(storedFiles()).toStrictEqual(KEPT_FILES)
    expect(fs.existsSync(historyPath())).toBe(true)
    expect(appFolders()).toStrictEqual([...KEPT_APPS, ...UNUSED_APPS, HISTORY_APP].sort())
  })

  it('tells that there are no unreferenced files, with no prompt', async () => {
    await pointerClick(browser, '.unused-files-btn')

    await waitForValue(browser, 'toast', async () => (await openToasts(browser)).some((toast) => toast.message === 'No unreferenced files found'), true)
    await waitForValue(browser, 'state after the scan', cleanupState, IDLE)
    expect(await promptMessage(browser)).toBeNull()
    expect(storedFiles()).toStrictEqual(KEPT_FILES)
    expect(cacheFiles()).toStrictEqual(KEPT_CACHE_ENTRIES)
    expect(appFolders()).toStrictEqual([...KEPT_APPS, ...UNUSED_APPS, HISTORY_APP].sort())
  })

  it('shows the progress of the scan of the apps, asks with the name of each app and the size of each state of the box, and deletes on a Yes with the box checked only the old apps that no text names', async () => {
    await takeRunSteps()
    await pointerClick(browser, '.unused-apps-btn')
    await waitForValue(browser, 'prompt', () => promptMessage(browser), APPS_PROMPT)
    expect(await promptCheckbox(browser)).toStrictEqual({ label: BOX_LABEL, checked: true, focused: false })

    expect(await takeRunSteps()).toStrictEqual(scanSteps(APPS_BAR))
    expect(await cleanupState()).toStrictEqual({ bar: APPS_BAR, percent: '100', filesOff: true, appsOff: true })

    await clickPromptCheckbox(browser)
    await waitForValue(browser, 'prompt with the box unchecked', () => promptMessage(browser), APPS_PROMPT_ALL)
    await clickPromptCheckbox(browser)
    await waitForValue(browser, 'prompt with the box checked', () => promptMessage(browser), APPS_PROMPT)

    await pointerClick(browser, '.confirm-btn--confirm')
    await waitForValue(browser, 'result toast', async () => (await openToasts(browser)).some((toast) => toast.message === 'Deleted 1 unreferenced app (147 KB).'), true)
    await waitForValue(browser, 'state after the delete', cleanupState, IDLE)
    expect(appFolders()).toStrictEqual([...KEPT_APPS, HISTORY_APP].sort())
    expect(storedFiles()).toStrictEqual(KEPT_FILES)
    expect(cacheFiles()).toStrictEqual(KEPT_CACHE_ENTRIES)
  })

  it('asks again for the app that only the conversation history names, and deletes it on a Yes with the box unchecked', async () => {
    await pointerClick(browser, '.unused-apps-btn')
    await waitForValue(browser, 'prompt', () => promptMessage(browser), HISTORY_APP_KEPT_PROMPT)
    await clickPromptCheckbox(browser)
    await waitForValue(browser, 'prompt with the box unchecked', () => promptMessage(browser), HISTORY_APP_PROMPT)
    await pointerClick(browser, '.confirm-btn--confirm')

    await waitForValue(browser, 'result toast', async () => (await openToasts(browser)).some((toast) => toast.message === 'Deleted 1 unreferenced app (59 KB).'), true)
    await waitForValue(browser, 'state after the delete', cleanupState, IDLE)
    expect(appFolders()).toStrictEqual(KEPT_APPS)
    expect(fs.existsSync(historyPath())).toBe(true)
  })

  it('tells that there are no unreferenced apps, with no prompt', async () => {
    await pointerClick(browser, '.unused-apps-btn')

    await waitForValue(browser, 'toast', async () => (await openToasts(browser)).some((toast) => toast.message === 'No unreferenced apps found'), true)
    await waitForValue(browser, 'state after the scan', cleanupState, IDLE)
    expect(await promptMessage(browser)).toBeNull()
    expect(appFolders()).toStrictEqual(KEPT_APPS)
    expect(await consoleErrors(browser)).toEqual([])
  })
})
