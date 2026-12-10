import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fontNameFacts, MAX_FONT_NAME_LENGTH, type FontNameFacts } from './fontNames'
import { fontFile, fontHeader, type FontNameRecord } from './testing'

// A font that Dez ships (src-tauri/fonts/, Git LFS).
function shippedFont(file: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`../../../src-tauri/fonts/${file}`, import.meta.url)))
}

// The full name of a font file with these name records.
function nameOf(names: readonly FontNameRecord[]): string | null {
  return fontNameFacts(fontFile(names)).name
}

const NO_FACTS: FontNameFacts = { name: null, family: null, style: null, glyphCount: null }

// Whether a name is one that Dez can write into a tag: one line of text
// chars, with no space at its ends, at most `MAX_FONT_NAME_LENGTH` long.
function isCleanName(name: string | null): boolean {
  return name === null || (
    name !== ''
    && name === name.trim()
    && [...name].length <= MAX_FONT_NAME_LENGTH
    && !/[\p{Cc}\p{Zl}\p{Zp}\uE000-\uE003]|\s\s/u.test(name)
    && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(name)
  )
}

describe('fontNameFacts', () => {
  it('reads the names and the glyph count of a TrueType font', () => {
    expect(fontNameFacts(shippedFont('NotoSansHebrew-Regular.ttf'))).toStrictEqual({
      name: 'Noto Sans Hebrew Regular',
      family: 'Noto Sans Hebrew',
      style: 'Regular',
      glyphCount: 151,
    })
  })

  it('takes the typographic family and style of an OpenType font', () => {
    // Its family (name id 1) is "Montserrat Black", and its style "Regular".
    expect(fontNameFacts(shippedFont('Montserrat-Black.otf'))).toStrictEqual({
      name: 'Montserrat Black',
      family: 'Montserrat',
      style: 'Black',
      glyphCount: 2747,
    })
  })

  it('takes the name of Windows in US English, then of the Mac in English, then of Unicode, then another language', () => {
    const records: FontNameRecord[] = [
      { nameId: 4, text: 'Japanese', language: 0x411 },
      { nameId: 4, text: 'Mac French', platform: 1, encoding: 0, language: 2 },
      { nameId: 4, text: 'Unicode', platform: 0, encoding: 3, language: 0 },
      { nameId: 4, text: 'Mac', platform: 1, encoding: 0, language: 0 },
      { nameId: 4, text: 'Windows' },
    ]
    for (const [count, name] of [[5, 'Windows'], [4, 'Mac'], [3, 'Unicode'], [2, 'Japanese'], [1, 'Japanese']] as const) {
      expect(nameOf(records.slice(0, count)), name).toBe(name)
    }
    expect(nameOf([records[1]])).toBe('Mac French')
  })

  it('takes the first of two names of one rank, and a name of a symbol font', () => {
    expect(nameOf([{ nameId: 4, text: 'One' }, { nameId: 4, text: 'Two' }])).toBe('One')
    expect(nameOf([{ nameId: 4, text: 'Symbols', encoding: 0 }])).toBe('Symbols')
  })

  it('reads no name of a platform or an encoding that it does not decode', () => {
    expect(nameOf([
      { nameId: 4, text: 'Japanese Mac', platform: 1, encoding: 1, language: 11 },
      { nameId: 4, text: 'ISO', platform: 2, encoding: 0, language: 0 },
      { nameId: 4, text: 'Big5', platform: 3, encoding: 4 },
    ])).toBeNull()
  })

  it('decodes a name of the Mac in Mac Roman', () => {
    expect(nameOf([{ nameId: 4, text: [0x43, 0x61, 0x66, 0x8E, 0x20, 0xA5], platform: 1, encoding: 0, language: 0 }])).toBe('Café •')
  })

  it('decodes a name of Windows with a char outside the basic plane', () => {
    expect(nameOf([{ nameId: 4, text: 'Emoji 😀 One' }])).toBe('Emoji 😀 One')
  })

  it('joins the family and the style when the font tells no full name', () => {
    expect(fontNameFacts(fontFile([{ nameId: 1, text: 'Foco' }, { nameId: 2, text: 'Bold' }]))).toStrictEqual({
      name: 'Foco Bold',
      family: 'Foco',
      style: 'Bold',
      glyphCount: 10,
    })
    const typographic = [{ nameId: 1, text: 'Foco Black' }, { nameId: 2, text: 'Regular' }, { nameId: 16, text: 'Foco' }, { nameId: 17, text: 'Black' }]
    expect(fontNameFacts(fontFile(typographic))).toMatchObject({ name: 'Foco Black', family: 'Foco', style: 'Black' })
    expect(nameOf([{ nameId: 1, text: 'Foco' }])).toBe('Foco')
    expect(fontNameFacts(fontFile([{ nameId: 2, text: 'Bold' }]))).toMatchObject({ name: null, family: null, style: 'Bold' })
  })

  it('gives the name on one line, with no control char, no editor sentinel, and no half of a surrogate pair', () => {
    expect(nameOf([{ nameId: 4, text: ' Foco\r\nBold\u0000\uE001\u001E\u2028\uD800X\t' }])).toBe('Foco Bold X')
  })

  it('cuts a long name, and leaves no half of a char at the cut', () => {
    const long = nameOf([{ nameId: 4, text: 'A'.repeat(150) }])
    expect(long).toBe(`${'A'.repeat(MAX_FONT_NAME_LENGTH - 1)}…`)
    const emoji = nameOf([{ nameId: 4, text: '😀'.repeat(150) }])
    expect([...emoji ?? '']).toHaveLength(MAX_FONT_NAME_LENGTH)
    expect(isCleanName(emoji)).toBe(true)
    // The family and the style, each cut, are cut again when joined.
    const cutFamily = `${'F'.repeat(MAX_FONT_NAME_LENGTH - 1)}…`
    expect(fontNameFacts(fontFile([{ nameId: 1, text: 'F'.repeat(150) }, { nameId: 2, text: 'S'.repeat(150) }]))).toMatchObject({
      name: cutFamily,
      family: cutFamily,
      style: `${'S'.repeat(MAX_FONT_NAME_LENGTH - 1)}…`,
    })
  })

  it('takes the next name when the best one is blank', () => {
    expect(nameOf([{ nameId: 4, text: ' \r\n\u0000 ' }, { nameId: 4, text: 'Foco', platform: 1, encoding: 0, language: 0 }])).toBe('Foco')
    expect(nameOf([{ nameId: 4, text: '\uE000' }, { nameId: 1, text: 'Foco' }])).toBe('Foco')
  })

  it('gives no glyph count for a font with no maxp table', () => {
    expect(fontNameFacts(fontFile([{ nameId: 4, text: 'Foco' }], null))).toStrictEqual({ ...NO_FACTS, name: 'Foco' })
  })

  it('gives no facts for bytes that are no single font file', () => {
    for (const bytes of [new Uint8Array(), new TextEncoder().encode('true type of text'), fontHeader('ttcf'), fontHeader('wOFF'), fontHeader('wOF2')]) {
      expect(fontNameFacts(bytes)).toStrictEqual(NO_FACTS)
    }
  })

  it('reads no text that is outside its table, and no table that is outside the bytes', () => {
    const bytes = fontFile([{ nameId: 4, text: 'Foco' }, { nameId: 1, text: 'Family' }])
    // The text of the first record starts 1 byte before the end of the table.
    const view = new DataView(bytes.buffer)
    const nameTable = view.getUint32(12 + 16 + 8)
    view.setUint16(nameTable + 6 + 10, bytes.length - nameTable - 6 - 24 - 1)
    expect(fontNameFacts(bytes)).toMatchObject({ name: 'Family', family: 'Family' })
    // The name table is cut: the maxp table before it still counts.
    expect(fontNameFacts(bytes.subarray(0, bytes.length - 1))).toStrictEqual({ ...NO_FACTS, glyphCount: 10 })
  })

  it('reads a font in a part of a larger buffer', () => {
    const font = fontFile([{ nameId: 4, text: 'Foco' }])
    const buffer = new Uint8Array(font.length + 8)
    buffer.set(font, 5)
    expect(fontNameFacts(buffer.subarray(5, 5 + font.length)).name).toBe('Foco')
  })

  it('gives clean names or none for each cut and each changed byte of a font', () => {
    const font = fontFile([
      { nameId: 1, text: 'Foco' },
      { nameId: 2, text: 'Bold', platform: 1, encoding: 0, language: 0 },
      { nameId: 4, text: 'Foco Bold' },
      { nameId: 16, text: 'Foco', platform: 0, encoding: 3, language: 0 },
    ])
    const variants: Uint8Array[] = []
    for (let length = 0; length < font.length; length++) variants.push(font.subarray(0, length))
    for (let index = 0; index < font.length; index++) {
      for (const value of [0x00, 0x01, 0x7F, 0x80, 0xFF]) {
        const changed = font.slice()
        changed[index] = value
        variants.push(changed)
      }
    }
    for (const bytes of variants) {
      const facts = fontNameFacts(bytes)
      expect([facts.name, facts.family, facts.style].every(isCleanName)).toBe(true)
    }
  })
})
