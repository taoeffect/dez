// The text and the math of Wanim with Dez's patches (scripts/wanim-patches.js),
// with the fonts that Dez ships, as `renderScene` of dez-media/scene gives
// them. The numbers of Manim are those of Manim 0.22.1 with Pango 1.58 and
// Noto Sans, at the default font size.
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { BOLD, configure_fonts, MarkupText, MathTex, preload_submodules, Text, type Mobject } from 'wanim'
import { SHIPPED_FONTS } from '../../src/model/tools/videoFonts'

interface Box { left: number, right: number, bottom: number, top: number }

function box(mobject: Mobject): Box {
  return {
    left: mobject.get_left().toArray()[0],
    right: mobject.get_right().toArray()[0],
    bottom: mobject.get_bottom().toArray()[1],
    top: mobject.get_top().toArray()[1],
  }
}

const height = ({ bottom, top }: Box) => top - bottom

// The boxes of the glyphs of a formula, from left to right.
function glyphBoxes(formula: MathTex): Box[] {
  return formula.family_members_with_points().map(box).sort((first, second) => first.left - second.left)
}

beforeAll(async () => {
  configure_fonts(SHIPPED_FONTS.map(({ file, family, weight, display }) => ({
    path: fileURLToPath(new URL(`../../src-tauri/fonts/${file}`, import.meta.url)),
    family,
    weight,
    fallback: !display,
  })))
  await preload_submodules(['mathjax'])
})

describe('MarkupText sub and sup', () => {
  // Pango takes the size and the shift of a script from the OS/2 table of
  // the font before it: 0.6 of the size, 0.075 em down, 0.35 em up.
  it('draws a sub below the baseline and a sup above it, at the size of Pango', () => {
    const [x, plainTwo] = new MarkupText('x2').submobjects.map(box)
    const [subX, sub] = new MarkupText('x<sub>2</sub>').submobjects.map(box)
    const [supX, sup] = new MarkupText('x<sup>2</sup>').submobjects.map(box)

    expect(height(sub) / height(plainTwo)).toBeCloseTo(0.6, 2)
    expect(height(sup) / height(plainTwo)).toBeCloseTo(0.6, 2)
    expect(height(subX)).toBeCloseTo(height(x), 3)
    expect(subX.bottom - sub.bottom).toBeCloseTo(0.05, 2)
    expect(sup.bottom - supX.bottom).toBeCloseTo(0.233, 2)
  })

  it('draws <big> and <small> at their size', () => {
    const [big, plain] = new MarkupText('<big>x</big>x').submobjects.map(box)
    const [small] = new MarkupText('<small>x</small>x').submobjects.map(box)
    expect(height(big) / height(plain)).toBeCloseTo(1.2, 2)
    expect(height(small) / height(plain)).toBeCloseTo(0.83, 2)
  })
})

describe('Text faces', () => {
  const width = (text: Text | MarkupText) => box(text).right - box(text).left

  it('draws bold text with the bold face', () => {
    const regular = width(new Text('Hamburg'))
    const bold = width(new Text('Hamburg', { weight: BOLD }))
    expect(bold).toBeGreaterThan(regular * 1.03)
    expect(width(new MarkupText('<b>Hamburg</b>'))).toBeCloseTo(bold, 3)
  })

  it('draws a named family with its own face', () => {
    const regular = new Text('Hamburg')
    const light = new Text('Hamburg', { font: 'Noto Sans Light' })
    expect(width(light)).toBeLessThan(width(regular) * 0.98)
    // A poster face is no fallback, but text that names it draws with it.
    expect(height(box(new Text('Hamburg', { font: 'Bebas Neue' })))).toBeLessThan(height(box(regular)) * 0.8)
  })

  // Montserrat has no Greek: the chain draws each letter that the named
  // face lacks, with the face of the first fallback family (Noto Sans).
  it('draws a heavy title face that the text names, and the letters that it lacks with the chain', () => {
    const title = new Text('Hamburg α', { font: 'Montserrat Black' })
    const latin = new Text('Hamburg', { font: 'Montserrat Black' })
    expect(width(latin)).toBeGreaterThan(width(new Text('Hamburg', { weight: BOLD })) * 1.05)

    const alpha = box(title.submobjects.at(-1)!)
    const [notoAlpha] = new Text('α').submobjects.map(box)
    expect(alpha.right - alpha.left).toBeCloseTo(notoAlpha.right - notoAlpha.left, 3)
    expect(height(alpha)).toBeCloseTo(height(notoAlpha), 3)
  })

  // Two copies of one glyph are one advance apart: in a monospaced face, the
  // advance of an i is that of an m.
  it('draws <tt> with the monospaced face', () => {
    const advance = (markup: string) => {
      const [first, second] = new MarkupText(markup).submobjects.map(box)
      return second.left - first.left
    }
    expect(advance('<tt>ii</tt>')).toBeCloseTo(advance('<tt>mm</tt>'), 3)
    expect(advance('ii')).toBeLessThan(advance('mm') * 0.5)
  })
})

describe('MathTex', () => {
  // LaTeX sets the align* of MathTex in display style: the limits of a sum
  // go below and above its sign, not to its right.
  it('sets the limits of a sum below and above it', () => {
    const glyphs = glyphBoxes(new MathTex('\\sum_{k=1}^{n} k'))
    const sigma = glyphs.reduce((tallest, glyph) => (height(glyph) > height(tallest) ? glyph : tallest))
    expect(glyphs.filter((glyph) => glyph.top < sigma.bottom)).toHaveLength(3)
    expect(glyphs.filter((glyph) => glyph.bottom > sigma.top)).toHaveLength(1)
  })

  // MathJax writes each character that its TeX fonts lack as an SVG <text>
  // node, which the patched SVGMobject draws with the shipped fonts.
  it('draws the characters that MathJax has no outline of', () => {
    const [c, , , accented] = glyphBoxes(new MathTex('\\text{café}'))
    const [, , , plain] = glyphBoxes(new MathTex('\\text{cafe}'))
    expect(accented.bottom).toBeCloseTo(c.bottom, 2)
    expect(accented.top).toBeGreaterThan(plain.top + 0.05)

    for (const formula of ['✔', '\\mathbb{1}']) {
      const glyphs = glyphBoxes(new MathTex(formula))
      expect(glyphs, formula).toHaveLength(1)
      expect(glyphs[0].right - glyphs[0].left, formula).toBeGreaterThan(0.05)
    }
    expect(glyphBoxes(new MathTex('\\text{café} ✔ \\mathbb{1}'))).toHaveLength(6)
  })
})
