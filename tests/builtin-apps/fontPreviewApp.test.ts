import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Font, Glyph, Path, parse } from 'opentype.js'
import preview, { PREVIEW_SIZE, SAMPLE_TEXT, SPECIMEN_DIGITS, SPECIMEN_PANGRAMS, SPECIMEN_SIGNS, previewTexts, type FontPreviewFile, type PreviewLine } from '../../src-tauri/builtin-apps/dez-font-preview/main'
import { input, testRun, type TestInput, type TestRun } from './testing'

// The fonts that Dez ships: Bebas Neue has TrueType outlines, and
// Montserrat CFF outlines. JetBrains Mono has layout features that
// opentype.js cannot apply; Noto Sans Hebrew, Arabic, and Symbols 2 have no
// Latin letters.
const shippedFont = (file: string) => fileURLToPath(new URL(`../../src-tauri/fonts/${file}`, import.meta.url))
const BEBAS = shippedFont('BebasNeue-Regular.ttf')
const MONTSERRAT = shippedFont('Montserrat-Black.otf')
const JETBRAINS_MONO = shippedFont('JetBrainsMono-Regular.ttf')
const HEBREW = shippedFont('NotoSansHebrew-Regular.ttf')
const ARABIC = shippedFont('NotoSansArabic-Regular.ttf')
const SYMBOLS = shippedFont('NotoSansSymbols2-Regular.ttf')

const parsedFont = async (path: string) => {
  const bytes = await readFile(path)
  return parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { lowMemory: true })
}
// The characters of the code points `from` to `to`.
const codePoints = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => String.fromCodePoint(from + index))

// A font that opentype.js writes, with a square glyph for each character of
// `chars`, a box for its .notdef glyph, and an empty space glyph unless
// `space` is false. With `color`, each square also has a color glyph, as
// layers (COLR, CPAL) and as an SVG document (SVG ), each a shape other
// than the square.
function squaresFont(chars: string, { color = false, space = true } = {}): Uint8Array {
  const square = (x1: number, y1: number, x2: number, y2: number) => {
    const path = new Path()
    path.moveTo(x1, y1)
    path.lineTo(x2, y1)
    path.lineTo(x2, y2)
    path.lineTo(x1, y2)
    path.close()
    return path
  }
  const codes = [...chars].map((char) => char.codePointAt(0) ?? 0)
  const firstSquareGlyph = space ? 2 : 1
  const layerGlyph = firstSquareGlyph + codes.length
  const glyphs = [
    new Glyph({ name: '.notdef', advanceWidth: 600, path: square(50, 0, 550, 800) }),
    ...(space ? [new Glyph({ name: 'space', unicode: 0x20, advanceWidth: 300, path: new Path() })] : []),
    ...codes.map((code) => new Glyph({ name: `uni${code.toString(16).toUpperCase().padStart(4, '0')}`, unicode: code, advanceWidth: 600, path: square(100, 0, 500, 700) })),
    new Glyph({ name: 'layer', advanceWidth: 600, path: square(0, -200, 600, 900) }),
  ]
  const glyphIds = codes.map((_, index) => firstSquareGlyph + index)
  const svgDocument = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${glyphIds.map((id) => `<rect id="glyph${id}" y="-900" width="600" height="1100" fill="red"/>`).join('')}</svg>`)
  const tables = color
    ? {
        cpal: { version: 0, numPaletteEntries: 1, colorRecords: [0x0000ffff], colorRecordIndices: [0] },
        colr: { version: 0, baseGlyphRecords: glyphIds.map((glyphID) => ({ glyphID, firstLayerIndex: 0, numLayers: 1 })), layerRecords: [{ glyphID: layerGlyph, paletteIndex: 0 }] },
        svg: new Map(glyphIds.map((id) => [id, svgDocument])),
      }
    : {}
  const font = new Font({ familyName: 'Squares', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs, tables })
  return new Uint8Array(font.toArrayBuffer())
}

let run: TestRun
beforeEach(async () => {
  run = await testRun()
})
afterEach(async () => {
  await run.remove()
})

const font = (id: string, path: string, type = 'font/ttf'): TestInput => ({ ...input(id, 'font'), type, path })
const previewFile = async (id: string) => JSON.parse(await readFile(join(run.folder, 'output', `${id}.json`), 'utf8')) as FontPreviewFile

const COMMAND_NUMBERS: Record<string, number> = { M: 2, L: 2, Q: 4, C: 6, Z: 0 }

// The end point of each command of the path data `d`, which must have the
// count of numbers of its command.
function endPoints(d: string): [number, number][] {
  const points: [number, number][] = []
  for (const [, command, numbers] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const values = numbers.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
    expect(values.length, `${command}${numbers}`).toBe(COMMAND_NUMBERS[command])
    if (command !== 'Z') points.push([values[values.length - 2], values[values.length - 1]])
  }
  return points
}

// A line whose glyphs are in its box, give or take the rounding.
function expectGlyphsInBox(line: PreviewLine) {
  const points = endPoints(line.d)
  expect(points.length).toBeGreaterThan(0)
  for (const [x, y] of points) {
    expect(x).toBeGreaterThanOrEqual(line.x - 0.01)
    expect(x).toBeLessThanOrEqual(line.x + line.width + 0.01)
    expect(y).toBeGreaterThanOrEqual(line.y - 0.01)
    expect(y).toBeLessThanOrEqual(line.y + line.height + 0.01)
  }
}

describe('dez-font-preview', () => {
  it('writes the sample and the specimen of each font as path data, each line in the box of its advance and of the line of the font', async () => {
    const text = await preview({}, run.dez([font('f', BEBAS), font('g', MONTSERRAT, 'font/otf')]))
    expect(text).toBe('@f: the sample and 4 specimen lines, in output/f.json.\n@g: the sample and 4 specimen lines, in output/g.json.')

    const bebas = await previewFile('f')
    const montserrat = await previewFile('g')
    if ('error' in bebas || 'error' in montserrat) throw new Error('A shipped font has no preview.')
    // Bebas Neue: 1000 units per em, ascender 900, descender -300, and the
    // advance of the sample 907.5 at the em size 100.
    expect(bebas.size).toBe(PREVIEW_SIZE)
    expect(bebas.sample).toMatchObject({ x: 0, y: -90, width: 907.5, height: 120 })
    // Montserrat Black: ascender 968, descender -251, and an "A" that
    // starts 1.9 before the start of the line.
    expect(montserrat.sample).toMatchObject({ x: -1.9, y: -96.8, width: 1536.9, height: 121.9 })
    for (const { sample, specimen } of [bebas, montserrat]) {
      expect(specimen).toHaveLength(4)
      for (const line of [sample, ...specimen]) expectGlyphsInBox(line)
    }
    // The lowercase line and the uppercase line differ: each line is drawn
    // from its own text.
    expect(montserrat.specimen[0].d).not.toBe(montserrat.specimen[1].d)
  })

  it('gives a font that has the Latin texts the sample, the pangrams, the digits, and the signs', async () => {
    expect(previewTexts(await parsedFont(BEBAS))).toStrictEqual({
      sample: { text: SAMPLE_TEXT, shaped: true },
      specimen: [...SPECIMEN_PANGRAMS, SPECIMEN_DIGITS, SPECIMEN_SIGNS].map((text) => ({ text, shaped: true })),
    })
  })

  it('gives a font that lacks the Latin texts its own letters, from right to left for Hebrew, and the digits only when it has all ten', async () => {
    // Noto Sans Hebrew: the letters U+05D0 to U+05EA, then four more; no
    // digit.
    const hebrew = previewTexts(await parsedFont(HEBREW))
    expect(hebrew.sample).toStrictEqual({ text: codePoints(0x05d0, 0x05df).reverse().join(' '), shaped: false })
    expect(hebrew.specimen.map(({ text }) => text.split(' ').length)).toStrictEqual([22, 9])
    expect(hebrew.specimen[0]).toStrictEqual({ text: codePoints(0x05d0, 0x05e5).reverse().join(' '), shaped: false })

    // Noto Sans Arabic has the digits. No presentation form (U+FB50 on) is
    // in the list of letters.
    const arabic = previewTexts(await parsedFont(ARABIC))
    expect(arabic.specimen.map(({ text }) => text.split(' ').length)).toStrictEqual([22, 22, 1])
    expect(arabic.specimen[2]).toStrictEqual({ text: SPECIMEN_DIGITS, shaped: true })
    for (const { text } of [arabic.sample, ...arabic.specimen.slice(0, 2)]) {
      expect(text).toMatch(/^[\u0620-\u06ff ]+$/)
    }
    // From right to left: the first letter of the font ends the line.
    expect(arabic.sample.text.at(-1)).toBe(arabic.specimen[0].text.at(-1))

    // Noto Sans Symbols 2 has no letter: its symbols stand in for them.
    const symbols = previewTexts(await parsedFont(SYMBOLS))
    expect(symbols.sample.text).toMatch(/^\p{S}( \p{S}){15}$/u)
    expect(symbols.specimen.at(-1)).toStrictEqual({ text: SPECIMEN_DIGITS, shaped: true })
  })

  it('gives a font with no space glyph its own characters, and draws a gap, not the .notdef box, for each space', async () => {
    // Each character of printable ASCII but the space: the Latin texts but
    // their spaces.
    const noSpace = join(run.folder, 'no-space.otf')
    await writeFile(noSpace, squaresFont(codePoints(0x21, 0x7e).join(''), { space: false }))
    const letters = codePoints(0x41, 0x50)
    expect(previewTexts(await parsedFont(noSpace)).sample).toStrictEqual({ text: letters.join(' '), shaped: false })

    const text = await preview({}, run.dez([font('f', noSpace, 'font/otf')]))
    expect(text).toBe('@f: the sample and 3 specimen lines, in output/f.json.')
    const file = await previewFile('f')
    if ('error' in file) throw new Error(file.error)
    // One square for each character, and no box for a space: the sample,
    // the two lines of the letters, and the digits.
    expect([file.sample, ...file.specimen].map(({ d }) => d.match(/M/g)?.length)).toStrictEqual([letters.length, 22, 22, 10])
    // The advances of the 16 letters, 60 each, and a quarter of the em for
    // each of the 15 spaces.
    expect(file.sample).toMatchObject({ x: 0, width: 16 * 60 + 15 * 25 })
  })

  it('draws a line glyph by glyph when opentype.js cannot apply the layout features of the font, and a line of the letters of a font', async () => {
    const text = await preview({}, run.dez([font('f', JETBRAINS_MONO), font('g', HEBREW), font('h', ARABIC)]))
    expect(text).toBe([
      '@f: the sample and 4 specimen lines, in output/f.json.',
      '@g: the sample and 2 specimen lines, in output/g.json.',
      '@h: the sample and 3 specimen lines, in output/h.json.',
    ].join('\n'))
    const mono = await previewFile('f')
    if ('error' in mono) throw new Error(mono.error)
    // JetBrains Mono: 1000 units per em, and an advance of 600 for each of
    // the 27 characters of the sample.
    expect(mono.sample).toMatchObject({ x: 0, width: 27 * 60 })
    for (const id of ['f', 'g', 'h']) {
      const file = await previewFile(id)
      if ('error' in file) throw new Error(file.error)
      for (const line of [file.sample, ...file.specimen]) expectGlyphsInBox(line)
    }
  })

  it('gives a file that is no font an error, and goes on with the next font', async () => {
    const notFont = join(run.folder, 'e.ttf')
    await writeFile(notFont, 'not a font')
    const text = await preview({}, run.dez([font('e', notFont), font('f', join(run.folder, 'gone.ttf')), font('g', BEBAS)]))

    const [bad, gone, good] = [await previewFile('e'), await previewFile('f'), await previewFile('g')]
    // The error of opentype.js holds the first bytes of the file, here
    // "not ", with no control character.
    expect(bad).toStrictEqual({ error: 'Unsupported OpenType signature not' })
    expect(gone).toMatchObject({ error: expect.stringMatching(/^ENOENT: no such file or directory/) })
    expect(good).toMatchObject({ size: PREVIEW_SIZE })
    expect(text.split('\n')).toStrictEqual([
      '@e: no preview (Unsupported OpenType signature not), in output/e.json.',
      `@f: no preview (${'error' in gone ? gone.error : ''}), in output/f.json.`,
      '@g: the sample and 4 specimen lines, in output/g.json.',
    ])
  })

  it('draws a color font (COLR layers, SVG glyphs) with the plain outlines of its glyphs', async () => {
    // opentype.js draws an SVG glyph with `DOMParser`, which Deno and Node
    // lack: the promise rejects with no handler, which ends a Deno run, and
    // fails this test run.
    const plainFont = join(run.folder, 'plain.otf')
    const colorFont = join(run.folder, 'color.otf')
    await writeFile(plainFont, squaresFont(SPECIMEN_DIGITS))
    await writeFile(colorFont, squaresFont(SPECIMEN_DIGITS, { color: true }))
    const text = await preview({}, run.dez([font('f', plainFont, 'font/otf'), font('g', colorFont, 'font/otf')]))
    expect(text).toBe('@f: the sample and 2 specimen lines, in output/f.json.\n@g: the sample and 2 specimen lines, in output/g.json.')

    const plain = await previewFile('f')
    if ('error' in plain) throw new Error(plain.error)
    // The ten squares of the digits, glyph by glyph in the sample, and
    // shaped in the digits line.
    for (const line of [plain.sample, ...plain.specimen]) expect(line.d.match(/M/g)).toHaveLength(10)
    expect(await previewFile('g')).toStrictEqual(plain)
  })

  it('refuses a parameter, a run with no input, and an input that is no font, with a text that tells the fix', async () => {
    await expect(preview({ size: 50 }, run.dez([font('f', BEBAS)]))).rejects.toThrow('dez-font-preview takes no parameter: give only the ids of fonts in `inputs`, as in "@f".')
    await expect(preview({}, run.dez([]))).rejects.toThrow('dez-font-preview needs one or more fonts: give their ids in `inputs`, as in "@f".')
    await expect(preview({}, run.dez([font('f', BEBAS), input('a', 'image')]))).rejects.toThrow('dez-font-preview takes only fonts, and @a is no font: give only the ids of fonts in `inputs`.')
    // A refused run writes no file.
    await expect(readdir(join(run.folder, 'output'))).rejects.toThrow(/ENOENT/)
  })
})
