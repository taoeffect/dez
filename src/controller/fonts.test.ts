import sbp from '@sbp/sbp'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { fontPreviewCachePath } from '../model/chat/fontPreviews'
import { storedFontFile, type FontType, type StoredFontFacts } from '../model/chat/fontTags'
import { APP_DIR, fakeAppFiles, native, resetNative } from './testing'
// Side-effect import: registers the selectors under test.
import './fonts'

interface Toast {
  title?: string
  message: string
  variant?: string
}

let toasts: Toast[]
let consoleError: MockInstance<typeof console.error>

sbp('sbp/selectors/register', {
  'dez.ui/toast' (_area: string, toast: Toast): void {
    toasts.push(toast)
  },
})

function save(bytes: Uint8Array, type: FontType): Promise<string> {
  return sbp('dez.controller/fonts/save', bytes, type) as Promise<string>
}

function deleteFont(src: string): Promise<void> {
  return sbp('dez.controller/fonts/delete', src) as Promise<void>
}

function facts(src: string): Promise<StoredFontFacts | null> {
  return sbp('dez.controller/fonts/facts', src) as Promise<StoredFontFacts | null>
}

// Paths of a font tag's `src` that name no stored font of this Dez folder:
// a tag of another home, a file of another stored folder, a way out of the
// font folder, a folder below it, and a relative path.
const NOT_STORED_FONTS = [
  '/home/bob/.config/dez/assets/fonts/k3x9.ttf',
  `${APP_DIR}/assets/images/k3x9.png`,
  `${APP_DIR}/assets/fonts/../../app_state.json`,
  `${APP_DIR}/assets/fonts/more/k3x9.ttf`,
  'assets/fonts/k3x9.ttf',
]

beforeEach(() => {
  resetNative()
  toasts = []
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('dez.controller/fonts/save', () => {
  it('stores each font under its own new name with the extension of its type, at a path that its tag names', async () => {
    const files = fakeAppFiles()
    const ttf = new Uint8Array([0, 1, 0, 0, 1])
    const otf = new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 2])

    const paths = await Promise.all([save(ttf, 'font/ttf'), save(otf, 'font/otf'), save(ttf, 'font/ttf')])

    const stored = paths.map((path) => storedFontFile(path, APP_DIR))
    expect(stored).toStrictEqual([
      expect.stringMatching(/^assets\/fonts\/[0-9a-f-]{36}\.ttf$/),
      expect.stringMatching(/^assets\/fonts\/[0-9a-f-]{36}\.otf$/),
      expect.stringMatching(/^assets\/fonts\/[0-9a-f-]{36}\.ttf$/),
    ])
    expect(new Set(stored).size).toBe(3)
    expect(files.get(stored[0] as string)).toStrictEqual(ttf)
    expect(files.get(stored[1] as string)).toStrictEqual(otf)
    expect(toasts).toStrictEqual([])
  })

  it('rejects with an error toast when the file cannot be written', async () => {
    const failure = 'Failed to write assets/fonts/a.ttf: No space left on device (os error 28)'
    native.saveAppFile = async () => {
      throw failure
    }

    await expect(save(new Uint8Array([0, 1, 0, 0]), 'font/ttf')).rejects.toBe(failure)

    expect(toasts).toStrictEqual([{
      title: 'Could not add the font',
      message: `The system did not let Dez write the copy of the font file. The details tell why (for example, the disk is full). Fix that, and try again.\n\nDetails: ${failure}`,
      variant: 'error',
    }])
    expect(consoleError).toHaveBeenCalled()
  })
})

describe('dez.controller/fonts/delete', () => {
  it('deletes the stored font of the src and its kept preview, and passes for one that is gone', async () => {
    const files = fakeAppFiles({ 'assets/fonts/k3x9.ttf': 'font', 'assets/fonts/other.otf': 'other' })

    await deleteFont(`${APP_DIR}/assets/fonts/k3x9.ttf`)
    await deleteFont(`${APP_DIR}/assets/fonts/gone.ttf`)

    expect(files.has('assets/fonts/k3x9.ttf')).toBe(false)
    expect(files.has('assets/fonts/other.otf')).toBe(true)
    expect(native.deletedFiles).toStrictEqual([
      { root: 'app', path: 'assets/fonts/k3x9.ttf', folder: false },
      { root: 'cache', path: fontPreviewCachePath('assets/fonts/k3x9.ttf'), folder: false },
      { root: 'app', path: 'assets/fonts/gone.ttf', folder: false },
      { root: 'cache', path: fontPreviewCachePath('assets/fonts/gone.ttf'), folder: false },
    ])
    expect(toasts).toStrictEqual([])
  })

  it.each(NOT_STORED_FONTS)('deletes no file for the src %s', async (src) => {
    fakeAppFiles({ 'assets/fonts/k3x9.ttf': 'font', 'assets/images/k3x9.png': 'image', 'app_state.json': '{}' })

    await deleteFont(src)

    expect(native.deletedFiles).toStrictEqual([])
  })

  it('rejects with an error toast when the file cannot be deleted, and keeps the preview of the font that stays', async () => {
    const failure = 'Failed to delete assets/fonts/k3x9.ttf: Permission denied (os error 13)'
    const asked: string[] = []
    native.deleteAppFile = async (file) => {
      asked.push(`${file.root}:${file.path}`)
      throw failure
    }

    await expect(deleteFont(`${APP_DIR}/assets/fonts/k3x9.ttf`)).rejects.toBe(failure)

    expect(asked).toStrictEqual(['app:assets/fonts/k3x9.ttf'])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Could not delete the font', variant: 'error' })])
    expect(consoleError).toHaveBeenCalled()
  })
})

describe('dez.controller/fonts/facts', () => {
  it('gives the size of the stored file of the src', async () => {
    fakeAppFiles({ 'assets/fonts/k3x9.ttf': 'twelve bytes' })

    expect(await facts(`${APP_DIR}/assets/fonts/k3x9.ttf`)).toStrictEqual({ bytes: 12 })
  })

  it('gives null for a stored font whose file is gone, or is no file', async () => {
    fakeAppFiles({ 'assets/fonts/folder.ttf': null })

    expect(await facts(`${APP_DIR}/assets/fonts/gone.ttf`)).toBeNull()
    expect(await facts(`${APP_DIR}/assets/fonts/folder.ttf`)).toBeNull()
  })

  it.each(NOT_STORED_FONTS)('gives null for the src %s, and reads no file', async (src) => {
    fakeAppFiles({ 'assets/fonts/k3x9.ttf': 'font', 'assets/images/k3x9.png': 'image', 'app_state.json': '{}' })

    expect(await facts(src)).toBeNull()
    expect(native.listedTrees).toStrictEqual([])
  })
})
