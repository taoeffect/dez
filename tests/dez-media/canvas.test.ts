import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useShippedFonts } from '../../src-tauri/libs/dez-media/canvas.js'
import { SHIPPED_FONTS } from '../../src/model/tools/videoFonts'

// skia-canvas loads a native file, which only a Deno run of Dez has (the e2e
// specs draw with it). Here its font library only records the families that
// the code gives it.
const { use } = vi.hoisted(() => ({ use: vi.fn() }))
vi.mock('skia-canvas', () => ({ Canvas: class {}, FontLibrary: { use } }))

// `dez.fonts` of a run, with the fonts folder of the bundle.
const DEZ_FONTS = SHIPPED_FONTS.map((font) => ({ ...font, path: `/usr/lib/dez/fonts/${font.file}` }))

beforeEach(() => {
  use.mockClear()
})

describe('dez-media useShippedFonts', () => {
  it('gives every family of text in the order of dez.fonts, but no poster font, which it still gives skia-canvas', () => {
    const families = useShippedFonts(DEZ_FONTS).split(', ')
    const posters = [...new Set(DEZ_FONTS.filter(({ display }) => display).map(({ family }) => `"${family}"`))]
    const texts = [...new Set(DEZ_FONTS.filter(({ display }) => !display).map(({ family }) => `"${family}"`))]

    expect(posters).toStrictEqual(['"Anton"', '"Bebas Neue"', '"Montserrat ExtraBold"', '"Montserrat Black"'])
    expect(families).toStrictEqual(texts)
    expect(families[0]).toBe('"Noto Sans"')
    const registered = use.mock.calls.map(([family]) => `"${family}"`)
    for (const family of [...texts, ...posters]) expect(registered).toContain(family)
  })
})
