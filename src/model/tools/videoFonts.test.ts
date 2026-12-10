import { describe, expect, it } from 'vitest'
import { conversationAssets } from '../streams/mediaRequest'
import { appsPath } from './appsTool'
import { CONVERSATION, CONVERSATION_ID, FOCO, FONT_CONVERSATION, refusal } from './testing'
import { fontProblem, fontsArgument, SHIPPED_FONTS, SHIPPED_FONTS_TEXT, type RunFont } from './videoFonts'

const FONTS = ['NotoSans-Bold.ttf', 'NotoSansArabic-Regular.ttf']

const shipped = (file: string): RunFont => ({ kind: 'shipped', file })

/** The font file `name` of the work folder of `CONVERSATION_ID`, as
 *  `fontsArgument` gives it. */
function workFont(name: string): RunFont {
  return { kind: 'work', file: name, path: appsPath(`/work/${name}`, 'fonts', CONVERSATION_ID) }
}

const fonts = (text: string, sections = FONT_CONVERSATION) => fontsArgument({ fonts: text }, CONVERSATION_ID, conversationAssets(sections), 'Dez started no job.')

const FOCO_FONT: RunFont = { kind: 'asset', id: 'g', file: 'g.ttf', path: FOCO.src }

describe('the shipped fonts', () => {
  it('tell the help each file with its family, which a subtitle style names', () => {
    for (const { file, family } of SHIPPED_FONTS) {
      expect(SHIPPED_FONTS_TEXT).toContain(file)
      expect(SHIPPED_FONTS_TEXT).toContain(`"${family}"`)
    }
  })
})

describe('fontsArgument', () => {
  it('gives each named font once, in the order of the call', () => {
    expect(fonts(' NotoSans-Bold.ttf,NotoSansArabic-Regular.ttf  NotoSans-Bold.ttf\n')).toStrictEqual(FONTS.map(shipped))
    expect(fontsArgument({}, CONVERSATION_ID, conversationAssets(CONVERSATION), '')).toStrictEqual([])
  })

  it('refuses a name of no shipped font, a name with a folder, and a name in another case, and lists the shipped names', () => {
    const message = refusal(() => fonts('NotoSans-Bold.ttf Arial.ttf fonts/NotoSans-Bold.ttf notosans-bold.ttf'))

    expect(message).toContain('Unknown values "Arial.ttf", "fonts/NotoSans-Bold.ttf", "notosans-bold.ttf" in `fonts`')
    for (const { file } of SHIPPED_FONTS) expect(message).toContain(file)
    expect(message).toContain('/work/data-1.ttf')
    expect(message).toContain('Dez started no job.')
  })

  // A poster font is no part of a fallback list, but ffmpeg draws with it
  // as with any other shipped font.
  it('takes a poster font that Dez ships', () => {
    const posters = ['Anton-Regular.ttf', 'BebasNeue-Regular.ttf', 'Montserrat-Black.otf']
    expect(fonts(posters.join(' '))).toStrictEqual(posters.map(shipped))
    expect(fontProblem(['drawtext=fontfile=fonts/Anton-Regular.ttf:text=Hi'], ['Anton-Regular.ttf'])).toBeNull()
    expect(fontProblem(['drawtext=fontfile=fonts/Montserrat-Black.otf:text=Hi'], ['Montserrat-Black.otf'])).toBeNull()
  })

  it('takes the font files of /work by their paths, with the shipped fonts, each once', () => {
    expect(fonts('/work/data-1.ttf NotoSans-Bold.ttf /work/Title.OTF /work/data-1.ttf')).toStrictEqual([workFont('data-1.ttf'), shipped('NotoSans-Bold.ttf'), workFont('Title.OTF')])
  })

  it.each([
    ['/work', 'the work folder itself'],
    ['/work/', 'the work folder itself'],
    ['/work/data-1.woff2', 'which is no font file'],
    ['/work/fonts', 'which is no font file'],
    ['/work/../data-1.ttf', 'Dez started no job.'],
  ])('refuses %j, which names no font file of /work', (word, cause) => {
    const message = refusal(() => fonts(word))

    expect(message).toContain(cause)
    expect(message).toContain('Dez started no job.')
  })

  // The copy keeps its name, so it cannot take the name of another font of
  // the fonts folder of the run, in any case (the files of macOS).
  it('refuses a font file of /work with the name of a shipped font', () => {
    expect(refusal(() => fonts('/work/notosans-bold.ttf'))).toContain('Dez ships a font with the name NotoSans-Bold.ttf')
  })

  it('refuses two font files of /work with one name', () => {
    const message = refusal(() => fonts('/work/a/Title.ttf /work/b/title.ttf'))

    expect(message).toContain('`fonts` names /work/a/Title.ttf and /work/b/title.ttf')
    expect(message).toContain('apps mv')
  })

  it('takes a font of the conversation by its id, each once, as the copy <id>.<ext>', () => {
    expect(fonts('@g NotoSans-Bold.ttf @g /work/data-1.ttf')).toStrictEqual([FOCO_FONT, shipped('NotoSans-Bold.ttf'), workFont('data-1.ttf')])
  })

  it('refuses the id of an image or a clip, which is no font', () => {
    const message = refusal(() => fonts('@a'))

    expect(message).toContain('`fonts` names @a, which is the image @a, not a font.')
    expect(message).toContain('Dez started no job.')
  })

  it('refuses an id that names nothing, and lists the fonts of the conversation', () => {
    const message = refusal(() => fonts('@x'))

    expect(message).toContain('`fonts` names @x, which is no font of this conversation.')
    expect(message).toContain('Its fonts are @g')
    expect(message).toContain('Dez started no job.')
  })

  it('tells that a conversation with no font has none', () => {
    const message = refusal(() => fonts('@g', CONVERSATION))

    expect(message).toContain('`fonts` names @g, but this conversation has no font.')
    expect(message).toContain('Dez started no job.')
  })

  it('refuses a font file of /work with the copy name of a font id, in either order', () => {
    for (const text of ['/work/G.ttf @g', '@g /work/G.ttf']) {
      const message = refusal(() => fonts(text))

      expect(message).toContain('the fonts folder of the run cannot hold two files with the one name')
      expect(message).toContain('Give /work/G.ttf another name with `apps mv`')
    }
  })
})

describe('fontProblem', () => {
  it.each([
    'drawtext=fontfile=fonts/NotoSans-Bold.ttf:text=Hi',
    // fontfile is the first option of drawtext.
    'drawtext=fonts/NotoSans-Bold.ttf:text=Hi',
    '[0:v]drawtext@title=./fonts/NotoSansArabic-Regular.ttf:text=Hi[v]',
    'drawtext=text=Hi:fontfile= fonts/NotoSans-Bold.ttf :fontsize=40',
    'drawtext=text = Hi:fontfile=fonts/NotoSans-Bold.ttf',
    'drawtext=fontfile=fonts/NotoSans-Bold.ttf,drawtext=fontfile=fonts/NotoSansArabic-Regular.ttf',
    'subtitles=c.mkv:fontsdir=fonts',
    // fontsdir is the third option of subtitles and ass.
    'subtitles=c.mkv:640x360:fonts/',
    'ass@a=c.ass::./fonts:shaping=complex',
    // Filters whose names end in "ass".
    'bass=g=3,highpass=f=200',
    'myfonts/NotoSans-Regular.ttf',
    'scale=640:-2',
  ])('lets %j go', (word) => {
    expect(fontProblem([word], FONTS)).toBeNull()
  })

  it.each([
    ['drawtext=fontfile=fonts/NotoSans-Regular.ttf:text=Hi', 'Add it to the `fonts` parameter of the ffmpeg subcommand'],
    ['movie=fonts/NotoSans-Regular.ttf', 'Add it to the `fonts` parameter of the ffmpeg subcommand'],
    ['drawtext=NotoSans-Bold.ttf:text=Hi', 'Give the font as fontfile=fonts/<file>'],
    ['drawtext=FontFile=Arial', 'Give the font as fontfile=fonts/<file>'],
    ['drawtext=text=Hi:fontfile=c.webm', 'Give the font as fontfile=fonts/<file>'],
    // ffmpeg takes `x y=z` as a value with no key: no `=` follows the name `x`.
    ['drawtext=x y=z:text=Hi', 'Give the font as fontfile=fonts/<file>'],
    ['drawtext=fontfile=fonts/Arial.ttf', 'it names "Arial.ttf" in the fonts folder, and no font of `fonts` has that name'],
    ['drawtext=fontfile=fonts/data-1.ttf', 'a filter names /work/data-1.ttf as fonts/data-1.ttf'],
    ['drawtext=fontfile=fonts/sub/NotoSans-Bold.ttf', 'it names "sub/NotoSans-Bold.ttf" in the fonts folder'],
    ['fonts/out.mp4', 'it names "out.mp4" in the fonts folder'],
    ['subtitles=c.mkv:fontsdir=.', 'give fontsdir=fonts'],
    ['subtitles=c.mkv:640x360:sub', 'give fontsdir=fonts'],
    ['subtitles=c.mkv:640x360:x y=z', 'give fontsdir=fonts'],
    ['subtitles=a b=c.srt:640x360:sub', 'give fontsdir=fonts'],
    ['ass=c.ass:fontsdir=fonts/NotoSans-Bold.ttf', 'give fontsdir=fonts'],
    ['Fonts/NotoSans-Bold.ttf', 'it writes the fonts folder as "Fonts/"'],
  ])('refuses %j', (word, cause) => {
    expect(fontProblem([word], FONTS)).toContain(cause)
  })

  it('refuses the fonts folder of a run with no fonts', () => {
    expect(fontProblem(['subtitles=c.mkv:fontsdir=fonts'], [])).toContain('`fonts` names no font')
    expect(fontProblem(['drawtext=fontfile=fonts/NotoSans-Bold.ttf'], [])).toContain('Add it to the `fonts` parameter')
  })

  it('refuses a font that any form of the word names', () => {
    expect(fontProblem(['scale=640:-2', 'drawtext=fontfile=fonts/NotoSans-Regular.ttf'], FONTS)).toContain('NotoSans-Regular.ttf')
  })
})
