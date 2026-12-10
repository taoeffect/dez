import type { EditorView } from '@codemirror/view'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import type { ModelRef, Tab } from '../../src/model/chat/types'
import type { SectionData } from '../../src/model/persistence/types'
import { startApp, type RunningApp } from './harness/app'
import {
  click,
  consoleErrors,
  openHistoryPanel,
  pointerClick,
  pointerClickAt,
  pointerDrag,
  pointerRelease,
  resetConsoleErrors,
  screenshotOnFailure,
  typeKeys,
  waitFor,
  waitForValue,
  withSmallerWindow,
  type Point,
  type WindowSize,
} from './harness/dom'
import { findDropdownOpen } from './harness/find'
import { makeConversation, readAppState, seedAppState, seedConversation } from './harness/fixtures'
import { MP4_VIDEO, shownPlayers, tempClipTag, waitForPlayerFullscreen } from './harness/media'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import {
  activeConversationId,
  activeTabId,
  editorDoc,
  focusEditor,
  focusedArea,
  newTab,
  openSeededConversation,
  savedPillLines,
  sbpCall,
  threadSections,
  viewPlace,
} from './harness/thread'

const MAX_CLICKS = 40
// Clicks to make while the tabs overflow the strip, counting the click that
// first makes them overflow.
const OVERFLOWING_CLICKS = 3

interface TabBarState {
  tabCount: number
  overflows: boolean
  view: {
    newTabButtonInHeader: boolean
    newTabButtonOnTop: boolean
    lastTabActive: boolean
    activeTabVisible: boolean
  }
}

// Where the new-tab button and the active tab are on screen. The strip is
// the scrolling parent of the tabs; a part of it outside its box is
// scrolled out of view.
async function tabBarState (browser: E2EBrowser): Promise<TabBarState> {
  return browser.execute(() => {
    const header = document.querySelector('header.tab-bar')
    const button = document.querySelector('.tab-new')
    const tabs = Array.from(document.querySelectorAll('.tab'))
    const strip = tabs[0]?.parentElement
    const active = document.querySelector('.tab--active')
    if (!header || !button || !strip || !active) throw new Error('tab bar parts not found')

    const inside = (inner: DOMRect, outer: DOMRect): boolean =>
      inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 &&
      inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5
    const buttonRect = button.getBoundingClientRect()
    const headerRect = header.getBoundingClientRect()
    const hit = document.elementFromPoint(
      buttonRect.left + buttonRect.width / 2,
      buttonRect.top + buttonRect.height / 2
    )
    const activeRect = active.getBoundingClientRect()
    return {
      tabCount: tabs.length,
      overflows: strip.scrollWidth > strip.clientWidth,
      view: {
        newTabButtonInHeader: buttonRect.width > 0 && inside(buttonRect, headerRect),
        newTabButtonOnTop: hit !== null && button.contains(hit),
        lastTabActive: active === tabs[tabs.length - 1],
        activeTabVisible: inside(activeRect, strip.getBoundingClientRect()) && inside(activeRect, headerRect),
      },
    }
  })
}

// The tab titles in tab bar order, and the index of the active tab.
async function tabStrip (browser: E2EBrowser): Promise<{ titles: string[], active: number }> {
  return browser.execute(() => {
    const tabs = Array.from(document.querySelectorAll('.tab-strip > .tab'))
    return {
      titles: tabs.map((tab) => tab.querySelector('.tab-title')?.textContent ?? ''),
      active: tabs.findIndex((tab) => tab.classList.contains('tab--active')),
    }
  })
}

async function conversationIds (browser: E2EBrowser): Promise<string[]> {
  const tabs = await sbpCall(browser, 'dez.model/tabs/list') as Array<{ conversationId: string }>
  return tabs.map((tab) => tab.conversationId)
}

async function tabIds (browser: E2EBrowser): Promise<string[]> {
  const tabs = await sbpCall(browser, 'dez.model/tabs/list') as Array<{ id: string }>
  return tabs.map((tab) => tab.id)
}

async function horizontalBounds (browser: E2EBrowser, selector: string): Promise<{ left: number, right: number }> {
  return browser.execute((sel: string) => {
    const element = document.querySelector(sel)
    if (!element) throw new Error(`horizontalBounds: element not found: ${sel}`)
    const { left, right } = element.getBoundingClientRect()
    return { left, right }
  }, selector)
}

// How far the tab strip scrolls, and how far it is scrolled now.
async function stripScroll (browser: E2EBrowser): Promise<{ max: number, left: number }> {
  return browser.execute(() => {
    const strip = document.querySelector('.tab-strip')
    if (!strip) throw new Error('stripScroll: .tab-strip not found')
    return { max: strip.scrollWidth - strip.clientWidth, left: strip.scrollLeft }
  })
}

// The doc line at the top of the editor's view and the caret.
async function topLineAndCaret (browser: E2EBrowser): Promise<{ topLine: number, caret: number }> {
  const { line, head } = await viewPlace(browser)
  return { topLine: line, caret: head }
}

async function scrollerTop (browser: E2EBrowser): Promise<number> {
  return browser.execute(() => {
    const scroller = document.querySelector('.cm-scroller')
    if (!scroller) throw new Error('scrollerTop: .cm-scroller not found')
    return scroller.scrollTop
  })
}

// Takes the focus out of the editor, as a click on a part of the page that
// takes no focus does.
async function blurFocus (browser: E2EBrowser): Promise<void> {
  await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur())
  await waitForValue(browser, 'focus after a blur', () => focusedArea(browser), 'body')
}

// A tab's sections as the store holds them, with the fields that the
// editor's section models carry (id, role, model, thinking) and the text.
async function tabSections (browser: E2EBrowser, tabId: string): Promise<Array<{
  id: string
  role: string
  text: string
  model: ModelRef | null
  thinking: string | null
}>> {
  const tab = await sbpCall(browser, 'dez.model/tab', tabId) as Tab | null
  if (!tab) throw new Error(`tabSections: no tab ${tabId}`)
  return tab.sections.map((section) => ({
    id: section.id,
    role: section.role,
    text: section.content.map((node) => node.kind === 'text' ? node.text : '').join(''),
    model: section.model ?? null,
    thinking: section.thinking?.text ?? null,
  }))
}

// The center of the title of the History row titled `title`, or null while
// the panel shows no such row.
async function historyRowCenter (browser: E2EBrowser, title: string): Promise<Point | null> {
  return browser.execute((wanted: string) => {
    const heading = Array.from(document.querySelectorAll('.history-row h3')).find((h3) => h3.textContent === wanted)
    if (!heading) return null
    const rect = heading.getBoundingClientRect()
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
  }, title)
}

// Opens a saved conversation as the user does: a click on its History row.
async function openFromHistory (browser: E2EBrowser, title: string): Promise<void> {
  await openHistoryPanel(browser)
  await waitForValue(browser, `History row "${title}"`, async () => (await historyRowCenter(browser, title)) !== null, true)
  const row = await historyRowCenter(browser, title)
  if (!row) throw new Error(`openFromHistory: no History row "${title}"`)
  await pointerClickAt(browser, row)
  await waitForValue(browser, 'History panel closed', async () => (await browser.$('.history-overlay')).isExisting(), false)
}

// Questions and answers that end with an empty user section, as a saved
// reply leaves a thread. Each answer has `model` and its own thinking.
function questionsAndAnswers (name: string, turns: number, model: ModelRef): SectionData[] {
  const sections: SectionData[] = []
  for (let turn = 1; turn <= turns; turn++) {
    sections.push({ role: 'user', nodes: [{ kind: 'text', text: `${name} question ${turn}` }] })
    sections.push({
      role: 'agent',
      nodes: [{ kind: 'text', text: `${name} answer ${turn}` }],
      model,
      thinking: { text: `${name} thinking ${turn}` },
    })
  }
  sections.push({ role: 'user', nodes: [] })
  return sections
}

// One user message of 150 lines, so the view can scroll, and its reply.
function longQuestion (name: string): SectionData[] {
  const text = Array.from({ length: 150 }, (_, i) => `${name} line ${i + 1}`).join('\n')
  return [
    { role: 'user', nodes: [{ kind: 'text', text }] },
    { role: 'agent', nodes: [{ kind: 'text', text: 'Reply.' }] },
  ]
}

const VISIBLE = {
  newTabButtonInHeader: true,
  newTabButtonOnTop: true,
  lastTabActive: true,
  activeTabVisible: true,
}

describe('tab bar', () => {
  let app: RunningApp
  let browser: E2EBrowser

  beforeAll(async () => {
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

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
  })

  afterAll(async () => {
    await destroySession(browser)
    await app?.stop()
  })

  // Regression: the `+` was the last item of the scrolling strip, so after a
  // click the strip scrolled the new tab to its right edge and the `+` out
  // of view.
  it('keeps the new-tab button visible while tabs overflow the strip', async () => {
    let tabCount = (await tabBarState(browser)).tabCount
    let overflowingClicks = 0

    for (let clickNumber = 1; clickNumber <= MAX_CLICKS && overflowingClicks < OVERFLOWING_CLICKS; clickNumber++) {
      await click(browser, '.tab-new')
      tabCount += 1
      // The read that matches also tells whether the tabs overflow now.
      let overflows = false
      await waitForValue(browser, `tab bar after click ${clickNumber}`, async () => {
        const state = await tabBarState(browser)
        overflows = state.overflows
        return { tabCount: state.tabCount, view: state.view }
      }, { tabCount, view: VISIBLE })
      if (overflows) overflowingClicks += 1
    }

    expect(overflowingClicks, 'clicks made while the tabs overflow the strip').toBe(OVERFLOWING_CLICKS)

    // Scrolled back to the first tab, the button must still be on screen.
    await browser.execute(() => {
      const strip = document.querySelector('.tab')?.parentElement
      if (strip) strip.scrollLeft = 0
    })
    await waitForValue(browser, 'new-tab button with the strip scrolled to the start', async () => {
      const { newTabButtonInHeader, newTabButtonOnTop } = (await tabBarState(browser)).view
      return { newTabButtonInHeader, newTabButtonOnTop }
    }, { newTabButtonInHeader: true, newTabButtonOnTop: true })
  })

  // Ctrl+W, then Ctrl+Shift+T: the tab comes back at its place, active, with
  // its title and the text that was typed but never sent (it is not on
  // disk). Before the fix, Ctrl+Shift+T opened a new tab, as Ctrl+T does.
  // browser.keys skip GTK, so this tests the page handler, not the menu
  // accelerators.
  it('reopens a closed tab with Ctrl+Shift+T, and Ctrl+T still opens a new tab', async () => {
    const start = (await tabStrip(browser)).titles
    const typedIndex = start.length
    const withTypedTab = [...start, 'Unsent words', 'New Tab']

    await focusEditor(browser)
    await browser.keys([Key.Control, 't'])
    await waitForValue(browser, 'tabs after Ctrl+T', () => tabStrip(browser), { titles: [...start, 'New Tab'], active: typedIndex })
    await focusEditor(browser)
    await typeKeys(browser, 'Unsent words')
    await browser.keys([Key.Control, 't'])
    await waitForValue(browser, 'tabs after typing and Ctrl+T', () => tabStrip(browser), { titles: withTypedTab, active: typedIndex + 1 })

    const typedConversationId = (await conversationIds(browser))[typedIndex]
    await click(browser, `.tab-strip > .tab:nth-child(${typedIndex + 1})`)
    await waitForValue(browser, 'typed tab selected', () => tabStrip(browser), { titles: withTypedTab, active: typedIndex })
    await focusEditor(browser)
    await browser.keys([Key.Control, 'w'])
    await waitForValue(browser, 'tabs after Ctrl+W', () => tabStrip(browser), { titles: [...start, 'New Tab'], active: typedIndex })

    await focusEditor(browser)
    await browser.keys([Key.Control, Key.Shift, 't'])
    await waitForValue(browser, 'tabs after Ctrl+Shift+T', () => tabStrip(browser), { titles: withTypedTab, active: typedIndex })
    expect((await conversationIds(browser))[typedIndex]).toBe(typedConversationId)
    expect(await threadSections(browser)).toEqual([{ role: 'user', text: 'Unsent words' }])

    await focusEditor(browser)
    await browser.keys([Key.Control, 't'])
    const withNewTab = [...withTypedTab, 'New Tab']
    await waitForValue(browser, 'tabs after Ctrl+T', () => tabStrip(browser), { titles: withNewTab, active: withNewTab.length - 1 })
    expect(await threadSections(browser)).toEqual([{ role: 'user', text: '' }])
  })

  // Regression: a tab came back at the top of its doc, with the caret at the
  // doc start, after a tab switch and after Ctrl+Shift+T.
  it('shows a tab where the user left it, after a tab switch and after Ctrl+Shift+T', async () => {
    const id = 'tabs-e2e-long'
    const text = Array.from({ length: 150 }, (_, i) => `line ${i + 1}`).join('\n')
    await seedConversation(app.home, makeConversation({
      id,
      title: id,
      sections: [
        { role: 'user', nodes: [{ kind: 'text', text }] },
        { role: 'agent', nodes: [{ kind: 'text', text: 'Reply.' }] },
      ],
    }))
    await sbpCall(browser, 'dez.model/tabs/openConversation', id)
    let opened = { titles: [] as string[], active: -1 }
    await waitForValue(browser, 'long tab open', async () => {
      opened = await tabStrip(browser)
      return opened.titles[opened.active]
    }, id)
    const longTab = `.tab-strip > .tab:nth-child(${opened.active + 1})`

    // Focus first: a script focus of the editor scrolls it to the caret.
    await focusEditor(browser)
    await browser.keys([Key.Control, Key.End])
    const docLength = (await editorDoc(browser)).length
    let bottom = { topLine: 0, caret: 0 }
    await waitForValue(browser, 'caret at the doc end', async () => {
      bottom = await topLineAndCaret(browser)
      return bottom.caret
    }, docLength)
    expect(bottom.topLine).toBeGreaterThan(100)

    await browser.keys([Key.Control, 't'])
    await waitForValue(browser, 'new tab active', async () => (await tabStrip(browser)).active, opened.titles.length)
    await click(browser, longTab)
    await waitForValue(browser, 'long tab active', async () => (await tabStrip(browser)).active, opened.active)
    await waitForValue(browser, 'place after the tab switch', () => topLineAndCaret(browser), bottom)

    await focusEditor(browser)
    await browser.keys([Key.Control, 'w'])
    // By conversation id: the tab title is now the first user line, not id.
    await waitForValue(browser, 'long tab closed', async () => (await conversationIds(browser)).includes(id), false)
    await focusEditor(browser)
    await browser.keys([Key.Control, Key.Shift, 't'])
    // The index alone is true before the reopen: the close activates the
    // new tab, which moves into the long tab's index.
    await waitForValue(browser, 'long tab reopened', async () => {
      const { active } = await tabStrip(browser)
      return { conversationId: (await conversationIds(browser))[active], active }
    }, { conversationId: id, active: opened.active })
    await waitForValue(browser, 'place after Ctrl+Shift+T', () => topLineAndCaret(browser), bottom)
  })

  // A new tab takes the focus, so the user can type in it at once. A press
  // on `+` takes the focus, and the second check starts with no focus, so
  // both checks start with the focus outside the editor. Before the fix,
  // the typed keys went nowhere. With Settings open, Ctrl+T still makes a
  // tab behind it, and the focus stays in Settings.
  it('focuses the editor of a new tab, except while Settings is open', async () => {
    const start = (await tabStrip(browser)).titles

    await pointerClick(browser, '.tab-new')
    await waitForValue(browser, 'focus after a click on +', () => focusedArea(browser), 'editor')
    await typeKeys(browser, 'Plus words')
    const afterPlus = [...start, 'Plus words']
    await waitForValue(browser, 'tabs after typing in the + tab', () => tabStrip(browser), { titles: afterPlus, active: start.length })

    await blurFocus(browser)
    await browser.keys([Key.Control, 't'])
    await waitForValue(browser, 'focus after Ctrl+T', () => focusedArea(browser), 'editor')
    await typeKeys(browser, 'Key words')
    const afterKey = [...afterPlus, 'Key words']
    await waitForValue(browser, 'tabs after typing in the Ctrl+T tab', () => tabStrip(browser), { titles: afterKey, active: afterPlus.length })

    await sbpCall(browser, 'dez.model/settings/open', 'general')
    await waitFor(browser, '.settings-nav-btn')
    await pointerClick(browser, '.settings-nav-btn')
    await waitForValue(browser, 'focus after a click in Settings', () => focusedArea(browser), 'button')
    await browser.keys([Key.Control, 't'])
    await waitForValue(browser, 'tabs after Ctrl+T in Settings', () => tabStrip(browser), { titles: [...afterKey, 'New Tab'], active: afterKey.length })
    expect(await focusedArea(browser)).toBe('button')
    expect(await sbpCall(browser, 'dez.model/settings/isOpen')).toBe(true)

    await browser.keys([Key.Escape])
    await waitForValue(browser, 'Settings open', () => sbpCall(browser, 'dez.model/settings/isOpen'), false)
  })

  // The Close Tab key and menu item pass `panelFirst`: an open panel (one
  // layer a press) closes first, and the tab closes only when no panel is
  // open.
  it('closes an open panel, not the tab, with Close Tab, and the tab when no panel is open', async () => {
    await newTab(browser)
    const tabs = await tabIds(browser)
    const active = await activeTabId(browser)

    // History takes the focus into its search field; the key goes on to the
    // window handler from there.
    await openHistoryPanel(browser)
    await browser.keys([Key.Control, 'w'])
    await waitForValue(browser, 'History open after Ctrl+W', () => sbpCall(browser, 'dez.model/settings/isHistoryOpen'), false)
    expect(await tabIds(browser)).toEqual(tabs)

    // The path of the menu item.
    const panels = [
      ['Settings', 'dez.model/settings/open', 'dez.model/settings/isOpen'],
      ['Help', 'dez.model/settings/helpOpen', 'dez.model/settings/isHelpOpen'],
    ] as const
    for (const [panel, open, isOpen] of panels) {
      await sbpCall(browser, open)
      await waitForValue(browser, `${panel} open`, () => sbpCall(browser, isOpen), true)
      await sbpCall(browser, 'dez.controller/closeTab', active, { panelFirst: true })
      await waitForValue(browser, `${panel} open after Close Tab`, () => sbpCall(browser, isOpen), false)
      expect(await tabIds(browser)).toEqual(tabs)
    }

    await focusEditor(browser)
    await browser.keys([Key.Control, 'w'])
    await waitForValue(browser, 'tabs after Ctrl+W with no panel', () => tabIds(browser), tabs.filter((id) => id !== active))
  })

  const activeIndex = async (): Promise<number> => (await tabStrip(browser)).active

  // Opens the conversation `id`, of `longQuestion`, in a new tab, with tabs
  // after it (a new tab goes to the end of the bar) until the strip scrolls.
  // The tab right after it is active at the end. Returns the index of the
  // tab of `id`.
  async function openLongTabBeforeAnother (id: string): Promise<number> {
    await seedConversation(app.home, makeConversation({ id, title: id, sections: longQuestion(id) }))
    await sbpCall(browser, 'dez.model/tabs/openConversation', id)
    await waitForValue(browser, `${id} tab open`, () => activeConversationId(browser), id)
    await sbpCall(browser, 'dez.model/tabs/create')
    for (let extraTabs = 1; (await stripScroll(browser)).max <= 0; extraTabs++) {
      expect(extraTabs, 'new tabs before the strip scrolls').toBeLessThan(MAX_CLICKS)
      await sbpCall(browser, 'dez.model/tabs/create')
    }
    const index = (await conversationIds(browser)).indexOf(id)
    await sbpCall(browser, 'dez.model/tabs/switchToIndex', index + 1)
    await waitForValue(browser, `tab after the ${id} tab active`, activeIndex, index + 1)
    return index
  }

  const scrollAndCaret = async (): Promise<{ top: number, caret: number }> => ({ top: await scrollerTop(browser), caret: (await topLineAndCaret(browser)).caret })

  // In the active tab, which shows its doc start: Page Down, End, Page Up,
  // and Home move the view and the caret of the doc, and the tab strip stays
  // as it is.
  async function expectDocKeysMoveInDoc (): Promise<void> {
    const strip = await stripScroll(browser)
    const docLength = (await editorDoc(browser)).length

    await browser.keys([Key.PageDown])
    await waitForValue(browser, 'view and caret moved down by Page Down', async () => {
      const place = await topLineAndCaret(browser)
      return place.topLine > 1 && place.caret > 0
    }, true)
    expect(await stripScroll(browser), 'strip after Page Down').toEqual(strip)

    await browser.keys([Key.End])
    await waitForValue(browser, 'caret after End', async () => (await topLineAndCaret(browser)).caret, docLength)
    const atEnd = await topLineAndCaret(browser)
    expect(atEnd.topLine).toBeGreaterThan(100)
    expect(await stripScroll(browser), 'strip after End').toEqual(strip)

    await browser.keys([Key.PageUp])
    await waitForValue(browser, 'view and caret moved up by Page Up', async () => {
      const place = await topLineAndCaret(browser)
      return place.topLine < atEnd.topLine && place.caret < docLength
    }, true)
    expect(await stripScroll(browser), 'strip after Page Up').toEqual(strip)

    await browser.keys([Key.Home])
    await waitForValue(browser, 'view and caret after Home', scrollAndCaret, { top: 0, caret: 0 })
    expect(await stripScroll(browser), 'strip after Home').toEqual(strip)
  }

  // Regression: after Ctrl+Shift+[ (Previous Tab), Home and End scrolled
  // the tab strip, and Page Up and Page Down did nothing. The tab keys only
  // switched the tab, and the focus stayed out of the editor. Now a tab key
  // focuses the editor, so these keys move in the doc, and the tab that the
  // key leaves keeps its place. The find field keeps the focus, so a search
  // goes on in the next tab. browser.keys skip GTK, so this tests the page
  // handler, not the menu accelerators.
  it('focuses the editor after a tab key, so Home, End, Page Up, and Page Down move in the doc', async () => {
    await resetConsoleErrors(browser)
    const keysIndex = await openLongTabBeforeAnother('tabs-e2e-keys')

    await blurFocus(browser)
    await browser.keys([Key.Control, Key.Shift, '['])
    await waitForValue(browser, 'keys tab active after Ctrl+Shift+[', activeIndex, keysIndex)
    await waitForValue(browser, 'focus after Ctrl+Shift+[', () => focusedArea(browser), 'editor')
    await waitForValue(browser, 'keys tab at its start', scrollAndCaret, { top: 0, caret: 0 })
    await expectDocKeysMoveInDoc()

    // The key focuses the view of the tab that it leaves before the switch
    // saves that tab's place.
    await browser.keys([Key.PageDown])
    await waitForValue(browser, 'caret moved by Page Down', async () => (await topLineAndCaret(browser)).caret > 0, true)
    const middle = await topLineAndCaret(browser)
    await blurFocus(browser)
    await browser.keys([Key.Control, Key.Shift, ']'])
    await waitForValue(browser, 'tab after the keys tab active after Ctrl+Shift+]', activeIndex, keysIndex + 1)
    await blurFocus(browser)
    await browser.keys([Key.Control, Key.Shift, '['])
    await waitForValue(browser, 'keys tab active again', activeIndex, keysIndex)
    await waitForValue(browser, 'keys tab place after the round trip', () => topLineAndCaret(browser), middle)

    await blurFocus(browser)
    await browser.keys([Key.Control, '1'])
    await waitForValue(browser, 'first tab active after Ctrl+1', activeIndex, 0)
    await waitForValue(browser, 'focus after Ctrl+1', () => focusedArea(browser), 'editor')

    await browser.keys([Key.Control, 'f'])
    await waitForValue(browser, 'focus after Ctrl+F', () => focusedArea(browser), 'find')
    await browser.keys([Key.Control, Key.Shift, ']'])
    await waitForValue(browser, 'second tab active after Ctrl+Shift+] in find', activeIndex, 1)
    expect(await focusedArea(browser), 'focus after a tab key in find').toBe('find')
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'find open after Esc', () => findDropdownOpen(browser), false)

    expect(await consoleErrors(browser)).toEqual([])
  })

  // Regression: after a click on a tab, End scrolled the tab strip, and Page
  // Down did nothing. A tab takes no focus, so the press of the click took
  // the focus out of the editor, and the click only switched the tab. Now a
  // click on a tab focuses the editor, as a tab key does, so these keys move
  // in the doc, and the tab that the click leaves keeps its place. Unlike a
  // tab key, a click also takes the focus from the find field, as any click
  // outside a field does.
  it('focuses the editor after a click on a tab, so Home, End, Page Up, and Page Down move in the doc', async () => {
    await resetConsoleErrors(browser)
    const clickIndex = await openLongTabBeforeAnother('tabs-e2e-click')
    const clickTab = async (index: number): Promise<void> => {
      // On the title: the tab's center can be on its close button.
      await pointerClick(browser, `.tab-strip > .tab:nth-child(${index + 1}) .tab-title`)
      await waitForValue(browser, `tab ${index} active after a click`, activeIndex, index)
      await waitForValue(browser, `focus after a click on tab ${index}`, () => focusedArea(browser), 'editor')
    }

    await focusEditor(browser)
    await clickTab(clickIndex)
    await waitForValue(browser, 'click tab at its start', scrollAndCaret, { top: 0, caret: 0 })
    await expectDocKeysMoveInDoc()

    // The click focuses the view of the tab that it leaves before the
    // switch saves that tab's place.
    await browser.keys([Key.PageDown])
    await waitForValue(browser, 'caret moved by Page Down', async () => (await topLineAndCaret(browser)).caret > 0, true)
    const middle = await topLineAndCaret(browser)
    await clickTab(clickIndex + 1)
    await clickTab(clickIndex)
    await waitForValue(browser, 'click tab place after the round trip', () => topLineAndCaret(browser), middle)

    await browser.keys([Key.Control, 'f'])
    await waitForValue(browser, 'focus after Ctrl+F', () => focusedArea(browser), 'find')
    await clickTab(clickIndex + 1)
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'find open after Esc', () => findDropdownOpen(browser), false)

    expect(await consoleErrors(browser)).toEqual([])
  })

  // Opens new tabs until `enough` gives true.
  async function openTabsUntil (label: string, enough: () => Promise<boolean>): Promise<void> {
    for (let opened = 0; opened <= MAX_CLICKS; opened++) {
      if (await enough()) return
      await newTab(browser)
    }
    throw new Error(`openTabsUntil: ${MAX_CLICKS} new tabs, and not yet: ${label}`)
  }

  // Scrolls the strip as the user does, to `left` or to the nearest place
  // that it can have, and gives its scroll. The strip takes its new place
  // in its `scroll` event (`onStripScroll`, `TabBar.vue`), which WebKit
  // sends later, so this returns after that event: a change of the window
  // size right after the call must not come first. Vue added its listener
  // at the mount, so it runs before this one. A scroll that does not move
  // the strip sends no event.
  async function scrollStripTo (left: number): Promise<{ max: number, left: number }> {
    await browser.execute((to: number) => new Promise<void>((resolve, reject) => {
      const strip = document.querySelector('.tab-strip')
      if (!strip) {
        reject(new Error('scrollStripTo: .tab-strip not found'))
        return
      }
      const before = strip.scrollLeft
      const scrolled = () => resolve()
      strip.addEventListener('scroll', scrolled, { once: true })
      strip.scrollLeft = to
      if (strip.scrollLeft === before) {
        strip.removeEventListener('scroll', scrolled)
        resolve()
      }
    }), left)
    return stripScroll(browser)
  }

  // Regression: in a wider window the strip has less to scroll, and WebKit
  // cuts its scroll place. The strip kept the cut place when the window got
  // narrow again: far from where it was, with the last tabs out of view.
  it('keeps the place of the tab strip when the window gets wider and then narrower again', async () => {
    await resetConsoleErrors(browser)
    const NARROWER_BY = 300
    const narrow = ({ width, height }: WindowSize): WindowSize => ({ width: width - NARROWER_BY, height })
    const stripAtEndWithActiveTab = async (): Promise<boolean> => {
      const { max, left } = await stripScroll(browser)
      const { view } = await tabBarState(browser)
      return left === max && view.lastTabActive && view.activeTabVisible
    }
    // The active tab is the last one, so the strip is at its end.
    await newTab(browser)
    await openTabsUntil('the tabs overflow the window', async () => (await stripScroll(browser)).max >= 100)
    await waitForValue(browser, 'strip at its end, with the active tab in view', stripAtEndWithActiveTab, true)

    let place = { max: 0, left: 0 }
    await withSmallerWindow(browser, narrow, async () => {
      // The active tab was in view, so it stays in view in a narrower window.
      await waitForValue(browser, 'active tab in view in the narrow window', stripAtEndWithActiveTab, true)
      // The user scrolls the strip in the narrow window, to a place that the
      // wide window cannot show. The place cuts the active tab, so the
      // strip does not go to that tab when the place comes back.
      place = await scrollStripTo((await stripScroll(browser)).max - 20)
      expect(place.left).toBe(place.max - 20)
    })
    const wide = await stripScroll(browser)
    expect(wide.max).toBeLessThan(place.left)
    expect(wide.left).toBe(wide.max)
    await withSmallerWindow(browser, narrow, async () => {
      await waitForValue(browser, 'place of the strip in the narrow window again', () => stripScroll(browser), place)
    })

    // A scroll of the user in the wide window gives the strip a new place:
    // the old one does not come back.
    const scrolled = await scrollStripTo(10)
    expect(scrolled.left).toBe(10)
    await withSmallerWindow(browser, narrow, async () => {
      await waitForValue(browser, 'place of the strip after a scroll in the wide window', () => stripScroll(browser), { max: place.max, left: 10 })
    })
    expect(await consoleErrors(browser)).toEqual([])
  })

  // Regression: the screen is wider than the window, so the same happened
  // when a player left fullscreen: the strip scrolled far from its place,
  // and the active tab was out of view. Where fullscreen gives the page no
  // other width (X11 with no window manager), the case before this one
  // checks the rule.
  it('keeps the place of the tab strip, with the active tab in view, when a video leaves fullscreen', async () => {
    await resetConsoleErrors(browser)
    await openTabsUntil('the tabs overflow the window', async () => (await stripScroll(browser)).max >= 100)
    // The tab of the clip is the last one, so the strip scrolls to its end.
    // Its first message is the title that the seed gives the tab: the first
    // write-back of the editor sets the title from that message, and a
    // title of another width would change how far the strip scrolls.
    await openSeededConversation(browser, app.home, 'tabs-e2e-fullscreen', [
      { role: 'user', text: 'tabs-e2e-fullscreen' },
      { role: 'agent', text: await tempClipTag(app.home, 'video', 'a', 'tabs-e2e-fullscreen.mp4', MP4_VIDEO) },
      { role: 'user', text: '' },
    ])
    await waitForValue(browser, 'length of the clip', async () => (await shownPlayers(browser))[0]?.seconds, 2)
    await waitForValue(browser, 'tab of the clip in view', async () => (await tabBarState(browser)).view, VISIBLE)
    const place = await stripScroll(browser)
    expect(place.left).toBe(place.max)

    await pointerClick(browser, '.media-player__fullscreen')
    await waitForPlayerFullscreen(browser, true)
    await pointerClick(browser, '.media-player__fullscreen')
    await waitForPlayerFullscreen(browser, false)
    await waitForValue(browser, 'place of the strip after the fullscreen', () => stripScroll(browser), place)
    expect((await tabBarState(browser)).view).toEqual(VISIBLE)
    expect(await consoleErrors(browser)).toEqual([])
  })
})

// Tabs move by mouse drag, with pointer events (see TabBar.vue). The model
// order changes once, at the drop.
describe('tab drag', () => {
  const TITLES = ['One', 'Two', 'Three', 'Four']
  const MAX_EXTRA_TABS = 60
  let app: RunningApp
  let browser: E2EBrowser

  beforeAll(async () => {
    app = await startApp()
    try {
      // The text is the title, so the title stays when the editor derives it
      // from the first user line. The agent lines are text for a drag to
      // cross.
      for (const title of TITLES) {
        await seedConversation(app.home, makeConversation({
          id: `conv-${title}`,
          title,
          sections: [
            { role: 'user', nodes: [{ kind: 'text', text: title }] },
            { role: 'agent', nodes: [{ kind: 'text', text: 'A line of thread text.\nAnother line of thread text.' }] },
          ],
        }))
      }
      await seedAppState(app.home, {
        tabs: TITLES.map((title) => ({ id: `tab-${title}`, title, conversationId: `conv-${title}`, activeModel: null, createdAt: Date.now() })),
        activeTabId: 'tab-Four',
      })
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
    await waitForValue(browser, 'seeded tabs', () => tabStrip(browser), { titles: TITLES, active: 3 })
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    if (ctx.task.result?.state === 'fail') return
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await destroySession(browser)
    await app?.stop()
  })

  it('moves a tab dragged past the third tab, makes it active, and saves the order', async () => {
    const third = await horizontalBounds(browser, '.tab-strip > .tab:nth-child(3)')
    // Past the middle of the third tab, not past the middle of the fourth.
    await pointerDrag(browser, '.tab-strip > .tab:nth-child(1) .tab-title', third.right - 2)

    const moved = ['Two', 'Three', 'One', 'Four']
    await waitForValue(browser, 'bar after the drag', () => tabStrip(browser), { titles: moved, active: 2 })
    await waitForValue(browser, 'saved tabs after the drag', async () => {
      const saved = await readAppState(app.home)
      return { titles: (saved?.tabs as Array<{ title: string }> | undefined)?.map((tab) => tab.title), activeTabId: saved?.activeTabId }
    }, { titles: moved, activeTabId: 'tab-One' })
  })

  // WebKit lets a press on `user-select: none` content, such as a tab, start
  // a text selection when the pointer reaches text.
  it('selects no text when a tab drag goes down into the thread', async () => {
    const before = await tabStrip(browser)
    const activeTitle = '.tab-strip > .tab--active .tab-title'
    const tab = await horizontalBounds(browser, activeTitle)
    const lastLineY = await browser.execute(() => {
      const line = Array.from(document.querySelectorAll('.cm-content .cm-line')).at(-1)
      if (!line) throw new Error('editor line not found')
      const rect = line.getBoundingClientRect()
      return Math.round(rect.top + rect.height / 2)
    })

    // Straight down, so the tab keeps its place in the bar.
    await pointerDrag(browser, activeTitle, Math.round((tab.left + tab.right) / 2), { toY: lastLineY })

    const selection = await browser.execute(() => {
      const content = document.querySelector('.cm-content')
      if (!content) throw new Error('.cm-content not found')
      const view = Reflect.get(Reflect.get(content, 'cmTile'), 'root').view as EditorView
      return { pageText: window.getSelection()?.toString() ?? '', editorEmpty: view.state.selection.main.empty }
    })
    expect(selection).toEqual({ pageText: '', editorEmpty: true })
    expect(await tabStrip(browser)).toEqual(before)
  })

  // A move under the drag threshold is still a click.
  it('switches tabs on a click with a small move, and closes a tab with its close button', async () => {
    const order = (await tabStrip(browser)).titles
    const lastTitle = '.tab-strip > .tab:nth-child(4) .tab-title'
    const last = await horizontalBounds(browser, lastTitle)
    await pointerDrag(browser, lastTitle, Math.round((last.left + last.right) / 2) + 3)
    await waitForValue(browser, 'bar after a click on the last tab', () => tabStrip(browser), { titles: order, active: 3 })

    await pointerClick(browser, '.tab-strip > .tab:nth-child(1) .tab-close')
    await waitForValue(browser, 'bar after a click on a close button', () => tabStrip(browser), { titles: order.slice(1), active: 2 })
  })

  // A tab held at the right end of a strip that scrolls goes to a place that
  // was out of view. Until the drop, only the bar shows the new place.
  it('scrolls the strip while a tab is held at its end, and drops the tab there', async () => {
    for (let extraTabs = 0; (await stripScroll(browser)).max < 300; extraTabs++) {
      expect(extraTabs, 'new tabs before the strip scrolls 300 px').toBeLessThan(MAX_EXTRA_TABS)
      await sbpCall(browser, 'dez.model/tabs/create')
    }
    await browser.execute(() => {
      const strip = document.querySelector('.tab-strip')
      if (strip) strip.scrollLeft = 0
    })
    const ids = await tabIds(browser)
    const firstTitle = (await tabStrip(browser)).titles[0]
    const strip = await horizontalBounds(browser, '.tab-strip')

    await pointerDrag(browser, '.tab-strip > .tab:nth-child(1) .tab-title', Math.round(strip.right) - 4, { release: false })
    await waitForValue(browser, 'strip scrolled to its end', async () => {
      const { max, left } = await stripScroll(browser)
      return left >= max - 1
    }, true)
    await waitForValue(browser, 'held tab last in the bar', async () => (await tabStrip(browser)).titles.at(-1), firstTitle)
    expect(await tabIds(browser)).toEqual(ids)

    await pointerRelease(browser)
    await waitForValue(browser, 'tabs after the drop', () => tabIds(browser), [...ids.slice(1), ids[0]])
  })
})

// Regression: a tab change that also adds a tab (History opens a
// conversation that no tab has, Reopen Closed Tab) gave the tab left behind
// the section models of the new tab, when the new tab had at least as many
// sections. A blank tab then showed the new tab's role pills with no text,
// and a tab with text was saved with the other conversation's models,
// thinking, and extra empty sections.
describe('tab change that adds a tab', () => {
  const HISTORY_THREAD = makeConversation({
    id: 'tab-change-history',
    title: 'History thread',
    sections: questionsAndAnswers('History', 2, { providerId: 'seeded', modelId: 'history-model' }),
  })
  const SAVED_THREAD = makeConversation({
    id: 'tab-change-saved',
    title: 'Saved thread',
    sections: questionsAndAnswers('Saved', 1, { providerId: 'seeded', modelId: 'saved-model' }),
  })
  const CLOSED_THREAD = makeConversation({
    id: 'tab-change-closed',
    title: 'Closed thread',
    sections: questionsAndAnswers('Closed', 2, { providerId: 'seeded', modelId: 'closed-model' }),
  })
  // Two threads of the same height: the scroll of the first one is a valid
  // scroll of the second one, so the browser does not clamp it to the top.
  const SCROLLED_THREAD = makeConversation({
    id: 'tab-change-scrolled',
    title: 'Scrolled thread',
    sections: longQuestion('Scrolled'),
  })
  const LONG_THREAD = makeConversation({
    id: 'tab-change-long',
    title: 'Long thread',
    sections: longQuestion('Long'),
  })
  // Leaving a tab saves it at once, and the editor's own saves wait 1 s, so
  // a wrong save of the tab left behind is on disk after this pause.
  const SAVES_DONE_MS = 1500
  let app: RunningApp
  let browser: E2EBrowser

  beforeAll(async () => {
    app = await startApp()
    try {
      await seedAppState(app.home)
      for (const conversation of [HISTORY_THREAD, SAVED_THREAD, CLOSED_THREAD, SCROLLED_THREAD, LONG_THREAD]) {
        await seedConversation(app.home, conversation)
      }
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
  })

  afterAll(async () => {
    await destroySession(browser)
    await app?.stop()
  })

  it('leaves a blank tab blank when History opens a longer conversation', async () => {
    await newTab(browser)
    const blankTabId = await activeTabId(browser)
    const blank = await tabSections(browser, blankTabId)

    await openFromHistory(browser, HISTORY_THREAD.title)
    await waitForValue(browser, 'History thread open', () => activeConversationId(browser), HISTORY_THREAD.id)

    await click(browser, `.tab-strip > .tab:nth-child(${(await tabIds(browser)).indexOf(blankTabId) + 1})`)
    await waitForValue(browser, 'blank tab after the switch back', async () => ({
      doc: await editorDoc(browser),
      sections: await tabSections(browser, blankTabId),
    }), { doc: '', sections: blank })
  })

  it('keeps a saved tab as it is when Reopen Closed Tab brings back a longer tab', async () => {
    // Open and close the longer thread from a blank tab, so that the setup
    // does not depend on the tab that the previous test left active.
    await newTab(browser)
    const closedTab = await sbpCall(browser, 'dez.model/tabs/openConversation', CLOSED_THREAD.id) as Tab
    await sbpCall(browser, 'dez.controller/closeTab', closedTab.id)
    await waitForValue(browser, 'longer tab closed', async () => (await conversationIds(browser)).includes(CLOSED_THREAD.id), false)

    const savedTab = await sbpCall(browser, 'dez.model/tabs/openConversation', SAVED_THREAD.id) as Tab
    await waitForValue(browser, 'saved tab in the editor', async () => (await editorDoc(browser)).startsWith('Saved question 1'), true)
    const saved = {
      sections: await tabSections(browser, savedTab.id),
      pillLines: await savedPillLines(app.home, SAVED_THREAD.id),
    }

    await focusEditor(browser)
    await browser.keys([Key.Control, Key.Shift, 't'])
    await waitForValue(browser, 'longer tab reopened', () => activeConversationId(browser), CLOSED_THREAD.id)
    await browser.pause(SAVES_DONE_MS)
    expect({
      sections: await tabSections(browser, savedTab.id),
      pillLines: await savedPillLines(app.home, SAVED_THREAD.id),
    }).toEqual(saved)
  })

  // Regression: CodeMirror keeps the scroller's scrollTop over a new editor
  // state, so a conversation that History opened showed the scroll of the
  // tab before it, with the caret at the doc start out of view.
  it('opens a conversation from History at the top, not at the scroll of the tab before it', async () => {
    await sbpCall(browser, 'dez.model/tabs/openConversation', SCROLLED_THREAD.id)
    await waitForValue(browser, 'scrolled thread in the editor', async () => (await editorDoc(browser)).startsWith('Scrolled line 1\n'), true)
    // Focus first: a script focus of the editor scrolls it to the caret.
    await focusEditor(browser)
    await browser.keys([Key.Control, Key.End])
    const docLength = (await editorDoc(browser)).length
    let bottom = { topLine: 0, caret: 0 }
    await waitForValue(browser, 'caret at the doc end', async () => {
      bottom = await topLineAndCaret(browser)
      return bottom.caret
    }, docLength)
    expect(bottom.topLine).toBeGreaterThan(100)

    await openFromHistory(browser, LONG_THREAD.title)
    const top = { conversationId: LONG_THREAD.id, place: { topLine: 1, caret: 0 }, scrollTop: 0 }
    const longThreadView = async (): Promise<typeof top> => ({
      conversationId: await activeConversationId(browser),
      place: await topLineAndCaret(browser),
      scrollTop: await scrollerTop(browser),
    })
    await waitForValue(browser, 'long thread at the top', longThreadView, top)
    // A late scroll (such as a focus that scrolls to the caret) would move
    // the view after the first match.
    await browser.pause(300)
    expect(await longThreadView()).toEqual(top)
  })
})
