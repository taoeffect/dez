import fs from 'node:fs'
import path from 'node:path'
import { fontPreviewCachePath } from '../../../src/model/chat/fontPreviews'
import { appFilePath, writeTestFile } from './fixtures'
import type { E2EBrowser } from './session'

// Fonts for the specs: the bytes of the fonts that Dez ships (small real
// fonts, so that no spec holds a font of its own), the text of a font tag,
// stored fonts in a test HOME, and a reader of the font cards that a page
// shows (`src/view/editor/fonts.ts`).

/** The bytes of the font `file` of `src-tauri/fonts/`. */
export function shippedFont (file: string): Buffer {
  return fs.readFileSync(new URL(`../../../src-tauri/fonts/${file}`, import.meta.url))
}

/** The text of a font tag, written out here so that the specs do not take
 *  the format from the code under test. No value needs an escape. `kept`
 *  (`compaction`) is the mark of a font that a compaction kept; it goes
 *  last, as the app writes it. */
export function fontTag (fields: { id: string, type: string, src?: string, name?: string, kept?: string }): string {
  const attributes = (['id', 'type', 'src', 'name', 'kept'] as const).flatMap((name) => fields[name] === undefined ? [] : [` ${name}="${fields[name]}"`])
  return `<dez:font${attributes.join('')}/>`
}

/** The path of the stored font `storedName` in the test HOME `home`. */
export function storedFontPath (home: string, storedName: string): string {
  return appFilePath(home, 'assets', 'fonts', storedName)
}

/** Copies the shipped font `file` to the stored font `storedName` in the
 *  test HOME `home`, and gives its tag with the id `id` and the other
 *  `fields` of `fontTag` (no name when `fields.name` is undefined). The
 *  type follows the extension of `storedName`. */
export async function storedFontTag (home: string, id: string, file: string, storedName: string, fields: { name?: string, kept?: string } = {}): Promise<string> {
  const src = await writeTestFile(storedFontPath(home, storedName), shippedFont(file))
  const type = storedName.endsWith('.otf') ? 'font/otf' : 'font/ttf'
  return fontTag({ id, type, src, ...fields })
}

/** The kept preview of the stored font `storedName` in the test HOME
 *  `home`, of the current version of the previews. */
export function fontPreviewPath (home: string, storedName: string): string {
  return path.join(home, '.cache', 'dez', fontPreviewCachePath(storedName))
}

/** A font card as the page draws it. */
export interface ShownFontCard {
  /** The id in its badge; null for a card with none (a shipped font). */
  id: string | null
  /** `pending`, `ready`, `failed`, or `missing`. */
  state: string | null
  /** The name of the font in its toolbar. */
  name: string
  /** Its facts, such as `TTF · 16 KB`. */
  facts: string
  /** The label of the drawn sample, on `ready`; else the text of its note. */
  sample: string
  /** Whether it has a magnifier and a trash. */
  zoom: boolean
  trash: boolean
}

/** The font cards that are drawn inside `root`, in page order. */
export async function shownFontCards (browser: E2EBrowser, root = '.cm-content'): Promise<ShownFontCard[]> {
  return browser.execute((root: string) => [...document.querySelectorAll(`${root} .dez-font`)].map((font) => {
    const card = font.querySelector('.dez-font__card')
    return {
      id: font.querySelector('.dez-image__id')?.textContent ?? null,
      state: card?.getAttribute('data-state') ?? null,
      name: font.querySelector('.dez-image__name-text')?.textContent ?? '',
      facts: font.querySelector('.dez-image__facts')?.textContent ?? '',
      sample: font.querySelector('.dez-font__glyphs')?.getAttribute('aria-label') ?? font.querySelector('.dez-font__note')?.textContent ?? '',
      zoom: font.querySelector('.dez-image__zoom') !== null,
      trash: font.querySelector('.dez-image__trash') !== null,
    }
  }), root)
}
