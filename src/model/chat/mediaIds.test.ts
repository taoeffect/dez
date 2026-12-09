import { describe, expect, it } from 'vitest'
import { compactionTagText } from './compaction'
import { fontTagText } from './fontTags'
import { compareMediaIds, highestConversationMediaId, newMediaIds, pastedMediaIdChanges } from './mediaIds'
import { mediaTagText } from './mediaTags'
import { idImage } from './testing'

const PNG = '/home/ann/.config/dez/assets/images/5f1c2a9e-0b7d-4c3e-9a51-2d8f6e4b7c10.png'

/** The tag of a clip with this id. Clips with the same kind and `url` are
 *  the same clip. */
function clip(id: string, kind: 'audio' | 'video' = 'video', url = 'https://cdn.example/clip'): string {
  return mediaTagText({ kind, id, type: `${kind}/mp4`, src: null, url, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
}

/** The tag of a stored font with this id. Fonts with the same file name
 *  are the same font. */
function font(id: string, file = 'k3x9', other: { name: string, value: string }[] = []): string {
  return fontTagText({ id, type: 'font/ttf', src: `/home/ann/.config/dez/assets/fonts/${file}.ttf`, name: 'Foco Bold', other })
}

describe('pastedMediaIdChanges', () => {
  const image = (name: string) => `/home/ann/.config/dez/assets/images/${name}.png`

  /** `before` + `pasted` + `after` as the conversation after the paste,
   *  with the id changes applied. */
  function paste(pasted: string, before = '', after = ''): string {
    const text = before + pasted + after
    const changes = pastedMediaIdChanges(text, [{ from: before.length, to: before.length + pasted.length }])
    return changes.reduceRight((result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to), text)
  }

  it('gives pasted images with no id the ids after the highest one in the conversation, and keeps their other items', () => {
    const before = `![id=a](${image('a')}) ![id=c](${image('c')})\n`

    expect(paste(`![](${image('d')})\n![desc=x](${image('e')})`, before))
      .toBe(`${before}![id=d](${image('d')})\n![id=e|desc=x](${image('e')})`)
  })

  it('keeps a pasted id that no other image has, and the id of the same image', () => {
    const before = `![id=a](${image('a')}) `
    const pasted = `![id=a](${image('a')}) ![id=k](${image('k')})`

    expect(paste(pasted, before)).toBe(before + pasted)
  })

  it('gives a pasted image the next id when another image has its id, in the conversation or earlier in the paste', () => {
    const before = `![id=a](${image('a')}) `

    expect(paste(`![desc=x|id=a](${image('x')}) ![id=c](${image('y')}) ![id=c](${image('z')})`, before))
      .toBe(`${before}![desc=x|id=d](${image('x')}) ![id=c](${image('y')}) ![id=e](${image('z')})`)
  })

  it.each([
    [['b'], 'c'],
    [['z'], 'aa'],
    [['ab'], 'ac'],
    [['az'], 'ba'],
    [['zz'], 'aaa'],
    [['y', 'ab'], 'ac'],
  ])('counts ids like spreadsheet columns: after %j comes %s', (ids, next) => {
    const before = ids.map((id, index) => `![id=${id}](${image(`old${index}`)})\n`).join('')

    expect(paste(`![](${image('new')})`, before)).toBe(`${before}![id=${next}](${image('new')})`)
  })

  it('changes no reference that was not pasted whole', () => {
    // An old reference with no id, a reference that the paste only
    // completed, and a hand-edited clash all stay as they are.
    const before = `![](${image('a')}) ![id=x](${image('b')}) ![id=x](${image('c')}) ![](${image('d')}`

    expect(paste(')', before)).toBe(`${before})`)
  })

  it('gives a pasted image with no id the id after the highest one of the images and the clips', () => {
    const before = `![id=a](${image('a')})\n\u001E\n${clip('d')}\n\u001E\n`

    expect(paste(`![](${image('new')})`, before)).toBe(`${before}![id=e](${image('new')})`)
  })

  it('gives a pasted image the next id when a clip has its id, before or after the paste', () => {
    const before = `${clip('b')}\n\u001E\n`
    const after = `\n\u001E\n${clip('c', 'audio')}`

    expect(paste(`![id=b](${image('x')}) ![id=c](${image('y')}) ![id=a](${image('z')})`, before, after))
      .toBe(`${before}![id=d](${image('x')}) ![id=e](${image('y')}) ![id=a](${image('z')})${after}`)
  })

  it('gives a pasted clip the next id when an image or another clip has its id, and keeps its other attributes', () => {
    const before = `![id=a](${image('a')})\n\u001E\n${clip('b')}\n\u001E\n`
    const tag = { kind: 'video', type: 'video/mp4', src: '/home/ann/.cache/dez/media/x.mp4', url: null, expires: '2026-11-11T09:30:00.000Z', fetchUrl: null, fetchExpires: null, other: [{ name: 'job', value: 'j "1"' }] } as const

    expect(paste(`${clip('a', 'audio')}\n${mediaTagText({ ...tag, id: 'b' })}`, before))
      .toBe(`${before}${clip('c', 'audio')}\n${mediaTagText({ ...tag, id: 'd' })}`)
  })

  it('keeps the id of a pasted copy of a clip, and a pasted id that no other image or clip has', () => {
    const before = `${clip('a')}\n`
    const pasted = `${clip('a')}\n${clip('k', 'audio')}`

    expect(paste(pasted, before)).toBe(before + pasted)
  })

  it('gives the new ids in doc order when a pasted clip and a pasted image both have a taken id', () => {
    const before = `![id=a](${image('a')})\n${clip('b')}\n`

    expect(paste(`${clip('a', 'video', 'https://cdn.example/other')}\n![id=b](${image('x')})`, before))
      .toBe(`${before}${clip('c', 'video', 'https://cdn.example/other')}\n![id=d](${image('x')})`)
    expect(paste(`![id=b](${image('x')})\n${clip('a', 'video', 'https://cdn.example/other')}`, before))
      .toBe(`${before}![id=c](${image('x')})\n${clip('d', 'video', 'https://cdn.example/other')}`)
  })

  it('lets the first of two pasted assets keep an id that both have', () => {
    expect(paste(`![id=a](${image('x')})\n${clip('a')}`)).toBe(`![id=a](${image('x')})\n${clip('b')}`)
    expect(paste(`${clip('a')}\n![id=a](${image('x')})`)).toBe(`${clip('a')}\n![id=b](${image('x')})`)
  })

  it('changes no tag that was not pasted whole', () => {
    // A hand-made clash of two clips, and a tag that the paste only
    // completed, stay as they are.
    const before = `${clip('a')}\n${clip('a', 'audio')}\n${clip('a', 'video', 'https://cdn.example/other').slice(0, -2)}`

    expect(paste('/>', before)).toBe(`${before}/>`)
  })

  it('gives a pasted image the next id when a reference or a tag in code has its id', () => {
    const before = `\`\`\`\n![id=a](${image('a')})\n${clip('b')}\n\`\`\`\n`

    expect(paste(`![id=a](${image('x')})\n${clip('b', 'audio')}`, before)).toBe(`${before}![id=c](${image('x')})\n${clip('d', 'audio')}`)
  })

  it('leaves an image reference in an attribute of a pasted tag that gets a new id', () => {
    const before = `![id=a](${image('a')})\n`
    const nested = `![id=a](${image('n')})`

    expect(paste(clip('a', 'video', nested), before)).toBe(before + clip('b', 'video', nested))
  })

  it('gives a pasted font the next id when an image, a clip, or another font has its id, and keeps its other attributes', () => {
    const before = `![id=a](${image('a')})\n${clip('b')}\n${font('c')}\n`
    const kept = [{ name: 'kept', value: 'compaction' }]

    expect(paste(`${font('a', 'x', kept)}\n${font('b', 'y')}\n${font('c', 'z')}`, before))
      .toBe(`${before}${font('d', 'x', kept)}\n${font('e', 'y')}\n${font('f', 'z')}`)
  })

  it('keeps the id of a pasted copy of a font, and a pasted font id that no other asset has', () => {
    const before = `${font('a')}\n`
    const pasted = `${font('a')}\n${font('k', 'other')}`

    expect(paste(pasted, before)).toBe(before + pasted)
  })

  describe('mentions', () => {
    const before = `![id=a](${image('a')}) and @a\n`

    it('gives the pasted mentions of an id that changed the new id, before and after its image', () => {
      expect(paste(`(@a: a duck) ![id=a](${image('x')}) edit @a, not @a-team or @k`, before, '\nthen @a'))
        .toBe(`${before}(@b: a duck) ![id=b](${image('x')}) edit @b, not @a-team or @k\nthen @a`)
    })

    it('gives the pasted mentions of a clip its new id', () => {
      expect(paste(`Make @a longer.\n${clip('a')}`, before)).toBe(`${before}Make @b longer.\n${clip('b')}`)
    })

    it('gives the pasted mentions of a font its new id, and changes no `@` text in its name', () => {
      const tag = (id: string) => fontTagText({ id, type: 'font/otf', src: null, name: 'Sans @a', other: [] })

      expect(paste(`Use @a.\n${tag('a')}`, before)).toBe(`${before}Use @b.\n${tag('b')}`)
    })

    it('keeps a pasted mention whose image keeps its id, and one of an id that the paste has no image for', () => {
      const pasted = `![id=k](${image('k')}) @k @a`

      expect(paste(pasted, before)).toBe(before + pasted)
    })

    it('takes the last pasted image of an id for its mentions', () => {
      expect(paste(`![id=a](${image('x')}) ![id=a](${image('y')}) @a`, before))
        .toBe(`${before}![id=b](${image('x')}) ![id=c](${image('y')}) @c`)
      // The last one is a copy of the conversation's own image `a`.
      expect(paste(`![id=a](${image('x')}) ![id=a](${image('a')}) @a`, before))
        .toBe(`${before}![id=b](${image('x')}) ![id=a](${image('a')}) @a`)
    })

    it('gives the pasted copies of one image or clip one new id', () => {
      expect(paste(`![id=a](${image('x')}) ![id=a](${image('x')}) @a`, before))
        .toBe(`${before}![id=b](${image('x')}) ![id=b](${image('x')}) @b`)
      expect(paste(`${clip('a')}\nMake @a longer.\n${clip('a')}`, before))
        .toBe(`${before}${clip('b')}\nMake @b longer.\n${clip('b')}`)
    })

    it('reads a pasted mention with the chars around it in the conversation', () => {
      // `bob@a` is an address and `@abc` is another word.
      expect(paste(`@a ![id=a](${image('x')}) @a`, `${before}bob`, 'bc'))
        .toBe(`${before}bob@a ![id=b](${image('x')}) @abc`)
    })

    it('changes no `@` text inside a pasted reference or tag', () => {
      const tag = clip('b', 'video', 'https://cdn.example/@a/clip')

      expect(paste(`![id=a|desc=see @a](${image('x')})\n${tag}`, before)).toBe(`${before}![id=c|desc=see @a](${image('x')})\n${tag}`)
    })
  })

  describe('in a compacted conversation', () => {
    const before = `${compactionTagText({ count: 1, lastId: 'k', pictures: [] })}\nThe duck of @c is gone. ![id=a](${image('a')})\n\u001E\n`

    it('gives a pasted asset with no id, or with a taken id, an id after the last id of the compaction tag', () => {
      expect(paste(`![](${image('x')}) ![id=a](${image('y')})`, before))
        .toBe(`${before}![id=l](${image('x')}) ![id=m](${image('y')})`)
    })

    it('keeps a pasted id that no other asset has, as a cut and a paste of an asset must', () => {
      const pasted = `![id=b](${image('b')})`

      expect(paste(pasted, before)).toBe(before + pasted)
    })
  })
})

describe('newMediaIds', () => {
  const image = (name: string, id: string) => idImage(`/home/ann/.config/dez/assets/images/${name}.png`, id)

  it('gives the ids after the highest one in all the texts of the conversation, in order', () => {
    expect(newMediaIds([`${image('a', 'b')} ${image('b', 'y')}`, '', `see ${image('c', 'c')}`], 3)).toStrictEqual(['z', 'aa', 'ab'])
  })

  it('starts at a when no reference has an id, and skips text that is not a reference', () => {
    expect(newMediaIds([`![](${PNG}) ![id=Q](${PNG}) ![id=zz](x)`], 2)).toStrictEqual(['a', 'b'])
    expect(newMediaIds([], 1)).toStrictEqual(['a'])
  })

  it('gives no id for a count of zero', () => {
    expect(newMediaIds([image('a', 'a')], 0)).toStrictEqual([])
  })

  it('counts the ids of the images and of the clips as one sequence', () => {
    expect(newMediaIds([image('a', 'a'), `Done.\n${clip('b')}\n${clip('c', 'audio')}`], 2)).toStrictEqual(['d', 'e'])
    expect(newMediaIds([`${clip('e')}`, image('a', 'f')], 1)).toStrictEqual(['g'])
    expect(newMediaIds([clip('z')], 1)).toStrictEqual(['aa'])
  })

  it('counts the ids of the fonts in the one sequence, also in code', () => {
    expect(newMediaIds([image('a', 'a'), `${font('c')}\n${clip('b')}`], 1)).toStrictEqual(['d'])
    expect(newMediaIds([`\`\`\`\n${font('e')}\n\`\`\``, image('a', 'b')], 1)).toStrictEqual(['f'])
  })

  it('skips a line that only looks like a media tag', () => {
    expect(newMediaIds([`See ${clip('k')}`, '<dez:video id="K" type="video/mp4"/>', '<dez:video id="m"/>'], 1)).toStrictEqual(['a'])
  })

  // The user can take the code marks away: the reference or the tag is
  // then an asset again, and its id must still be its own.
  it('counts the ids of the references and the tags in code', () => {
    expect(newMediaIds([`\`\`\`\n${image('a', 'c')}\n${clip('d')}\n\`\`\`\nand \`${image('b', 'e')}\``], 1)).toStrictEqual(['f'])
  })

  it('gives the ids after the last id of the compaction tag of the first text, which names assets that a compaction removed', () => {
    const tag = compactionTagText({ count: 2, lastId: 'k', pictures: [] })

    expect(newMediaIds([`${tag}\nNotes about @c. ${image('a', 'a')}`, 'Next?'], 2)).toStrictEqual(['l', 'm'])
    // One text is the whole editor doc.
    expect(newMediaIds([`${tag}\nNotes\n\u001E\n${image('n', 'n')}`], 1)).toStrictEqual(['o'])
    // The tag counts only at the start of the conversation.
    expect(newMediaIds([image('a', 'a'), `${tag}\nNotes`], 1)).toStrictEqual(['b'])
  })
})

describe('compareMediaIds', () => {
  it('orders a shorter id first, then by letters', () => {
    expect(['ab', 'b', 'aaa', 'z', 'ba', 'a', 'aa'].sort(compareMediaIds)).toStrictEqual(['a', 'b', 'z', 'aa', 'ab', 'ba', 'aaa'])
  })
})

describe('highestConversationMediaId', () => {
  const image = (id: string) => idImage(PNG, id)

  it('is null for a conversation that gave no id', () => {
    expect(highestConversationMediaId([])).toBeNull()
    expect(highestConversationMediaId(['Hello', `![](${PNG})`])).toBeNull()
  })

  it('takes the highest id of the image references and the media tags of all the texts, a longer id being higher', () => {
    expect(highestConversationMediaId([image('z'), `Done.\n${clip('aa')}`])).toBe('aa')
    expect(highestConversationMediaId([clip('y'), `See ${image('ab')} and ${image('b')}`])).toBe('ab')
  })

  it('counts the id of a linked image in every text, so that no new id is the id of one', () => {
    expect(highestConversationMediaId([image('a'), '![id=q](/home/ann/Pictures/cat.png)'])).toBe('q')
  })

  it('counts the last-id of the compaction tag of the first text, and an asset id above it', () => {
    const tag = compactionTagText({ count: 1, lastId: 'k', pictures: [] })

    expect(highestConversationMediaId([`${tag}\nNotes about @c. ${image('a')}`])).toBe('k')
    expect(highestConversationMediaId([`${tag}\nNotes`, image('m')])).toBe('m')
  })
})
