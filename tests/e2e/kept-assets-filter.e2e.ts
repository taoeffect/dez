import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { compactionBlockText } from '../../src/model/chat/compaction'
import { consoleErrors, pointerClick, pointerDrag, resetConsoleErrors, screenshotOnFailure, typeInto, typeKeys, waitForValue, type Point } from './harness/dom'
import { linkedDropDir } from './harness/drops'
import { appFilePath, writeTestFile } from './harness/fixtures'
import { storedFontTag } from './harness/fonts'
import { solidPng } from './harness/images'
import { clipTag, silentWav, WEBM_VIDEO } from './harness/media'
import { assetInView, flashedAssets, pressMention, recordFlashes } from './harness/mentions'
import { startMockProviderApp, type MockProviderApp } from './harness/mockProviderApp'
import { mockModelKey, type MockProvider } from './harness/mockServer'
import type { E2EBrowser } from './harness/session'
import { misplacedLines, newTab, openSeededConversation, sbpCall, scrollEditorToTop, threadSections, waitForThread, type ThreadSection } from './harness/thread'
import { pressToolChip, toolChips } from './harness/toolChips'

// The filter bar of the kept assets of a compaction, driven through the real
// app (src/view/editor/keptFilterBar.ts, keptAssetsFilter.ts).
//
// The conversation holds one compaction block that keeps eight assets: two
// images, four audio clips, a video, and a font. Some have the mark of the
// model that made them. One audio clip is a linked file that the tag of the
// block does not list, so Dez must never read it.
// - The bar is the first part of the open assets panel. The type select
//   offers each kind of the kept assets, and the Made by select each model
//   of the kept assets of the selected type, each with its count. A new
//   type drops a model that made no asset of it. The heading of the list
//   tells how many assets the filters show.
// - The find field takes real keys, and no key reaches the editor. It
//   matches a part of an id (a leading `@` is no part of it) or of the name
//   of a font. When no asset fits, the list shows a text in its place.
//   Clear sets every filter back.
// - For audio and video, a slider with two thumbs sets the shortest and the
//   longest length. Its track ends at the longest clip of the type, as the
//   bundled ffprobe reads it. A thumb stops at the other thumb. A clip of
//   unknown length shows only while the slider sets no limit, and the
//   tooltip of the slider tells of it.
// - The filter stays over a close and an open of the chip. A tab switch
//   starts with no filter.
// - A click on a mention of a kept asset that the filter shows keeps the
//   filter; one on a mention of a kept asset that the filter hides clears
//   the filter. Both open the chip and show the asset.
//
// One app session serves the whole file. Each test opens the conversation
// in a tab of its own.

const PROVIDER: MockProvider = { id: 'compact', name: 'Compact Mock', modelId: 'compact-model', modelName: 'Compact Model' }
const PAINTER: MockProvider = { id: 'painter', name: 'Painter Mock', modelId: 'paint-model', modelName: 'Paint Model' }

const FONT_FILE = 'NotoSansHebrew-Regular.ttf'
const FONT_NAME = 'Noto Sans Hebrew Regular'
const MENTIONS_TEXT = 'Play @e, then @c.'
const NO_FIT_TEXT = 'No kept asset fits these filters.'
const ALL_IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const TYPE_OPTIONS = ['All types', 'Images (2)', 'Audio (4)', 'Video (1)', 'Fonts (1)']
const MODEL_OPTIONS = ['Any model', 'No model (4)', 'Compact Model (2)', 'Paint Model (2)']
// The Made by options of each type: the models of its kept assets (`a` and
// `e` Compact, `c` and `f` Paint). No model made the font: for Fonts, the
// select does not show.
const TYPE_MODEL_OPTIONS = {
  'Images (2)': ['Any model', 'No model (1)', 'Compact Model (1)'],
  'Audio (4)': ['Any model', 'No model (2)', 'Compact Model (1)', 'Paint Model (1)'],
  'Video (1)': ['Any model', 'Paint Model (1)'],
}
type TypeOption = keyof typeof TYPE_MODEL_OPTIONS
const UNKNOWN_TIP = 'Dez does not know the length of 1 clip: the list shows it only while the slider sets no limit.'
const ASSETS_PANEL = '.cm-content .dez-compaction-chip[data-part="assets"]'
const FIND_FIELD = `${ASSETS_PANEL} .dez-kept-filter input[type="search"]`
const CLEAR_BUTTON = `${ASSETS_PANEL} .dez-kept-filter__clear`

/** A select of the filter bar: the text of its selected option, and of
 *  each option. */
interface SelectView {
  selected: string
  options: string[]
}

/** What the filter bar shows; a part that does not show is null. */
interface FilterBarView {
  type: SelectView
  /** The length part: the values of the two thumbs, or, in place of the
   *  slider, its note; and the tooltip of the part. */
  length: { values: string[], note: string | null, tip: string } | null
  madeBy: SelectView | null
  find: string
  clear: boolean
}

/** The list of the kept assets: its heading, the id of each asset that it
 *  shows, and the text in place of the assets (null while it has some). */
interface KeptListView {
  heading: string
  ids: string[]
  text: string | null
}

describe('the filters of the kept assets of a compaction', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  let linkedDir: string
  let block: string

  // Seeds and opens the conversation `id`: the compaction section with the
  // block of the eight kept assets, and a message with two mentions. Gives
  // the sections as the thread shows them.
  async function openKept (id: string): Promise<ThreadSection[]> {
    const sections = [
      { role: 'agent' as const, text: block, model: { providerId: PROVIDER.id, modelId: PROVIDER.modelId } },
      { role: 'user' as const, text: MENTIONS_TEXT },
    ]
    await openSeededConversation(browser, setup.app.home, id, sections)
    return sections.map(({ role, text }) => ({ role, text }))
  }

  // Opens the assets chip, and waits until its list shows every kept
  // asset.
  async function openAssetsChip (): Promise<void> {
    await pressToolChip(browser, 0)
    await waitForValue(browser, 'the open list', keptList, { heading: 'Kept assets', ids: ALL_IDS, text: null })
  }

  async function filterBar (): Promise<FilterBarView | null> {
    return browser.execute((panel: string) => {
      const bar = document.querySelector(`${panel} .dez-kept-filter`)
      if (!bar) return null
      const select = (label: string): SelectView | null => {
        const element = bar.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
        if (!element || element.hidden) return null
        return { selected: element.selectedOptions[0]?.text ?? '', options: Array.from(element.options, (option) => option.text) }
      }
      const length = bar.querySelector<HTMLElement>('.dez-kept-filter__length')
      const slider = bar.querySelector<HTMLElement>('.dez-kept-filter__slider')
      const note = bar.querySelector<HTMLElement>('.dez-kept-filter__note')
      const type = select('Type')
      if (!type) throw new Error('filterBar: the type select does not show')
      return {
        type,
        length: !length || length.hidden
          ? null
          : {
              values: slider?.hidden ? [] : Array.from(bar.querySelectorAll('.dez-kept-filter__value'), (value) => value.textContent ?? ''),
              note: !note || note.hidden ? null : note.textContent,
              tip: length.title,
            },
        madeBy: select('Made by'),
        find: bar.querySelector<HTMLInputElement>('input[type="search"]')?.value ?? '',
        clear: bar.querySelector<HTMLElement>('.dez-kept-filter__clear')?.hidden === false,
      }
    }, ASSETS_PANEL)
  }

  // The list draws only the rows near its visible part (`AssetList.vue`),
  // so the read scrolls the list from its top to its end, a box height at a
  // time, and takes the ids of the rows in order. Then it scrolls the list
  // back to its top.
  async function keptList (): Promise<KeptListView | null> {
    return browser.execute(async (panel: string) => {
      const part = document.querySelector(`${panel} .dez-tool-call__hidden`)
      if (!part) return null
      const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const list = part.querySelector<HTMLElement>('.dez-asset-list')
      const ids: string[] = []
      if (list) {
        list.scrollTop = 0
        for (let step = 0; step < 50; step++) {
          await frames()
          for (const row of list.querySelectorAll('.dez-asset-list__row')) {
            const id = row.querySelector('.dez-image__id, .media-player__id-text')?.textContent?.trim() ?? ''
            if (!ids.includes(id)) ids.push(id)
          }
          if (list.clientHeight === 0 || list.scrollTop + list.clientHeight >= list.scrollHeight - 1) break
          list.scrollTop += list.clientHeight
        }
        list.scrollTop = 0
      }
      return {
        heading: part.querySelector('.dez-tool-call__heading')?.textContent ?? '',
        ids,
        text: part.querySelector<HTMLTextAreaElement>('textarea')?.value ?? null,
      }
    }, ASSETS_PANEL)
  }

  // Selects the option `text` of the select `label` of the bar, with the
  // `change` event of a user's choice: WebDriver cannot drive the native
  // popup of a select.
  async function choose (label: 'Type' | 'Made by', text: string): Promise<void> {
    await browser.execute((panel: string, name: string, wanted: string) => {
      const select = document.querySelector<HTMLSelectElement>(`${panel} .dez-kept-filter select[aria-label="${name}"]`)
      const option = Array.from(select?.options ?? []).find((entry) => entry.text === wanted)
      if (!select || !option) throw new Error(`choose: no option "${wanted}" in the select "${name}"`)
      option.selected = true
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, ASSETS_PANEL, label, text)
  }

  // Drags the thumb `thumb` of the length slider with a real pointer, from
  // its center to the place of `seconds`. WebKit puts the center of the
  // thumb of a range input at the part `value / max` of the width of the
  // input less the width of the thumb. The thumb is `editorSize(14)` and the
  // slider `editorSize(16)` high (`dezTheme`, cmEditor.ts), so the width of
  // the thumb is 14/16 of the height of the input.
  async function dragThumb (thumb: 'min' | 'max', seconds: number): Promise<void> {
    const { from, to } = await browser.execute((panel: string, which: string, target: number) => {
      const input = document.querySelector<HTMLInputElement>(`${panel} .dez-kept-filter__thumb[data-thumb="${which}"]`)
      if (!input) throw new Error(`dragThumb: no thumb ${which}`)
      const rect = input.getBoundingClientRect()
      const size = rect.height * 14 / 16
      const place = (value: number) => ({ x: rect.left + size / 2 + (rect.width - size) * value / Number(input.max), y: rect.top + rect.height / 2 })
      return { from: place(Number(input.value)), to: place(target) }
    }, ASSETS_PANEL, thumb, seconds) as { from: Point, to: Point }
    await pointerDrag(browser, from, to.x)
  }

  // The bar with no filter.
  function emptyBar (): FilterBarView {
    return { type: { selected: 'All types', options: TYPE_OPTIONS }, length: null, madeBy: { selected: 'Any model', options: MODEL_OPTIONS }, find: '', clear: false }
  }

  // The bar with the type `type`, the length part `length`, and no model.
  function barWithType (type: TypeOption, length: FilterBarView['length']): FilterBarView {
    return { ...emptyBar(), type: { selected: type, options: TYPE_OPTIONS }, length, madeBy: { selected: 'Any model', options: TYPE_MODEL_OPTIONS[type] }, clear: true }
  }

  // The length part of the audio clips: the slider from `min` to `max`.
  function audioLength (min: string, max: string): FilterBarView['length'] {
    return { values: [min, max], note: null, tip: UNKNOWN_TIP }
  }

  // The list that the filter thins to `ids`.
  function listOf (ids: string[]): KeptListView {
    return { heading: `Kept assets: ${ids.length} of ${ALL_IDS.length}`, ids, text: null }
  }

  beforeAll(async () => {
    setup = await startMockProviderApp(PROVIDER, {}, { moreProviders: [{ provider: PAINTER }] })
    browser = setup.browser
    const { home } = setup.app
    linkedDir = await linkedDropDir('kept-assets-filter')
    const madeImage = await writeTestFile(appFilePath(home, 'assets', 'generated', 'images', 'kept-filter-made.png'), solidPng(40, 24, [220, 40, 40]))
    const userImage = await writeTestFile(appFilePath(home, 'assets', 'images', 'kept-filter-user.png'), solidPng(30, 20, [40, 160, 60]))
    const shortClip = await writeTestFile(appFilePath(home, 'assets', 'generated', 'audio', 'kept-filter-1s.wav'), silentWav(1))
    const middleClip = await writeTestFile(appFilePath(home, 'assets', 'audio', 'kept-filter-3s.wav'), silentWav(3))
    const longClip = await writeTestFile(appFilePath(home, 'assets', 'generated', 'audio', 'kept-filter-8s.wav'), silentWav(8))
    const video = await writeTestFile(appFilePath(home, 'assets', 'generated', 'video', 'kept-filter.webm'), WEBM_VIDEO)
    // The longest clip: a read of it would make the track end at 0:20.
    const linkedClip = await writeTestFile(path.join(linkedDir, 'kept-filter-linked.wav'), silentWav(20))
    const font = await storedFontTag(home, 'h', FONT_FILE, 'kept-filter.ttf', { name: FONT_NAME, kept: 'compaction' })
    const notes = [
      'The user made a film of a fox.',
      `![id=a|kept=compaction|model=${mockModelKey(PROVIDER)}](${madeImage})`,
      `![id=b|kept=compaction](${userImage})`,
      clipTag('audio', { id: 'c', type: 'audio/wav', src: shortClip, model: mockModelKey(PAINTER), kept: 'compaction' }),
      clipTag('audio', { id: 'd', type: 'audio/wav', src: middleClip, kept: 'compaction' }),
      clipTag('audio', { id: 'e', type: 'audio/wav', src: longClip, model: mockModelKey(PROVIDER), kept: 'compaction' }),
      clipTag('video', { id: 'f', type: 'video/webm', src: video, model: mockModelKey(PAINTER), kept: 'compaction' }),
      clipTag('audio', { id: 'g', type: 'audio/wav', src: linkedClip, kept: 'compaction' }),
      font,
    ]
    block = compactionBlockText({ count: 1, lastId: 'h', pictures: [] }, notes.join('\n'))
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
    await setup?.stop()
    if (linkedDir) await fs.promises.rm(linkedDir, { recursive: true, force: true })
  })

  it('filters the list by type, by the model that made an asset, and by a part of an id or of a font name, and Clear shows every asset again', async () => {
    const thread = await openKept('kept-filter-kinds')
    expect(await filterBar()).toBeNull()
    await openAssetsChip()
    expect(await filterBar()).toStrictEqual(emptyBar())

    await choose('Type', 'Images (2)')
    await waitForValue(browser, 'the images', keptList, listOf(['a', 'b']))
    // Images have no length.
    expect(await filterBar()).toStrictEqual(barWithType('Images (2)', null))

    await choose('Type', 'All types')
    await choose('Made by', 'Paint Model (2)')
    await waitForValue(browser, 'the assets of the paint model', keptList, listOf(['c', 'f']))
    // A new type keeps a model that made an asset of it, and drops one that
    // made none. Only the model part of the bar: the video length waits for
    // its read.
    await choose('Type', 'Video (1)')
    await waitForValue(browser, 'the video of the paint model', keptList, listOf(['f']))
    expect((await filterBar())?.madeBy).toStrictEqual({ selected: 'Paint Model (1)', options: TYPE_MODEL_OPTIONS['Video (1)'] })
    await choose('Type', 'Images (2)')
    await waitForValue(browser, 'the images of any model', keptList, listOf(['a', 'b']))
    expect((await filterBar())?.madeBy).toStrictEqual({ selected: 'Any model', options: TYPE_MODEL_OPTIONS['Images (2)'] })
    await choose('Type', 'All types')
    await choose('Made by', 'No model (4)')
    await waitForValue(browser, 'the assets of no model', keptList, listOf(['b', 'd', 'g', 'h']))
    await choose('Type', 'Audio (4)')
    await waitForValue(browser, 'the audio clips of no model', keptList, listOf(['d', 'g']))
    expect((await filterBar())?.madeBy).toStrictEqual({ selected: 'No model (2)', options: TYPE_MODEL_OPTIONS['Audio (4)'] })

    await pointerClick(browser, CLEAR_BUTTON)
    await waitForValue(browser, 'the bar after Clear', filterBar, emptyBar())
    expect(await keptList()).toStrictEqual({ heading: 'Kept assets', ids: ALL_IDS, text: null })

    // Real keys in the find field: the field takes them, and the editor
    // does not. No letter of the name of the font is an `f`.
    await pointerClick(browser, FIND_FIELD)
    await typeKeys(browser, '@F')
    await waitForValue(browser, 'the asset of the id', keptList, listOf(['f']))
    expect((await filterBar())?.find).toBe('@F')
    expect(await threadSections(browser)).toStrictEqual(thread)

    await typeInto(browser, FIND_FIELD, 'hebrew', { clear: true })
    await waitForValue(browser, 'the font of the name', keptList, listOf(['h']))
    await typeInto(browser, FIND_FIELD, 'zz', { clear: true })
    await waitForValue(browser, 'no asset', keptList, { heading: 'Kept assets: 0 of 8', ids: [], text: NO_FIT_TEXT })
    // The panel has less height now: CodeMirror measured it again.
    await waitForValue(browser, 'the lines over no asset', () => misplacedLines(browser), [])

    await pointerClick(browser, CLEAR_BUTTON)
    await waitForValue(browser, 'the bar after the second Clear', filterBar, emptyBar())
    await waitForValue(browser, 'every asset', keptList, { heading: 'Kept assets', ids: ALL_IDS, text: null })
    await waitForValue(browser, 'the lines over every asset', () => misplacedLines(browser), [])
    expect(await threadSections(browser)).toStrictEqual(thread)
  })

  it('reads the lengths of the clips, and filters them by length with the two thumbs of the slider', async () => {
    await openKept('kept-filter-lengths')
    await openAssetsChip()

    await choose('Type', 'Audio (4)')
    // The track ends at the longest clip that Dez may read: 0:08, not the
    // 0:20 of the linked clip that the block does not list.
    await waitForValue(browser, 'the audio slider', filterBar, barWithType('Audio (4)', audioLength('0:00', '0:08')))
    expect(await keptList()).toStrictEqual(listOf(['c', 'd', 'e', 'g']))

    // A longest length: the clip of unknown length goes too.
    await dragThumb('max', 3)
    await waitForValue(browser, 'the slider to 0:03', filterBar, barWithType('Audio (4)', audioLength('0:00', '0:03')))
    await waitForValue(browser, 'the clips to 0:03', keptList, listOf(['c', 'd']))

    // The shortest length stops at the longest one.
    await dragThumb('min', 6)
    await waitForValue(browser, 'the slider at 0:03', filterBar, barWithType('Audio (4)', audioLength('0:03', '0:03')))
    await waitForValue(browser, 'the clip of 0:03', keptList, listOf(['d']))

    // Two thumbs at one place near the left end: the thumb of the longest
    // length is on top, and it moves to the right.
    await dragThumb('max', 8)
    await waitForValue(browser, 'the slider from 0:03', filterBar, barWithType('Audio (4)', audioLength('0:03', '0:08')))
    await waitForValue(browser, 'the clips from 0:03', keptList, listOf(['d', 'e']))

    // With the two thumbs at their ends, the clip of unknown length shows
    // again.
    await dragThumb('min', 0)
    await waitForValue(browser, 'the whole slider', filterBar, barWithType('Audio (4)', audioLength('0:00', '0:08')))
    await waitForValue(browser, 'every audio clip', keptList, listOf(['c', 'd', 'e', 'g']))

    // A new type has its own track, and no limit.
    await dragThumb('max', 3)
    await waitForValue(browser, 'the audio slider to 0:03 again', keptList, listOf(['c', 'd']))
    await choose('Type', 'Video (1)')
    await waitForValue(browser, 'the video slider', filterBar, barWithType('Video (1)', { values: ['0:00', '0:02'], note: null, tip: '' }))
    expect(await keptList()).toStrictEqual(listOf(['f']))
  })

  it('keeps the filter over a close and an open of the chip, and a tab switch starts with no filter', async () => {
    const thread = await openKept('kept-filter-reopen')
    await openAssetsChip()
    await choose('Type', 'Images (2)')
    await waitForValue(browser, 'the images', keptList, listOf(['a', 'b']))

    await pressToolChip(browser, 0)
    await waitForValue(browser, 'the closed chip', async () => (await filterBar()) === null && (await keptList()) === null, true)
    await pressToolChip(browser, 0)
    await waitForValue(browser, 'the images after the open', keptList, listOf(['a', 'b']))
    expect(await filterBar()).toStrictEqual(barWithType('Images (2)', null))

    await newTab(browser)
    await sbpCall(browser, 'dez.model/tabs/openConversation', 'kept-filter-reopen')
    await waitForThread(browser, thread)
    expect((await toolChips(browser))[0].open).toBe(false)
    await openAssetsChip()
    expect(await filterBar()).toStrictEqual(emptyBar())
  })

  it('keeps the filter at a click on a mention of a kept asset that it shows, and clears it for one that it hides', async () => {
    const thread = await openKept('kept-filter-jump')
    await openAssetsChip()
    await choose('Type', 'Audio (4)')
    await waitForValue(browser, 'the audio slider', filterBar, barWithType('Audio (4)', audioLength('0:00', '0:08')))
    await dragThumb('max', 3)
    await waitForValue(browser, 'the clips to 0:03', keptList, listOf(['c', 'd']))
    const filtered = await filterBar()

    // With the chip closed, the mentions are in view. A click opens the
    // chip, and shows and flashes the clip.
    await pressToolChip(browser, 0)
    await scrollEditorToTop(browser)
    await recordFlashes(browser)
    await pressMention(browser, 1)
    await waitForValue(browser, 'the shown clip in view', () => assetInView(browser, 'c'), true)
    expect(await flashedAssets(browser)).toStrictEqual(['player c'])
    expect(await filterBar()).toStrictEqual(filtered)
    expect(await keptList()).toStrictEqual(listOf(['c', 'd']))

    await pressToolChip(browser, 0)
    await scrollEditorToTop(browser)
    await recordFlashes(browser)
    await pressMention(browser, 0)
    await waitForValue(browser, 'the hidden clip in view', () => assetInView(browser, 'e'), true)
    expect(await flashedAssets(browser)).toStrictEqual(['player e'])
    expect(await filterBar()).toStrictEqual(emptyBar())
    expect((await keptList())?.heading).toBe('Kept assets')
    expect(await threadSections(browser)).toStrictEqual(thread)
  })
})
