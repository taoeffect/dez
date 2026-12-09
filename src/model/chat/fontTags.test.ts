import { describe, expect, it } from 'vitest'
import {
  findFontTags,
  fontTagLabel,
  fontTagRequestText,
  fontTagsForRequest,
  fontTagText,
  fontTagTextWithKeptMark,
  isFontFileName,
  labelFontTags,
  splitFontTags,
  storedFontFile,
  type FontTagData,
} from './fontTags'

const APP_DIR = '/home/u/.config/dez'
const FONT_PATH = `${APP_DIR}/assets/fonts/k3x9.ttf`

const FONT: FontTagData = { id: 'f', type: 'font/ttf', src: FONT_PATH, name: 'Foco Bold', other: [] }
const TAG = `<dez:font id="f" type="font/ttf" src="${FONT_PATH}" name="Foco Bold"/>`

// The data of the tags of a user text, with no offsets.
function read(text: string): FontTagData[] {
  return findFontTags(text, 'user').map(({ from: _from, to: _to, ...data }) => data)
}

describe('fontTagText and findFontTags', () => {
  it('reads back the tag that the writer gives, with the range of its line', () => {
    expect(fontTagText(FONT)).toBe(TAG)
    const text = `My font:\n${TAG}\nUse it.`
    expect(findFontTags(text, 'user')).toStrictEqual([{ ...FONT, from: 9, to: 9 + TAG.length }])
  })

  it('writes no attribute for a field that is null', () => {
    const tag: FontTagData = { id: 'g', type: 'font/otf', src: null, name: null, other: [] }
    expect(fontTagText(tag)).toBe('<dez:font id="g" type="font/otf"/>')
    expect(read(fontTagText(tag))).toStrictEqual([tag])
  })

  it('keeps the other attributes in their order, after the fields, and writes no other one with the name of a field', () => {
    const text = '<dez:font kept="compaction" name="Foco" id="f" x-y="1" type="font/ttf"/>'
    const [tag] = read(text)
    expect(tag).toStrictEqual({ id: 'f', type: 'font/ttf', src: null, name: 'Foco', other: [{ name: 'kept', value: 'compaction' }, { name: 'x-y', value: '1' }] })
    expect(fontTagText(tag)).toBe('<dez:font id="f" type="font/ttf" name="Foco" kept="compaction" x-y="1"/>')
    expect(fontTagText({ ...FONT, other: [{ name: 'src', value: '/etc/x.ttf' }, { name: 'kept', value: 'compaction' }] })).toBe(TAG.replace('/>', ' kept="compaction"/>'))
  })

  it('sets or removes the kept mark, and keeps the other attributes in their order', () => {
    const tag: FontTagData = { ...FONT, other: [{ name: 'kept', value: 'old' }, { name: 'x-y', value: '1' }] }
    expect(fontTagTextWithKeptMark(tag, true)).toBe(TAG.replace('/>', ' x-y="1" kept="compaction"/>'))
    expect(fontTagTextWithKeptMark(tag, false)).toBe(TAG.replace('/>', ' x-y="1"/>'))
  })

  it('escapes a name that holds quotes, an ampersand, and a line break, and reads it back', () => {
    const tag = { ...FONT, name: 'Foco "Pro" & Co\nTwo' }
    const text = fontTagText(tag)
    expect(text).not.toContain('\n')
    expect(read(text)).toStrictEqual([tag])
  })

  it('removes the live sentinels from every value', () => {
    expect(fontTagText({ ...FONT, name: 'Foco\uE000x\uE001 Bold\u001E' })).toBe(TAG)
  })

  it('reads an attribute with an empty value as one that is not there, and the first of two values', () => {
    expect(read('<dez:font id="f" type="font/ttf" src="" name=""/>')).toStrictEqual([{ ...FONT, src: null, name: null }])
    expect(read('<dez:font id="f" id="g" type="font/otf" type="font/ttf"/>')).toStrictEqual([{ ...FONT, type: 'font/otf', src: null, name: null }])
  })

  it('reads a tag at the text start and at the text end, and two tags on two lines', () => {
    expect(read(`${TAG}\n${fontTagText({ ...FONT, id: 'g' })}`).map((tag) => tag.id)).toStrictEqual(['f', 'g'])
  })

  it('takes a tag only as a whole line', () => {
    for (const text of [`See ${TAG}`, `${TAG} here`, ` ${TAG}`, `${TAG}${TAG}`]) {
      expect(read(text), text).toStrictEqual([])
    }
  })

  it('takes no tag with no valid id, or with a type that is no font type', () => {
    for (const text of [
      '<dez:font type="font/ttf"/>',
      '<dez:font id="" type="font/ttf"/>',
      '<dez:font id="F" type="font/ttf"/>',
      '<dez:font id="f1" type="font/ttf"/>',
      '<dez:font id="f"/>',
      '<dez:font id="f" type="font/TTF"/>',
      '<dez:font id="f" type="font/woff2"/>',
      '<dez:font id="f" type="image/png"/>',
    ]) {
      expect(read(text), text).toStrictEqual([])
    }
  })

  it('takes no tag of another form, and no longer tag name', () => {
    for (const text of ['<dez:font/>', '<dez:font id="f" type="font/ttf">', '<dez:fonts id="f" type="font/ttf"/>', '<dez:fontid="f" type="font/ttf"/>', '<dez:audio id="f" type="font/ttf"/>']) {
      expect(read(text), text).toStrictEqual([])
    }
  })

  it('takes a tag in the code of a user text as text, unless the caller asks for it', () => {
    const text = `\`\`\`\n${TAG}\n\`\`\`\n\n${fontTagText({ ...FONT, id: 'g' })}`
    expect(read(text).map((tag) => tag.id)).toStrictEqual(['g'])
    expect(findFontTags(text, 'user', { inCode: true }).map((tag) => tag.id)).toStrictEqual(['f', 'g'])
  })

  it('takes a tag after an open code fence of a model: a tag line is a line of Dez', () => {
    expect(findFontTags(`\`\`\`js\nlet a\n${TAG}`, 'agent').map((tag) => tag.id)).toStrictEqual(['f'])
  })
})

describe('splitFontTags', () => {
  it('gives the text and the tags in order, with the line breaks in the text', () => {
    expect(splitFontTags(`One\n${TAG}\nTwo`, 'user')).toStrictEqual([
      { kind: 'text', text: 'One\n' },
      { kind: 'font', tag: { ...FONT, from: 4, to: 4 + TAG.length } },
      { kind: 'text', text: '\nTwo' },
    ])
  })

  it('gives a text with no tag as one piece, and no piece for a blank text', () => {
    expect(splitFontTags('One <dez:font', 'user')).toStrictEqual([{ kind: 'text', text: 'One <dez:font' }])
    expect(splitFontTags('', 'user')).toStrictEqual([])
  })
})

describe('fontTagRequestText and fontTagsForRequest', () => {
  it('sends the id, the type, and the name, and no path and no other attribute', () => {
    const kept: FontTagData = { ...FONT, other: [{ name: 'kept', value: 'compaction' }] }
    expect(fontTagRequestText(kept)).toBe('<dez:font id="f" type="font/ttf" name="Foco Bold"/>')
    expect(fontTagRequestText({ id: 'g', type: 'font/otf', name: null })).toBe('<dez:font id="g" type="font/otf"/>')
  })

  it('sends each tag in its request form, also a tag in code', () => {
    const kept = fontTagText({ ...FONT, id: 'g', other: [{ name: 'kept', value: 'compaction' }] })
    const text = `Fonts:\n\`\`\`\n${TAG}\n\`\`\`\n${kept}\nDone`
    expect(fontTagsForRequest(text)).toBe('Fonts:\n```\n<dez:font id="f" type="font/ttf" name="Foco Bold"/>\n```\n<dez:font id="g" type="font/ttf" name="Foco Bold"/>\nDone')
  })

  it('keeps the escape of the name in the request form', () => {
    expect(fontTagsForRequest(fontTagText({ ...FONT, name: 'A "B"' }))).toBe('<dez:font id="f" type="font/ttf" name="A &quot;B&quot;"/>')
  })

  it('leaves a tag that is not valid, and every other text, as they are', () => {
    const text = `<dez:font id="F" type="font/ttf" src="${FONT_PATH}"/>\nSee @f`
    expect(fontTagsForRequest(text)).toBe(text)
  })
})

describe('fontTagLabel and labelFontTags', () => {
  it('puts the label of the font in place of each tag', () => {
    expect(fontTagLabel(null)).toBe('[font]')
    const text = `One\n${TAG}\n${fontTagText({ ...FONT, name: null })}\nTwo`
    expect(labelFontTags(text, 'agent')).toBe('One\n[font Foco Bold]\n[font]\nTwo')
    expect(labelFontTags(text, 'agent', (tag) => `@${tag.id}`)).toBe('One\n@f\n@f\nTwo')
  })

  it('leaves a tag in code as its text', () => {
    const text = `\`\`\`\n${TAG}\n\`\`\``
    expect(labelFontTags(text, 'user')).toBe(text)
  })
})

describe('storedFontFile', () => {
  it('gives the app-file path of a font directly in the font folder of the app folder', () => {
    expect(storedFontFile(FONT_PATH, APP_DIR)).toBe('assets/fonts/k3x9.ttf')
    expect(storedFontFile(`${APP_DIR}/assets/fonts/a_B-1.otf`, APP_DIR)).toBe('assets/fonts/a_B-1.otf')
  })

  it('gives null for any other path', () => {
    for (const path of [
      '/home/v/.config/dez/assets/fonts/k3x9.ttf',
      `${APP_DIR}/assets/fonts/sub/k3x9.ttf`,
      `${APP_DIR}/assets/fonts/../fonts/k3x9.ttf`,
      `${APP_DIR}/assets/fonts/k3x9`,
      `${APP_DIR}/assets/fonts/k 3.ttf`,
      `${APP_DIR}/assets/images/k3x9.ttf`,
      `${APP_DIR}/work/c/data-1.ttf`,
      'assets/fonts/k3x9.ttf',
      '/work/data-1.ttf',
    ]) {
      expect(storedFontFile(path, APP_DIR), path).toBeNull()
    }
  })
})

describe('isFontFileName', () => {
  it('takes the font endings in any case, and nothing else', () => {
    expect(['a.ttf', 'Inter.TTF', 'b.Otf'].map(isFontFileName)).toStrictEqual([true, true, true])
    expect(['a.ttc', 'b.woff', 'c.woff2', 'ttf', 'a.ttf.zip'].map(isFontFileName)).toStrictEqual([false, false, false, false, false])
  })
})
