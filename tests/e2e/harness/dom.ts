import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Key } from 'webdriverio'
import type { E2EBrowser } from './session'

const artifactsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../artifacts')

/**
 * Type text into an input element using the per-character InputEvent
 * workaround. wry's automation session rejects WebDriver sendKeys
 * ("unsupported operation"), so we focus the element, then append each
 * character to `.value` and dispatch a synthetic InputEvent — this still
 * exercises the history panel's 150 ms debounce because each dispatch
 * triggers the same `input` listener the real keyboard would.
 * Pass `{ clear: true }` to empty the input first (with its own input
 * event) so a caller can replace a previous value outright.
 */
export async function typeInto (
  browser: E2EBrowser,
  selector: string,
  text: string,
  options: { clear?: boolean } = {}
): Promise<void> {
  await browser.execute((sel: string, chars: string, clear: boolean) => {
    const el = document.querySelector(sel) as HTMLInputElement | null
    if (!el) throw new Error(`typeInto: element not found: ${sel}`)
    el.focus()
    if (clear) {
      el.value = ''
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
    }
    for (const ch of chars) {
      el.value += ch
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }))
    }
  }, selector, text, options.clear === true)
}

/**
 * Poll until at least one element matching `selector` exists in the DOM.
 */
export async function waitFor (browser: E2EBrowser, selector: string, timeoutMs = 30_000): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        const el = await browser.$(selector)
        return el.isExisting()
      } catch {
        return false
      }
    },
    { timeout: timeoutMs, timeoutMsg: `waitFor: "${selector}" did not appear within ${timeoutMs}ms` }
  )
}

/** Whether an element matches `selector`. */
export async function exists (browser: E2EBrowser, selector: string): Promise<boolean> {
  return browser.execute((sel: string) => document.querySelector(sel) !== null, selector)
}

/**
 * Poll until `read()` returns `expected` (deep equality). The failure
 * message shows the last value read, which `waitUntil` alone would not.
 * Its cause is the `waitUntil` error: a timeout, or the error that the
 * last `read()` threw.
 */
export async function waitForValue<T> (browser: E2EBrowser, label: string, read: () => Promise<T>, expected: T): Promise<void> {
  let actual: T | undefined
  try {
    await browser.waitUntil(async () => {
      actual = await read()
      return isDeepStrictEqual(actual, expected)
    }, { timeout: 10_000, interval: 50 })
  } catch (err) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`, { cause: err })
  }
}

/**
 * Send real key actions, one action per character: a key repeated inside
 * one `browser.keys` chord is dropped.
 */
export async function typeKeys (browser: E2EBrowser, text: string): Promise<void> {
  for (const ch of text) await browser.keys(ch)
}

/**
 * Holds the frames of the page: each `requestAnimationFrame` call of the
 * page after this one waits until `releaseFrames`. So a spec can do steps
 * that surely come before the frame of a change. A frame that the page
 * asked for before this call still runs. The page draws, takes keys, and
 * runs WebDriver scripts as before; a harness helper that waits for a
 * frame does not return until `releaseFrames`. Call `releaseFrames` in a
 * `finally`, so that the next test of the app session has frames. Throws
 * when the frames are held already: a second hold would keep the stub of
 * the first as the real `requestAnimationFrame`.
 */
export async function holdFrames (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => {
    if (Reflect.get(window, '__e2eReleaseFrames')) throw new Error('holdFrames: the frames are held already; call releaseFrames first')
    const request = window.requestAnimationFrame
    const cancel = window.cancelAnimationFrame
    const held = new Map<number, FrameRequestCallback>()
    // Far above the ids of the frames that the page asked for before.
    let nextId = 1_000_000_000
    window.requestAnimationFrame = (callback) => {
      held.set(nextId, callback)
      return nextId++
    }
    window.cancelAnimationFrame = (id) => {
      if (!held.delete(id)) cancel.call(window, id)
    }
    Reflect.set(window, '__e2eReleaseFrames', (ran: () => void) => {
      Reflect.deleteProperty(window, '__e2eReleaseFrames')
      window.requestAnimationFrame = request
      window.cancelAnimationFrame = cancel
      const callbacks = [...held.values()]
      held.clear()
      for (const callback of callbacks) request.call(window, callback)
      // The callbacks of one frame run in the order of their requests.
      request.call(window, ran)
    })
  })
}

/** Ends `holdFrames`: the held frames run in the next frame of the page,
 *  in the order of their requests. Returns after they ran. Does nothing
 *  when no frames are held, so a second call runs no frame again. */
export async function releaseFrames (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => new Promise<void>((resolve) => {
    const release = Reflect.get(window, '__e2eReleaseFrames') as ((ran: () => void) => void) | undefined
    if (release) release(resolve)
    else resolve()
  }))
}

/**
 * Start a fresh record of the page's `console.error` calls. Errors thrown
 * inside CodeMirror plugins and Vue handlers are only logged, not thrown
 * to WebDriver, so a spec calls this in `beforeEach` and checks
 * `consoleErrors()` in `afterEach`. `console.error` is wrapped once per
 * page; later calls only empty the record.
 */
export async function resetConsoleErrors (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => {
    Reflect.set(window, '__e2eErrors', [])
    if (Reflect.get(window, '__e2eConsoleWrapped')) return
    Reflect.set(window, '__e2eConsoleWrapped', true)
    const original = console.error.bind(console)
    console.error = (...args: unknown[]) => {
      const record = Reflect.get(window, '__e2eErrors') as string[]
      // A WebKit stack holds only the frames, not the error's name and
      // message, so the record gets the error's text first. A stack of
      // another engine starts with that text: it goes once.
      record.push(args.map((arg) => {
        if (!(arg instanceof Error)) return String(arg)
        const text = String(arg)
        if (!arg.stack) return text
        return arg.stack.startsWith(text) ? arg.stack : `${text}\n${arg.stack}`
      }).join(' '))
      original(...args)
    }
  })
}

/**
 * The `console.error` calls recorded since the last `resetConsoleErrors()`.
 */
export async function consoleErrors (browser: E2EBrowser): Promise<string[]> {
  return browser.execute(() => Reflect.get(window, '__e2eErrors') as string[])
}

/**
 * Stop every `dez.controller/openUrl` call with an SBP filter (a filter that
 * returns false stops the call) and record its URL, so that no browser
 * opens. Call it once per app start.
 */
export async function stopOpenUrl (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => {
    const sbp = Reflect.get(window, 'sbp') as (selector: string, ...args: unknown[]) => unknown
    const opened: string[] = []
    Reflect.set(window, '__e2eOpenedUrls', opened)
    sbp('sbp/filters/selector/add', 'dez.controller/openUrl', (_domain: string, _selector: string, data: unknown[]) => {
      opened.push(String(data[0]))
      return false
    })
  })
}

/** The URLs that `dez.controller/openUrl` got since `stopOpenUrl` or the
 *  last `clearOpenedUrls`. */
export async function openedUrls (browser: E2EBrowser): Promise<string[]> {
  return browser.execute(() => [...Reflect.get(window, '__e2eOpenedUrls') as string[]])
}

export async function clearOpenedUrls (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => {
    (Reflect.get(window, '__e2eOpenedUrls') as string[]).length = 0
  })
}

/**
 * Records the texts that the page writes with `navigator.clipboard.writeText`,
 * in place of the system clipboard: WebDriver cannot read the system
 * clipboard, and its keys are no real input events, so Wayland would not
 * give the app the clipboard anyway. Call `restoreClipboard` in a `finally`.
 */
export async function recordClipboard (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => {
    const copies: string[] = []
    Reflect.set(window, '__e2eCopies', copies)
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => { copies.push(text) } })
  })
}

/** The texts that the page copied since `recordClipboard`, in order. */
export async function recordedCopies (browser: E2EBrowser): Promise<string[]> {
  return browser.execute(() => [...Reflect.get(window, '__e2eCopies') as string[]])
}

/** Ends `recordClipboard`: `writeText` is the page's own again. */
export async function restoreClipboard (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => {
    Reflect.deleteProperty(navigator.clipboard, 'writeText')
    Reflect.deleteProperty(window, '__e2eCopies')
  })
}

/**
 * Poll until exactly `count` `.history-row` elements are rendered.
 * Useful after search queries where the panel re-renders asynchronously
 * (debounced input -> re-index -> DOM update).
 */
export async function waitForRowCount (browser: E2EBrowser, expected: number, timeoutMs = 30_000): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        const count = await browser.execute(() => document.querySelectorAll('.history-row').length)
        return count === expected
      } catch {
        return false
      }
    },
    { timeout: timeoutMs, timeoutMsg: `waitForRowCount: expected ${expected} .history-row elements within ${timeoutMs}ms` }
  )
}

/**
 * Click an element via executed JS (`el.click()`). wry's automation session
 * rejects WebDriver's native `element/click` endpoint with "unsupported
 * operation" (the same limitation as sendKeys), so specs never use
 * webdriverio's `.click()`. This click sends no mousedown, so the focus
 * stays as it is; `pointerClick` sends real mouse events.
 */
export async function click (browser: E2EBrowser, selector: string): Promise<void> {
  await browser.execute((sel: string) => {
    const el = document.querySelector(sel) as HTMLElement | null
    if (!el) throw new Error(`click: element not found: ${sel}`)
    el.click()
  }, selector)
}

/** Click, as `click` does, the first element that matches `selector` and
 *  whose trimmed text is `text`. */
export async function clickWithText (browser: E2EBrowser, selector: string, text: string): Promise<void> {
  await browser.execute((sel: string, wanted: string) => {
    const el = [...document.querySelectorAll<HTMLElement>(sel)].find((candidate) => candidate.textContent?.trim() === wanted)
    if (!el) throw new Error(`clickWithText: no ${sel} with the text "${wanted}"`)
    el.click()
  }, selector, text)
}

/** A point in viewport px, for WebDriver pointer actions. */
export interface Point {
  x: number
  y: number
}

/** The center of an element in viewport px, rounded. */
export async function elementCenter (browser: E2EBrowser, selector: string): Promise<Point> {
  return browser.execute((sel: string) => {
    const el = document.querySelector(sel)
    if (!el) throw new Error(`elementCenter: element not found: ${sel}`)
    const rect = el.getBoundingClientRect()
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
  }, selector)
}

/** Whether the first element that matches `selector` is the top one at its
 *  own center: no other layer (an overlay, a fullscreen element) covers it
 *  there. False when no element matches. */
export async function isOnTop (browser: E2EBrowser, selector: string): Promise<boolean> {
  return browser.execute((sel: string) => {
    const el = document.querySelector(sel)
    if (!el) return false
    const rect = el.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return hit !== null && el.contains(hit)
  }, selector)
}

/** The color of the CSS variable `name` of the page, as a computed
 *  background (`rgb(…)` or `rgba(…)`). */
export async function themeColor (browser: E2EBrowser, name: string): Promise<string> {
  return browser.execute((variable: string) => {
    const probe = document.createElement('div')
    probe.style.background = `var(${variable})`
    document.body.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  }, name)
}

/** Move the mouse pointer to `point`, with no button down. */
export async function movePointer (browser: E2EBrowser, point: Point): Promise<void> {
  await browser.action('pointer', { parameters: { pointerType: 'mouse' } })
    .move({ x: Math.round(point.x), y: Math.round(point.y), origin: 'viewport' })
    .perform()
}

/**
 * Click at `point` with WebDriver pointer actions: a real mousedown,
 * mouseup, and click, with the browser's default actions (the focus moves
 * unless the page prevents the mousedown). WebKitWebDriver accepts pointer
 * actions, unlike the `element/click` endpoint (see `click`). `count`
 * clicks with no pause between them: 2 is a double-click, 3 a triple-click.
 * Each call starts a new click series (`event.detail` is 1), also right
 * after another call at the same place; for a double-click with a set gap,
 * use `pointerDoubleClick`.
 */
export async function pointerClickAt (browser: E2EBrowser, point: Point, count = 1): Promise<void> {
  let action = browser.action('pointer', { parameters: { pointerType: 'mouse' } })
    .move({ x: Math.round(point.x), y: Math.round(point.y), origin: 'viewport' })
  for (let i = 0; i < count; i++) action = action.down({ button: 0 }).up({ button: 0 })
  await action.perform()
}

/** Click the center of an element with `pointerClickAt`. */
export async function pointerClick (browser: E2EBrowser, selector: string): Promise<void> {
  await pointerClickAt(browser, await elementCenter(browser, selector))
}

/** A Shift+click at `point` with real pointer actions, as `pointerClickAt`
 *  gives one; Shift is down for the whole click. */
export async function pointerShiftClickAt (browser: E2EBrowser, point: Point): Promise<void> {
  // One `actions` call, so that the key and pointer ticks run together.
  await browser.actions([
    browser.action('key').down(Key.Shift).pause(0).pause(0).pause(0).up(Key.Shift),
    browser.action('pointer', { parameters: { pointerType: 'mouse' } })
      .move({ x: Math.round(point.x), y: Math.round(point.y), origin: 'viewport' })
      .pause(0)
      .down({ button: 0 })
      .up({ button: 0 }),
  ])
}

/**
 * Right-click at `point` with WebDriver pointer actions: a real press of the
 * right button, which the page gets as `mousedown` and `contextmenu`. Use
 * it only where the page cancels the `contextmenu` event: elsewhere the
 * webview opens its own menu, a native popup that WebDriver cannot close.
 * WebKitWebDriver sends the release as one of the left button (`button` 0,
 * `buttons` 2), so the page also gets a `click` where the release is, and
 * every later event of the session has `buttons` 2, a left click too: a
 * hover that waits for no button down (the preview box of a mention chip)
 * never comes after it.
 */
export async function pointerRightClickAt (browser: E2EBrowser, point: Point): Promise<void> {
  await browser.action('pointer', { parameters: { pointerType: 'mouse' } })
    .move({ x: Math.round(point.x), y: Math.round(point.y), origin: 'viewport' })
    .down({ button: 2 })
    .up({ button: 2 })
    .perform()
}

/**
 * Double-click the center of an element with WebDriver pointer actions: two
 * real clicks in one action sequence, so the second click has
 * `event.detail` 2. `gapMs` is the time between the clicks; WebKitGTK still
 * counts a double-click at 150 ms, but not at 600 ms.
 */
export async function pointerDoubleClick (browser: E2EBrowser, selector: string, gapMs: number): Promise<void> {
  const center = await elementCenter(browser, selector)
  await browser.action('pointer', { parameters: { pointerType: 'mouse' } })
    .move({ x: center.x, y: center.y, origin: 'viewport' })
    .down({ button: 0 })
    .up({ button: 0 })
    .pause(gapMs)
    .down({ button: 0 })
    .up({ button: 0 })
    .perform()
}

// The input source of `pointerDrag`, `pointerPress`, and `pointerRelease`. A
// button held by one action call is released only by an `up` from the same
// source: WebKitWebDriver's `releaseActions` sends no pointerup, and a source
// that pressed nothing has no button to release.
const DRAG_POINTER = { id: 'dragMouse', parameters: { pointerType: 'mouse' } } as const

/**
 * Drag with WebDriver pointer actions: press at the center of the element
 * `from` (a selector), or at the viewport point `from`, and move in a
 * straight line to `toX` (viewport px) on the same row, or on row `toY` when
 * given, in steps of at most 10 px, one pointermove each, as a real mouse
 * sends them. Then release, unless `release` is false: the button stays
 * down until `pointerRelease`.
 */
export async function pointerDrag (
  browser: E2EBrowser,
  from: string | Point,
  toX: number,
  options: { release?: boolean, toY?: number } = {}
): Promise<void> {
  const start = typeof from === 'string' ? await elementCenter(browser, from) : from
  const fromX = Math.round(start.x)
  const fromY = Math.round(start.y)
  const toY = options.toY ?? fromY
  const steps = Math.max(1, Math.ceil(Math.hypot(toX - fromX, toY - fromY) / 10))
  let action = browser.action('pointer', DRAG_POINTER)
    .move({ x: fromX, y: fromY, origin: 'viewport' })
    .down({ button: 0 })
  for (let step = 1; step <= steps; step++) {
    const x = Math.round(fromX + (toX - fromX) * step / steps)
    const y = Math.round(fromY + (toY - fromY) * step / steps)
    action = action.move({ x, y, origin: 'viewport', duration: 10 })
  }
  if (options.release === false) {
    await action.perform(true)
  } else {
    await action.up({ button: 0 }).perform()
  }
}

/**
 * Press the button at a viewport point and hold it, with no move: a click
 * that `pointerRelease` ends. For checks between the press and the release.
 */
export async function pointerPress (browser: E2EBrowser, x: number, y: number): Promise<void> {
  await browser.action('pointer', DRAG_POINTER)
    .move({ x, y, origin: 'viewport' })
    .down({ button: 0 })
    .perform(true)
}

/** Release the button that `pointerPress` or `pointerDrag(…, { release: false })` holds. */
export async function pointerRelease (browser: E2EBrowser): Promise<void> {
  await browser.action('pointer', DRAG_POINTER).up({ button: 0 }).perform()
}

/** The outer size of the app window, as WebDriver's window rect gives it. */
export interface WindowSize {
  width: number
  height: number
}

/**
 * Run `work` in a smaller window, whose size `resize` gives from the size
 * of the window. Then set the window back to the size that it had, and wait
 * until the page has its old size again: the later tests of a spec need it.
 * WebDriver's window rect sets back the exact size that it read. The window
 * API's sizes do not, under the kwin recipe's client-side decorations.
 *
 * After each size change, this also waits until the page draws the new
 * size, as it does at each step of a real resize. WebKit sets `innerWidth`
 * and lays out the page at once, but the `scroll` events of that layout
 * (a scroll box that the new size cut) and the `ResizeObserver` calls come
 * only with the next frame. With the slow frames of software GL, the next
 * size change came first, and the page saw the cut only at that size: the
 * tab strip took it as a scroll of the user (`onStripScroll`, `TabBar.vue`).
 * In each frame the `scroll` events run before the frame callbacks, and the
 * `ResizeObserver` calls after them, so the wait is two frames. Do not call
 * it between `holdFrames` and `releaseFrames`.
 */
export async function withSmallerWindow (browser: E2EBrowser, resize: (size: WindowSize) => WindowSize, work: () => Promise<void>): Promise<void> {
  const pageSize = (): Promise<string> => browser.execute(() => `${window.innerWidth}x${window.innerHeight}`)
  const sizeDrawn = async (): Promise<void> => {
    await browser.execute(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
  }
  const page = await pageSize()
  const { width, height } = await browser.getWindowRect()
  try {
    const smaller = resize({ width, height })
    await browser.setWindowRect(null, null, smaller.width, smaller.height)
    await waitForValue(browser, 'a smaller page', async () => await pageSize() !== page, true)
    await sizeDrawn()
    await work()
  } finally {
    await browser.setWindowRect(null, null, width, height)
    await waitForValue(browser, 'page size after the window size is back', pageSize, page)
    await sizeDrawn()
  }
}

/**
 * Open the history panel by clicking the toolbar toggle button and
 * waiting for the overlay to render.
 */
export async function openHistoryPanel (browser: E2EBrowser): Promise<void> {
  await click(browser, 'button[title^="History"]')
  await waitFor(browser, '.history-overlay')
}

/** Whether the search field of the History panel has the focus. */
export async function historySearchHasFocus (browser: E2EBrowser): Promise<boolean> {
  return browser.execute(() => document.activeElement?.matches('.history-search') ?? false)
}

/** Close Settings with Esc, on any page, and wait until it is gone. */
export async function closeSettings (browser: E2EBrowser): Promise<void> {
  await browser.keys([Key.Escape])
  await waitForValue(browser, 'Settings open', () => browser.execute(() => document.querySelector('.settings-overlay') !== null), false)
}

/** Click the nav button of the open Settings whose label is `label`. */
export async function clickSettingsNav (browser: E2EBrowser, label: string): Promise<void> {
  await clickWithText(browser, '.settings-nav-btn', label)
}

/** The message of the open `dez.ui/confirm` prompt; null when none is
 *  open. */
export async function promptMessage (browser: E2EBrowser): Promise<string | null> {
  return browser.execute(() => document.querySelector('.confirm-dialog .confirm-message')?.textContent ?? null)
}

/** The labels of the buttons of the open `dez.ui/confirm` prompt, in
 *  order; null when none is open. */
export async function promptButtons (browser: E2EBrowser): Promise<string[] | null> {
  return browser.execute(() => {
    const dialog = document.querySelector('.confirm-dialog')
    return dialog && Array.from(dialog.querySelectorAll('.dialog-btn'), (button) => button.textContent?.trim() ?? '')
  })
}

/** The checkbox of the open `dez.ui/confirm` prompt: its label, whether it
 *  is checked, and whether it has the focus; null when the prompt has none
 *  or no prompt is open. */
export async function promptCheckbox (browser: E2EBrowser): Promise<{ label: string, checked: boolean, focused: boolean } | null> {
  return browser.execute(() => {
    const row = document.querySelector('.confirm-dialog .confirm-checkbox')
    const input = row?.querySelector('input')
    return row && input ? { label: row.textContent?.trim() ?? '', checked: input.checked, focused: document.activeElement === input } : null
  })
}

/** Toggles the checkbox of the open `dez.ui/confirm` prompt with a click
 *  (`pointerClick`). */
export async function clickPromptCheckbox (browser: E2EBrowser): Promise<void> {
  await pointerClick(browser, '.confirm-dialog .confirm-checkbox input')
}

/** A new path in `tests/e2e/artifacts/`, which CI uploads, for a file of a
 *  failed test: `<name>-<time>.png`. */
export async function artifactPath (name: string): Promise<string> {
  await fs.promises.mkdir(artifactsDir, { recursive: true })
  return path.join(artifactsDir, `${name}-${Date.now()}.png`)
}

/**
 * Save a WebDriver screenshot to `tests/e2e/artifacts/` on test failure.
 * Call from an `afterEach` hook with the Vitest task context so the
 * filename reflects the failed test. No-op when the test passed.
 *
 * Usage in a spec:
 * ```ts
 * afterEach(async (ctx) => { await screenshotOnFailure(browser, ctx) })
 * ```
 */
export async function screenshotOnFailure (
  browser: E2EBrowser | null | undefined,
  ctx: { task: { name?: string; result?: { state?: string } } }
): Promise<void> {
  // Vitest's TestContext has no top-level `state`; the fail state lives at
  // task.result.state, which the runner sets to 'fail' before afterEach
  // hooks run (a passing test is still 'run' at that point).
  if (ctx.task.result?.state !== 'fail' || !browser) return
  const safeName = (ctx.task.name ?? 'unknown').replace(/[^a-zA-Z0-9_-]+/g, '_')
  const filePath = await artifactPath(safeName)
  try {
    const png = await browser.takeScreenshot()
    await fs.promises.writeFile(filePath, png, 'base64')
    console.error(`[e2e] failure screenshot saved: ${filePath}`)
  } catch (err) {
    console.error('[e2e] failed to capture screenshot', err)
  }
}
