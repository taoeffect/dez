import { describe, expect, it } from 'vitest'
import {
  FONT_PREVIEW_MAX_BYTES,
  FONT_PREVIEW_VERSION,
  checkedFontPreview,
  fontPreviewCacheFont,
  fontPreviewCachePath,
  fontPreviewSvg,
  type FontPreview,
} from './fontPreviews'
import { fontPreview, previewLine } from './testing'

const FONT = '5f1c2a9e-0b7d-4c3e-9a51-2d8f6e4b7c10.ttf'

const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

describe('checkedFontPreview', () => {
  it('gives the preview of a font, and the error of a font that did not parse', () => {
    expect(checkedFontPreview(bytesOf(fontPreview()))).toStrictEqual(fontPreview())
    expect(checkedFontPreview(bytesOf({ error: 'Unsupported OpenType signature wOFF' }))).toStrictEqual({ error: 'Unsupported OpenType signature wOFF' })
  })

  // Only these parts reach the SVG text: a quote or a `<` in the path data
  // would end its attribute or start markup.
  it.each([
    ['path data with a quote', { sample: { ...previewLine(50), d: 'M0 0"/><script>' } }],
    ['path data with a command that the app does not write', { sample: { ...previewLine(50), d: 'M0 0H10' } }],
    ['path data with an exponent', { sample: { ...previewLine(50), d: 'M1e5 0' } }],
    ['a field that the app does not write', { sample: { ...previewLine(50), fill: 'red' } }],
    ['a box with no width', { sample: { ...previewLine(50), width: 0 } }],
    ['a box far out of range', { sample: { ...previewLine(50), x: -2e6 } }],
    ['no specimen line', { specimen: [] }],
    ['five specimen lines', { specimen: [1, 2, 3, 4, 5].map((width) => previewLine(width)) }],
    ['no em size', { size: 0 }],
  ])('refuses a preview with %s', (_, change) => {
    expect(() => checkedFontPreview(bytesOf({ ...fontPreview(), ...change }))).toThrow('The preview file is not of the form that Dez reads')
  })

  // A font that lacks the Latin texts has fewer lines (dez-font-preview).
  it('takes a specimen of one line', () => {
    const preview = { ...fontPreview(), specimen: [previewLine(30)] }
    expect(checkedFontPreview(bytesOf(preview))).toStrictEqual(preview)
  })

  it('refuses a number that JSON writes as an infinite one', () => {
    const text = JSON.stringify(fontPreview()).replace('"width":50', '"width":1e999')
    expect(() => checkedFontPreview(new TextEncoder().encode(text))).toThrow('The preview file is not of the form that Dez reads')
  })

  it('refuses an error text that is longer than the app writes', () => {
    expect(() => checkedFontPreview(bytesOf({ error: 'x'.repeat(301) }))).toThrow('The preview file is not of the form that Dez reads')
  })

  it('refuses a file that is no JSON, and a file that is too large, before it reads it', () => {
    expect(() => checkedFontPreview(new TextEncoder().encode('{"size":'))).toThrow(SyntaxError)
    expect(() => checkedFontPreview(new Uint8Array(FONT_PREVIEW_MAX_BYTES + 1))).toThrow(`The preview file has ${FONT_PREVIEW_MAX_BYTES + 1} bytes`)
  })
})

describe('fontPreviewCachePath and fontPreviewCacheFont', () => {
  it('names the kept preview of a stored font by its file name and the version, and reads the font back', () => {
    const path = fontPreviewCachePath(`assets/fonts/${FONT}`)
    expect(path).toBe(`font-previews/${FONT}.v${FONT_PREVIEW_VERSION}.json`)
    expect(fontPreviewCachePath(FONT)).toBe(path)
    expect(fontPreviewCacheFont(path.slice('font-previews/'.length))).toStrictEqual({ fontFileName: FONT, current: true })
  })

  it('tells a preview of another version', () => {
    expect(fontPreviewCacheFont(`${FONT}.v${FONT_PREVIEW_VERSION + 1}.json`)).toStrictEqual({ fontFileName: FONT, current: false })
    expect(fontPreviewCacheFont(`${FONT}.v0.json`)).toStrictEqual({ fontFileName: FONT, current: false })
  })

  it.each([
    `${FONT}.json`,
    `${FONT}.v1.json.4012.7.tmp`,
    `${FONT}.v.json`,
    'a b.ttf.v1.json',
    'notes',
    `${FONT}.v1.txt`,
  ])('gives null for %s', (name) => {
    expect(fontPreviewCacheFont(name)).toBeNull()
  })
})

describe('fontPreviewSvg', () => {
  it('draws the sample line in its own box, black on nothing', () => {
    const preview: FontPreview = { ...fontPreview(), sample: { ...previewLine(50, -2.5, -80), height: 120.25 } }
    expect(fontPreviewSvg(preview, 'sample')).toStrictEqual({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 120.25" width="50" height="120.25" fill="#000">'
        + '<path transform="translate(2.5 80)" d="M0 0L50 0L50 -50L0 -50Z"/></svg>',
      width: 50,
      height: 120.25,
    })
  })

  it('draws the specimen lines one under the other, with a gap, as wide as the widest line', () => {
    const preview: FontPreview = { ...fontPreview(), specimen: [previewLine(10), previewLine(40, 0, -90.1), previewLine(20), previewLine(30)] }
    const { svg, width, height } = fontPreviewSvg(preview, 'specimen')

    expect([width, height]).toStrictEqual([40, 4 * 100 + 3 * 30])
    expect([...svg.matchAll(/translate\(([^)]*)\)/g)].map((match) => match[1])).toStrictEqual(['0 80', '0 220.1', '0 340', '0 470'])
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 40 490" width="40" height="490" fill="#000">/)
  })
})
