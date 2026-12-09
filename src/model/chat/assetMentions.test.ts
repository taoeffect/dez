import { describe, expect, it } from 'vitest'
import { messageClips, sectionsToStreamMessages } from '../streams/messages'
import { appTagText } from './appTags'
import { assetTextPieces, namedMentions, type MentionSection, type NamedMention } from './assetMentions'
import { compactionBlockText } from './compaction'
import { sectionPlainText } from './content'
import { fontTagText, type FontTagData } from './fontTags'
import { findImageReferences, imageMarkdown } from './images'
import { findMediaTags, mediaTagText, type MediaTagData } from './mediaTags'
import { idImage } from './testing'
import type { ModelRef, Section } from './types'

const RED = '/home/u/.config/dez/assets/images/red.png'
const FOX = '/home/u/.config/dez/assets/generated/images/fox.webp'
const LINKED = '/home/u/Pictures/@b/cat.png'
const SONG: MediaTagData = { kind: 'audio', id: 'c', type: 'audio/mpeg', src: '/home/u/.cache/dez/media/s1.mp3', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }
const DANCE: MediaTagData = { kind: 'video', id: 'd', type: 'video/mp4', src: null, url: 'https://cdn.example/d.mp4', expires: '2026-12-01T00:00:00.000Z', fetchUrl: null, fetchExpires: null, other: [] }
const FONT: FontTagData = { id: 'f', type: 'font/ttf', src: '/home/u/.config/dez/assets/fonts/k3x9.ttf', name: 'Foco @a Bold', other: [] }

const user = (text: string): MentionSection => ({ role: 'user', text })
const agent = (text: string): MentionSection => ({ role: 'agent', text })

/** The mentions of each section as the words that they cover, each with its
 *  kind. */
function named(sections: MentionSection[]): string[][] {
  return namedMentions(sections).map((mentions, index) => mentions.map(({ from, to, kind }) => `${sections[index].text.slice(from, to)}=${kind}`))
}

describe('assetTextPieces', () => {
  it('gives the tags, the references, and the gaps between them, in order, with their offsets', () => {
    const tag = mediaTagText(SONG)
    const text = `See ${idImage(RED, 'a')} and\n${tag}\n@a`

    expect(assetTextPieces(text, 'user').map((piece) => 'tag' in piece ? { kind: piece.kind, text: text.slice(piece.tag.from, piece.tag.to) } : { kind: piece.kind, text: text.slice(piece.from, piece.to) })).toStrictEqual([
      { kind: 'gap', text: 'See ' },
      { kind: 'reference', text: idImage(RED, 'a') },
      { kind: 'gap', text: ' and\n' },
      { kind: 'media', text: tag },
      { kind: 'gap', text: '\n@a' },
    ])
  })

  it('has no empty gap', () => {
    const text = `${idImage(RED, 'a')}${idImage(FOX, 'b')}`

    expect(assetTextPieces(text, 'user').map((piece) => piece.kind)).toStrictEqual(['reference', 'reference'])
    expect(assetTextPieces('', 'user')).toStrictEqual([])
  })

  it('reads a linked reference as a reference only in a user section', () => {
    const text = idImage(LINKED, 'a')

    expect(assetTextPieces(text, 'user')).toStrictEqual([{ kind: 'reference', from: 0, to: text.length, path: LINKED, kept: false }])
    expect(assetTextPieces(text, 'agent')).toStrictEqual([{ kind: 'gap', from: 0, to: text.length }])
  })

  it('gives the code as code pieces, with a reference in code as a part of its code, and a tag in code as a codeTag', () => {
    const tag = mediaTagText(SONG)
    const fenced = `\`\`\`\n${idImage(RED, 'a')}\n${tag}\n@a\n\`\`\``
    const text = `See \`${idImage(FOX, 'b')}\` and ${idImage(RED, 'a')}\n\n${fenced}\n@b`
    const pieces = assetTextPieces(text, 'user').map((piece) => 'tag' in piece ? { kind: piece.kind, text: text.slice(piece.tag.from, piece.tag.to) } : { kind: piece.kind, text: text.slice(piece.from, piece.to) })

    expect(pieces).toStrictEqual([
      { kind: 'gap', text: 'See ' },
      { kind: 'code', text: `\`${idImage(FOX, 'b')}\`` },
      { kind: 'gap', text: ' and ' },
      { kind: 'reference', text: idImage(RED, 'a') },
      { kind: 'gap', text: '\n\n' },
      { kind: 'code', text: `\`\`\`\n${idImage(RED, 'a')}\n` },
      { kind: 'codeTag', text: tag },
      { kind: 'code', text: '\n@a\n```' },
      { kind: 'gap', text: '\n@b' },
    ])
  })

  it('ends the code of an agent text at a line of Dez', () => {
    const tag = mediaTagText(SONG)
    const text = `\`\`\`\nopen\n${tag}\n@c`

    expect(assetTextPieces(text, 'agent').map((piece) => piece.kind)).toStrictEqual(['code', 'media', 'gap'])
    expect(assetTextPieces(`\`\`\`\nopen\n${appTagText('notes')}\n@c`, 'agent').map((piece) => piece.kind)).toStrictEqual(['code', 'app', 'gap'])
  })

  it('gives the app tags as app pieces, in text order with the media tags, and a tag in code as a part of its code', () => {
    const clip = mediaTagText(SONG)
    const text = `${appTagText('notes')}\n${clip}\nSee:\n<dez:app name="timer" open="1"/>\n\n\`\`\`\n${appTagText('notes')}\n\`\`\``
    const pieces = assetTextPieces(text, 'user').map((piece) => 'tag' in piece ? { kind: piece.kind, text: text.slice(piece.tag.from, piece.tag.to) } : { kind: piece.kind, text: text.slice(piece.from, piece.to) })

    expect(pieces).toStrictEqual([
      { kind: 'app', text: appTagText('notes') },
      { kind: 'gap', text: '\n' },
      { kind: 'media', text: clip },
      { kind: 'gap', text: '\nSee:\n' },
      { kind: 'app', text: '<dez:app name="timer" open="1"/>' },
      { kind: 'gap', text: '\n\n' },
      { kind: 'code', text: `\`\`\`\n${appTagText('notes')}\n\`\`\`` },
    ])
  })

  it('gives the font tags as font pieces, in text order with the other tags, and a tag in code as a codeFont', () => {
    const font = fontTagText(FONT)
    const clip = mediaTagText(SONG)
    const text = `${clip}\n${font}\nSee @f\n\`\`\`\n${font}\n\`\`\``
    const pieces = assetTextPieces(text, 'user').map((piece) => 'tag' in piece ? { kind: piece.kind, text: text.slice(piece.tag.from, piece.tag.to) } : { kind: piece.kind, text: text.slice(piece.from, piece.to) })

    expect(pieces).toStrictEqual([
      { kind: 'media', text: clip },
      { kind: 'gap', text: '\n' },
      { kind: 'font', text: font },
      { kind: 'gap', text: '\nSee @f\n' },
      { kind: 'code', text: '```\n' },
      { kind: 'codeFont', text: font },
      { kind: 'code', text: '\n```' },
    ])
  })
})

describe('namedMentions', () => {
  it('gives the mentions that name an image or a clip of their own or an earlier section, with offsets and kinds', () => {
    const sections = [
      user(`${idImage(RED, 'a')}\nMake @a blue.`),
      agent(`Done: ${idImage(FOX, 'b')}\n${mediaTagText(SONG)}\n${mediaTagText(DANCE)}\nI put @a in @b.`),
      user('Put @b on (@a), with @c, as in @d.'),
    ]
    const first = sections[0].text.indexOf('@a')

    expect(namedMentions(sections)[0]).toStrictEqual<NamedMention[]>([{ from: first, to: first + 2, id: 'a', kind: 'image' }])
    expect(named(sections)).toStrictEqual([
      ['@a=image'],
      ['@a=image', '@b=image'],
      ['@b=image', '@a=image', '@c=audio', '@d=video'],
    ])
  })

  it('names an asset that comes later in the same section, and none of a later section', () => {
    expect(named([user(`First @a, then @b.\n${idImage(RED, 'a')}`), agent(idImage(FOX, 'b'))])).toStrictEqual([['@a=image'], []])
  })

  it('gives no mention for an id that no asset has, and for a word that is no mention', () => {
    expect(named([user(`${idImage(RED, 'a')}\n@b @zz bob@a.com @a-team @ab @A`)])).toStrictEqual([[]])
  })

  it('gives no mention for a conversation with no asset', () => {
    expect(named([user('Mail @a and @b'), agent('@a')])).toStrictEqual([[], []])
  })

  it('names the image when an image and a clip have one id, and the last clip of two', () => {
    const sections = [
      user(`${mediaTagText({ ...SONG, id: 'a' })}\n${mediaTagText({ ...SONG, id: 'e' })}`),
      agent(`${idImage(FOX, 'a')}\n${mediaTagText({ ...DANCE, id: 'e' })}`),
      user('@a and @e'),
    ]

    expect(named(sections)[2]).toStrictEqual(['@a=image', '@e=video'])
  })

  it('names the fonts of every section, and reads no mention in a font tag', () => {
    const sections = [
      agent(`${idImage(RED, 'a')}\n${fontTagText(FONT)}`),
      user('Set @f over @a.'),
    ]

    expect(named(sections)).toStrictEqual([[], ['@f=font', '@a=image']])
    expect(named([user(`${fontTagText(FONT)}\nUse @f`)])).toStrictEqual([['@f=font']])
  })

  it('names the image, else the clip, else the font, when assets of more than one kind have one id', () => {
    const sections = [
      user(`${fontTagText({ ...FONT, id: 'a' })}\n${fontTagText({ ...FONT, id: 'c' })}\n${fontTagText(FONT)}`),
      agent(`${idImage(FOX, 'a')}\n${mediaTagText({ ...SONG, id: 'f' })}`),
      user(`${mediaTagText({ ...SONG, id: 'c' })}\n@a, @c, and @f`),
    ]

    expect(named(sections)[2]).toStrictEqual(['@a=image', '@c=audio', '@f=audio'])
  })

  it('takes no font in code for a mention', () => {
    expect(named([user(`\`\`\`\n${fontTagText(FONT)}\n\`\`\`\n@f`)])).toStrictEqual([[]])
  })

  it('reads no mention in an image reference or in a media tag', () => {
    const linked = imageMarkdown(LINKED, [{ key: 'id', value: 'a' }, { key: 'note', value: 'see @b' }])
    const tag = mediaTagText({ ...SONG, id: 'b', other: [{ name: 'note', value: 'like @a' }] })

    expect(named([user(`${linked}\n${tag}`)])).toStrictEqual([[]])
  })

  it('reads no mention in code, and takes no image or clip in code for a mention', () => {
    const sections = [
      user(`\`\`\`\n${idImage(RED, 'a')}\n${mediaTagText(SONG)}\n\`\`\`\n${idImage(FOX, 'b')}`),
      user('`@b` and @a and @c and @b\n\n    @b'),
    ]

    expect(named(sections)).toStrictEqual([[], ['@b=image']])
  })

  // A linked reference is plain text in an agent section: it gives no id,
  // and a request takes its path out, so its line shows no mention.
  it('does not count a linked reference of an agent section', () => {
    const sections = [user(idImage(RED, 'b')), agent(`${idImage(LINKED, 'a')}\n@a and @b`)]

    expect(named(sections)).toStrictEqual([[], ['@b=image']])
  })

  it('leaves out a mention on a line whose path a request takes out, and keeps the other lines', () => {
    const sections = [user(`${idImage(RED, 'a')}\nOpen ${FOX} for @a\nThen @a\n![id=a](${RED} and @a`)]

    expect(named(sections)).toStrictEqual([['@a=image']])
    expect(namedMentions(sections)[0][0].from).toBe(sections[0].text.indexOf('Then @a') + 5)
  })

  // `namedMentions` keeps what it read of a section object. What the
  // object gives must still follow the sections before it.
  it('reads the same section object by the sections before it in each call', () => {
    const asks = user('Make @a blue and @c loud')

    expect(named([asks])).toStrictEqual([[]])
    expect(named([user(idImage(RED, 'a')), asks])[1]).toStrictEqual(['@a=image'])
    expect(named([agent(mediaTagText(SONG)), asks])[1]).toStrictEqual(['@c=audio'])
    expect(named([asks, user(idImage(RED, 'a'))])[0]).toStrictEqual([])
    expect(named([user(`${idImage(RED, 'a')}\n${mediaTagText({ ...DANCE, id: 'c' })}`), asks])[1]).toStrictEqual(['@a=image', '@c=video'])
  })

  // Only the first section can be the compaction section, whose block
  // takes a linked path that its tag lists.
  it('reads the same section object as the first section in one call, and as a later section in another', () => {
    const block = compactionBlockText({ count: 1, lastId: 'a', pictures: [], linked: [LINKED] }, idImage(LINKED, 'a'))
    const compacted = agent(`${block}\nI kept @a.`)

    expect(named([compacted])).toStrictEqual([['@a=image']])
    expect(named([user('Hi'), compacted])[1]).toStrictEqual([])
    expect(named([compacted])).toStrictEqual([['@a=image']])
  })
})

// The chips of the editor are these mentions, so they must agree with what
// a request sends for the newest user message.
describe('namedMentions and the request', () => {
  const model: ModelRef = { providerId: 'local', modelId: 'm' }

  /** What the newest user message (the last section of `sections`) sends
   *  as a message of its own: the paths of its image parts, and the ids
   *  of its clips. Not its message of a chat request, which has no part
   *  for an image that an earlier message carries. */
  function sent(sections: Section[]): { images: string[], clips: string[] } {
    const message = sectionsToStreamMessages(sections, model, { sendImages: true, sendTools: true }).newestUserMessage
    const parts = Array.isArray(message) ? message : []
    return {
      images: parts.flatMap((part) => (part.type === 'image' ? [part.path] : [])).sort(),
      clips: messageClips(sections).map((clip) => clip.id).sort(),
    }
  }

  /** The same, from the assets that the message holds and the ones that its
   *  mentions (`namedMentions`) name. */
  function namedByMessage(sections: Section[]): { images: string[], clips: string[] } {
    const sources = sections.map((entry) => ({ role: entry.role, text: sectionPlainText(entry) }))
    const pathsById = new Map(sources.flatMap(({ role, text }) => findImageReferences(text, role).flatMap(({ id, path }) => (id === null ? [] : [[id, path] as const]))))
    const message = sources[sources.length - 1]
    const mentions = namedMentions(sources)[sources.length - 1]
    const images = [
      ...findImageReferences(message.text, 'user').map(({ path }) => path),
      ...mentions.flatMap(({ id, kind }) => (kind === 'image' ? [pathsById.get(id) ?? ''] : [])),
    ]
    const clips = [
      ...findMediaTags(message.text, 'user').map(({ id }) => id).filter((id) => !pathsById.has(id)),
      ...mentions.flatMap(({ id, kind }) => (kind === 'audio' || kind === 'video' ? [id] : [])),
    ]
    return { images: [...new Set(images)].sort(), clips: [...new Set(clips)].sort() }
  }

  /** A conversation of `texts`, whose sections take turns, the first one
   *  a user section. Each case ends with a user section. */
  function conversation(...texts: string[]): Section[] {
    return texts.map((text, index): Section => index % 2 === 0
      ? { id: `s${index}`, role: 'user', content: [{ kind: 'text', text }] }
      : { id: `s${index}`, role: 'agent', model, content: [{ kind: 'text', text }] })
  }
  const clips = `${mediaTagText(SONG)}\n${mediaTagText(DANCE)}`

  it.each([
    ['images and clips of earlier sections', conversation(idImage(RED, 'a'), `${idImage(FOX, 'b')}\n${clips}`, 'Put @b on (@a), with @c, as in @d. Not @zz.')],
    ['an image that the message holds and names', conversation(`@a first\n${idImage(RED, 'a')}\nand @a again`)],
    ['words that are no mentions', conversation(idImage(RED, 'a'), clips, 'bob@a.com, @a-team, @ab, and @c2')],
    ['an image and a clip with one id', conversation(`${idImage(RED, 'c')}\n${clips}`, 'ok', 'Use @c and @d')],
    ['a clip that the message holds and names', conversation('hi', clips, `${mediaTagText({ ...SONG, id: 'e' })}\n@e over @d`)],
    ['a mention in a reference and in a tag', conversation(idImage(RED, 'a'), clips, `${imageMarkdown(LINKED, [{ key: 'id', value: 'b' }, { key: 'note', value: '@a' }])}\n${mediaTagText({ ...SONG, id: 'e', other: [{ name: 'note', value: '@d' }] })}`)],
    ['a linked reference of an agent section', conversation('hi', idImage(LINKED, 'a'), '@a')],
    ['mentions next to a line with a bare path', conversation(idImage(RED, 'a'), idImage(FOX, 'b'), `Open ${FOX} now\nand @a with @b`)],
    ['a reference, a tag, and mentions in code', conversation(idImage(RED, 'a'), clips, `\`\`\`\n${idImage(FOX, 'b')}\n${mediaTagText({ ...SONG, id: 'e' })}\n@a @e\n\`\`\`\nand \`@d\` and @c`)],
    ['a font and its mentions', conversation(`${idImage(RED, 'a')}\n${fontTagText(FONT)}`, clips, `Set @f over @a with @c\n${fontTagText({ ...FONT, id: 'g' })}\n@g`)],
    ['a reference in code of an agent section', conversation('hi', `\`\`\`\n${idImage(FOX, 'b')}\n\`\`\``, '@b')],
  ])('names what a request sends: %s', (_name, sections) => {
    expect(namedByMessage(sections)).toStrictEqual(sent(sections))
  })

  // The one difference (`namedMentions`): the request reads the line after
  // the path scrub, and takes its mention.
  it('names less than the request sends only on a line whose path the request takes out', () => {
    const sections = conversation(idImage(RED, 'a'), 'ok', `Open ${FOX} for @a`)

    expect(namedByMessage(sections)).toStrictEqual({ images: [], clips: [] })
    expect(sent(sections)).toStrictEqual({ images: [RED], clips: [] })
  })
})
