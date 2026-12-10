import { describe, expect, it } from 'vitest'
import { SENTINEL_CHAR } from './content'
import { EARLIER_REPLY_MARK_VALUE, KEPT_MARK_VALUE } from './images'
import {
  findMediaTags,
  isKeptClip,
  isLinkedMediaPath,
  isPastedMediaPath,
  isSavedMediaPath,
  labelMediaTags,
  MEDIA_EARLIER_REPLY_ATTRIBUTE,
  MEDIA_KEPT_ATTRIBUTE,
  mediaTagRequestText,
  mediaTagsForRequest,
  mediaTagText,
  mediaTagTextWithKeptMark,
  mediaTagsAsLinks,
  savedMediaTag,
  sectionClipSource,
  splitMediaTags,
  unsavedMediaTag,
  type MediaTagData,
} from './mediaTags'

const SAVED_VIDEO = '/home/u/.config/dez/assets/generated/video/9f3c.mp4'
const CACHED_VIDEO = '/home/u/.cache/dez/media/9f3c.mp4'
const CLIP_URL = 'https://cdn.example/v.mp4?sig=1&exp=2'

const VIDEO: MediaTagData = {
  kind: 'video',
  id: 'b',
  type: 'video/mp4',
  src: SAVED_VIDEO,
  url: CLIP_URL,
  expires: '2026-11-11T09:30:00.000Z',
  fetchUrl: null,
  fetchExpires: null,
  other: [],
}

const AUDIO: MediaTagData = {
  kind: 'audio',
  id: 'c',
  type: 'audio/mpeg',
  src: null,
  url: null,
  expires: null,
  fetchUrl: null,
  fetchExpires: null,
  other: [],
}

// The fetch link of a temp copy of a clip, and its end.
const FETCHED: MediaTagData = { ...AUDIO, kind: 'video', id: 'b', type: 'video/mp4', fetchUrl: 'https://files.example/c.mp4?sig=2&x=1', fetchExpires: '2026-11-11T09:00:00.000Z' }

// The data of a tag in a text, with no offsets.
function read(text: string): MediaTagData[] {
  return findMediaTags(text, 'user').map(({ from: _from, to: _to, ...data }) => data)
}

describe('isSavedMediaPath and isPastedMediaPath', () => {
  const GENERATED = ['/home/u/.config/dez/assets/generated/video/9f3c.mp4', '/home/u/.config/dez/assets/generated/audio/a_1.mp3']
  const PASTED = ['/home/u/.config/dez/assets/video/9f3c.mov', '/home/u/.config/dez/assets/audio/a-1.wav']

  it('takes a clip directly in a generated or a pasted folder as stored, and only a pasted one as pasted', () => {
    expect([...GENERATED, ...PASTED].map(isSavedMediaPath)).toStrictEqual([true, true, true, true])
    expect([...GENERATED, ...PASTED].map(isPastedMediaPath)).toStrictEqual([false, false, true, true])
  })

  it('takes no other path', () => {
    for (const path of [
      CACHED_VIDEO,
      CLIP_URL,
      '/home/u/.config/dez/assets/video/sub/9f3c.mp4',
      'home/u/.config/dez/assets/audio/a.mp3',
      '/home/u/.config/dez/assets/video/9f3c.mp4/more',
      '/home/u/.config/dez/assets/images/9f3c.png',
      '/home/u/.config/dez/assets/audio/no-extension',
    ]) {
      expect([isSavedMediaPath(path), isPastedMediaPath(path)], path).toStrictEqual([false, false])
    }
  })
})

describe('isLinkedMediaPath and sectionClipSource', () => {
  const LINKED = '/home/u/Videos/My clip (1).mp4'

  it('takes an absolute path that is no stored clip and no temp copy as linked', () => {
    for (const path of [LINKED, '/x', '/home/u/.config/dez/assets/video/sub/9f3c.mp4']) expect(isLinkedMediaPath(path), path).toBe(true)
    for (const path of [SAVED_VIDEO, CACHED_VIDEO, CLIP_URL, 'Videos/a.mp4', '/home/u/a\n.mp4', '/home/u/a\uE001.mp4']) {
      expect(isLinkedMediaPath(path), path).toBe(false)
    }
  })

  it('keeps a linked source in a user section only, and every other source in every section', () => {
    expect(sectionClipSource(LINKED, 'user')).toBe(LINKED)
    expect(sectionClipSource(LINKED, 'agent')).toBeNull()
    for (const src of [SAVED_VIDEO, CACHED_VIDEO, CLIP_URL, null]) expect(sectionClipSource(src, 'agent'), String(src)).toBe(src)
  })

  // The rule of a compaction block: only the paths of its `linked` list.
  it('keeps a linked source for a set of paths only when the set holds it', () => {
    expect(sectionClipSource(LINKED, new Set([LINKED]))).toBe(LINKED)
    expect(sectionClipSource(LINKED, new Set(['/home/u/Videos/other.mp4']))).toBeNull()
    expect(sectionClipSource(SAVED_VIDEO, new Set())).toBe(SAVED_VIDEO)
  })
})

describe('mediaTagText', () => {
  it('writes one self-closing line with the attributes in a fixed order', () => {
    expect(mediaTagText(VIDEO)).toBe(
      `<dez:video id="b" type="video/mp4" src="${SAVED_VIDEO}" url="https://cdn.example/v.mp4?sig=1&amp;exp=2" expires="2026-11-11T09:30:00.000Z"/>`,
    )
  })

  it('writes no attribute for a field that is null', () => {
    expect(mediaTagText(AUDIO)).toBe('<dez:audio id="c" type="audio/mpeg"/>')
  })

  it('writes the other attributes after the fields, in their order', () => {
    const tag = { ...AUDIO, other: [{ name: 'job', value: 'j-1' }, { name: 'duration', value: '8' }] }

    expect(mediaTagText(tag)).toBe('<dez:audio id="c" type="audio/mpeg" job="j-1" duration="8"/>')
  })

  it('does not write another attribute that has the name of a field', () => {
    const tag = { ...AUDIO, other: [{ name: 'src', value: '/tmp/other.mp3' }, { name: 'id', value: 'z' }] }

    expect(mediaTagText(tag)).toBe('<dez:audio id="c" type="audio/mpeg"/>')
  })

  it('keeps a value with a quote, an ampersand, or a line break on one line', () => {
    const tag = { ...AUDIO, url: 'https://x.example/a"b&c\nd\re' }
    const text = mediaTagText(tag)

    expect(text).toBe('<dez:audio id="c" type="audio/mpeg" url="https://x.example/a&quot;b&amp;c&#10;d&#13;e"/>')
    expect(read(text)).toStrictEqual([tag])
  })

  it('removes live sentinels from every value', () => {
    const text = mediaTagText({
      ...VIDEO,
      url: 'https://x.example/\u001Ea\uE002',
      other: [{ name: 'job', value: 'j\uE000id\uE001-1' }],
    })

    expect(SENTINEL_CHAR.test(text)).toBe(false)
    expect(read(text)).toStrictEqual([{ ...VIDEO, url: 'https://x.example/a', other: [{ name: 'job', value: 'j-1' }] }])
  })

  it('writes the fetch link of a clip and its end after the source, and reads them back', () => {
    const fetched = { ...FETCHED, src: CACHED_VIDEO, expires: '2026-11-11T09:30:00.000Z' }
    const text = mediaTagText(fetched)

    expect(text).toBe(`<dez:video id="b" type="video/mp4" src="${CACHED_VIDEO}" expires="2026-11-11T09:30:00.000Z" fetch-url="https://files.example/c.mp4?sig=2&amp;x=1" fetch-expires="2026-11-11T09:00:00.000Z"/>`)
    expect(read(text)).toStrictEqual([fetched])
  })

  // A link with no end could stop working while a job waits.
  it('writes no fetch link with no end', () => {
    expect(mediaTagText({ ...FETCHED, fetchExpires: null })).toBe('<dez:video id="b" type="video/mp4"/>')
  })
})

describe('mediaTagRequestText', () => {
  it('writes only the id and the type', () => {
    const withJob: MediaTagData = { ...AUDIO, other: [{ name: 'job', value: 'j-1' }] }

    expect(mediaTagRequestText(VIDEO)).toBe('<dez:video id="b" type="video/mp4"/>')
    expect(mediaTagRequestText(withJob)).toBe('<dez:audio id="c" type="audio/mpeg"/>')
    expect(mediaTagRequestText(FETCHED)).toBe('<dez:video id="b" type="video/mp4"/>')
  })

  // The model reads that a job of an earlier reply made the clip, not its
  // own reply.
  it('keeps the mark of an earlier reply, after the type', () => {
    const earlier: MediaTagData = { ...AUDIO, other: [{ name: 'made-by', value: 'j-1' }, { name: MEDIA_EARLIER_REPLY_ATTRIBUTE, value: EARLIER_REPLY_MARK_VALUE }] }

    expect(mediaTagRequestText(earlier)).toBe('<dez:audio id="c" type="audio/mpeg" earlier-reply="yes"/>')
    expect(mediaTagRequestText({ ...AUDIO, other: [{ name: MEDIA_EARLIER_REPLY_ATTRIBUTE, value: 'no' }] })).toBe('<dez:audio id="c" type="audio/mpeg"/>')
  })

  it('stays the same when the source of the clip changes', () => {
    const [tag] = findMediaTags(mediaTagText(VIDEO), 'agent')
    const deleted = { ...tag, src: null, expires: null }

    expect(mediaTagRequestText(deleted)).toBe(mediaTagRequestText(tag))
  })
})

describe('mediaTagsForRequest', () => {
  it('sends each tag in its request form, also a tag in code', () => {
    const text = `See \`x\`:\n\`\`\`\n${mediaTagText(VIDEO)}\n\`\`\`\n${mediaTagText(AUDIO)}`

    expect(mediaTagsForRequest(text)).toBe(`See \`x\`:\n\`\`\`\n${mediaTagRequestText(VIDEO)}\n\`\`\`\n${mediaTagRequestText(AUDIO)}`)
  })

  it('sends no fetch link', () => {
    expect(mediaTagsForRequest(`See:\n${mediaTagText(FETCHED)}`)).toBe('See:\n<dez:video id="b" type="video/mp4"/>')
  })
})

describe('findMediaTags', () => {
  // A tag from before Dez kept fetch links has none.
  it('reads a fetch link that Dez cannot send as none', () => {
    const tag = (attributes: string) => `<dez:video id="b" type="video/mp4"${attributes}/>`
    const none = { ...FETCHED, fetchUrl: null, fetchExpires: null }

    expect([
      tag(''),
      tag(' fetch-url="http://files.example/c.mp4" fetch-expires="2026-11-11T09:00:00.000Z"'),
      tag(' fetch-url="https://files.example/c d.mp4" fetch-expires="2026-11-11T09:00:00.000Z"'),
      tag(' fetch-url="https://files.example/c.mp4" fetch-expires="soon"'),
      tag(' fetch-url="https://files.example/c.mp4"'),
    ].flatMap(read)).toStrictEqual([none, none, none, none, none])
  })

  it('reads back what mediaTagText writes', () => {
    for (const tag of [VIDEO, AUDIO, { ...VIDEO, src: CACHED_VIDEO, other: [{ name: 'job', value: 'j-1' }] }]) {
      expect(read(mediaTagText(tag))).toStrictEqual([tag])
    }
  })

  it('gives the offsets of each tag', () => {
    const video = mediaTagText(VIDEO)
    const audio = mediaTagText(AUDIO)
    const text = `Here it is:\n${video}\n\nAnd the sound:\n${audio}`
    const tags = findMediaTags(text, 'agent')

    expect(tags.map((tag) => text.slice(tag.from, tag.to))).toStrictEqual([video, audio])
    expect(tags.map((tag) => tag.id)).toStrictEqual(['b', 'c'])
  })

  it('finds tags on lines next to each other, at the text start, and at the text end', () => {
    const text = `${mediaTagText(VIDEO)}\n${mediaTagText(AUDIO)}`

    expect(read(text)).toStrictEqual([VIDEO, AUDIO])
  })

  it('keeps the unknown attributes of a tag when one field changes', () => {
    const [tag] = findMediaTags('<dez:video id="b" job="j-1" type="video/mp4" src="https://cdn.example/v.mp4" seed="42" url="https://cdn.example/v.mp4"/>', 'agent')

    expect(mediaTagText({ ...tag, src: SAVED_VIDEO })).toBe(
      `<dez:video id="b" type="video/mp4" src="${SAVED_VIDEO}" url="https://cdn.example/v.mp4" job="j-1" seed="42"/>`,
    )
  })

  it('reads an empty value as an attribute that is not there', () => {
    expect(read('<dez:audio id="c" type="audio/mpeg" src="" url="" expires=""/>')).toStrictEqual([AUDIO])
  })

  it('takes the first value of an attribute that comes twice', () => {
    expect(read('<dez:audio id="c" type="audio/mpeg" id="d" type="audio/wav"/>')).toStrictEqual([AUDIO])
  })

  it('reads a value that holds the end of a tag', () => {
    expect(read('<dez:audio id="c" type="audio/mpeg" url="https://x.example/a/>b"/>')).toStrictEqual([
      { ...AUDIO, url: 'https://x.example/a/>b' },
    ])
  })

  it('takes only a whole line as a tag', () => {
    const tag = mediaTagText(AUDIO)
    const notTags = [
      `See ${tag}`,
      ` ${tag}`,
      `${tag} and more`,
      `${tag} `,
      `${tag}\r\nnext`,
      '<dez:audio id="c"\ntype="audio/mpeg"/>',
      '<dez:audio id="c" type="audio/mpeg">',
      '<dez:audio id="c" type="audio/mpeg"></dez:audio>',
      '<\\dez:audio id="c" type="audio/mpeg"/>',
    ]

    for (const text of notTags) expect(findMediaTags(text, 'agent'), text).toStrictEqual([])
  })

  it('takes only the audio and video names', () => {
    for (const name of ['dez:videox', 'dez:image', 'dez:tool', 'dez:Audio', 'audio']) {
      expect(findMediaTags(`<${name} id="c" type="audio/mpeg"/>`, 'agent'), name).toStrictEqual([])
    }
  })

  it('takes no tag without a valid id and a type', () => {
    const notTags = [
      '<dez:audio type="audio/mpeg"/>',
      '<dez:audio id="" type="audio/mpeg"/>',
      '<dez:audio id="B2" type="audio/mpeg"/>',
      '<dez:audio id="a b" type="audio/mpeg"/>',
      '<dez:audio id="c"/>',
      '<dez:audio id="c" type=""/>',
      '<dez:audio id="c" type="  "/>',
      '<dez:audio/>',
    ]

    for (const text of notTags) expect(findMediaTags(text, 'agent'), text).toStrictEqual([])
  })

  it('finds a tag after a line that only looks like one', () => {
    const text = `<dez:audio id="B2" type="audio/mpeg"/>\nprose <dez:video\n${mediaTagText(AUDIO)}`

    expect(read(text)).toStrictEqual([AUDIO])
  })

  it('takes a tag in code of a user text as text, unless asked for the tags in code', () => {
    const tag = mediaTagText(AUDIO)
    const text = `\`\`\`\n${tag}\n\`\`\`\n${mediaTagText(VIDEO)}`

    expect(findMediaTags(text, 'user').map(({ id }) => id)).toStrictEqual(['b'])
    expect(findMediaTags(text, 'user', { inCode: true }).map(({ id }) => id)).toStrictEqual(['c', 'b'])
    expect(labelMediaTags(text, 'user')).toBe(`\`\`\`\n${tag}\n\`\`\`\n[video]`)
  })

  // In an agent text, a tag line is a line of Dez: it ends the code.
  it('takes a tag of an agent text after an open fence as a tag', () => {
    const text = `\`\`\`\n${mediaTagText(AUDIO)}`

    expect(findMediaTags(text, 'agent').map(({ id }) => id)).toStrictEqual(['c'])
    expect(findMediaTags(text, 'user')).toStrictEqual([])
  })
})

describe('savedMediaTag and unsavedMediaTag', () => {
  const other = [{ name: 'job', value: 'q-1' }]

  it('keeps the URL and its end through a save and a delete', () => {
    const fromUrl: MediaTagData = { ...VIDEO, src: CLIP_URL, other }
    const saved = savedMediaTag(fromUrl, SAVED_VIDEO)
    expect(saved).toStrictEqual({ ...fromUrl, src: SAVED_VIDEO })
    expect(unsavedMediaTag(saved)).toStrictEqual(fromUrl)
  })

  it('drops the end of a temp copy at the save, and the source at the delete', () => {
    const fromCopy: MediaTagData = { ...VIDEO, src: CACHED_VIDEO, url: null, other }
    const saved = savedMediaTag(fromCopy, SAVED_VIDEO)
    expect(saved).toStrictEqual({ ...fromCopy, src: SAVED_VIDEO, expires: null })
    expect(unsavedMediaTag(saved)).toStrictEqual({ ...fromCopy, src: null, expires: null })
  })

  it('keeps the offsets of a tag in a text', () => {
    const [tag] = findMediaTags(mediaTagText({ ...VIDEO, src: CLIP_URL }), 'agent')
    expect(savedMediaTag(tag, SAVED_VIDEO)).toStrictEqual({ ...tag, src: SAVED_VIDEO })
  })

  it('keeps the fetch link and its end through a save and a delete', () => {
    const fromCopy: MediaTagData = { ...FETCHED, src: CACHED_VIDEO, expires: '2026-11-11T09:30:00.000Z', other }
    const saved = savedMediaTag(fromCopy, SAVED_VIDEO)

    expect([saved, unsavedMediaTag(saved)]).toStrictEqual([{ ...fromCopy, src: SAVED_VIDEO, expires: null }, { ...fromCopy, src: null, expires: null }])
  })
})

describe('mediaTagTextWithKeptMark and isKeptClip', () => {
  const kept = { name: MEDIA_KEPT_ATTRIBUTE, value: KEPT_MARK_VALUE }
  const others = [{ name: 'job', value: 'q-1' }, { name: 'duration', value: '8' }]

  it('adds the kept mark after the other attributes, and only once', () => {
    for (const other of [others, [kept, ...others]]) {
      const [marked] = read(mediaTagTextWithKeptMark({ ...AUDIO, other }, true))

      expect(marked).toStrictEqual({ ...AUDIO, other: [...others, kept] })
      expect(isKeptClip(marked)).toBe(true)
    }
  })

  it('removes the kept mark and keeps the other attributes in their order', () => {
    const tag = { ...VIDEO, other: [others[0], kept, others[1]] }
    const [plain] = read(mediaTagTextWithKeptMark(tag, false))

    expect(isKeptClip(tag)).toBe(true)
    expect(plain).toStrictEqual({ ...VIDEO, other: others })
    expect(isKeptClip(plain)).toBe(false)
  })
})

describe('splitMediaTags', () => {
  it('gives the text and the tags in order, with the whitespace kept', () => {
    const text = `Done.\n\n${mediaTagText(VIDEO)}\n\nMore?\n`
    const pieces = splitMediaTags(text, 'agent')

    expect(pieces.map((piece) => (piece.kind === 'text' ? piece.text : piece.tag.id))).toStrictEqual(['Done.\n\n', 'b', '\n\nMore?\n'])
  })

  it('leaves out empty text pieces', () => {
    expect(splitMediaTags(mediaTagText(AUDIO), 'agent').map((piece) => piece.kind)).toStrictEqual(['media'])
    expect(splitMediaTags('', 'agent')).toStrictEqual([])
    expect(splitMediaTags('no tag', 'agent')).toStrictEqual([{ kind: 'text', text: 'no tag' }])
  })
})

describe('labelMediaTags', () => {
  const text = `Done.\n${mediaTagText(VIDEO)}\n${mediaTagText(AUDIO)}\nEnd`

  it('puts the label of its kind in place of each tag', () => {
    expect(labelMediaTags(text, 'agent')).toBe('Done.\n[video]\n[audio]\nEnd')
  })

  it('puts a given label in place of each tag', () => {
    expect(labelMediaTags(text, 'agent', () => ' ')).toBe('Done.\n \n \nEnd')
  })
})

describe('mediaTagsAsLinks', () => {
  it('links to the saved file', () => {
    expect(mediaTagsAsLinks(`Done.\n${mediaTagText(VIDEO)}\nEnd`, 'agent')).toBe(`Done.\n[video](${SAVED_VIDEO})\nEnd`)
  })

  it('puts a saved path that is no plain link destination in angle brackets', () => {
    const cases: [string, string][] = [
      ['/home/my user/.config/dez/assets/generated/audio/a1.mp3', '[audio](</home/my user/.config/dez/assets/generated/audio/a1.mp3>)'],
      ['/home/u (old)/.config/dez/assets/generated/audio/a1.mp3', '[audio](</home/u (old)/.config/dez/assets/generated/audio/a1.mp3>)'],
      ['/home/a<b>c\\d/.config/dez/assets/generated/audio/a1.mp3', '[audio](</home/a\\<b\\>c\\\\d/.config/dez/assets/generated/audio/a1.mp3>)'],
    ]

    for (const [src, link] of cases) expect(mediaTagsAsLinks(mediaTagText({ ...AUDIO, src }), 'agent')).toBe(link)
  })

  it('links to the provider URL of a clip with no saved file', () => {
    expect(mediaTagsAsLinks(mediaTagText({ ...VIDEO, src: CLIP_URL }), 'agent')).toBe(`[video](${CLIP_URL})`)
    expect(mediaTagsAsLinks(mediaTagText({ ...VIDEO, src: CACHED_VIDEO }), 'agent')).toBe(`[video](${CLIP_URL})`)
    expect(mediaTagsAsLinks(mediaTagText({ ...VIDEO, src: null }), 'agent')).toBe(`[video](${CLIP_URL})`)
  })

  it('gives only the label of a clip with no saved file and no URL', () => {
    expect(mediaTagsAsLinks(mediaTagText(AUDIO), 'agent')).toBe('[audio]')
    expect(mediaTagsAsLinks(mediaTagText({ ...VIDEO, src: CACHED_VIDEO, url: null }), 'agent')).toBe('[video]')
    expect(mediaTagsAsLinks(mediaTagText({ ...FETCHED, src: CACHED_VIDEO }), 'agent')).toBe('[video]')
  })

  it('links to a linked file, and takes no relative path as a file', () => {
    const nested = '/home/u/.config/dez/assets/generated/video/sub/9f3c.mp4'
    expect(mediaTagsAsLinks(mediaTagText({ ...VIDEO, src: nested, url: null }), 'user')).toBe(`[video](${nested})`)
    expect(mediaTagsAsLinks(mediaTagText({ ...VIDEO, src: '/home/u/Videos/clip (1).mp4', url: null }), 'user')).toBe('[video](</home/u/Videos/clip (1).mp4>)')
    expect(mediaTagsAsLinks(mediaTagText({ ...VIDEO, src: 'home/u/.config/dez/assets/generated/video/9f3c.mp4', url: null }), 'user')).toBe('[video]')
  })

  it('gives only the label for a target with a line break', () => {
    expect(mediaTagsAsLinks(mediaTagText({ ...AUDIO, url: 'https://x.example/a\nb' }), 'agent')).toBe('[audio]')
  })

  it('keeps a text with no tag as it is', () => {
    const text = 'A line with <dez:video id="b" type="video/mp4"/> in it.'

    expect(mediaTagsAsLinks(text, 'agent')).toBe(text)
  })
})
