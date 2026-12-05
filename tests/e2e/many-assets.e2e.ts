import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startApp, type RunningApp } from './harness/app'
import { consoleErrors, resetConsoleErrors, screenshotOnFailure, waitFor, waitForValue } from './harness/dom'
import { appFilePath, seedAppState, writeTestFile } from './harness/fixtures'
import { shownImages, solidPng } from './harness/images'
import { WEBM_VIDEO, clipTag, shownPlayers, silentWav } from './harness/media'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { blockHeight, countDrawnAssets, editorDoc, openSeededConversation, scrollEditorToEnd, takeDrawnAssets } from './harness/thread'

// A conversation with many clips and images, driven through the real app.
// CodeMirror draws only the lines near the view, by the heights that it
// has for the lines. For an image or a player that it has not drawn, the
// editor gives it the height of a drawn one (`estimatedHeight` of
// `ImageWidget` and `MediaWidget`):
// - at the open of the conversation, and after a jump to its end, the
//   editor draws only the few assets near the view, not a screen of text
//   lines of them;
// - the height that the editor takes for an asset that it has not drawn is
//   the height of a drawn asset of its kind.
//
// Each asset has a file of its own: the editor keeps the size of a drawn
// image by its path and the height of a drawn player by its source, so an
// asset of a file that was drawn before is no new one.
//
// One app session serves the whole file.

// Taller than the max height of an image in the text, so the image shows
// at that height.
const IMAGE = solidPng(40, 400, [40, 120, 220])
const TONE = silentWav(1)

// The most images and players that the editor may draw for one place of
// the conversation. An image, an audio clip, and a video are 736 px of
// lines, and the editor draws the view (about 600 px) and 1000 px around
// it: 6 assets at the start, 4 at the end. A text line is 24 px, so with
// one line for each asset that it has not drawn, the editor draws more
// than 30 at the start.
const MOST_DRAWN = 15

type AssetKind = 'image' | 'audio' | 'video'
const KINDS: readonly AssetKind[] = ['image', 'audio', 'video']

/** One asset of a seeded conversation. */
interface SeededAsset {
  kind: AssetKind
  id: string
  /** The line of the asset in its reply. */
  line: string
  /** The name of its file. */
  file: string
}

describe('a conversation with many clips and images', () => {
  let app: RunningApp
  let browser: E2EBrowser

  // Writes the files of `each` images, audio clips, and videos, whose
  // names start with `name`, and gives the assets in the order of the
  // reply: an image, an audio clip, a video, and so on, each on its line.
  async function seedAssets (name: string, each: number): Promise<SeededAsset[]> {
    const assets: SeededAsset[] = []
    for (let index = 0; index < each; index++) {
      for (const kind of KINDS) {
        // Two letters, as the ids after `z` are.
        const count = assets.length
        const id = String.fromCharCode(97 + Math.floor(count / 26), 97 + count % 26)
        if (kind === 'image') {
          const file = `${name}-${index}.png`
          const path = await writeTestFile(appFilePath(app.home, 'assets', 'generated', 'images', file), IMAGE)
          assets.push({ kind, id, line: `![id=${id}](${path})`, file })
        } else {
          const file = `${name}-${index}.${kind === 'audio' ? 'wav' : 'webm'}`
          const src = await writeTestFile(appFilePath(app.home, 'assets', 'generated', kind, file), kind === 'audio' ? TONE : WEBM_VIDEO)
          assets.push({ kind, id, line: clipTag(kind, { id, type: kind === 'audio' ? 'audio/wav' : 'video/webm', src }), file })
        }
      }
    }
    return assets
  }

  // Opens the conversation `id`, whose one reply holds `assets`.
  async function openAssets (id: string, assets: readonly SeededAsset[]): Promise<void> {
    await openSeededConversation(browser, app.home, id, [
      { role: 'user', text: 'Make many assets' },
      { role: 'agent', text: assets.map(({ line }) => line).join('\n') },
      { role: 'user', text: '' },
    ])
  }

  // The assets that the editor draws now, as the ids of the players and
  // the file names of the images.
  async function drawn (): Promise<{ players: string[], images: string[] }> {
    return {
      players: (await shownPlayers(browser)).map(({ id }) => id),
      images: (await shownImages(browser)).map(({ alt }) => alt),
    }
  }

  // Waits until the editor draws `asset`, and each drawn image has its
  // size: an image has no height before its file loads, and its line then
  // changes the lines that the editor draws.
  async function atRest (asset: SeededAsset): Promise<void> {
    await waitForValue(browser, `the ${asset.kind} ${asset.id} is drawn`, async () => {
      const { players, images } = await drawn()
      return asset.kind === 'image' ? images.includes(asset.file) : players.includes(asset.id)
    }, true)
    await waitForValue(browser, 'each drawn image has its size', async () => (await shownImages(browser)).every(({ height }) => height > 0), true)
  }

  // The height of the line of `asset`.
  async function lineHeight (asset: SeededAsset): Promise<number> {
    const at = (await editorDoc(browser)).indexOf(asset.line)
    if (at < 0) throw new Error(`lineHeight: no line of the ${asset.kind} ${asset.id}`)
    return blockHeight(browser, at)
  }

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
    await countDrawnAssets(browser)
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
  })

  it('draws only the assets near the view, at the open and after a jump to the end', async () => {
    const assets = await seedAssets('many', 50)
    expect(assets).toHaveLength(150)
    await takeDrawnAssets(browser)

    await openAssets('many-assets', assets)
    await atRest(assets[0])
    // The read of a height waits two frames, in which the editor draws
    // the lines that the loaded images changed.
    await lineHeight(assets[0])
    const atOpen = await takeDrawnAssets(browser)
    expect(atOpen).toBeGreaterThan(0)
    expect(atOpen).toBeLessThanOrEqual(MOST_DRAWN)

    const last = assets[assets.length - 1]
    await scrollEditorToEnd(browser)
    await atRest(last)
    await lineHeight(last)
    const atEnd = await takeDrawnAssets(browser)
    expect(atEnd).toBeGreaterThan(0)
    expect(atEnd).toBeLessThanOrEqual(MOST_DRAWN)
    expect(await consoleErrors(browser)).toEqual([])
  })

  it('takes for an asset that it has not drawn the height of a drawn one of its kind', async () => {
    const assets = await seedAssets('height', 10)

    await openAssets('asset-heights', assets)
    await atRest(assets[0])
    const now = await drawn()
    for (const kind of KINDS) {
      const ofKind = assets.filter((asset) => asset.kind === kind)
      const [first, far] = [ofKind[0], ofKind[ofKind.length - 1]]
      // The editor draws the first asset of each kind, and not the last:
      // the height of the last one is the height that the editor takes.
      const shown = kind === 'image' ? now.images : now.players
      const [nameOfFirst, nameOfFar] = kind === 'image' ? [first.file, far.file] : [first.id, far.id]
      expect(shown, kind).toContain(nameOfFirst)
      expect(shown, kind).not.toContain(nameOfFar)
      // A video's picture is up to 2 px lower than its max height (the
      // border of its card is in its width).
      const drawnHeight = await lineHeight(first)
      expect(drawnHeight, kind).toBeGreaterThan(40)
      expect(Math.abs(await lineHeight(far) - drawnHeight), kind).toBeLessThanOrEqual(2)
    }
    expect(await consoleErrors(browser)).toEqual([])
  })
})
